import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { askFor, type Destination, landing, SUBSCRIBERS_PART } from '../navigation.tsx';
import { DOCTOR_COPY } from '../screens/Doctor.tsx';
import { SETTINGS_COPY } from '../screens/Settings.tsx';
import { AI_PART_COPY } from '../screens/tenant/AiPart.tsx';
import { COG_COPY } from '../screens/tenant/WorkspaceCog.tsx';
import { YOUR_AGENTS_COPY } from '../screens/YourAgents.tsx';
import { TENANT_VIEW_KEY } from '../tenants.ts';
import { createFakeBridge, EXAMPLE_INSTALLATION } from './fake-bridge.ts';
import label from './fixtures/label.populated.json';
import { renderApp } from './render.tsx';

/*
 * The screens that left the sidebar keep their links (screens rework design 2026-11-16, §4): `workspace` is the cog's
 * workspace settings; `accounts` their Accounts; `agent`, `updates` and `doctor` Settings' Your agents, Updates and
 * Health; Deliveries' Who gets events the workspace's Event subscribers; `judges` the workspace's AI part. A part asked
 * for inside a moved screen rides
 * along, and is taken once its new home has opened it. Against the fake bridge, with made-up names only.
 */

const SLOW = { timeout: 30_000 };

/** Settings' rail, and the part it marks shown. */
async function settingsPart(): Promise<string | null> {
  const rail = await screen.findByRole('navigation', { name: SETTINGS_COPY.rail }, SLOW);
  return rail.querySelector('[aria-current="page"]')?.getAttribute('data-part') ?? null;
}

describe('landing: where a link to a moved screen goes', () => {
  it('sends each moved screen to its new home, carrying a part asked inside it', () => {
    const cases: [Destination, Destination][] = [
      [{ screen: 'accounts' }, { screen: 'workspace', part: 'accounts' }],
      [
        { screen: 'accounts', account: 'acme/gmail', part: 'may' },
        { screen: 'workspace', account: 'acme/gmail', accountPart: 'may' },
      ],
      [{ screen: 'agent' }, { screen: 'settings', section: 'agents', inside: undefined }],
      [
        { screen: 'agent', part: 'exceptions' },
        { screen: 'settings', section: 'agents', inside: { screen: 'agent', part: 'exceptions' } },
      ],
      [{ screen: 'updates' }, { screen: 'settings', section: 'updates' }],
      [
        { screen: 'doctor', part: 'slack' },
        { screen: 'settings', section: 'health', inside: { screen: 'doctor', part: 'slack' } },
      ],
      [
        { screen: 'deliveries', tab: 'who' },
        { screen: 'workspace', part: SUBSCRIBERS_PART },
      ],
      // The Queue folded into Active work (screens rework design §4): its link opens Waiting for you.
      [{ screen: 'queue' }, { screen: 'active-work', show: 'waiting' }],
      // Judges is the workspace's AI part, where judging is set up (phase 5).
      [{ screen: 'judges' }, { screen: 'workspace', part: 'ai' }],
    ];
    for (const [asked, lands] of cases) expect(landing(asked)).toEqual(lands);
    // What did not move lands where it asks.
    for (const asked of [
      { screen: 'deliveries', delivery: 'd1' },
      { screen: 'settings', section: 'folders' },
      { screen: 'workspace', part: 'ai' },
      { screen: 'active-work', show: 'progress' },
    ] as const satisfies readonly Destination[]) {
      expect(landing(asked)).toBe(asked);
    }
  });
});

