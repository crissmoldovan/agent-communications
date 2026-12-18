import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { BridgeProvider } from '../bridge-context.tsx';
import { AppDataProvider } from '../data.tsx';
import { supports } from '../gates.ts';
import { isTenantWord } from '../grammar.ts';
import { Switcher, wordNeeded } from '../screens/tenant/Switcher.tsx';
import { TenantProvider, type TenantViewValue, useTenantView } from '../screens/tenant/TenantProvider.tsx';
import { readTenants, TENANT_VIEW_KEY } from '../tenants.ts';
import { cliKinds, createFakeBridge, EXAMPLE_INSTALLATION, type FakeBridge, failed } from './fake-bridge.ts';
import { renderApp } from './render.tsx';

/*
 * One filter (design 2026-11-06-workspaces §12): the shell holds the current workspace or All, and a row that names no
 * account shows only in All. It only looks.
 */

const ACME = 'ibx_ACME';
const NORTHWIND = 'ibx_NORTHWIND';

const TENANTS = [
  {
    word: 'acme',
    label: 'Acme',
    implied: false,
    hasProfile: true,
    accounts: [{ name: 'acme/gmail', id: ACME, platform: 'gmail' }],
    jobs: {},
  },
  {
    word: 'northwind',
    label: 'northwind',
    implied: true,
    hasProfile: false,
    accounts: [{ name: 'northwind/gmail', id: NORTHWIND, platform: 'gmail' }],
    jobs: {},
  },
  { word: 'personal', label: 'Personal', implied: true, hasProfile: false, accounts: [], jobs: {} },
];

const AT_037 = { ...EXAMPLE_INSTALLATION, version: '0.37.0' };

function bridge037(tenants: unknown = TENANTS): FakeBridge {
  return createFakeBridge({ installation: async () => AT_037 }, { tenantsList: tenants });
}

/**
 * A bridge whose workspace read fails, while `failing`, as an older core answered `workspaces list` (2026-11-17), and
 * otherwise answers `tenants`.
 */
function flakyBridge(): { bridge: FakeBridge; answers: { failing: boolean; tenants: unknown } } {
  const answers: { failing: boolean; tenants: unknown } = { failing: false, tenants: TENANTS };
  const inner = createFakeBridge({ installation: async () => AT_037 }, { tenantsList: () => answers.tenants });
  const bridge = createFakeBridge({
    installation: async () => AT_037,
    cli: async (call) =>
      call.kind === 'tenantsList' && answers.failing ? failed('USAGE', 'unknown command: workspaces') : inner.cli(call),
  });
  return { bridge, answers };
}

const tenantReads = (bridge: FakeBridge): number => cliKinds(bridge).filter((kind) => kind === 'tenantsList').length;

let seen: TenantViewValue | null = null;
function Probe() {
  seen = useTenantView();
  return null;
}

function renderProvider(bridge: FakeBridge) {
  return render(
    <BridgeProvider bridge={bridge}>
      <AppDataProvider>
        <TenantProvider>
          <Probe />
          <Switcher />
        </TenantProvider>
      </AppDataProvider>
    </BridgeProvider>,
  );
}

const latest = (): TenantViewValue | null => seen;

async function ready(): Promise<TenantViewValue> {
  await waitFor(() => expect(seen?.tenants.length ?? 0).toBeGreaterThan(0));
  return seen as TenantViewValue;
}

