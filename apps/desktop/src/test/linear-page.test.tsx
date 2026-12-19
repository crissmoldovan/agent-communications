/*
 * Linear in each workspace (design 2026-11-06-workspaces WS5, WS25, WS26; boards `LinearConnections`, `LinearRefused`,
 * `WorkflowIssueNone`, `WorkflowIssueOne`, `WorkflowIssueStep`). All made up: acme and northwind are nobody's, each key is a
 * fake, and no test talks to Linear.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BridgeProvider } from '../bridge-context.tsx';
import { AppDataProvider } from '../data.tsx';
import type { Bridge, Call, CliResult, LinearKeyCall } from '../ipc.ts';
import { askFor, type SettingsPart } from '../navigation.tsx';
import type { JsonObject } from '../rule-editor/model.ts';
import { ACCOUNTS_COPY } from '../screens/Accounts.tsx';
import { ADD_ACCOUNT_COPY } from '../screens/accounts/AddAccountJourney.tsx';
import { ADOPT_ANSWERED_KEY, EVENTS_ADOPT_ANSWERED_KEY } from '../screens/tenant/AdoptSheet.tsx';
import { LINEAR_COPY, LINEAR_HELP, LinearPage } from '../screens/tenant/LinearPage.tsx';
import { TAKE_OUT_COPY } from '../screens/tenant/TakeOutSheet.tsx';
import { TenantProvider } from '../screens/tenant/TenantProvider.tsx';
import { WORKSPACE_COPY } from '../screens/tenant/WorkspacePage.tsx';
import { LINEAR_STEP_COPY, LinearStep } from '../screens/workflows/LinearStep.tsx';
import { TENANT_VIEW_KEY } from '../tenants.ts';
import { SETTINGS_COPY } from '../workflows/copy.ts';
import { createFakeBridge, EXAMPLE_INSTALLATION, type FakeBridge, type Fixture, ok } from './fake-bridge.ts';
import { renderApp } from './render.tsx';
import { DESIGNER_SLOW, polyfillCanvas, select, workflowService } from './workflow-bridge.ts';

/** Settings, opened at one of its parts as a link opens it (sub-navigation design: one part shows at a time). */
function renderSettingsAt(bridge: Bridge, section: SettingsPart) {
  askFor({ screen: 'settings', section });
  return renderApp(bridge, { screen: 'settings' });
}

const DESIGNER_FIND = { timeout: 60_000 };

const platform = vi.hoisted(() => ({ mac: true }));
vi.mock('../platform.ts', () => ({ isMac: () => platform.mac }));

const SLOW = { timeout: 45_000 };
/** A find, inside a test's own limit, so what it can't find is what the test says. */
const FIND = { timeout: 25_000 };
const KEY = 'fake-linear-key';
const FIELD = { id: '0b1c2d3e-0000-4000-8000-00000000c0e1', key: 'FLD', name: 'Field' };
const FINANCE = { id: '0b1c2d3e-0000-4000-8000-00000000c0e2', key: 'FIN', name: 'Finance' };
const ORG_NORTH = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'example-north', urlKey: 'example-north' };
const ORG_LABS = { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'example-labs', urlKey: 'example-labs' };

const TENANTS = [
  {
    word: 'acme',
    label: 'Acme',
    implied: false,
    hasProfile: true,
    accounts: [{ name: 'acme/slack', id: 'acme/slack', platform: 'slack' }],
    jobs: {},
  },
  {
    word: 'northwind',
    label: 'northwind',
    implied: true,
    hasProfile: false,
    accounts: [{ name: 'northwind/gmail', id: 'ibx_NORTHWIND', platform: 'gmail' }],
    jobs: {},
  },
];

const ACME_NORTH = {
  id: 'lnc_AAAAAAAAAAAAAAAA',
  name: 'acme Linear',
  tenant: 'acme',
  organization: ORG_NORTH.name,
  organizationId: ORG_NORTH.id,
  organizationUrlKey: ORG_NORTH.urlKey,
  teams: [FIELD],
};
const ACME_LABS = {
  id: 'lnc_BBBBBBBBBBBBBBBB',
  name: 'acme Labs Linear',
  tenant: 'acme',
  organization: ORG_LABS.name,
  organizationId: ORG_LABS.id,
  organizationUrlKey: ORG_LABS.urlKey,
  teams: [FINANCE],
};

const ORG_VIEW = {
  organisation: 'acme',
  label: 'Acme',
  source: { kind: 'file', path: '/example/acme.json' },
  sha256: 'a'.repeat(64),
  accounts: [],
  suggests: [{ urlKey: 'example-suggested', label: 'Suggested', teams: [] }],
};

type Fixtures = Partial<Record<Call['kind'], Fixture>>;

function bridgeWith(connections: readonly unknown[], more: Fixtures = {}): FakeBridge {
  return createFakeBridge({ installation: async () => ({ ...EXAMPLE_INSTALLATION, version: '0.37.0' }) }, {
    version: '0.37.0',
    tenantsList: TENANTS,
    accounts: [],
    eventsAiList: { accounts: [] },
    judgeRoutes: { routes: [] },
    orgCheck: { organisation: 'acme', state: 'up-to-date', before: [], after: [], drift: [], kept: { sha256: 'a' } },
    orgShow: ORG_VIEW,
    eventsLinearList: { connections },
    eventsLinearUses: { id: 'x', workflows: [] },
    eventsLinearCheck: { organization: ORG_NORTH, teams: [FIELD, FINANCE], connectedIn: null },
    eventsLinearAdd: { id: 'lnc_CCCCCCCCCCCCCCCC', organization: ORG_NORTH },
    eventsLinearKey: { id: ACME_NORTH.id },
    eventsLinearTeams: { id: ACME_NORTH.id },
    eventsLinearRemove: { id: ACME_NORTH.id, removed: true },
    integrationShow: { integration: 'linear', connected: true, workspace: 'example-north', teams: [FIELD, FINANCE] },
    ...more,
  } as Parameters<typeof createFakeBridge>[1]);
}

/** `bridge`, with every `kind` read held until `release`: the order a loaded machine may answer in, made certain. */
function holding(bridge: FakeBridge, kind: Call['kind']): { bridge: FakeBridge; release: () => void } {
  const { cli } = bridge;
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  bridge.cli = async (call) => {
    if (call.kind === kind) await gate;
    return cli(call);
  };
  return { bridge, release: () => release() };
}

const cliCalls = (bridge: FakeBridge): Call[] =>
  bridge.calls.filter((call) => call.command === 'cli').map((call) => call.args as Call);
const callsOf = (bridge: FakeBridge, kind: Call['kind']) => cliCalls(bridge).filter((call) => call.kind === kind);
const keyCalls = (bridge: FakeBridge) =>
  bridge.calls.filter((call) => call.command === 'linearKeyCall').map((call) => call.args as [LinearKeyCall, string]);

/**
 * A workspace's Linear part (sub-navigation design, board `Workspace`), opened from the page's rail. Which way it
 * connects waits for both of the part's reads, its connections and its profile's suggestions: a suggestion's Connect…
 * is drawn while the connections still load.
 */
async function openPage(word: 'acme' | 'northwind', bridge: FakeBridge): Promise<HTMLElement> {
  localStorage.setItem(TENANT_VIEW_KEY, word);
  renderApp(bridge, { screen: 'workspace' });
  const group = await openLinearPart();
  // The part says it is loading from its first drawing until both have answered.
  await waitFor(() => {
    expect(callsOf(bridge, 'eventsLinearList').length).toBeGreaterThan(0);
    expect(within(group).queryAllByRole('status', { name: 'Loading…' })).toEqual([]);
  }, FIND);
  return group;
}

/** Picks Linear in the workspace page's rail: only the part chosen is shown. */
async function openLinearPart(): Promise<HTMLElement> {
  const rail = await screen.findByRole('navigation', { name: WORKSPACE_COPY.rail }, FIND);
  fireEvent.click(await within(rail).findByRole('button', { name: /^Linear/ }, FIND));
  return screen.findByRole('region', { name: LINEAR_COPY.title }, FIND);
}

async function rowOf(id: string): Promise<HTMLElement> {
  return waitFor(() => {
    const found = document.querySelector<HTMLElement>(`[data-tenant-row="${id}"]`);
    if (found === null) throw new Error(`no row ${id}`);
    return found;
  }, FIND);
}

async function pressMenu(row: HTMLElement, label: string, item: string) {
  fireEvent.click(within(row).getByRole('button', { name: label }));
  fireEvent.click(await screen.findByRole('menuitem', { name: item }, FIND));
}

/** The part's own way to connect one in this workspace: Connect another…, Connect Linear…, or a suggestion's Connect…. */
async function addDialog(): Promise<HTMLElement> {
  const group = await screen.findByRole('region', { name: LINEAR_COPY.title }, FIND);
  const way = within(group).getAllByRole('button', {
    name: new RegExp(
      `^(${WORKSPACE_COPY.connectAnotherLinear}|${WORKSPACE_COPY.connectLinear}|${LINEAR_COPY.connect})$`,
      'u',
    ),
  })[0];
  if (way === undefined) throw new Error('no way to connect Linear');
  fireEvent.click(way);
  return screen.findByRole('dialog', {}, FIND);
}

