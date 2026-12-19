import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { TAKING_COPY } from '../components/TakingSettings.tsx';
import type { Bridge, EventServiceState } from '../ipc.ts';
import { askFor } from '../navigation.tsx';
import { SETTINGS_COPY } from '../screens/Settings.tsx';
import { cliKinds, createFakeBridge, EVENT_SERVICE, EXAMPLE_INSTALLATION, type FakeBridge } from './fake-bridge.ts';
import { renderApp } from './render.tsx';

/*
 * Settings → Event service (0.37 test round 3, spec §5.2): what Events → Service held — watching on and off, pause and
 * resume, the switch that runs the service, its state, restart, Full Disk Access and the words — is a part of Settings
 * (sub-navigation design), the first under Automations. A link to it opens that part.
 */

const SLOW = { timeout: 30_000 };

/** Settings, opened at its Event service as a link opens it. */
function renderAtService(bridge: Bridge) {
  askFor({ screen: 'settings', section: 'event-service' });
  return renderApp(bridge, { screen: 'settings' });
}

/** The event service at 0.34.0, watching, with the supervisor in `state`. */
function serviceBridge(state: EventServiceState = EVENT_SERVICE.running): FakeBridge {
  return createFakeBridge(
    { eventServiceState: async () => state },
    { version: '0.34.0', eventsRules: [], eventsDeliveries: [] },
  );
}

async function eventService(): Promise<HTMLElement> {
  return screen.findByRole('region', { name: 'Event service' }, { timeout: 10_000 });
}