describe('a choice of workspace shows the word beside a label that differs from it', () => {
  const LOOKALIKES = [
    { word: 'rgc', label: 'RGC', implied: false, hasProfile: false, accounts: [], jobs: {} },
    { word: 'rgc-pay', label: 'RGC', implied: false, hasProfile: false, accounts: [], jobs: {} },
    { word: 'northwind', label: 'northwind', implied: false, hasProfile: false, accounts: [], jobs: {} },
    { word: 'personal', label: 'Рersonal', implied: true, hasProfile: false, accounts: [], jobs: {} },
  ];

  it('in the switcher’s menu', async () => {
    seen = null;
    localStorage.removeItem(TENANT_VIEW_KEY);
    renderProvider(bridge037(LOOKALIKES));
    await ready();
    fireEvent.click(await screen.findByRole('button', { name: /Change workspace/ }));
    const items = await screen.findAllByRole('menuitemcheckbox');
    const said = items.map((item) => item.textContent);
    expect(said.filter((text) => text?.includes('rgc-pay'))).toHaveLength(1);
    expect(said.some((text) => text?.includes('RGC') && text.endsWith('rgc'))).toBe(true);
    // The Cyrillic label can't pass for the word it copies.
    expect(said.some((text) => text?.includes('Рersonal') && text.endsWith('personal'))).toBe(true);
    // A label that is its word says it once.
    const words = items.flatMap((item) => [...item.querySelectorAll('[data-slot="tenant-word"]')]);
    expect(words.map((word) => word.textContent).sort()).toEqual(['personal', 'rgc', 'rgc-pay']);
  });

  it('on the switcher, for the workspace chosen', async () => {
    seen = null;
    localStorage.setItem(TENANT_VIEW_KEY, 'rgc-pay');
    renderProvider(bridge037(LOOKALIKES));
    await ready();
    const trigger = await screen.findByRole('button', { name: /Change workspace/ });
    expect(trigger.querySelector('[data-slot="tenant-word"]')?.textContent).toBe('rgc-pay');
  });

  it('on the switcher, only when the name clashes or could pass for another (S3)', async () => {
    seen = null;
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    renderProvider(
      bridge037([
        { word: 'acme', label: 'Acme Studio', implied: false, hasProfile: false, accounts: [], jobs: {} },
        ...LOOKALIKES,
      ]),
    );
    await ready();
    const trigger = await screen.findByRole('button', { name: /Change workspace/ });
    expect(trigger.querySelector('[data-slot="tenant-word"]')).toBeNull();
    // The menu, where one is chosen, still says each word.
    fireEvent.click(trigger);
    const items = await screen.findAllByRole('menuitemcheckbox');
    expect(items.some((item) => item.textContent?.includes('Acme Studio') && item.textContent.endsWith('acme'))).toBe(
      true,
    );
  });

  it('wordNeeded: clashes, lookalikes and empty labels keep the word', () => {
    const acme = { word: 'acme', label: 'Acme Studio' };
    const rgc = { word: 'rgc', label: 'RGC' };
    const rgcPay = { word: 'rgc-pay', label: 'RGC' };
    expect(wordNeeded(acme, [acme, rgc, rgcPay])).toBe(false);
    expect(wordNeeded(rgcPay, [acme, rgc, rgcPay])).toBe(true);
    // A label that reads as another's word, accents and case aside.
    expect(wordNeeded({ word: 'x', label: 'Ácme' }, [acme, { word: 'x', label: 'Ácme' }])).toBe(true);
    // A Cyrillic letter may pass for a Latin one; an accent on a Latin letter alone does not.
    expect(wordNeeded({ word: 'personal', label: 'Рersonal' }, [])).toBe(true);
    expect(wordNeeded({ word: 'cafe', label: 'Café Ltd' }, [])).toBe(false);
    expect(wordNeeded({ word: 'blank', label: '  ' }, [])).toBe(true);
    // A label that is its word says it once.
    expect(wordNeeded({ word: 'northwind', label: 'northwind' }, [])).toBe(false);
  });

  it('a long name stays on one line, cut, with the whole of it on hover', async () => {
    // Screen audit 2026-11-16: "Northwind Traders and Logistics International" wrapped onto four lines, past the
    // sidebar's top. jsdom draws no layout, so this pins what keeps it to one line; the look harness shows it.
    const long = 'Northwind Traders and Logistics International';
    seen = null;
    localStorage.setItem(TENANT_VIEW_KEY, 'northwind');
    renderProvider(
      bridge037([{ word: 'northwind', label: long, implied: false, hasProfile: false, accounts: [], jobs: {} }]),
    );
    await ready();
    const trigger = await screen.findByRole('button', { name: /Change workspace/ });
    expect(trigger.getAttribute('title')).toBe(long);
    const label = trigger.querySelector('[data-slot="tenant-label"]') as HTMLElement;
    expect(label.textContent).toBe(long);
    // The text keeps its line breaks wherever it is drawn (`whitespace-pre-wrap`); here every part of it is held to
    // one line, and cut at the end.
    expect(label.className).toContain('truncate');
    expect(label.className).toContain('[&_*]:whitespace-nowrap');
  });
});