/** What the journey's key step says a key sees: the Linear workspace's name and address. */
const seesWords = (organization: { name: string; urlKey: string }) =>
  `${organization.name} · ${organization.urlKey}.linear.app`;

/** Checks the key typed, and goes on to the teams once it sees a Linear workspace no one has connected. */
async function checkAndGoOn(dialog: HTMLElement): Promise<void> {
  fireEvent.click(within(dialog).getByRole('button', { name: LINEAR_COPY.check }));
  await within(dialog).findByText(seesWords(ORG_NORTH), {}, FIND);
  fireEvent.click(within(dialog).getByRole('button', { name: LINEAR_COPY.next }));
  await within(dialog).findByText(LINEAR_COPY.teamsTitle, {}, FIND);
}

function typeKey(dialog: HTMLElement, key = KEY): HTMLInputElement {
  const field = within(dialog).getByLabelText(LINEAR_COPY.keyLabel) as HTMLInputElement;
  fireEvent.change(field, { target: { value: key } });
  return field;
}

beforeAll(polyfillCanvas);
beforeEach(() => {
  platform.mac = true;
  localStorage.removeItem(TENANT_VIEW_KEY);
  localStorage.setItem(ADOPT_ANSWERED_KEY, 'yes');
  localStorage.setItem(EVENTS_ADOPT_ANSWERED_KEY, 'yes');
});