describe('a link that names a moved screen opens it where it went', () => {
  it('agent opens Settings at Your agents', SLOW, async () => {
    renderApp(createFakeBridge({}, { label }), { screen: 'agent' });
    expect(await settingsPart()).toBe('agents');
    expect(await screen.findByRole('heading', { level: 2, name: YOUR_AGENTS_COPY.title }, SLOW)).toBeTruthy();
    expect(
      within(screen.getByRole('navigation', { name: 'Sections' }))
        .getByRole('button', { name: 'Settings' })
        .getAttribute('aria-current'),
    ).toBe('page');
  });

  it('updates opens Settings at Updates', SLOW, async () => {
    renderApp(createFakeBridge(), { screen: 'updates' });
    expect(await settingsPart()).toBe('updates');
    expect(await screen.findByRole('heading', { level: 2, name: 'Updates' }, SLOW)).toBeTruthy();
  });

  it('doctor opens Settings at Health, at the product a link asked for', SLOW, async () => {
    askFor({ screen: 'doctor', part: 'slack' });
    renderApp(createFakeBridge(), { screen: 'doctor' });
    expect(await settingsPart()).toBe('health');
    expect(await screen.findByRole('heading', { level: 2, name: DOCTOR_COPY.title }, SLOW)).toBeTruthy();
    // Health is one page with a row per part (board `settings.html`): the part the link named is open.
    expect(await screen.findByRole('region', { name: 'Slack' }, SLOW)).toBeTruthy();
    expect(
      within(screen.getByRole('region', { name: DOCTOR_COPY.eachPart }))
        .getByRole('button', { name: /^Slack/ })
        .getAttribute('aria-expanded'),
    ).toBe('true');
  });

  it('workspace and accounts open the cog’s workspace settings', SLOW, async () => {
    const first = renderApp(createFakeBridge(), { screen: 'workspace' });
    const cog = () => screen.getByRole('button', { name: COG_COPY.noWorkspaces });
    await waitFor(() => expect(cog().getAttribute('aria-current')).toBe('page'));
    first.unmount();
    renderApp(createFakeBridge(), { screen: 'accounts' });
    await waitFor(() => expect(cog().getAttribute('aria-current')).toBe('page'));
    expect(await screen.findByRole('region', { name: 'Accounts' }, SLOW)).toBeTruthy();
  });

  it('judges opens the workspace’s AI part, and the sidebar has no Judges', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    renderApp(
      createFakeBridge(
        { installation: async () => ({ ...EXAMPLE_INSTALLATION, version: '0.37.0' }) },
        {
          version: '0.37.0',
          tenantsList: [
            { word: 'acme', label: 'Acme Studio', implied: false, hasProfile: false, accounts: [], jobs: {} },
          ],
          tenantAdopt: { dryRun: true, records: [], stamps: [], disagreements: [], next: null },
        },
      ),
      { screen: 'judges' },
    );
    expect(await screen.findByRole('region', { name: AI_PART_COPY.title }, SLOW)).toBeTruthy();
    expect(document.querySelector('[data-part="ai"]')?.getAttribute('aria-current')).toBe('page');
    expect(
      within(screen.getByRole('navigation', { name: 'Sections' })).queryByRole('button', { name: /Judges/ }),
    ).toBeNull();
    localStorage.removeItem(TENANT_VIEW_KEY);
  });

  it('Who gets events opens the event subscribers, in the workspace’s settings', SLOW, async () => {
    askFor({ screen: 'deliveries', tab: 'who' });
    renderApp(createFakeBridge(), { screen: 'workspace' });
    expect(await screen.findByRole('region', { name: 'Event subscribers' }, SLOW)).toBeTruthy();
    expect(document.querySelector(`[data-part="${SUBSCRIBERS_PART}"]`)?.getAttribute('aria-current')).toBe('page');
  });
});

describe('a link asked while Settings is open', () => {
  it('opens the moved screen’s part, then the part inside it', SLOW, async () => {
    const bridge = createFakeBridge(
      { installation: async () => ({ ...EXAMPLE_INSTALLATION, version: '0.34.0' }) },
      { label },
    );
    askFor({ screen: 'settings', section: 'general' });
    renderApp(bridge, { screen: 'settings' });
    await screen.findByRole('region', { name: 'General' }, SLOW);
    act(() => askFor({ screen: 'agent', part: 'sessions' }));
    expect(await settingsPart()).toBe('agents');
    // Your agents' Sessions, its list beside the session (the lanes, out of the Queue).
    expect(await screen.findByRole('group', { name: YOUR_AGENTS_COPY.parts }, SLOW)).toBeTruthy();
    await waitFor(() =>
      expect(
        within(screen.getByRole('group', { name: YOUR_AGENTS_COPY.parts }))
          .getByRole('button', { name: /^Sessions/ })
          .getAttribute('aria-pressed'),
      ).toBe('true'),
    );
    expect(screen.queryByRole('region', { name: YOUR_AGENTS_COPY.default })).toBeNull();
  });

  it('General’s Updates › opens the Updates part beside it', SLOW, async () => {
    askFor({ screen: 'settings', section: 'general' });
    renderApp(createFakeBridge(), { screen: 'settings' });
    const updater = await screen.findByRole('region', { name: 'Updates for this app' }, SLOW);
    fireEvent.click(within(updater).getByRole('button', { name: SETTINGS_COPY.updatesScreen }));
    await waitFor(async () => expect(await settingsPart()).toBe('updates'));
  });
});