describe('the workspace view', () => {
  beforeEach(() => {
    seen = null;
    localStorage.removeItem(TENANT_VIEW_KEY);
  });

  it('a row of this workspace shows, and a row of another does not', async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    renderProvider(bridge037());
    const { showsAccount, showsAccountName, view } = await ready();
    expect(view).toEqual({ kind: 'one', word: 'acme' });
    expect(showsAccount(ACME)).toBe(true);
    expect(showsAccount(NORTHWIND)).toBe(false);
    expect(showsAccountName('acme/gmail')).toBe(true);
    expect(showsAccountName('northwind/gmail')).toBe(false);
  });

  it('a row naming no account shows only in All', async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    renderProvider(bridge037());
    const { showsAccount, showsAccountName, choose } = await ready();
    expect(showsAccount(null)).toBe(false);
    expect(showsAccountName(null)).toBe(false);
    act(() => choose({ kind: 'all' }));
    expect(seen?.view).toEqual({ kind: 'all' });
    expect(seen?.showsAccount(null)).toBe(true);
    expect(seen?.showsAccount(NORTHWIND)).toBe(true);
    expect(seen?.showsAccountName(null)).toBe(true);
    expect(seen?.accountsInView).toBeNull();
  });

  it('an account of no workspace shows only in All, as nothing can say it is in this one', async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    renderProvider(bridge037());
    const { showsAccount } = await ready();
    expect(showsAccount('ibx_UNKNOWN')).toBe(false);
  });

  it('a chosen workspace that has gone falls back to All, and is not kept', async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'gone');
    renderProvider(bridge037());
    await ready();
    await waitFor(() => expect(seen?.view).toEqual({ kind: 'all' }));
    expect(seen?.showsAccount(NORTHWIND)).toBe(true);
    await waitFor(() => expect(localStorage.getItem(TENANT_VIEW_KEY)).toBeNull());
  });

  it('a kept word that is no word reads as All', async () => {
    localStorage.setItem(TENANT_VIEW_KEY, '../not a word');
    renderProvider(bridge037());
    await ready();
    expect(seen?.view).toEqual({ kind: 'all' });
  });

  it('the choice is kept, and read back next time', async () => {
    const { unmount } = renderProvider(bridge037());
    const first = await ready();
    expect(first.view).toEqual({ kind: 'all' });
    act(() => first.choose({ kind: 'one', word: 'northwind' }));
    expect(localStorage.getItem(TENANT_VIEW_KEY)).toBe('northwind');
    unmount();
    seen = null;
    renderProvider(bridge037());
    await ready();
    expect(latest()?.view).toEqual({ kind: 'one', word: 'northwind' });
    act(() => latest()?.choose({ kind: 'all' }));
    expect(localStorage.getItem(TENANT_VIEW_KEY)).toBeNull();
  });

  it('while the installation is still being read, it is loading and keeps the chosen workspace', async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    let release: () => void = () => undefined;
    const pending = new Promise<typeof AT_037>((resolve) => {
      release = () => resolve(AT_037);
    });
    renderProvider(createFakeBridge({ installation: () => pending }, { tenantsList: TENANTS }));
    await waitFor(() => expect(seen).not.toBeNull());
    expect(seen?.status).toBe('loading');
    expect(seen?.view).toEqual({ kind: 'one', word: 'acme' });
    act(() => release());
    await ready();
    expect(seen?.status).toBe('ready');
    expect(seen?.view).toEqual({ kind: 'one', word: 'acme' });
  });

  it('a list that cannot be read changes nothing, and forgets nothing', async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    renderProvider(bridge037({ not: 'a list' }));
    await waitFor(() => expect(seen?.status).toBe('unreadable'));
    expect(seen?.view).toEqual({ kind: 'one', word: 'acme' });
    expect(localStorage.getItem(TENANT_VIEW_KEY)).toBe('acme');
  });

  it('a read that fails after one that worked keeps the list, the view and the switcher, for this run', async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    const { bridge, answers } = flakyBridge();
    const { unmount } = renderProvider(bridge);
    await ready();
    answers.failing = true;
    await act(async () => {
      await seen?.reload();
    });
    expect(tenantReads(bridge)).toBeGreaterThan(1);
    expect(seen?.view).toEqual({ kind: 'one', word: 'acme' });
    expect(seen?.status).toBe('ready');
    expect(seen?.tenants.map((tenant) => tenant.word)).toEqual(['acme', 'northwind', 'personal']);
    expect(seen?.showsAccount(ACME)).toBe(true);
    expect(seen?.showsAccount(NORTHWIND)).toBe(false);
    await screen.findByRole('button', { name: 'Workspace: Acme. Change workspace' });
    expect(localStorage.getItem(TENANT_VIEW_KEY)).toBe('acme');
    // Drawn again in the same run, with the read still failing: the list read well is still there.
    unmount();
    seen = null;
    renderProvider(bridge);
    await waitFor(() => expect(tenantReads(bridge)).toBeGreaterThan(2));
    await screen.findByRole('button', { name: 'Workspace: Acme. Change workspace' });
    expect(latest()?.view).toEqual({ kind: 'one', word: 'acme' });
    expect(latest()?.tenants).toHaveLength(3);
  });

  it('a read that fails before any worked still draws the switcher, on the choice kept, with Try again', async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    const { bridge, answers } = flakyBridge();
    answers.failing = true;
    renderProvider(bridge);
    await waitFor(() => expect(seen?.status).toBe('unreadable'));
    expect(seen?.view).toEqual({ kind: 'one', word: 'acme' });
    fireEvent.click(await screen.findByRole('button', { name: 'Workspace: acme. Change workspace' }));
    const reads = tenantReads(bridge);
    answers.failing = false;
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Try again' }));
    await waitFor(() => expect(seen?.status).toBe('ready'));
    expect(tenantReads(bridge)).toBe(reads + 1);
    expect(seen?.view).toEqual({ kind: 'one', word: 'acme' });
    await screen.findByRole('button', { name: 'Workspace: Acme. Change workspace' });
    fireEvent.click(screen.getByRole('button', { name: 'Workspace: Acme. Change workspace' }));
    await screen.findByRole('menuitemcheckbox', { name: /Personal/ });
    expect(screen.queryByRole('menuitem', { name: 'Try again' })).toBeNull();
  });

  it('a read that fails with nothing chosen draws All', async () => {
    const { bridge, answers } = flakyBridge();
    answers.failing = true;
    renderProvider(bridge);
    await waitFor(() => expect(seen?.status).toBe('unreadable'));
    await screen.findByRole('button', { name: 'Workspace: All workspaces. Change workspace' });
  });

  it('after a failed read, one that works and lacks the chosen workspace turns the view to All', async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    const { bridge, answers } = flakyBridge();
    renderProvider(bridge);
    await ready();
    answers.failing = true;
    await act(async () => {
      await seen?.reload();
    });
    expect(seen?.view).toEqual({ kind: 'one', word: 'acme' });
    answers.failing = false;
    answers.tenants = TENANTS.filter((tenant) => tenant.word !== 'acme');
    await act(async () => {
      await seen?.reload();
    });
    await waitFor(() => expect(seen?.view).toEqual({ kind: 'all' }));
    expect(seen?.tenants.map((tenant) => tenant.word)).toEqual(['northwind', 'personal']);
    await waitFor(() => expect(localStorage.getItem(TENANT_VIEW_KEY)).toBeNull());
  });

  it('the switcher lists All and each workspace, and choosing one changes only the view', async () => {
    const bridge = bridge037();
    renderProvider(bridge);
    await ready();
    const trigger = await screen.findByRole('button', { name: 'Workspace: All workspaces. Change workspace' });
    fireEvent.click(trigger);
    expect(await screen.findByRole('menuitemcheckbox', { name: /All workspaces/ })).toBeTruthy();
    expect(screen.getByRole('menuitemcheckbox', { name: /Personal/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: /Acme/ }));
    await waitFor(() => expect(seen?.view).toEqual({ kind: 'one', word: 'acme' }));
    await screen.findByRole('button', { name: 'Workspace: Acme. Change workspace' });
    // The menu closes on a choice, and leaves nothing over the page.
    await waitFor(() => expect(screen.queryByRole('menuitemcheckbox', { name: /Personal/ })).toBeNull());
    // It only looks: choosing asks the event service and core nothing, and writes nothing.
    expect(cliKinds(bridge).filter((kind) => kind.startsWith('tenant') && kind !== 'tenantsList')).toEqual([]);
  });

  it('an older CLI shows no switcher, and asks nothing', async () => {
    expect(supports('0.36.9', 'tenants')).toBe(false);
    expect(supports('0.37.0', 'tenants')).toBe(true);
    const bridge = createFakeBridge({}, { tenantsList: TENANTS });
    const { container } = renderProvider(bridge);
    await waitFor(() => expect(seen).not.toBeNull());
    await waitFor(() => expect(bridge.calls.some(({ command }) => command === 'installation')).toBe(true));
    expect(container.querySelector('[data-tenant-switcher]')).toBeNull();
    expect(cliKinds(bridge)).not.toContain('tenantsList');
    expect(seen?.view).toEqual({ kind: 'all' });
    expect(seen?.showsAccount(null)).toBe(true);
  });

  it('the shell puts the switcher first in the sidebar', async () => {
    renderApp(bridge037());
    const navigation = await screen.findByRole('navigation', { name: 'Sections' });
    await waitFor(() => expect(navigation.querySelector('[data-tenant-switcher]')).not.toBeNull());
    // The first section the sidebar draws after its fold button is the switcher, ahead of every group of sections.
    expect(navigation.querySelector('[data-slot="sidebar-section"]:not([data-rail-toggle])')?.textContent).toContain(
      'All workspaces',
    );
  });
});

describe('reading the list', () => {
  it('keeps what it can read of each row, and refuses what is no list', () => {
    expect(readTenants(null)).toBeNull();
    expect(readTenants({})).toBeNull();
    expect(
      readTenants([{ word: 'NOT A WORD' }, { word: 'acme', accounts: [{ id: 'x' }, { name: 'a', id: 'b' }] }]),
    ).toEqual([
      {
        word: 'acme',
        label: 'acme',
        implied: false,
        hasProfile: false,
        accounts: [{ name: 'a', id: 'b', platform: '' }],
        jobs: {},
      },
    ]);
    expect(isTenantWord('con')).toBe(false);
    expect(isTenantWord('acme')).toBe(true);
  });
});