describe('the Linear page', () => {
  it('in All, each workspace says what it has; one it has none for offers to connect one there', SLOW, async () => {
    localStorage.removeItem(TENANT_VIEW_KEY);
    const bridge = bridgeWith([ACME_NORTH]);
    // In All there is no one workspace's page: Linear, from a workflow's link, opens on its own page, every workspace's
    // (N14). Accounts are added in a workspace's settings, so All has no Add an account to reach it from.
    render(
      <BridgeProvider bridge={bridge}>
        <AppDataProvider>
          <TenantProvider>
            <LinearPage />
          </TenantProvider>
        </AppDataProvider>
      </BridgeProvider>,
    );
    await screen.findByRole('heading', { level: 1, name: LINEAR_COPY.title }, FIND);
    const none = await rowOf('none-northwind');
    expect(none.textContent).toContain(LINEAR_COPY.noneChip);
    // What Not connected means is the chip's hover; the row says it once, by its chip (screen text design T4).
    expect(none.querySelector('[data-slot="row-say"]')?.textContent).toContain(LINEAR_COPY.noneSay);
    expect(none.textContent).not.toContain('Nothing connected');
    expect(within(none).getByRole('button', { name: LINEAR_COPY.connectHere })).toBeTruthy();
    // Connect one here knows which workspace: the dialog doesn't ask again (N14).
    fireEvent.click(within(none).getByRole('button', { name: LINEAR_COPY.connectHere }));
    const connecting = await screen.findByRole('dialog', { name: LINEAR_COPY.connectIn('northwind') }, FIND);
    expect(within(connecting).queryByText(LINEAR_COPY.whichWorkspace)).toBeNull();
    fireEvent.keyDown(connecting, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // How keys, Linear workspaces and workspaces go together is the help's, not a note on the page (T3).
    const page = document.body;
    expect(page.textContent).not.toContain('One Linear key sees');
    expect(page.textContent).not.toContain('A workflow’s step here');
    expect(LINEAR_HELP.what.join(' ')).toContain('One Linear workspace belongs to one Agent Comms workspace');
  });

  it('a workspace with a connection offers Connect another…, which connects one in this workspace', SLOW, async () => {
    const bridge = bridgeWith([ACME_NORTH]);
    const group = await openPage('acme', bridge);
    // The rail counts how many are connected.
    expect(
      within(screen.getByRole('navigation', { name: WORKSPACE_COPY.rail }))
        .getByRole('button', { name: /^Linear/ })
        .querySelector('[data-slot="part-count"]')?.textContent,
    ).toBe('1');
    fireEvent.click(await within(group).findByRole('button', { name: WORKSPACE_COPY.connectAnotherLinear }, FIND));
    const dialog = await screen.findByRole('dialog', { name: LINEAR_COPY.connectIn('Acme') }, FIND);
    // In this workspace, with nothing to choose.
    expect(within(dialog).queryByText(LINEAR_COPY.whichWorkspace)).toBeNull();
  });

  it('it is the same when the profile’s suggestions answer before the connections', SLOW, async () => {
    // A loaded machine may answer in either order: the suggestion's Connect… is drawn while the connections still load.
    const { bridge, release } = holding(bridgeWith([ACME_NORTH]), 'eventsLinearList');
    const opening = openPage('acme', bridge);
    await rowOf('suggested-example-suggested');
    release();
    await opening;
    const group = await screen.findByRole('region', { name: LINEAR_COPY.title }, FIND);
    expect(await within(group).findByRole('button', { name: WORKSPACE_COPY.connectAnotherLinear }, FIND)).toBeTruthy();
  });

  it('a workspace with no connection offers Connect Linear…, not Connect another…', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'northwind');
    renderApp(bridgeWith([ACME_NORTH]), { screen: 'workspace' });
    const group = await openLinearPart();
    await within(group).findByRole('button', { name: WORKSPACE_COPY.connectLinear }, FIND);
    expect(within(group).queryByRole('button', { name: WORKSPACE_COPY.connectAnotherLinear })).toBeNull();
    // One empty state (L6), and Not using Linear, which Set up counts as done; the state then says so.
    expect(group.querySelector('[data-slot="page-empty"]')?.textContent).toContain(LINEAR_COPY.none);
    fireEvent.click(within(group).getByRole('button', { name: LINEAR_COPY.notUsing }));
    await waitFor(() =>
      expect(group.querySelector('[data-slot="page-empty"] h2')?.textContent).toBe(LINEAR_COPY.notUsing),
    );
    expect(within(group).queryByRole('button', { name: LINEAR_COPY.notUsing })).toBeNull();
    localStorage.removeItem('agent-comms.no-linear');
  });

  it('Check key shows what it sees, and saves through the key call alone', SLOW, async () => {
    const bridge = bridgeWith([]);
    await openPage('northwind', bridge);
    const dialog = await addDialog();
    // A journey (J1): the key, the teams, then its name, each step ticked above once answered.
    expect(dialog.querySelector('[data-slot="journey-step"]')?.textContent).toBe('Step 1 of 3');
    const field = typeKey(dialog);
    expect(field.type).toBe('password');
    await checkAndGoOn(dialog);
    expect(keyCalls(bridge)).toEqual([[{ kind: 'eventsLinearCheck', tenant: 'northwind' }, KEY]]);
    expect(dialog.querySelector('[data-done="key"]')?.textContent).toContain(seesWords(ORG_NORTH));
    // Nothing stored by looking, and no team until one is ticked.
    const next = within(dialog).getByRole('button', { name: LINEAR_COPY.next }) as HTMLButtonElement;
    expect(next.disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Field' }));
    await waitFor(() => expect(next.disabled).toBe(false));
    fireEvent.click(next);
    const save = (await within(dialog).findByRole('button', { name: LINEAR_COPY.save }, FIND)) as HTMLButtonElement;
    expect(dialog.querySelector('[data-done="teams"]')?.textContent).toContain('Field');
    fireEvent.click(save);
    await waitFor(() =>
      expect(keyCalls(bridge)[1]).toEqual([
        { kind: 'eventsLinearAdd', tenant: 'northwind', name: `${ORG_NORTH.name} Linear`, teamIds: [FIELD.id] },
        KEY,
      ]),
    );
    // The key never rode a `cli` call, and is gone from the field.
    expect(JSON.stringify(cliCalls(bridge))).not.toContain(KEY);
    expect(field.value).toBe('');
    expect(await screen.findByText(LINEAR_COPY.saved('northwind'), {}, FIND)).toBeTruthy();
  });

  it('a change to the key asks for another look', SLOW, async () => {
    const bridge = bridgeWith([]);
    await openPage('northwind', bridge);
    const dialog = await addDialog();
    typeKey(dialog);
    fireEvent.click(within(dialog).getByRole('button', { name: LINEAR_COPY.check }));
    await within(dialog).findByText(seesWords(ORG_NORTH), {}, FIND);
    fireEvent.change(within(dialog).getByLabelText(LINEAR_COPY.keyLabel), { target: { value: 'fake-other-key' } });
    await waitFor(() => expect(within(dialog).queryByText(seesWords(ORG_NORTH))).toBeNull());
  });

  it('Check key shows what it sees, and refusal offers Go to acme', SLOW, async () => {
    const bridge = bridgeWith([], {
      eventsLinearCheck: { organization: ORG_NORTH, teams: [FIELD], connectedIn: 'acme' },
    });
    await openPage('northwind', bridge);
    const dialog = await addDialog();
    typeKey(dialog);
    fireEvent.click(within(dialog).getByRole('button', { name: LINEAR_COPY.check }));
    const refused = await waitFor(() => {
      const found = dialog.querySelector<HTMLElement>('[data-slot="linear-taken"]');
      if (found === null) throw new Error('not yet');
      return found;
    }, FIND);
    expect(refused.textContent).toContain(LINEAR_COPY.taken(ORG_NORTH.name, 'Acme', 'northwind'));
    expect(within(dialog).queryByRole('button', { name: LINEAR_COPY.next })).toBeNull();
    expect(within(dialog).queryByRole('checkbox')).toBeNull();
    fireEvent.click(within(refused).getByRole('button', { name: LINEAR_COPY.goTo('Acme') }));
    await waitFor(() => expect(localStorage.getItem(TENANT_VIEW_KEY)).toBe('acme'));
    expect(keyCalls(bridge).some(([call]) => call.kind === 'eventsLinearAdd')).toBe(false);
  });

  it('a key that sees another urlKey than suggested warns, and the person decides', SLOW, async () => {
    const bridge = bridgeWith([]);
    await openPage('acme', bridge);
    await within(await rowOf('suggested-example-suggested')).findByRole('button', { name: LINEAR_COPY.connect }, FIND);
    const dialog = await addDialog();
    typeKey(dialog);
    fireEvent.click(within(dialog).getByRole('button', { name: LINEAR_COPY.check }));
    const warning = await waitFor(() => {
      const found = dialog.querySelector('[data-slot="linear-not-suggested"]');
      if (found === null) throw new Error('not yet');
      return found;
    }, FIND);
    expect(warning.textContent).toContain(LINEAR_COPY.notSuggested(ORG_NORTH.urlKey, ['example-suggested']));
    // It can still be connected.
    fireEvent.click(within(dialog).getByRole('button', { name: LINEAR_COPY.next }));
    fireEvent.click(await within(dialog).findByRole('checkbox', { name: 'Field' }, FIND));
    await waitFor(() =>
      expect((within(dialog).getByRole('button', { name: LINEAR_COPY.next }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
  });

  it('a suggestion draws a row and connects nothing', SLOW, async () => {
    const bridge = bridgeWith([]);
    await openPage('acme', bridge);
    const row = await rowOf('suggested-example-suggested');
    expect(row.textContent).toContain(LINEAR_COPY.suggestedSay);
    expect(row.textContent).toContain(LINEAR_COPY.suggested);
    expect(keyCalls(bridge)).toEqual([]);
    expect(callsOf(bridge, 'eventsLinearAdd')).toEqual([]);
  });

  describe('while the profile’s suggestions are read', () => {
    /** Linear in acme, with a profile and no connection; `org show` is held while `hold` says so. */
    function heldSuggestions() {
      const bridge = bridgeWith([]);
      const { cli } = bridge;
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const holding = { now: true };
      bridge.cli = async (call) => {
        if (call.kind === 'orgShow' && holding.now) await gate;
        return cli(call);
      };
      return { bridge, release: () => release(), holding };
    }
    const noneRows = () =>
      Array.from(document.querySelectorAll<HTMLElement>('[data-tenant-row]')).filter((row) =>
        row.textContent?.includes(LINEAR_COPY.noneChip),
      );

    it('a workspace’s page says Linear is loading, not Not connected, until they answer', SLOW, async () => {
      localStorage.setItem(TENANT_VIEW_KEY, 'acme');
      const { bridge, release } = heldSuggestions();
      renderApp(bridge, { screen: 'workspace' });
      const group = await openLinearPart();
      await waitFor(() => expect(callsOf(bridge, 'eventsLinearList').length).toBeGreaterThan(0), FIND);
      await waitFor(() =>
        expect(within(group).queryAllByRole('status', { name: 'Loading…' }).length).toBeGreaterThan(0),
      );
      // The connections answered, with none: still it says nothing of having none, as the profile may suggest one.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(noneRows()).toEqual([]);
      release();
      expect(await rowOf('suggested-example-suggested')).toBeTruthy();
      expect(noneRows()).toEqual([]);
    });

    it('the Linear page says it is loading, not Not connected, until they answer', SLOW, async () => {
      // The page on its own, as Linear asked for in All opens it, with its own read of the suggestions held.
      const { bridge, release } = heldSuggestions();
      localStorage.setItem(TENANT_VIEW_KEY, 'acme');
      render(
        <BridgeProvider bridge={bridge}>
          <AppDataProvider>
            <TenantProvider>
              <LinearPage />
            </TenantProvider>
          </AppDataProvider>
        </BridgeProvider>,
      );
      await screen.findByRole('heading', { level: 1, name: LINEAR_COPY.title }, FIND);
      const group = await screen.findByRole('region', { name: LINEAR_COPY.inWorkspace('Acme') }, FIND);
      await waitFor(() =>
        expect(within(group).queryAllByRole('status', { name: 'Loading…' }).length).toBeGreaterThan(0),
      );
      expect(noneRows()).toEqual([]);
      release();
      expect(await rowOf('suggested-example-suggested')).toBeTruthy();
      expect(noneRows()).toEqual([]);
    });
  });

  it('a suggestion already connected draws no row of its own', SLOW, async () => {
    const bridge = bridgeWith([{ ...ACME_NORTH, organizationUrlKey: 'example-suggested' }]);
    await openPage('acme', bridge);
    await rowOf(ACME_NORTH.id);
    expect(document.querySelector('[data-tenant-row="suggested-example-suggested"]')).toBeNull();
  });

  it('removing a team or disconnecting lists what stops, then applies at once', SLOW, async () => {
    const bridge = bridgeWith([ACME_NORTH], {
      eventsLinearUses: { id: ACME_NORTH.id, workflows: [{ ruleId: 'client-asks' }] },
    });
    await openPage('acme', bridge);
    const row = await rowOf(ACME_NORTH.id);
    await waitFor(() => expect(row.textContent).toContain(LINEAR_COPY.usedBy(1)));
    // A team taken out: what uses that team, first.
    fireEvent.click(within(row).getByRole('button', { name: LINEAR_COPY.changeTeams }));
    const teams = await screen.findByRole('dialog', { name: LINEAR_COPY.teamsDialog(ACME_NORTH.name) }, FIND);
    expect(callsOf(bridge, 'integrationShow')).toContainEqual({
      kind: 'integrationShow',
      integration: 'linear',
      connection: ACME_NORTH.id,
    });
    fireEvent.click(await within(teams).findByRole('checkbox', { name: 'Field' }, FIND));
    fireEvent.click(within(teams).getByRole('button', { name: LINEAR_COPY.saveTeams }));
    const sheet = await screen.findByRole('dialog', { name: LINEAR_COPY.takeTeamsTitle(ACME_NORTH.name) }, FIND);
    expect(callsOf(bridge, 'eventsLinearUses')).toContainEqual({
      kind: 'eventsLinearUses',
      connection: ACME_NORTH.id,
      teamIds: [FIELD.id],
    });
    expect(callsOf(bridge, 'eventsLinearTeams')).toEqual([]);
    expect(sheet.querySelector('[data-stopping="client-asks"]')).not.toBeNull();
    fireEvent.click(within(sheet).getByRole('button', { name: LINEAR_COPY.takeTeamsButton(1) }));
    await waitFor(() =>
      expect(callsOf(bridge, 'eventsLinearTeams')).toEqual([
        { kind: 'eventsLinearTeams', connection: ACME_NORTH.id, teamIds: [] },
      ]),
    );
    // Disconnecting: what uses it, first.
    await pressMenu(await rowOf(ACME_NORTH.id), LINEAR_COPY.more(ACME_NORTH.name), LINEAR_COPY.disconnect);
    const leaving = await screen.findByRole('dialog', { name: LINEAR_COPY.disconnectTitle(ACME_NORTH.name) }, FIND);
    expect(callsOf(bridge, 'eventsLinearRemove')).toEqual([]);
    expect(leaving.querySelector('[data-stopping="client-asks"]')).not.toBeNull();
    fireEvent.click(within(leaving).getByRole('button', { name: LINEAR_COPY.disconnectButton(1) }));
    await waitFor(() =>
      expect(callsOf(bridge, 'eventsLinearRemove')).toEqual([
        { kind: 'eventsLinearRemove', connection: ACME_NORTH.id },
      ]),
    );
    expect(await screen.findByText(LINEAR_COPY.disconnected(ACME_NORTH.name), {}, FIND)).toBeTruthy();
  });

  it('a team added applies at once, with nothing to list', SLOW, async () => {
    const bridge = bridgeWith([ACME_NORTH]);
    await openPage('acme', bridge);
    const row = await rowOf(ACME_NORTH.id);
    fireEvent.click(within(row).getByRole('button', { name: LINEAR_COPY.changeTeams }));
    const teams = await screen.findByRole('dialog', { name: LINEAR_COPY.teamsDialog(ACME_NORTH.name) }, FIND);
    fireEvent.click(await within(teams).findByRole('checkbox', { name: 'Finance' }, FIND));
    fireEvent.click(within(teams).getByRole('button', { name: LINEAR_COPY.saveTeams }));
    await waitFor(() =>
      expect(callsOf(bridge, 'eventsLinearTeams')).toEqual([
        { kind: 'eventsLinearTeams', connection: ACME_NORTH.id, teamIds: [FIELD.id, FINANCE.id] },
      ]),
    );
    expect(callsOf(bridge, 'eventsLinearUses').some((call) => 'teamIds' in call)).toBe(false);
  });

  it('what stops can’t be read: nothing is disconnected, and it says so', SLOW, async () => {
    const answers = bridgeWith([ACME_NORTH]);
    const bridge = createFakeBridge({
      installation: answers.installation,
      cli: async (call: Call): Promise<CliResult> =>
        call.kind === 'eventsLinearUses' ? ok({ nothing: true }) : answers.cli(call),
    });
    await openPage('acme', bridge);
    await pressMenu(await rowOf(ACME_NORTH.id), LINEAR_COPY.more(ACME_NORTH.name), LINEAR_COPY.disconnect);
    await waitFor(
      async () => expect((await rowOf(ACME_NORTH.id)).textContent).toContain(TAKE_OUT_COPY.couldNotList),
      FIND,
    );
    expect(callsOf(answers, 'eventsLinearRemove')).toEqual([]);
  });

  it('Replace its key sends the new one through the key call alone', SLOW, async () => {
    const bridge = bridgeWith([ACME_NORTH]);
    await openPage('acme', bridge);
    await pressMenu(await rowOf(ACME_NORTH.id), LINEAR_COPY.more(ACME_NORTH.name), LINEAR_COPY.replaceKey);
    const dialog = await screen.findByRole('dialog', { name: LINEAR_COPY.keyDialog(ACME_NORTH.name) }, FIND);
    const field = typeKey(dialog);
    fireEvent.click(within(dialog).getByRole('button', { name: LINEAR_COPY.saveKey }));
    await waitFor(() =>
      expect(keyCalls(bridge)).toEqual([[{ kind: 'eventsLinearKey', connection: ACME_NORTH.id }, KEY]]),
    );
    expect(field.value).toBe('');
    expect(JSON.stringify(cliCalls(bridge))).not.toContain(KEY);
  });

  it(
    'on a computer that attests nothing, Check key is the terminal’s, and the app never has the key',
    SLOW,
    async () => {
      platform.mac = false;
      const bridge = bridgeWith([]);
      await openPage('northwind', bridge);
      const dialog = await addDialog();
      expect(within(dialog).queryByLabelText(LINEAR_COPY.keyLabel)).toBeNull();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Do it in Terminal' }));
      await waitFor(() =>
        expect(bridge.calls.filter((call) => call.command === 'openInTerminal').map((call) => call.args)).toEqual([
          { kind: 'atTerminal', call: { kind: 'eventsLinearCheck', tenant: 'northwind' } },
        ]),
      );
      expect(keyCalls(bridge)).toEqual([]);
    },
  );

  it('an event service before connections asks for an update, and reads none', SLOW, async () => {
    const bridge = createFakeBridge({ installation: async () => ({ ...EXAMPLE_INSTALLATION, version: '0.37.0' }) }, {
      version: (call: Call) => (call.kind === 'version' && call.product === 'events-daemon' ? '0.36.0' : '0.37.0'),
      tenantsList: TENANTS,
      accounts: [],
      orgCheck: { organisation: 'acme', state: 'up-to-date', before: [], after: [], drift: [], kept: { sha256: 'a' } },
      orgShow: ORG_VIEW,
    } as Parameters<typeof createFakeBridge>[1]);
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    renderApp(bridge, { screen: 'workspace' });
    await screen.findByRole('heading', { level: 1, name: 'Acme' }, FIND);
    expect(screen.queryByRole('region', { name: LINEAR_COPY.title })).toBeNull();
    expect(callsOf(bridge, 'eventsLinearList')).toEqual([]);
  });
});

/*
 * Connect Linear with the organisation's Linear app (design 2026-11-26-linear-app-connect D8; board
 * `linear-app-connect.html` connect, waiting, approved, name, key, no-app, denied, timeout, other, cancelled). The flows,
 * the client id and every person are made up; nothing talks to Linear.
 */
const CLIENT_ID = '0123456789abcdef0123456789abcdef';
const LINEAR_APP = { clientId: CLIENT_ID, redirectPort: 53794 };
const FLOWS = ['lfl_ABCDEFGHIJKLMNOP', 'lfl_QRSTUVWXYZ234567', 'lfl_AAAABBBBCCCCDDDD'] as const;
const [FLOW, FLOW_2] = FLOWS;
const approveUrl = (flowId: string) =>
  `https://linear.app/oauth/authorize?client_id=${CLIENT_ID}&redirect_uri=http%3A%2F%2Flocalhost%3A53794%2Flinear%2Fcallback&response_type=code&scope=read%2Cwrite&state=${flowId}&code_challenge=x&code_challenge_method=S256&actor=app&prompt=consent`;
const ANA = { id: '0b1c2d3e-0000-4000-8000-00000000a0a1', name: 'Ana', email: 'ana@acme.example' };
const SAM = { id: '0b1c2d3e-0000-4000-8000-00000000a0a2', name: 'Sam', email: 'sam@acme.example' };
/** What `linear connect --wait` prints once the person approved (shared interfaces' `LinearAppCheckV1`). */
const approvedCheck = (flowId: string, organization = ORG_NORTH, connectedIn: string | null = null) => ({
  flowId,
  organization,
  teams: [FIELD, FINANCE],
  connectedIn,
  people: [ANA, SAM],
  suggestedMeId: ANA.id,
});
const APP_VIEW = { ...ORG_VIEW, suggests: [], linearApp: LINEAR_APP };

/**
 * acme's profile names the Linear app; each start gives the next flow. `wait` answers a wait in its place (it is still
 * recorded), and a wait held open ends as cancelled when its flow is cancelled, as the event service's does.
 */
function appBridge(
  options: {
    orgShow?: unknown;
    connections?: readonly unknown[];
    wait?: (flowId: string, count: number) => CliResult | Promise<CliResult>;
    approve?: (call: Call) => CliResult;
  } = {},
): FakeBridge {
  let starts = 0;
  const bridge = bridgeWith(options.connections ?? [], {
    orgShow: options.orgShow ?? APP_VIEW,
    eventsLinearConnectStart: () => {
      const flowId = FLOWS[starts] ?? FLOWS[2];
      starts += 1;
      return { flowId, url: approveUrl(flowId), expiresAt: 1_795_000_000_000 };
    },
    eventsLinearConnectWait: (call: Call) => approvedCheck((call as { flowId: string }).flowId),
    eventsLinearConnectCancel: (call: Call) => ({ flowId: (call as { flowId: string }).flowId, cancelled: true }),
    eventsLinearAddApproved: { id: 'lnc_CCCCCCCCCCCCCCCC', organization: ORG_NORTH },
    eventsLinearApprove: (call: Call) => ({ id: (call as { connection: string }).connection, organization: ORG_NORTH }),
  });
  const { cli } = bridge;
  const held = new Map<string, (result: CliResult) => void>();
  let waits = 0;
  bridge.cli = async (call) => {
    const answer = await cli(call);
    if (call.kind === 'eventsLinearConnectCancel')
      held.get(call.flowId)?.({
        status: 'failed',
        exit: 1,
        code: 'LINEAR_APPROVAL_CANCELLED',
        message: 'the approval was cancelled',
        hint: null,
      });
    if (call.kind === 'eventsLinearConnectWait' && options.wait !== undefined) {
      const given = options.wait(call.flowId, waits);
      waits += 1;
      return given;
    }
    if (call.kind === 'eventsLinearApprove' && options.approve !== undefined) return options.approve(call);
    return answer;
  };
  /** A wait that stays open until its flow is cancelled. */
  (bridge as FakeBridge & { hold: (flowId: string) => Promise<CliResult> }).hold = (flowId) =>
    new Promise<CliResult>((resolve) => held.set(flowId, resolve));
  return bridge;
}
const holdOpen = (bridge: FakeBridge) => (flowId: string) =>
  (bridge as FakeBridge & { hold: (flowId: string) => Promise<CliResult> }).hold(flowId);
const failing = (code: string, message: string): CliResult => ({
  status: 'failed',
  exit: 1,
  code,
  message,
  hint: null,
});

/** The order of the calls that make a flow: its start, its page opened, its wait. */
const flowSteps = (bridge: FakeBridge) =>
  bridge.calls.flatMap((call) => {
    if (call.command === 'openLink') return [`open ${call.args as string}`];
    if (call.command !== 'cli') return [];
    const asked = call.args as Call;
    if (asked.kind === 'eventsLinearConnectStart') return ['start'];
    if (asked.kind === 'eventsLinearConnectWait') return [`wait ${asked.flowId}`];
    if (asked.kind === 'eventsLinearConnectCancel') return [`cancel ${asked.flowId}`];
    return [];
  });

describe('Connect Linear with the organisation’s Linear app', () => {
  it(
    'the sheet reads the profile again when it opens: a page read before the profile named its app still approves',
    SLOW,
    async () => {
      // The owner, 2026-11-26: Settings › Linear stayed open across the profile's update, and offered only a key.
      let profile: unknown = { ...ORG_VIEW, suggests: [] };
      const bridge = appBridge({ orgShow: () => profile });
      await openPage('acme', bridge);
      profile = APP_VIEW;
      const dialog = await addDialog();
      expect(await within(dialog).findByRole('heading', { name: LINEAR_COPY.approveTitle }, FIND)).toBeTruthy();
      expect(within(dialog).queryByRole('button', { name: LINEAR_COPY.check })).toBeNull();
    },
  );

  it(
    'step 1 is Approve in Linear; Continue starts, opens the page once and waits; then teams, You in Linear and a name',
    SLOW,
    async () => {
      const bridge = appBridge();
      await openPage('acme', bridge);
      const dialog = await addDialog();
      expect(await within(dialog).findByRole('heading', { name: LINEAR_COPY.approveTitle }, FIND)).toBeTruthy();
      expect(dialog.querySelector('[data-slot="journey-step"]')?.textContent).toBe('Step 1 of 3');
      expect(dialog.querySelector('[data-slot="linear-app"]')?.textContent).toContain(LINEAR_COPY.appName);
      // No key is asked for: a key stays the other way.
      expect(within(dialog).queryByRole('button', { name: LINEAR_COPY.check })).toBeNull();
      expect(within(dialog).getByRole('button', { name: LINEAR_COPY.keyInstead })).toBeTruthy();
      // What it means is behind its ⓘ, not a line in the sheet.
      expect(within(dialog).getByRole('button', { name: `About ${LINEAR_COPY.approveTitle}` })).toBeTruthy();
      fireEvent.click(within(dialog).getByRole('button', { name: LINEAR_COPY.continueInLinear }));
      await within(dialog).findByText(LINEAR_COPY.teamsTitle, {}, FIND);
      expect(callsOf(bridge, 'eventsLinearConnectStart')).toEqual([
        { kind: 'eventsLinearConnectStart', tenant: 'acme' },
      ]);
      expect(flowSteps(bridge)).toEqual(['start', `open ${approveUrl(FLOW)}`, `wait ${FLOW}`]);
      expect(dialog.querySelector('[data-done="approved"]')?.textContent).toContain(seesWords(ORG_NORTH));
      // You in Linear: the one whose email is the workspace's, chosen already.
      const you = within(dialog).getByRole('combobox', { name: LINEAR_COPY.youInLinear });
      expect(you.textContent).toContain(ANA.email);
      expect(within(dialog).getByRole('button', { name: `About ${LINEAR_COPY.youInLinear}` })).toBeTruthy();
      const next = within(dialog).getByRole('button', { name: LINEAR_COPY.next }) as HTMLButtonElement;
      expect(next.disabled).toBe(true);
      fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Field' }));
      await waitFor(() => expect(next.disabled).toBe(false));
      fireEvent.click(next);
      fireEvent.click(await within(dialog).findByRole('button', { name: LINEAR_COPY.save }, FIND));
      await waitFor(() =>
        expect(callsOf(bridge, 'eventsLinearAddApproved')).toEqual([
          {
            kind: 'eventsLinearAddApproved',
            tenant: 'acme',
            name: `${ORG_NORTH.name} Linear`,
            teamIds: [FIELD.id],
            flowId: FLOW,
            meId: ANA.id,
          },
        ]),
      );
      expect(await screen.findByText(LINEAR_COPY.saved('Acme'), {}, FIND)).toBeTruthy();
      // No key anywhere, and a stored flow is not cancelled as the sheet closes.
      expect(keyCalls(bridge)).toEqual([]);
      expect(callsOf(bridge, 'eventsLinearConnectCancel')).toEqual([]);
    },
  );

  it('You in Linear can be someone else, and Connect waits for one', SLOW, async () => {
    const bridge = appBridge({
      wait: (flowId) => ok({ ...approvedCheck(flowId), suggestedMeId: null }),
    });
    await openPage('acme', bridge);
    const dialog = await addDialog();
    fireEvent.click(await within(dialog).findByRole('button', { name: LINEAR_COPY.continueInLinear }, FIND));
    await within(dialog).findByText(LINEAR_COPY.teamsTitle, {}, FIND);
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Field' }));
    const next = within(dialog).getByRole('button', { name: LINEAR_COPY.next }) as HTMLButtonElement;
    // Nobody matched by email: the person says who they are first.
    expect(next.disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole('combobox', { name: LINEAR_COPY.youInLinear }));
    const sam = await screen.findByRole('option', { name: new RegExp(SAM.email, 'u') }, FIND);
    fireEvent.pointerMove(sam);
    fireEvent.mouseMove(sam);
    fireEvent.click(sam);
    await waitFor(() => expect(next.disabled).toBe(false));
    fireEvent.click(next);
    fireEvent.click(await within(dialog).findByRole('button', { name: LINEAR_COPY.save }, FIND));
    await waitFor(() =>
      expect(callsOf(bridge, 'eventsLinearAddApproved').map((call) => (call as { meId: string }).meId)).toEqual([
        SAM.id,
      ]),
    );
  });

  it('Use a key instead is today’s key step, and back again', SLOW, async () => {
    const bridge = appBridge();
    await openPage('acme', bridge);
    const dialog = await addDialog();
    fireEvent.click(await within(dialog).findByRole('button', { name: LINEAR_COPY.keyInstead }, FIND));
    expect(await within(dialog).findByRole('heading', { name: LINEAR_COPY.pasteKey }, FIND)).toBeTruthy();
    typeKey(dialog);
    await checkAndGoOn(dialog);
    expect(keyCalls(bridge)).toEqual([[{ kind: 'eventsLinearCheck', tenant: 'acme' }, KEY]]);
    expect(callsOf(bridge, 'eventsLinearConnectStart')).toEqual([]);
    // Back to step 1, and the app is offered again from the key's step.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Change Key' }));
    fireEvent.click(await within(dialog).findByRole('button', { name: LINEAR_COPY.appInstead }, FIND));
    expect(await within(dialog).findByRole('heading', { name: LINEAR_COPY.approveTitle }, FIND)).toBeTruthy();
    expect((within(dialog).getByLabelText(LINEAR_COPY.keyLabel) as HTMLInputElement).value).toBe('');
  });

  it('without a Linear app in the profile, or without a profile, the sheet is as it was', SLOW, async () => {
    for (const [word, orgShow] of [
      ['acme', { ...ORG_VIEW, suggests: [] }],
      ['northwind', APP_VIEW],
    ] as const) {
      const bridge = appBridge({ orgShow });
      await openPage(word, bridge);
      const dialog = await addDialog();
      expect(await within(dialog).findByRole('heading', { name: LINEAR_COPY.pasteKey }, FIND)).toBeTruthy();
      expect(within(dialog).getByRole('button', { name: LINEAR_COPY.check })).toBeTruthy();
      expect(within(dialog).queryByRole('heading', { name: LINEAR_COPY.approveTitle })).toBeNull();
      expect(within(dialog).queryByRole('button', { name: LINEAR_COPY.appInstead })).toBeNull();
      cleanup();
    }
  });

  it('closing the sheet while it waits cancels the flow', SLOW, async () => {
    const bridge: FakeBridge = appBridge({ wait: (flowId) => holdOpen(bridge)(flowId) });
    await openPage('acme', bridge);
    const dialog = await addDialog();
    fireEvent.click(await within(dialog).findByRole('button', { name: LINEAR_COPY.continueInLinear }, FIND));
    expect(await within(dialog).findByText(LINEAR_COPY.waiting, {}, FIND)).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: LINEAR_COPY.openAgain })).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: LINEAR_COPY.continueInLinear })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: LINEAR_COPY.cancel }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() =>
      expect(callsOf(bridge, 'eventsLinearConnectCancel')).toEqual([
        { kind: 'eventsLinearConnectCancel', flowId: FLOW },
      ]),
    );
    expect(callsOf(bridge, 'eventsLinearAddApproved')).toEqual([]);
  });

  it('Open again cancels the waiting flow and opens a new one’s page', SLOW, async () => {
    const bridge: FakeBridge = appBridge({
      wait: (flowId, count) => (count === 0 ? holdOpen(bridge)(flowId) : ok(approvedCheck(flowId))),
    });
    await openPage('acme', bridge);
    const dialog = await addDialog();
    fireEvent.click(await within(dialog).findByRole('button', { name: LINEAR_COPY.continueInLinear }, FIND));
    fireEvent.click(await within(dialog).findByRole('button', { name: LINEAR_COPY.openAgain }, FIND));
    await within(dialog).findByText(LINEAR_COPY.teamsTitle, {}, FIND);
    // Each page opens once: Open again is a new flow, its own page.
    expect(flowSteps(bridge)).toEqual([
      'start',
      `open ${approveUrl(FLOW)}`,
      `wait ${FLOW}`,
      `cancel ${FLOW}`,
      'start',
      `open ${approveUrl(FLOW_2)}`,
      `wait ${FLOW_2}`,
    ]);
    expect(dialog.querySelector('[data-done="approved"]')).not.toBeNull();
  });

  it('declined, and no answer, say so as on the board, and Try again starts again', SLOW, async () => {
    for (const [code, title, why] of [
      ['LINEAR_APPROVAL_DECLINED', LINEAR_COPY.declined, LINEAR_COPY.declinedWhy],
      ['LINEAR_APPROVAL_TIMEOUT', LINEAR_COPY.timedOut, LINEAR_COPY.timedOutWhy],
    ] as const) {
      const bridge = appBridge({
        wait: (flowId, count) => (count === 0 ? failing(code, 'no approval') : ok(approvedCheck(flowId))),
      });
      await openPage('acme', bridge);
      const dialog = await addDialog();
      fireEvent.click(await within(dialog).findByRole('button', { name: LINEAR_COPY.continueInLinear }, FIND));
      const said = await waitFor(() => {
        const found = dialog.querySelector<HTMLElement>('[data-slot="linear-app-failed"]');
        if (found === null) throw new Error('not yet');
        return found;
      }, FIND);
      expect(said.textContent).toContain(title);
      expect(said.textContent).toContain(why);
      // A key is still the other way.
      expect(within(dialog).getByRole('button', { name: LINEAR_COPY.keyInstead })).toBeTruthy();
      fireEvent.click(within(dialog).getByRole('button', { name: LINEAR_COPY.tryAgain }));
      await within(dialog).findByText(LINEAR_COPY.teamsTitle, {}, FIND);
      expect(callsOf(bridge, 'eventsLinearConnectStart').length).toBe(2);
      cleanup();
    }
  });

  it('another Linear workspace than the profile names: said once, then Use it or Try again', SLOW, async () => {
    // The profile names example-suggested; the person approved example-north.
    const bridge = appBridge({ orgShow: { ...ORG_VIEW, linearApp: LINEAR_APP } });
    await openPage('acme', bridge);
    const dialog = await addDialog();
    fireEvent.click(await within(dialog).findByRole('button', { name: LINEAR_COPY.continueInLinear }, FIND));
    const said = await waitFor(() => {
      const found = dialog.querySelector<HTMLElement>('[data-slot="linear-app-failed"]');
      if (found === null) throw new Error('not yet');
      return found;
    }, FIND);
    expect(said.textContent).toContain(LINEAR_COPY.otherWorkspace);
    expect(said.textContent).toContain(
      LINEAR_COPY.otherWhy(seesWords(ORG_NORTH), 'Acme', ['example-suggested.linear.app']),
    );
    expect(within(dialog).getByRole('button', { name: LINEAR_COPY.tryAgain })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: LINEAR_COPY.chooseOther(ORG_NORTH.name) }));
    await within(dialog).findByText(LINEAR_COPY.teamsTitle, {}, FIND);
    expect(callsOf(bridge, 'eventsLinearConnectCancel')).toEqual([]);
  });

  it(
    'a Linear workspace connected already elsewhere can’t be connected, and closing cancels its flow',
    SLOW,
    async () => {
      const bridge = appBridge({ wait: (flowId) => ok(approvedCheck(flowId, ORG_NORTH, 'northwind')) });
      await openPage('acme', bridge);
      const dialog = await addDialog();
      fireEvent.click(await within(dialog).findByRole('button', { name: LINEAR_COPY.continueInLinear }, FIND));
      const said = await waitFor(() => {
        const found = dialog.querySelector<HTMLElement>('[data-slot="linear-taken"]');
        if (found === null) throw new Error('not yet');
        return found;
      }, FIND);
      expect(said.textContent).toContain(LINEAR_COPY.appTaken(ORG_NORTH.name, 'northwind'));
      expect(within(dialog).queryByRole('checkbox')).toBeNull();
      fireEvent.keyDown(dialog, { key: 'Escape' });
      await waitFor(() =>
        expect(callsOf(bridge, 'eventsLinearConnectCancel')).toEqual([
          { kind: 'eventsLinearConnectCancel', flowId: FLOW },
        ]),
      );
    },
  );
});

