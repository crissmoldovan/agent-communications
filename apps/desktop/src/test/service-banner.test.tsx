import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  BANNER_COPY,
  failedLine,
  type ServiceScreen,
  startingLine,
  stoppedLine,
} from '../components/ServiceBanner.tsx';
import type { Screen } from '../copy.ts';
import { eventServiceWord } from '../hooks/use-event-service.ts';
import type { EventServiceState } from '../ipc.ts';
import { isServiceDown } from '../service-down.ts';
import {
  createFakeBridge,
  EVENT_SERVICE,
  EXAMPLE_INSTALLATION,
  type FakeBridge,
  failed,
  QUEUE_INSTALLATION,
} from './fake-bridge.ts';
import { renderApp } from './render.tsx';

/*
 * One banner when the event service is stopped (0.37 test round 3, spec §5.3): each screen that needs the service says
 * what follows for it, with Start it and Details; a running service shows none; and a list the service couldn't give
 * because it isn't running shows its empty state, never the CLI's words.
 */

const SLOW = { timeout: 60_000 };

const main = (): HTMLElement => screen.getByRole('main');

/** Each screen of §5.3, as the sidebar opens it, with its page title. */
const SCREENS: readonly { screen: Screen & ServiceScreen; title: string }[] = [
  { screen: 'overview', title: 'Overview' },
  { screen: 'active-work', title: 'Active work' },
  { screen: 'messages', title: 'Messages' },
  { screen: 'workflows', title: 'Workflows' },
  { screen: 'deliveries', title: 'Deliveries' },
  { screen: 'projects', title: 'Projects' },
  { screen: 'activity', title: 'Activity' },
];

/** The supervisor in `state`, the other reads quiet. */
function serviceBridge(state: EventServiceState, handlers: Parameters<typeof createFakeBridge>[0] = {}): FakeBridge {
  return createFakeBridge(
    { eventServiceState: async () => state, ...handlers },
    { eventsRules: [], eventsDeliveries: [] },
  );
}

const banner = (): HTMLElement | null => main().querySelector<HTMLElement>('[data-slot="service-banner"]');

async function shownBanner(): Promise<HTMLElement> {
  return waitFor(() => {
    const found = banner();
    if (found === null) throw new Error('no banner yet');
    return found;
  });
}