describe('Settings → Event service', () => {
  it(
    'is the first part under Automations, after General, Appearance, Your agents, Updates and Health',
    SLOW,
    async () => {
      renderApp(serviceBridge(), { screen: 'settings' });
      const rail = await screen.findByRole('navigation', { name: SETTINGS_COPY.rail });
      expect(
        Array.from(rail.querySelectorAll('[data-part]'))
          .slice(0, 7)
          .map((item) => item.getAttribute('data-part')),
      ).toEqual(['general', 'appearance', 'agents', 'updates', 'health', 'event-service', 'search']);
      expect(within(rail).getByText('Automations')).toBeTruthy();
      fireEvent.click(within(rail).getByRole('button', { name: /^Event service/ }));
      expect(await eventService()).toBeTruthy();
    },
  );

  it('holds watching with Pause and Switch off, the switch that runs it, and what the words mean', SLOW, async () => {
    const bridge = serviceBridge();
    renderAtService(bridge);
    const section = await eventService();
    const watching = await within(section).findByRole('region', { name: 'Watching your accounts' });
    expect(await within(watching).findByRole('button', { name: 'Pause' })).toBeTruthy();
    expect(within(watching).getByRole('button', { name: 'Switch off' })).toBeTruthy();
    const running = within(section).getByRole('region', { name: 'Run the event service' });
    const toggle = await within(running).findByRole('switch', { name: 'Run the event service' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(within(running).getByText('Running')).toBeTruthy();
    // What the words mean is behind an info button beside the section's name, not a card of its own (owner feedback
    // 2026-10-30), and the switch and Watching are one card.
    expect(within(section).queryByRole('region', { name: 'What the words here mean' })).toBeNull();
    fireEvent.click(within(section).getByRole('button', { name: 'What the words here mean' }));
    expect(await screen.findByText(/It reads new messages in the accounts your workflows name/)).toBeTruthy();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(running.closest('[data-slot="panel"]') ?? running.parentElement).toBe(
      watching.closest('[data-slot="panel"]') ?? watching.parentElement,
    );
    // Pause applies at once, from Settings as it did from Events.
    fireEvent.click(within(watching).getByRole('button', { name: 'Pause' }));
    await waitFor(() => expect(cliKinds(bridge)).toContain('eventsPause'));
    // The switch is the supervisor's.
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(bridge.calls.filter((call) => call.command === 'setEventService')).toEqual([
        { command: 'setEventService', args: false },
      ]),
    );
  });

  it('Watching follows the switch: while the service starts, it says so and asks it nothing', SLOW, async () => {
    // Owner feedback 2026-10-30: the switch said "Starting…" while Watching showed a status read that ran out of time.
    const bridge = createFakeBridge(
      { eventServiceState: async () => EVENT_SERVICE.starting },
      { version: '0.34.0', eventsRules: [], eventsDeliveries: [] },
    );
    renderAtService(bridge);
    const section = await eventService();
    const watching = await within(section).findByRole('region', { name: 'Watching your accounts' });
    // Not running, in a chip; why, on its hover (screen text design T2).
    await waitFor(() =>
      expect(watching.querySelector('[data-slot="status-say"]')?.textContent).toContain(
        'Watching begins once the event service is running.',
      ),
    );
    expect(watching.querySelector('[data-slot="watch-state"]')?.textContent).toBe('Not running');
    expect(within(watching).queryByRole('alert')).toBeNull();
    expect(within(watching).queryByRole('button', { name: 'Pause' })).toBeNull();
  });

  it('a status read that ran out of time while it runs is slow, not broken, and is asked again', SLOW, async () => {
    let asked = 0;
    const bridge = createFakeBridge(
      { eventServiceState: async () => EVENT_SERVICE.running },
      {
        version: '0.34.0',
        eventsRules: [],
        eventsDeliveries: [],
        // As the app's own refusal comes: thrown, with its code.
        eventsStatus: () => {
          asked += 1;
          throw { code: 'APP_TIMEOUT', message: 'the events-daemon launcher did not answer within 30 seconds' };
        },
      },
    );
    renderAtService(bridge);
    const section = await eventService();
    const watching = await within(section).findByRole('region', { name: 'Watching your accounts' });
    expect(await within(watching).findByText(/slow to answer/)).toBeTruthy();
    expect(within(watching).queryByText(/did not answer within 30 seconds/)).toBeNull();
    const first = asked;
    await waitFor(() => expect(asked).toBeGreaterThan(first), { timeout: 8_000 });
  });

  it('offers Restart to use it for an older one, and Full Disk Access when it is missing', SLOW, async () => {
    const older = renderAtService(serviceBridge(EVENT_SERVICE.olderAdopted));
    const section = await eventService();
    expect(await within(section).findByRole('button', { name: 'Restart to use it' })).toBeTruthy();
    older.unmount();
    renderAtService(serviceBridge(EVENT_SERVICE.fullDiskAccessMissing));
    const missing = await eventService();
    expect(
      await within(missing).findByText('Events from WhatsApp need Full Disk Access for Agent Comms.'),
    ).toBeTruthy();
    expect(within(missing).getByRole('button', { name: 'Open System Settings' })).toBeTruthy();
  });

  it('is not there without the events launcher, and nothing of the event service is asked', SLOW, async () => {
    const bridge = createFakeBridge({
      installation: async () => ({ ...EXAMPLE_INSTALLATION, present: ['core'] }),
    });
    renderAtService(bridge);
    const rail = await screen.findByRole('navigation', { name: SETTINGS_COPY.rail });
    // Asked for, and not here: Settings opens on General, and has no such part.
    expect(await screen.findByRole('region', { name: 'General' })).toBeTruthy();
    expect(within(rail).queryByRole('button', { name: /^Event service/ })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Event service' })).toBeNull();
    expect(bridge.calls.map((call) => call.command)).not.toContain('eventServiceState');
  });

  it('the hint for reminders says to switch it on in Settings → Event service', () => {
    expect(TAKING_COPY.serviceOff).toContain('Switch it on in Settings → Event service.');
  });
});

describe('A link to Settings → Event service', () => {
  it('opens that part when Settings was closed, and when it is open on another', SLOW, async () => {
    const first = renderAtService(serviceBridge());
    expect(await eventService()).toBeTruthy();
    first.unmount();
    localStorage.clear();
    renderApp(serviceBridge(), { screen: 'settings' });
    await screen.findByRole('region', { name: 'General' });
    // A screen's banner asks for it while Settings is open.
    act(() => askFor({ screen: 'settings', section: 'event-service' }));
    expect(await eventService()).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'General' })).toBeNull();
  });
});