/** acme's Linear, approved with the organisation's Linear app: Ana is who "assign to me" means. */
const ACME_APP = {
  ...ACME_NORTH,
  id: 'lnc_DDDDDDDDDDDDDDDD',
  name: 'Acme Linear',
  auth: 'app',
  authState: 'ready',
  me: { id: ANA.id, name: ANA.name },
};
const ACME_KEY = { ...ACME_LABS, auth: 'key', authState: 'ready' };

describe('Linear’s rows, by how each connects (board settings, settings-menu, needs)', () => {
  const menuItems = async (row: HTMLElement, name: string) => {
    fireEvent.click(within(row).getByRole('button', { name: LINEAR_COPY.more(name) }));
    const menu = await screen.findByRole('menu', {}, FIND);
    const items = within(menu)
      .getAllByRole('menuitem')
      .map((item) => item.textContent ?? '');
    fireEvent.keyDown(menu, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    return items;
  };

  it('one says approved in Linear, the other with a key, and their menus differ', SLOW, async () => {
    const bridge = appBridge({ connections: [ACME_APP, ACME_KEY] });
    await openPage('acme', bridge);
    const app = await rowOf(ACME_APP.id);
    const key = await rowOf(ACME_KEY.id);
    expect(app.textContent).toContain(LINEAR_COPY.approvedInLinear);
    expect(app.textContent).not.toContain(LINEAR_COPY.withKey);
    expect(key.textContent).toContain(LINEAR_COPY.withKey);
    expect(app.textContent).toContain(LINEAR_COPY.connected);
    // The app's: approve again, never a key; the key's: replace it, never approve.
    const appMenu = await menuItems(app, ACME_APP.name);
    expect(appMenu).toContain(LINEAR_COPY.approveAgain);
    expect(appMenu).toContain(LINEAR_COPY.disconnect);
    expect(appMenu).not.toContain(LINEAR_COPY.replaceKey);
    const keyMenu = await menuItems(key, ACME_KEY.name);
    expect(keyMenu).toContain(LINEAR_COPY.replaceKey);
    expect(keyMenu).toContain(LINEAR_COPY.disconnect);
    expect(keyMenu).not.toContain(LINEAR_COPY.approveAgain);
  });

  it('one that needs approving again says so, and Approve in Linear… approves it again in one step', SLOW, async () => {
    const bridge = appBridge({ connections: [{ ...ACME_APP, authState: 'needs-approval' }] });
    await openPage('acme', bridge);
    const row = await rowOf(ACME_APP.id);
    expect(row.textContent).toContain(LINEAR_COPY.needsApproval);
    expect(row.textContent).not.toContain(LINEAR_COPY.connected);
    fireEvent.click(within(row).getByRole('button', { name: LINEAR_COPY.approveInLinear }));
    const dialog = await screen.findByRole('dialog', { name: LINEAR_COPY.againDialog(ACME_APP.name) }, FIND);
    // One step: no bar, no key, nothing to choose.
    expect(dialog.querySelector('[data-slot="journey-step"]')).toBeNull();
    expect(within(dialog).getByRole('heading', { name: LINEAR_COPY.approveAgainTitle })).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: LINEAR_COPY.keyInstead })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: LINEAR_COPY.continueInLinear }));
    expect(await within(dialog).findByText(LINEAR_COPY.worksAgain(ACME_APP.name), {}, FIND)).toBeTruthy();
    expect(callsOf(bridge, 'eventsLinearConnectStart')).toEqual([
      { kind: 'eventsLinearConnectStart', tenant: 'acme', again: ACME_APP.id },
    ]);
    expect(callsOf(bridge, 'eventsLinearApprove')).toEqual([
      { kind: 'eventsLinearApprove', connection: ACME_APP.id, flowId: FLOW },
    ]);
    // Its teams and name are kept: nothing is added, and no team changes.
    expect(callsOf(bridge, 'eventsLinearAddApproved')).toEqual([]);
    expect(callsOf(bridge, 'eventsLinearTeams')).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: LINEAR_COPY.done }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByText(LINEAR_COPY.approvedAgain(ACME_APP.name), {}, FIND)).toBeTruthy();
    expect(callsOf(bridge, 'eventsLinearConnectCancel')).toEqual([]);
  });

  it(
    'Approve again in Linear… from the menu; another Linear workspace is refused, and Try again is the way on',
    SLOW,
    async () => {
      const bridge = appBridge({
        connections: [ACME_APP],
        approve: () => failing('LINEAR_OTHER_WORKSPACE', 'that is another Linear workspace'),
        wait: (flowId) => ok(approvedCheck(flowId, ORG_LABS)),
      });
      await openPage('acme', bridge);
      await pressMenu(await rowOf(ACME_APP.id), LINEAR_COPY.more(ACME_APP.name), LINEAR_COPY.approveAgain);
      const dialog = await screen.findByRole('dialog', { name: LINEAR_COPY.againDialog(ACME_APP.name) }, FIND);
      fireEvent.click(within(dialog).getByRole('button', { name: LINEAR_COPY.continueInLinear }));
      const said = await waitFor(() => {
        const found = dialog.querySelector<HTMLElement>('[data-slot="linear-app-failed"]');
        if (found === null) throw new Error('not yet');
        return found;
      }, FIND);
      expect(said.textContent).toContain(LINEAR_COPY.otherWorkspace);
      expect(said.textContent).toContain(
        LINEAR_COPY.otherAgainWhy(seesWords(ORG_LABS), ACME_APP.name, `${ORG_NORTH.urlKey}.linear.app`),
      );
      // It can't be used for this connection: only Try again.
      expect(within(dialog).queryByRole('button', { name: LINEAR_COPY.chooseOther(ORG_LABS.name) })).toBeNull();
      expect(within(dialog).getByRole('button', { name: LINEAR_COPY.tryAgain })).toBeTruthy();
      // The refused flow is not left behind.
      await waitFor(() =>
        expect(callsOf(bridge, 'eventsLinearConnectCancel')).toEqual([
          { kind: 'eventsLinearConnectCancel', flowId: FLOW },
        ]),
      );
    },
  );
});