describe('The service banner', () => {
  it(
    'stopped: every screen that needs the service says what follows for it, with Start it and Details',
    SLOW,
    async () => {
      for (const { screen: name, title } of SCREENS) {
        const bridge = serviceBridge(EVENT_SERVICE.stopped);
        const view = renderApp(bridge, { screen: name });
        await screen.findByRole('heading', { level: 1, name: title }, { timeout: 10_000 });
        const shown = await shownBanner();
        expect(shown.textContent, name).toContain(stoppedLine(BANNER_COPY.consequences[name]));
        expect(within(shown).getByRole('button', { name: 'Details' }), name).toBeTruthy();
        fireEvent.click(within(shown).getByRole('button', { name: 'Start it' }));
        await waitFor(() =>
          expect(
            bridge.calls.filter((call) => call.command === 'setEventService'),
            name,
          ).toEqual([{ command: 'setEventService', args: true }]),
        );
        // Started, the banner goes.
        await waitFor(() => expect(banner(), name).toBeNull());
        view.unmount();
      }
    },
  );

  it('running: no screen shows it', SLOW, async () => {
    for (const { screen: name, title } of SCREENS) {
      const bridge = serviceBridge(EVENT_SERVICE.running);
      const view = renderApp(bridge, { screen: name });
      await screen.findByRole('heading', { level: 1, name: title }, { timeout: 10_000 });
      await waitFor(() => expect(bridge.calls.map((call) => call.command)).toContain('eventServiceState'));
      expect(banner(), name).toBeNull();
      view.unmount();
    }
  });

  it('Details opens Settings → Event service', SLOW, async () => {
    renderApp(serviceBridge(EVENT_SERVICE.stopped), { screen: 'queue' });
    fireEvent.click(within(await shownBanner()).getByRole('button', { name: 'Details' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeTruthy();
    expect(await screen.findByRole('region', { name: 'Event service' })).toBeTruthy();
  });

  it('given up: it says so, and Start it tries again', SLOW, async () => {
    const bridge = serviceBridge(EVENT_SERVICE.gaveUp);
    renderApp(bridge, { screen: 'workflows' });
    const shown = await shownBanner();
    expect(shown.textContent).toContain(failedLine(BANNER_COPY.consequences.workflows));
    fireEvent.click(within(shown).getByRole('button', { name: 'Start it' }));
    await waitFor(() => expect(bridge.calls.map((call) => call.command)).toContain('eventServiceRetry'));
    expect(bridge.calls.map((call) => call.command)).not.toContain('setEventService');
  });

  it('starting: it says so, with no Start it', SLOW, async () => {
    renderApp(serviceBridge(EVENT_SERVICE.starting), { screen: 'deliveries' });
    const shown = await shownBanner();
    expect(shown.textContent).toContain(startingLine(BANNER_COPY.consequences.deliveries));
    expect(within(shown).queryByRole('button', { name: 'Start it' })).toBeNull();
    expect(within(shown).getByRole('button', { name: 'Details' })).toBeTruthy();
  });

  it('a Start it that fails says why, as text', SLOW, async () => {
    renderApp(
      serviceBridge(EVENT_SERVICE.stopped, {
        setEventService: async () => {
          throw { code: 'APP_IO', message: 'the event service could not be started' };
        },
      }),
      { screen: 'workflows' },
    );
    fireEvent.click(within(await shownBanner()).getByRole('button', { name: 'Start it' }));
    expect(await within(await shownBanner()).findByText('the event service could not be started')).toBeTruthy();
  });

  it('without the events launcher, or on Windows, it offers nothing it cannot do', SLOW, async () => {
    const absent = renderApp(
      createFakeBridge({ installation: async () => ({ ...EXAMPLE_INSTALLATION, present: ['core', 'gmail'] }) }),
      { screen: 'overview' },
    );
    await screen.findByRole('heading', { level: 1, name: 'Overview' });
    expect(banner()).toBeNull();
    absent.unmount();
    // On Windows the service doesn't run: the banner says it is stopped, and has no Start it.
    renderApp(serviceBridge(EVENT_SERVICE.windows), { screen: 'overview' });
    const shown = await shownBanner();
    expect(within(shown).queryByRole('button', { name: 'Start it' })).toBeNull();
  });
});

describe('A list the service could not give', () => {
  it(
    'Active work failing because the service is not running shows its empty state under the banner, not the words',
    SLOW,
    async () => {
      const inner = createFakeBridge(
        {},
        {
          version: '0.36.0',
          activityItems: { items: {} },
          takesList: { since: null, takes: [] },
          taking: { accounts: [], problems: [] },
        },
      );
      const bridge = createFakeBridge({
        installation: async () => ({ ...QUEUE_INSTALLATION, version: '0.36.0' }),
        eventServiceState: async () => EVENT_SERVICE.stopped,
        cli: async (call) =>
          call.kind === 'queueList' ||
          call.kind === 'queueCounts' ||
          call.kind === 'eventsMessagesList' ||
          call.kind === 'eventsRunsList'
            ? failed('EVENTS_NOT_RUNNING', 'The event service is not running.')
            : inner.cli(call),
      });
      renderApp(bridge, { screen: 'queue' });
      await shownBanner();
      await waitFor(() => expect(main().querySelector('[data-slot="page-empty"]')).not.toBeNull());
      expect(within(main()).queryByText('The event service is not running.')).toBeNull();
      expect(within(main()).queryByText(/EVENTS_NOT_RUNNING/)).toBeNull();
      expect(within(main()).queryByRole('alert')).toBeNull();
    },
  );

  it("the CLI's own not-running answer reads the same: Workflows shows No workflows yet", SLOW, async () => {
    const inner = createFakeBridge({}, {});
    const bridge = createFakeBridge({
      eventServiceState: async () => EVENT_SERVICE.stopped,
      cli: async (call) =>
        call.kind === 'eventsRules' || call.kind === 'eventsDeliveries'
          ? failed('NOT_FOUND', 'the local event service is not running')
          : inner.cli(call),
    });
    renderApp(bridge, { screen: 'workflows' });
    await shownBanner();
    expect(await within(main()).findByText('No workflows yet')).toBeTruthy();
    expect(within(main()).queryByText('the local event service is not running')).toBeNull();
  });

  it("with the service off, a list read as the runner reports it shows its empty state, not the CLI's words", async () => {
    const inner = createFakeBridge();
    const bridge = createFakeBridge({
      eventServiceState: async () => EVENT_SERVICE.stopped,
      cli: async (call) =>
        call.kind === 'eventsRules' || call.kind === 'eventsDeliveries'
          ? failed(
              'CLI_FAILED',
              'the local event service is not running\nStart the local event service in a terminal before requesting its runtime controls.',
              null,
              66,
            )
          : inner.cli(call),
    });
    renderApp(bridge, { screen: 'workflows' });
    await shownBanner();
    expect(await within(main()).findByText('No workflows yet')).toBeTruthy();
    expect(within(main()).queryByText(/the local event service is not running/)).toBeNull();
  });

  it('only a not-running failure reads as none: any other says what went wrong', () => {
    expect(isServiceDown({ code: 'EVENTS_NOT_RUNNING', message: 'The event service is not running.' })).toBe(true);
    expect(isServiceDown({ code: 'NOT_FOUND', message: 'the local event service is not running' })).toBe(true);
    expect(isServiceDown({ code: 'NOT_FOUND', message: 'no such rule' })).toBe(false);
    // As the app's runner reports it: every events CLI failure is CLI_FAILED, with the CLI's stderr as its message
    // (runner.rs, cli_failed): its sentence, then its hint, on the next line.
    expect(
      isServiceDown({
        code: 'CLI_FAILED',
        message:
          'the local event service is not running\nStart the local event service in a terminal before requesting its runtime controls.',
      }),
    ).toBe(true);
    expect(isServiceDown({ code: 'CLI_FAILED', message: 'the local event service is not running' })).toBe(true);
    // Another failure that only mentions the words still says what went wrong.
    expect(isServiceDown({ code: 'CLI_FAILED', message: 'rule x: the local event service is not running yet' })).toBe(
      false,
    );
    expect(isServiceDown({ code: 'CLI_FAILED', message: 'no such rule' })).toBe(false);
    expect(isServiceDown({ message: 'the local event service is not running' })).toBe(false);
  });
});

describe('useEventService, in a word', () => {
  const status = (owner: string, paused = false) => ({
    state: 'ready' as const,
    value: { owner, enabled: true, paused },
  });
  const ready = (state: EventServiceState) => ({ state: 'ready' as const, value: state });

  it('follows the supervisor first, and the status read beside it', () => {
    expect(eventServiceWord(ready(EVENT_SERVICE.running), status('running'))).toBe('running');
    expect(eventServiceWord(ready(EVENT_SERVICE.running), status('running', true))).toBe('paused');
    expect(eventServiceWord(ready(EVENT_SERVICE.starting), status('not-running'))).toBe('starting');
    expect(eventServiceWord(ready(EVENT_SERVICE.stopped), status('not-running'))).toBe('stopped');
    expect(eventServiceWord(ready(EVENT_SERVICE.stopping), status('running'))).toBe('stopped');
    expect(eventServiceWord(ready(EVENT_SERVICE.gaveUp), status('not-running'))).toBe('failed');
    expect(eventServiceWord(ready(EVENT_SERVICE.windows), 'absent')).toBe('stopped');
    // The supervisor says at once what the status read, every 15 seconds, says later.
    expect(eventServiceWord(ready(EVENT_SERVICE.stopped), status('running'))).toBe('stopped');
  });

  it('claims nothing while neither is known, and the status read says it while the supervisor is not', () => {
    expect(eventServiceWord({ state: 'loading' }, { state: 'loading' })).toBe('running');
    expect(eventServiceWord({ state: 'error', message: 'not built' }, { state: 'loading' })).toBe('running');
    expect(eventServiceWord({ state: 'loading' }, status('not-running'))).toBe('stopped');
    expect(eventServiceWord({ state: 'loading' }, status('running', true))).toBe('paused');
  });
});