describe('Workspace', () => {
  it('a connection is its workspace’s Linear part’s alone: its Accounts lists none (N14)', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    const bridge = bridgeWith([ACME_NORTH]);
    const first = renderApp(bridge, { screen: 'workspace' });
    const rail = await screen.findByRole('navigation', { name: /^(Parts of |Workspace settings)/ }, FIND);
    fireEvent.click(await within(rail).findByRole('button', { name: /^Linear/ }, FIND));
    const row = await rowOf(ACME_NORTH.id);
    expect(row.textContent).toContain(LINEAR_COPY.subOf(ORG_NORTH.name));
    expect(within(row).getByRole('button', { name: LINEAR_COPY.changeTeams })).toBeTruthy();
    first.unmount();
    // Nor is it an account of the workspace: its Accounts lists none.
    renderApp(bridge, { screen: 'workspace' });
    const again = await screen.findByRole('navigation', { name: /^(Parts of |Workspace settings)/ }, FIND);
    fireEvent.click(within(again).getByRole('button', { name: /^Accounts/ }));
    await waitFor(() => {
      expect(document.querySelector('[data-part-shown="accounts"]')).not.toBeNull();
      expect(document.querySelector('[data-part-shown="linear"]')).toBeNull();
    }, FIND);
    // Linear's part stays drawn, hidden, beside the one shown: nothing of it shows among the accounts.
    const hidden = document.querySelector(`[data-tenant-row="${ACME_NORTH.id}"]`);
    expect(hidden === null || hidden.closest('[hidden]') !== null).toBe(true);
  });

  it('Add an account offers Linear, which goes to the workspace’s Linear and connects nothing', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'northwind');
    const bridge = bridgeWith([]);
    renderApp(bridge, { screen: 'workspace' });
    // The page opens on Set up once it knows something is left; Add is at the top of Accounts' list.
    await waitFor(() => expect(document.querySelector('[data-part-shown="setup"]')).not.toBeNull(), FIND);
    const rail = await screen.findByRole('navigation', { name: WORKSPACE_COPY.rail }, FIND);
    fireEvent.click(within(rail).getByRole('button', { name: /^Accounts/ }));
    // Its list is empty here: the one empty state's Add an account….
    fireEvent.click(await screen.findByRole('button', { name: ACCOUNTS_COPY.add }, FIND));
    const dialog = await screen.findByRole('dialog', {}, FIND);
    fireEvent.click(dialog.querySelector('[data-choice="linear"]') as HTMLElement);
    fireEvent.click(await within(dialog).findByRole('button', { name: ADD_ACCOUNT_COPY.next }, FIND));
    // With a workspace chosen, Linear is its part on the Workspace page, and its own dialog opens there, in it.
    expect(await screen.findByRole('dialog', { name: LINEAR_COPY.connectIn('northwind') }, FIND)).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'northwind', hidden: true })).toBeTruthy();
    expect(keyCalls(bridge)).toEqual([]);
    expect(bridge.calls.some((call) => call.command === 'openInTerminal')).toBe(false);
  });
});

describe('Settings', () => {
  it('Settings no longer shows Linear', SLOW, async () => {
    renderSettingsAt(bridgeWith([]), 'integrations');
    const integrations = await screen.findByRole('region', { name: 'Integrations' }, FIND);
    await within(integrations).findByRole('region', { name: 'Agent sessions' }, FIND);
    expect(within(integrations).queryByRole('region', { name: 'Linear' })).toBeNull();
  });
});

/** A workflow in acme that adds an issue, on a step of its own, with the team as `team` says. */
const ISSUE_TARGET = (team: { id: string; key: string }): JsonObject => ({
  targetId: 'issue-target',
  version: 1,
  kind: 'linear',
  team,
  title: { text: '{{subject}}' },
  description: { text: '' },
  labels: [],
  assignee: 'me',
});

const ISSUE_RULE = (target: Record<string, unknown>) => ({
  ruleId: 'client-issues',
  version: 1,
  source: {
    channel: 'slack',
    accountIds: ['acme/slack'],
    options: { channel: 'slack', conversations: ['C0123'] },
  },
  event: { type: 'slack.message.posted', version: 1 },
  condition: { path: '/text', op: 'exists' },
  mapping: { subject: { $path: '/text' } },
  targets: [target],
  subscribers: [],
  judges: [],
  deliveryRateCap: 60,
  retention: { eventsMs: 86_400_000, decisionsMs: 86_400_000, deliveriesMs: 86_400_000 },
  flow: {
    flowVersion: 1,
    start: 'issue',
    steps: { issue: { kind: 'deliver', target: { targetId: 'issue-target', version: 1 }, next: {} } },
    limits: {
      maxSteps: 10,
      maxRunMs: 3_600_000,
      maxSessionsPerHour: 2,
      maxLinearWritesPerHour: 30,
      maxEventsPerHour: 120,
    },
  },
});

function designerWith(connections: readonly unknown[], target: Record<string, unknown>) {
  const rule = ISSUE_RULE(target);
  const fake = workflowService([rule], {
    tenantsList: TENANTS,
    eventsAiList: { accounts: [] },
    tenantAdopt: { dryRun: true, records: [], stamps: [], disagreements: [], next: null },
    eventsTenantAdopt: { dryRun: true, aiAccounts: [], offers: [], jobs: [], linear: null },
    orgShow: { ...ORG_VIEW, suggests: [] },
    eventsLinearList: { connections },
    eventsLinearCheck: { organization: ORG_NORTH, teams: [FIELD], connectedIn: null },
    eventsLinearAdd: { id: ACME_NORTH.id, organization: ORG_NORTH },
    integrationShow: { integration: 'linear', connected: true, workspace: 'x', teams: [FIELD, FINANCE], labels: [] },
  });
  fake.bridge.installation = async () => ({ ...EXAMPLE_INSTALLATION, version: '0.37.0' });
  return fake;
}

async function issueStep(): Promise<HTMLElement> {
  const card = await waitFor(() => {
    const found = document.querySelector<HTMLElement>('[data-rule="client-issues"]');
    if (found === null) throw new Error('no card');
    return found;
  }, DESIGNER_FIND);
  fireEvent.click(card);
  const page = await screen.findByRole('region', { name: 'Workflow client-issues' }, DESIGNER_FIND);
  fireEvent.click(await within(page).findByRole('button', { name: 'Edit…' }, DESIGNER_FIND));
  const editor = await screen.findByRole('region', { name: 'Edit client-issues' }, DESIGNER_FIND);
  return select(editor, 'issue');
}

describe('a workflow’s Add an issue step', () => {
  it('None: the step offers Connect one here', DESIGNER_SLOW, async () => {
    const fake = designerWith([], ISSUE_TARGET({ id: '', key: '' }));
    renderApp(fake.bridge, { screen: 'workflows' });
    const step = await issueStep();
    const none = await waitFor(() => {
      const found = step.querySelector<HTMLElement>('[data-slot="linear-none"]');
      if (found === null) throw new Error('not yet');
      return found;
    }, DESIGNER_FIND);
    expect(none.textContent).toContain(LINEAR_STEP_COPY.none('Acme'));
    // Connecting stays in the workflow: no link out to the workspace's settings while there is none (2026-11-26).
    expect(within(step).queryByRole('link', { name: LINEAR_STEP_COPY.manage('Acme') })).toBeNull();
    fireEvent.click(within(none).getByRole('button', { name: LINEAR_STEP_COPY.connectHere }));
    // It connects in this workspace, with nothing to choose.
    const dialog = await screen.findByRole('dialog', { name: LINEAR_COPY.connectIn('Acme') }, DESIGNER_FIND);
    expect(within(dialog).queryByText(LINEAR_COPY.whichWorkspace)).toBeNull();
    // The rest of the step waits for a connection.
    expect(step.textContent).not.toContain('Title');
  });

  it('One: chosen, because it is the only one in acme', DESIGNER_SLOW, async () => {
    const fake = designerWith([ACME_NORTH], ISSUE_TARGET({ id: '', key: '' }));
    renderApp(fake.bridge, { screen: 'workflows' });
    const step = await issueStep();
    const only = await waitFor(() => {
      const found = step.querySelector<HTMLElement>('[data-slot="linear-only"]');
      if (found === null) throw new Error('not yet');
      return found;
    }, DESIGNER_FIND);
    // Why it was chosen is no line of its own (W2): the one connection is simply named.
    expect(only.textContent).not.toContain(LINEAR_STEP_COPY.only('Acme'));
    expect(only.textContent).toContain(ACME_NORTH.name);
    expect(step.querySelector('[data-slot="linear-choice"]')).toBeNull();
    // Teams are the connection's.
    expect(await within(step).findByRole('combobox', { name: 'Team' }, DESIGNER_FIND)).toBeTruthy();
  });

  it('Manage its connections opens the workflow’s own workspace, not the one last shown', DESIGNER_SLOW, async () => {
    // All workspaces are shown, so the workflow is listed; the link has to choose Acme itself.
    const fake = designerWith([ACME_NORTH], ISSUE_TARGET({ id: '', key: '' }));
    renderApp(fake.bridge, { screen: 'workflows' });
    const step = await issueStep();
    fireEvent.click(await within(step).findByRole('link', { name: LINEAR_STEP_COPY.manage('Acme') }, DESIGNER_FIND));
    expect(await screen.findByRole('heading', { level: 1, name: 'Acme', hidden: true }, DESIGNER_FIND)).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 1, name: 'northwind', hidden: true })).toBeNull();
  });

  it('Two: the person chooses', DESIGNER_SLOW, async () => {
    const fake = designerWith([ACME_NORTH, ACME_LABS], ISSUE_TARGET({ id: FIELD.id, key: FIELD.key }));
    renderApp(fake.bridge, { screen: 'workflows' });
    const step = await issueStep();
    const choice = await waitFor(() => {
      const found = step.querySelector<HTMLElement>('[data-slot="linear-choice"]');
      if (found === null) throw new Error('not yet');
      return found;
    }, DESIGNER_FIND);
    expect(choice.textContent).toContain(LINEAR_STEP_COPY.choose(2, 'Acme'));
    expect(within(choice).getByRole('radio', { name: new RegExp(ACME_LABS.name, 'u') })).toBeTruthy();
    expect(within(choice).getByRole('radio', { name: new RegExp(ACME_NORTH.name, 'u') })).toBeTruthy();
  });
});

describe('what the step writes to its target', () => {
  /** The step alone, on `target`, with what each change gives kept. */
  async function step(connections: readonly unknown[], target: JsonObject) {
    const changes: Record<string, unknown>[] = [];
    const bridge = bridgeWith(connections);
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    render(
      <BridgeProvider bridge={bridge}>
        <AppDataProvider>
          <TenantProvider>
            <LinearStep
              document={{}}
              target={target}
              tenant="acme"
              linear={null}
              onTarget={(next) => changes.push(next)}
              onEditAsText={() => undefined}
            />
          </TenantProvider>
        </AppDataProvider>
      </BridgeProvider>,
    );
    return { changes, bridge };
  }
  const slot = (name: string) =>
    waitFor(() => {
      const found = document.querySelector<HTMLElement>(`[data-slot="${name}"]`);
      if (found === null) throw new Error(`no ${name}`);
      return found;
    }, FIND);

  it('One: a new step gets it written in, as `target add` does', SLOW, async () => {
    const { changes } = await step([ACME_NORTH], ISSUE_TARGET({ id: '', key: '' }));
    await slot('linear-only');
    await waitFor(() => expect(changes.at(-1)?.connection).toEqual({ id: ACME_NORTH.id, organization: ORG_NORTH.id }));
  });

  it('a stored target naming none is left as it is, until the person changes it', SLOW, async () => {
    const { changes } = await step([ACME_NORTH], ISSUE_TARGET({ id: FIELD.id, key: FIELD.key }));
    await slot('linear-only');
    // Opening a step changes nothing: no approved version needs renewing because this shipped.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(changes).toEqual([]);
    // Its own edit names what it goes through: its assignee, now a choice of the team's people (design 2026-11-22 §8.1).
    fireEvent.click(await screen.findByRole('combobox', { name: SETTINGS_COPY.linear.assignee }, FIND));
    const nobody = await screen.findByRole('option', { name: SETTINGS_COPY.linear.nobody }, FIND);
    fireEvent.pointerMove(nobody);
    fireEvent.mouseMove(nobody);
    fireEvent.click(nobody);
    await waitFor(() => expect(changes.at(-1)?.connection).toEqual({ id: ACME_NORTH.id, organization: ORG_NORTH.id }));
  });

  it('Two: the choice is written to the target’s connection, and a team it can’t use comes off', SLOW, async () => {
    const { changes } = await step([ACME_NORTH, ACME_LABS], ISSUE_TARGET({ id: FIELD.id, key: FIELD.key }));
    const choice = await slot('linear-choice');
    expect(changes).toEqual([]);
    fireEvent.click(within(choice).getByRole('radio', { name: new RegExp(ACME_LABS.name, 'u') }));
    await waitFor(() =>
      expect(changes.at(-1)).toMatchObject({
        connection: { id: ACME_LABS.id, organization: ORG_LABS.id },
        team: { id: '', key: '' },
        labels: [],
      }),
    );
  });

  it(
    'a connection that needs approving again says so, and Approve in Linear… approves it again in place',
    SLOW,
    async () => {
      // Board `step-needs`: the step's own connection, its renewal refused by Linear.
      const bridge = appBridge({ connections: [{ ...ACME_APP, authState: 'needs-approval' }] });
      localStorage.setItem(TENANT_VIEW_KEY, 'acme');
      render(
        <BridgeProvider bridge={bridge}>
          <AppDataProvider>
            <TenantProvider>
              <LinearStep
                document={{}}
                target={ISSUE_TARGET({ id: FIELD.id, key: FIELD.key })}
                tenant="acme"
                linear={null}
                onTarget={() => undefined}
                onEditAsText={() => undefined}
              />
            </TenantProvider>
          </AppDataProvider>
        </BridgeProvider>,
      );
      const needs = await slot('linear-needs-approval');
      expect(needs.textContent).toContain(LINEAR_COPY.needsApproval);
      expect(needs.textContent).toContain(ACME_APP.name);
      fireEvent.click(within(needs).getByRole('button', { name: LINEAR_COPY.approveInLinear }));
      const dialog = await screen.findByRole('dialog', { name: LINEAR_COPY.againDialog(ACME_APP.name) }, FIND);
      fireEvent.click(within(dialog).getByRole('button', { name: LINEAR_COPY.continueInLinear }));
      expect(await within(dialog).findByText(LINEAR_COPY.worksAgain(ACME_APP.name), {}, FIND)).toBeTruthy();
      expect(callsOf(bridge, 'eventsLinearApprove')).toEqual([
        { kind: 'eventsLinearApprove', connection: ACME_APP.id, flowId: FLOW },
      ]);
      // A ready one says nothing of it.
      cleanup();
      const ready = appBridge({ connections: [ACME_APP] });
      render(
        <BridgeProvider bridge={ready}>
          <AppDataProvider>
            <TenantProvider>
              <LinearStep
                document={{}}
                target={ISSUE_TARGET({ id: FIELD.id, key: FIELD.key })}
                tenant="acme"
                linear={null}
                onTarget={() => undefined}
                onEditAsText={() => undefined}
              />
            </TenantProvider>
          </AppDataProvider>
        </BridgeProvider>,
      );
      await slot('linear-only');
      expect(document.querySelector('[data-slot="linear-needs-approval"]')).toBeNull();
    },
  );

  it('None: nothing to write, and what it offers is to connect one', SLOW, async () => {
    const { changes } = await step([], ISSUE_TARGET({ id: '', key: '' }));
    await slot('linear-none');
    expect(changes).toEqual([]);
  });

  it('an event service before connections: the step is as it was', SLOW, async () => {
    const bridge = createFakeBridge({ installation: async () => ({ ...EXAMPLE_INSTALLATION, version: '0.36.0' }) }, {
      version: '0.36.0',
      accounts: [],
    } as Parameters<typeof createFakeBridge>[1]);
    render(
      <BridgeProvider bridge={bridge}>
        <AppDataProvider>
          <TenantProvider>
            <LinearStep
              document={{}}
              target={ISSUE_TARGET({ id: FIELD.id, key: FIELD.key })}
              tenant="acme"
              linear={{ connected: true, workspace: 'x', teams: [FIELD], usedBy: null }}
              onTarget={() => undefined}
              onEditAsText={() => undefined}
            />
          </TenantProvider>
        </AppDataProvider>
      </BridgeProvider>,
    );
    expect(await screen.findByRole('combobox', { name: 'Team' }, FIND)).toBeTruthy();
    expect(callsOf(bridge, 'eventsLinearList')).toEqual([]);
  });
});
