/*
 * The workspace's Event subscribers (Deliveries' Who gets events until the screens rework, design 2026-11-16 §4; 0.36.0, plan F3, spec W29–W33, §11.2; Events → Subscribers until 0.37 test round 3): who receives which events, live on this Mac or by signed
 * webhook; Add a subscriber… with namespaces and patterns checked as they are typed by the event service's own
 * `canonicalEventPattern`; Approve… with the subscription's preview and its digest; a token or signing secret made or
 * replaced in the app, behind macOS, copied and never shown, and a secret address typed in; and Remove, at once. Every answer is a fixture; nothing listens or posts.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EVENT_SECRETS_COPY } from '../components/EventSecrets.tsx';
import type { Call, TerminalCommand } from '../ipc.ts';
import { ADD_SUBSCRIBER_COPY } from '../screens/events/AddSubscriber.tsx';
import { SUBSCRIBERS_COPY } from '../screens/events/SubscribersTab.tsx';
import { TENANT_VIEW_KEY } from '../tenants.ts';
import {
  cliKinds,
  createFakeBridge,
  EXAMPLE_INSTALLATION,
  type FakeBridge,
  type Fixture,
  failed,
  SUBSCRIPTION_PREPARED,
} from './fake-bridge.ts';
import subscribersFixture from './fixtures/subscribers-list.v036.json';
import { renderApp } from './render.tsx';

const SLOW = { timeout: 30_000 };

// The app attests the person only on macOS; elsewhere Approve… is approved at a terminal. These run as macOS unless
// one says otherwise.
const platform = vi.hoisted(() => ({ mac: true }));
vi.mock('../platform.ts', () => ({ isMac: () => platform.mac }));
afterEach(() => {
  platform.mac = true;
});

// The event service's words for the fixture's crm-hook: its whole URL, the addresses it may reach and its tries (security
// review of 0.36.0, M4), as the terminal's preview prints them.
const WORDS =
  'crm-hook receives acme.client-asks.issue.created in the namespace acme, by signed webhook to ' +
  'https://hooks.example:443/agentcomms, connecting only to the address 192.0.2.10, each event tried at most 5 times. ' +
  'Nothing a sender wrote.';

/** The event service at 0.36.0, its subscribers the fixture's, and a subscription's preview as `approval view` gives it. */
function bridgeAt(events: string, fixtures: Partial<Record<Call['kind'], Fixture>> = {}): FakeBridge {
  return createFakeBridge(
    {},
    {
      version: (call: Call) => (call.kind === 'version' && call.product === 'events-daemon' ? events : '0.24.0'),
      eventsApprovalView: (call: Call) => {
        const { approvalId, digest } = call as Extract<Call, { kind: 'eventsApprovalView' }>;
        return {
          kind: 'READY',
          approvalId,
          digest,
          preview: { kind: 'subscription', subscription: { subscriberId: 'crm-hook', version: 1, digest } },
          subscription: { subscriber: { subscriberId: 'crm-hook', version: 1, kind: 'webhook' }, words: WORDS },
        };
      },
      ...fixtures,
    },
  );
}

const callsOf = (bridge: FakeBridge, kind: Call['kind']): Call[] =>
  bridge.calls
    .filter((call) => call.command === 'cli' && (call.args as Call).kind === kind)
    .map((call) => call.args as Call);

/**
 * The event subscribers, as a person opens them (screens rework design §4: they were Deliveries' Who gets events): the
 * cog beside the switcher, then the workspace's settings' Event subscribers part — All's, or an older core's, alike.
 */
async function openWho(): Promise<HTMLElement> {
  const cog = await waitFor(() => {
    const found = document.querySelector<HTMLElement>('[data-slot="workspace-cog"]');
    if (found === null) throw new Error('no cog');
    return found;
  });
  fireEvent.click(cog);
  const part = await waitFor(() => {
    const found = document.querySelector<HTMLElement>('[data-part="subscribers"]');
    if (found === null) throw new Error('no Event subscribers part');
    return found;
  });
  fireEvent.click(part);
  return screen.findByRole('region', { name: SUBSCRIBERS_COPY.title });
}

/** The event subscribers' list, in the workspace's settings. */
async function openSubscribers(): Promise<HTMLElement> {
  return within(await openWho()).findByRole('region', { name: 'Subscribers' });
}

/** A subscriber's page, beside the list (L1): opened from its row first, back to the list where one shows at a time. */
async function card(id: string): Promise<HTMLElement> {
  const open = document.querySelector<HTMLElement>(`[data-subscriber="${id}"]`);
  if (open !== null) return open;
  if (document.querySelector('[data-subscriber]') !== null) {
    const back = screen.queryByRole('button', { name: 'Back' });
    if (back !== null) fireEvent.click(back);
  }
  const row = await waitFor(() => {
    const found = document.querySelector<HTMLElement>(`[data-subscriber-row="${id}"] button`);
    if (found === null) throw new Error(`no row ${id}`);
    return found;
  });
  fireEvent.click(row);
  return screen.findByRole('region', { name: `Subscriber ${id}` });
}

/** A tab of a subscriber's page: About or Secrets. */
function tab(page: HTMLElement, name: string): void {
  fireEvent.click(within(page).getByRole('tab', { name }));
}

/** The add journey's step: fills what it asks, then Next. */
function next(journey: HTMLElement): void {
  fireEvent.click(within(journey).getByRole('button', { name: ADD_SUBSCRIBER_COPY.next }));
}

/** Opens + Add's journey from the list. */
async function openAdd(_list: HTMLElement): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole('button', { name: SUBSCRIBERS_COPY.add }));
  return screen.findByRole('dialog');
}

describe('Event subscribers, in the workspace’s settings', () => {
  it(
    'each subscriber shows its kind, what it receives, its state, its listener or address and its backlog',
    SLOW,
    async () => {
      renderApp(bridgeAt('0.36.0'), { screen: 'deliveries' });
      await openSubscribers();
      const live = await card('events-dashboard');
      expect(live.querySelector('[data-slot="subscriber-kind"]')?.textContent).toBe('Live on this Mac');
      expect(live.querySelector('[data-slot="subscriber-state"]')?.textContent).toBe('Approved');
      const receives = live.querySelector('[data-slot="subscriber-receives"]')?.textContent ?? '';
      expect(receives).toContain('*.*.*.failed');
      expect(receives).toContain('acme.client-asks.*.*');
      expect(receives).toContain('in the namespace acme');
      expect(receives).toContain('Nothing a sender wrote.');
      expect(live.querySelector('[data-slot="subscriber-where"]')?.textContent).toBe('Listening at 127.0.0.1:4801');
      expect(live.querySelector('[data-slot="subscriber-backlog"]')?.textContent).toBe('0 events waiting');
      // Its row in the list: where it is, and how it stands.
      expect(document.querySelector('[data-subscriber-row="events-dashboard"]')?.textContent).toContain(
        'On this Mac · port 4801',
      );
      // Only an inert version with events offers Approve….
      expect(within(live).queryByRole('button', { name: 'Approve…' })).toBeNull();

      const hook = await card('crm-hook');
      expect(hook.querySelector('[data-slot="subscriber-kind"]')?.textContent).toBe('Signed webhook');
      expect(hook.querySelector('[data-slot="subscriber-state"]')?.textContent).toBe('Waiting for your approval');
      expect(hook.querySelector('[data-slot="subscriber-where"]')?.textContent).toBeTruthy();
      expect(within(hook).getByRole('button', { name: 'Approve…' })).toBeTruthy();

      // Today's subscriber, with no events of its own, whose port another program holds.
      const page = await card('stream-page');
      expect(page.querySelector('[data-slot="subscriber-state"]')?.textContent).toBe(
        'Receives what a workflow streams to it',
      );
      expect(page.querySelector('[data-slot="subscriber-where"]')?.textContent).toBe(
        'Its port is in use, so it is not listening.',
      );
      expect(page.querySelector('[data-slot="subscriber-backlog"]')?.textContent).toBe('3 events waiting');
      expect(within(page).queryByRole('button', { name: 'Approve…' })).toBeNull();
    },
  );

  it(
    '+ Add is a journey: where it runs, what it gets (a pattern outside its namespaces refused), its name, then where it listens',
    SLOW,
    async () => {
      const bridge = bridgeAt('0.36.0');
      renderApp(bridge, { screen: 'deliveries' });
      const journey = await openAdd(await openSubscribers());
      expect(journey.querySelector('[data-slot="journey-step"]')?.textContent).toBe('Step 1 of 4');
      fireEvent.click(journey.querySelector('[data-choice="sse"]') as HTMLElement);
      next(journey);
      // What it gets: each pattern checked as it is typed, against the namespaces given.
      fireEvent.change(within(journey).getByRole('textbox', { name: 'Its namespaces' }), { target: { value: 'acme' } });
      const patterns = within(journey).getByRole('textbox', { name: 'What it receives' });
      const onward = () => within(journey).getByRole('button', { name: ADD_SUBSCRIBER_COPY.next }) as HTMLButtonElement;
      fireEvent.change(patterns, { target: { value: 'acme.client-asks.*.*\nglobex.*.*.failed' } });
      expect(journey.textContent).toContain('Line 2: the namespace globex is not one this subscriber was given.');
      expect(onward().disabled).toBe(true);
      // A partial wildcard is no pattern.
      fireEvent.change(patterns, { target: { value: 'acme.client-*.*.*' } });
      expect(journey.textContent).toMatch(/Line 1: "client-\*" is neither a segment nor \*/);
      expect(onward().disabled).toBe(true);
      fireEvent.change(patterns, { target: { value: '*.*.*.failed\nacme.client-asks.*.*' } });
      next(journey);
      // Done steps ticked above, each with Change.
      expect(journey.querySelector('[data-done="where"]')?.textContent).toContain('On this Mac');
      expect(journey.querySelector('[data-done="gets"]')?.textContent).toContain('acme.client-asks.*.*');
      fireEvent.change(within(journey).getByRole('textbox', { name: 'Its name' }), { target: { value: 'ops-board' } });
      next(journey);
      fireEvent.change(within(journey).getByRole('textbox', { name: 'Its port on this Mac' }), {
        target: { value: '4802' },
      });
      fireEvent.change(within(journey).getByRole('textbox', { name: 'The pages that may connect' }), {
        target: { value: 'http://localhost:3000' },
      });
      const add = within(journey).getByRole('button', { name: 'Add it' }) as HTMLButtonElement;
      expect(add.disabled).toBe(false);
      fireEvent.click(add);
      await waitFor(() => expect(callsOf(bridge, 'eventsSubscriberAdd')).toHaveLength(1));
      expect(callsOf(bridge, 'eventsSubscriberAdd')[0]).toEqual({
        kind: 'eventsSubscriberAdd',
        document: {
          subscriberId: 'ops-board',
          version: 1,
          kind: 'sse',
          authority: { host: '127.0.0.1', port: 4802 },
          origins: ['http://localhost:3000'],
          retentionMs: 86_400_000,
          events: { namespaces: ['acme'], patterns: ['*.*.*.failed', 'acme.client-asks.*.*'], content: 'none' },
        },
      });
      // It is inert: nothing is approved, nothing is prepared; the journey ends on Approve….
      expect(callsOf(bridge, 'eventsSubscriberEnable')).toEqual([]);
      expect(await within(journey).findByText(ADD_SUBSCRIBER_COPY.addedWaits('ops-board'))).toBeTruthy();
      expect(within(journey).getByRole('button', { name: ADD_SUBSCRIBER_COPY.approve })).toBeTruthy();
    },
  );

  it('a webhook subscriber names its address and the addresses it may resolve to', SLOW, async () => {
    const bridge = bridgeAt('0.36.0');
    renderApp(bridge, { screen: 'deliveries' });
    const journey = await openAdd(await openSubscribers());
    fireEvent.click(journey.querySelector('[data-choice="webhook"]') as HTMLElement);
    next(journey);
    fireEvent.change(within(journey).getByRole('textbox', { name: 'Its namespaces' }), { target: { value: 'acme' } });
    fireEvent.change(within(journey).getByRole('textbox', { name: 'What it receives' }), {
      target: { value: 'acme.client-asks.issue.created' },
    });
    next(journey);
    fireEvent.change(within(journey).getByRole('textbox', { name: 'Its name' }), { target: { value: 'crm-two' } });
    next(journey);
    const url = await within(journey).findByRole('textbox', { name: 'Its address' });
    fireEvent.change(url, { target: { value: 'http://hooks.example/in' } });
    expect(journey.textContent).toContain('An https address, or http to 127.0.0.1 or [::1].');
    fireEvent.change(url, { target: { value: 'https://hooks.example/agentcomms' } });
    fireEvent.change(within(journey).getByRole('textbox', { name: 'The addresses it may resolve to' }), {
      target: { value: '192.0.2.10' },
    });
    fireEvent.click(within(journey).getByRole('button', { name: 'Add it' }));
    await waitFor(() => expect(callsOf(bridge, 'eventsSubscriberAdd')).toHaveLength(1));
    expect(callsOf(bridge, 'eventsSubscriberAdd')[0]).toEqual({
      kind: 'eventsSubscriberAdd',
      document: {
        subscriberId: 'crm-two',
        version: 1,
        kind: 'webhook',
        url: { kind: 'plain', value: 'https://hooks.example/agentcomms' },
        approvedAddressSet: ['192.0.2.10'],
        signing: 'standard-webhooks',
        retryLimit: 5,
        events: { namespaces: ['acme'], patterns: ['acme.client-asks.issue.created'], content: 'none' },
      },
    });
  });

  it('Approve… shows the subscription preview and approves with the digest', SLOW, async () => {
    const bridge = bridgeAt('0.36.0');
    renderApp(bridge, { screen: 'deliveries' });
    await openSubscribers();
    fireEvent.click(within(await card('crm-hook')).getByRole('button', { name: 'Approve…' }));
    const dialog = await screen.findByRole('dialog');
    expect(callsOf(bridge, 'eventsSubscriberEnable')).toEqual([
      { kind: 'eventsSubscriberEnable', subscriberId: 'crm-hook', version: 1 },
    ]);
    expect(dialog.querySelector('[data-slot="subscription-words"]')?.textContent).toBe(WORDS);
    // The words are shown whole: the hook's path, which decides who receives on a shared host, and the address set.
    expect(dialog.textContent).toContain('https://hooks.example:443/agentcomms');
    expect(dialog.textContent).toContain('192.0.2.10');
    expect(dialog.textContent).toContain(SUBSCRIPTION_PREPARED.binding.digest);
    const approve = within(dialog).getByRole('button', { name: 'Approve' }) as HTMLButtonElement;
    // Only the subscriber's own name, typed, lets it be approved.
    expect(approve.disabled).toBe(true);
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'crm-hook' } });
    expect(approve.disabled).toBe(false);
    fireEvent.click(approve);
    await waitFor(() =>
      expect(callsOf(bridge, 'eventsSubscriberApprove')).toEqual([
        {
          kind: 'eventsSubscriberApprove',
          approvalId: SUBSCRIPTION_PREPARED.approvalId,
          digest: SUBSCRIPTION_PREPARED.binding.digest,
        },
      ]),
    );
    expect(await screen.findByText('crm-hook receives what you approved, from now on.')).toBeTruthy();
    expect(bridge.calls.filter((call) => call.command === 'revokePreview')).toEqual([]);
  });

  it(
    'on a Mac, a declined macOS prompt approves nothing: it says so, revokes nothing, and Approve stays',
    SLOW,
    async () => {
      const bridge = bridgeAt('0.36.0');
      const cli = bridge.cli.bind(bridge);
      bridge.cli = async (call) =>
        call.kind === 'eventsSubscriberApprove'
          ? failed('APP_NOT_CONFIRMED', "Not approved: macOS didn't confirm it was you.", null, -1)
          : cli(call);
      renderApp(bridge, { screen: 'deliveries' });
      await openSubscribers();
      fireEvent.click(within(await card('crm-hook')).getByRole('button', { name: 'Approve…' }));
      const dialog = await screen.findByRole('dialog');
      fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'crm-hook' } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Approve' }));
      expect((await within(dialog).findByRole('alert')).textContent).toBe(
        "Not approved: macOS didn't confirm it was you.",
      );
      expect(within(dialog).getByRole('button', { name: 'Approve' })).toBeTruthy();
      expect(within(dialog).queryByRole('button', { name: 'Approve in Terminal' })).toBeNull();
      expect(bridge.calls.filter((call) => call.command === 'revokePreview')).toEqual([]);
    },
  );

  it('where the app cannot attest the person, Approve… opens the terminal, and Back revokes', SLOW, async () => {
    platform.mac = false;
    const bridge = bridgeAt('0.36.0');
    renderApp(bridge, { screen: 'deliveries' });
    await openSubscribers();
    fireEvent.click(within(await card('crm-hook')).getByRole('button', { name: 'Approve…' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByRole('button', { name: 'Approve' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Back' }));
    await waitFor(() =>
      expect(bridge.calls.filter((call) => call.command === 'revokePreview').map((call) => call.args)).toEqual([
        SUBSCRIPTION_PREPARED.approvalId,
      ]),
    );
    expect(callsOf(bridge, 'eventsSubscriberApprove')).toEqual([]);
    // Again, at the terminal this time.
    fireEvent.click(within(await card('crm-hook')).getByRole('button', { name: 'Approve…' }));
    const again = await screen.findByRole('dialog');
    fireEvent.click(within(again).getByRole('button', { name: 'Approve in Terminal' }));
    await waitFor(() =>
      expect(bridge.calls.filter((call) => call.command === 'openInTerminal').map((call) => call.args)).toEqual([
        { kind: 'ruleApprove', approvalId: SUBSCRIPTION_PREPARED.approvalId },
      ]),
    );
  });

  it(
    'Secrets: a live one’s access token and a webhook’s signing secret, made or replaced in the app, behind macOS',
    SLOW,
    async () => {
      const bridge = bridgeAt('0.37.0');
      renderApp(bridge, { screen: 'deliveries' });
      await openSubscribers();
      const live = await card('events-dashboard');
      tab(live, 'Secrets');
      const token = live.querySelector('[data-secret-row="token"]') as HTMLElement;
      expect(token.textContent).toContain(SUBSCRIBERS_COPY.accessToken);
      // No line explaining the row, and nothing at a terminal (W2, J3).
      expect(live.textContent).not.toMatch(/Terminal|terminal/u);
      fireEvent.click(within(token).getByRole('button', { name: SUBSCRIBERS_COPY.create }));
      let sheet = await screen.findByRole('dialog');
      const card1 = await within(sheet).findByRole('region', {
        name: /^Approve: an access token for .*events-dashboard$/,
      });
      // The subscriber's name is someone's words: boxed as from outside.
      expect(card1.querySelector('h3 [data-slot="from-outside"]')?.textContent).toContain('events-dashboard');
      fireEvent.click(within(card1).getByRole('button', { name: 'Approve' }));
      expect(await within(sheet).findByText(EVENT_SECRETS_COPY.copied)).toBeTruthy();
      fireEvent.click(within(sheet).getByRole('button', { name: EVENT_SECRETS_COPY.done }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      fireEvent.click(within(token).getByRole('button', { name: SUBSCRIBERS_COPY.rotate }));
      sheet = await screen.findByRole('dialog');
      fireEvent.click(
        within(await within(sheet).findByRole('region', { name: /^Approve: a new access token for/ })).getByRole(
          'button',
          {
            name: 'Approve',
          },
        ),
      );
      await within(sheet).findByText(EVENT_SECRETS_COPY.copied);
      fireEvent.click(within(sheet).getByRole('button', { name: EVENT_SECRETS_COPY.done }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

      const hook = await card('crm-hook');
      tab(hook, 'Secrets');
      const secret = hook.querySelector('[data-secret-row="signing-secret"]') as HTMLElement;
      expect(secret.textContent).toContain(SUBSCRIBERS_COPY.signingSecret);
      expect(hook.querySelector('[data-secret-row="token"]')).toBeNull();
      fireEvent.click(within(secret).getByRole('button', { name: SUBSCRIBERS_COPY.create }));
      sheet = await screen.findByRole('dialog');
      fireEvent.click(
        within(await within(sheet).findByRole('region', { name: /^Approve: a signing secret for/ })).getByRole(
          'button',
          {
            name: 'Approve',
          },
        ),
      );
      await within(sheet).findByText(EVENT_SECRETS_COPY.copied);
      fireEvent.click(within(sheet).getByRole('button', { name: EVENT_SECRETS_COPY.done }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      // ⋯ Change its address…: into the version after its newest, typed into the bare secret field.
      fireEvent.click(within(hook).getByRole('button', { name: 'More for crm-hook' }));
      fireEvent.click(await screen.findByRole('menuitem', { name: SUBSCRIBERS_COPY.changeAddress }));
      sheet = await screen.findByRole('dialog');
      const field = (await within(sheet).findByLabelText(EVENT_SECRETS_COPY.addressLabel)) as HTMLInputElement;
      expect(field.closest('[data-slot="secret-field"]')).not.toBeNull();
      fireEvent.change(field, { target: { value: 'https://hooks.invalid/sentinel-address-not-a-secret' } });
      fireEvent.submit(field.form as HTMLFormElement);
      await within(sheet).findByText(/Kept\./u);
      expect(bridge.calls.filter((call) => call.command === 'eventSecret').map((call) => call.args)).toEqual([
        { kind: 'subscriberToken', subscriberId: 'events-dashboard', version: 2, action: 'create' },
        { kind: 'subscriberToken', subscriberId: 'events-dashboard', version: 2, action: 'rotate' },
        { kind: 'subscriberSecret', subscriberId: 'crm-hook', version: 1, action: 'create' },
        [
          { kind: 'subscriberUrl', subscriberId: 'crm-hook', version: 2 },
          'https://hooks.invalid/sentinel-address-not-a-secret',
        ],
      ]);
      // Nothing went to a terminal, and no `cli` call carries a secret.
      expect(bridge.calls.filter((call) => call.command === 'openInTerminal')).toEqual([]);
      expect(cliKinds(bridge).filter((kind) => /Token|Secret|UrlSet/.test(kind))).toEqual([]);
      expect(document.body.textContent).not.toContain('sentinel');
    },
  );

  it('a live subscriber added by + Add has its access token made once its subscription is approved', SLOW, async () => {
    const bridge = bridgeAt('0.37.0', {
      eventsApprovalView: (call: Call) => {
        const { approvalId, digest } = call as Extract<Call, { kind: 'eventsApprovalView' }>;
        return {
          kind: 'READY',
          approvalId,
          digest,
          preview: { kind: 'subscription', subscription: { subscriberId: 'ops-board', version: 1, digest } },
          subscription: {
            subscriber: { subscriberId: 'ops-board', version: 1, kind: 'sse' },
            words: 'ops-board gets it',
          },
        };
      },
    });
    renderApp(bridge, { screen: 'deliveries' });
    const journey = await openAdd(await openSubscribers());
    fireEvent.click(journey.querySelector('[data-choice="sse"]') as HTMLElement);
    next(journey);
    fireEvent.change(within(journey).getByRole('textbox', { name: 'Its namespaces' }), { target: { value: 'acme' } });
    fireEvent.change(within(journey).getByRole('textbox', { name: 'What it receives' }), {
      target: { value: 'acme.client-asks.*.*' },
    });
    next(journey);
    fireEvent.change(within(journey).getByRole('textbox', { name: 'Its name' }), { target: { value: 'ops-board' } });
    next(journey);
    fireEvent.change(within(journey).getByRole('textbox', { name: 'Its port on this Mac' }), {
      target: { value: '4802' },
    });
    fireEvent.change(within(journey).getByRole('textbox', { name: 'The pages that may connect' }), {
      target: { value: 'http://localhost:3000' },
    });
    fireEvent.click(within(journey).getByRole('button', { name: 'Add it' }));
    fireEvent.click(await within(journey).findByRole('button', { name: ADD_SUBSCRIBER_COPY.approve }));
    const review = await screen.findByRole('dialog');
    fireEvent.change(within(review).getByRole('textbox'), { target: { value: 'ops-board' } });
    fireEvent.click(within(review).getByRole('button', { name: 'Approve' }));
    // Then its token: the sheet opens by itself, for the version just approved.
    const sheet = await screen.findByRole('dialog', { name: /access token/u });
    fireEvent.click(
      within(
        await within(sheet).findByRole('region', { name: /^Approve: an access token for .*ops-board$/ }),
      ).getByRole('button', { name: 'Approve' }),
    );
    await within(sheet).findByText(EVENT_SECRETS_COPY.copied);
    expect(bridge.calls.filter((call) => call.command === 'eventSecret').map((call) => call.args)).toEqual([
      { kind: 'subscriberToken', subscriberId: 'ops-board', version: 1, action: 'create' },
    ]);
  });

  it('off a Mac, a secret opens at the terminal from its sheet, and nothing is made from the app', SLOW, async () => {
    platform.mac = false;
    const bridge = bridgeAt('0.37.0');
    renderApp(bridge, { screen: 'deliveries' });
    await openSubscribers();
    const live = await card('events-dashboard');
    tab(live, 'Secrets');
    fireEvent.click(
      within(live.querySelector('[data-secret-row="token"]') as HTMLElement).getByRole('button', {
        name: SUBSCRIBERS_COPY.create,
      }),
    );
    const sheet = await screen.findByRole('dialog');
    fireEvent.click(await within(sheet).findByRole('button', { name: 'Approve' }));
    fireEvent.click(await within(sheet).findByRole('button', { name: 'Do it in Terminal' }));
    await waitFor(() =>
      expect(
        bridge.calls.filter((call) => call.command === 'openInTerminal').map((call) => call.args as TerminalCommand),
      ).toEqual([{ kind: 'subscriberToken', subscriberId: 'events-dashboard', version: 2, action: 'create' }]),
    );
    expect(bridge.calls.filter((call) => call.command === 'eventSecret')).toEqual([]);
  });

  it('Remove…, in its More menu, asks first: Cancel runs nothing, and Remove removes it', SLOW, async () => {
    const bridge = bridgeAt('0.36.0');
    renderApp(bridge, { screen: 'deliveries' });
    await openSubscribers();
    const choose = async () => {
      fireEvent.click(within(await card('stream-page')).getByRole('button', { name: 'More for stream-page' }));
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove…' }));
      return screen.findByRole('alertdialog', { name: 'Remove stream-page?' });
    };
    // Owner feedback 2026-10-30: a removal with no question was too easy to do by mistake.
    fireEvent.click(within(await choose()).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(callsOf(bridge, 'eventsSubscriberRemove')).toEqual([]);
    fireEvent.click(within(await choose()).getByRole('button', { name: 'Remove' }));
    await waitFor(() =>
      expect(callsOf(bridge, 'eventsSubscriberRemove')).toEqual([
        { kind: 'eventsSubscriberRemove', subscriberId: 'stream-page' },
      ]),
    );
    expect(await screen.findByText(/^Removed stream-page: it receives nothing more/)).toBeTruthy();
    await waitFor(() => expect(callsOf(bridge, 'eventsSubscribersList').length).toBeGreaterThanOrEqual(2));
  });

  it('Approve… at a journey’s end opens the review of what it asks for', SLOW, async () => {
    const bridge = bridgeAt('0.36.0');
    renderApp(bridge, { screen: 'deliveries' });
    const journey = await openAdd(await openSubscribers());
    fireEvent.click(journey.querySelector('[data-choice="sse"]') as HTMLElement);
    next(journey);
    fireEvent.change(within(journey).getByRole('textbox', { name: 'Its namespaces' }), { target: { value: 'acme' } });
    fireEvent.change(within(journey).getByRole('textbox', { name: 'What it receives' }), {
      target: { value: 'acme.client-asks.*.*' },
    });
    next(journey);
    fireEvent.change(within(journey).getByRole('textbox', { name: 'Its name' }), { target: { value: 'ops-board' } });
    next(journey);
    fireEvent.click(within(journey).getByRole('button', { name: 'Add it' }));
    fireEvent.click(await within(journey).findByRole('button', { name: ADD_SUBSCRIBER_COPY.approve }));
    await waitFor(() =>
      expect(callsOf(bridge, 'eventsSubscriberEnable')).toEqual([
        { kind: 'eventsSubscriberEnable', subscriberId: 'ops-board', version: 1 },
      ]),
    );
  });

  it('an events service before 0.36.0 says it needs 0.36.0, and lists nothing', SLOW, async () => {
    const bridge = bridgeAt('0.35.0');
    renderApp(bridge, { screen: 'deliveries' });
    const who = await openWho();
    expect(await within(who).findByText('Needs 0.36.0 or later; this machine has 0.35.0.')).toBeTruthy();
    expect(callsOf(bridge, 'eventsSubscribersList')).toEqual([]);
  });
});

/*
 * Subscribers by workspace (design 2026-11-06-workspaces WS19, board Deliveries): `subscribers list` says which workspace
 * each is in. acme and northwind are made up.
 */
describe('Event subscribers, by workspace', () => {
  const TENANTS = [
    { word: 'acme', label: 'Acme', implied: false, hasProfile: false, accounts: [], jobs: {} },
    { word: 'northwind', label: 'northwind', implied: true, hasProfile: false, accounts: [], jobs: {} },
    { word: 'personal', label: 'Personal', implied: true, hasProfile: false, accounts: [], jobs: {} },
  ];
  const placed = ['acme', 'northwind', null];
  const listed = subscribersFixture.map((entry, index) => ({ ...entry, tenant: placed[index] }));

  function bridgeOn(view: string | null): FakeBridge {
    if (view === null) localStorage.removeItem(TENANT_VIEW_KEY);
    else localStorage.setItem(TENANT_VIEW_KEY, view);
    return createFakeBridge(
      { installation: async () => ({ ...EXAMPLE_INSTALLATION, version: '0.37.0' }) },
      { version: '0.37.0', tenantsList: TENANTS, eventsSubscribersList: listed },
    );
  }

  afterEach(() => {
    localStorage.removeItem(TENANT_VIEW_KEY);
  });

  it('a workspace shows only its own subscribers', SLOW, async () => {
    renderApp(bridgeOn('acme'), { screen: 'deliveries' });
    await openSubscribers();
    await card('events-dashboard');
    expect(screen.queryByRole('region', { name: 'Subscriber crm-hook' })).toBeNull();
    // One placed in no workspace is not any workspace's.
    expect(screen.queryByRole('region', { name: 'Subscriber stream-page' })).toBeNull();
    // In its own workspace it needs no mark.
    expect((await card('events-dashboard')).querySelector('[data-slot="subscriber-workspace"]')).toBeNull();
  });

  it('a workspace with none says so, once, with the action that adds one (L6)', SLOW, async () => {
    renderApp(bridgeOn('personal'), { screen: 'deliveries' });
    const subscribers = await openSubscribers();
    expect(subscribers).toBeTruthy();
    expect(await screen.findByText(SUBSCRIBERS_COPY.emptyHere)).toBeTruthy();
    expect(screen.getByRole('button', { name: SUBSCRIBERS_COPY.add })).toBeTruthy();
  });

  it('All shows every subscriber, each marked with its workspace, and one in none says so', SLOW, async () => {
    renderApp(bridgeOn(null), { screen: 'deliveries' });
    await openSubscribers();
    const where = async (id: string) =>
      (await card(id)).querySelector('[data-slot="subscriber-workspace"]')?.textContent ?? null;
    await waitFor(async () => expect(await where('events-dashboard')).toBe(SUBSCRIBERS_COPY.inWorkspace('Acme')));
    expect(await where('crm-hook')).toBe(SUBSCRIBERS_COPY.inWorkspace('northwind'));
    expect(await where('stream-page')).toBe(SUBSCRIBERS_COPY.inNoWorkspace);
  });

  it('Add a subscriber… in a workspace asks nothing of it: its title names it, and it goes there', SLOW, async () => {
    const bridge = bridgeOn('northwind');
    renderApp(bridge, { screen: 'deliveries' });
    const list = await openSubscribers();
    expect(list).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: SUBSCRIBERS_COPY.add }));
    const form = await screen.findByRole('dialog', { name: ADD_SUBSCRIBER_COPY.titleIn('northwind') });
    expect(within(form).queryByText(ADD_SUBSCRIBER_COPY.workspace)).toBeNull();
    expect(within(form).queryByRole('radio', { name: 'Acme' })).toBeNull();
    fireEvent.click(form.querySelector('[data-choice="sse"]') as HTMLElement);
    next(form);
    fireEvent.change(within(form).getByRole('textbox', { name: 'Its namespaces' }), { target: { value: 'acme' } });
    fireEvent.change(within(form).getByRole('textbox', { name: 'What it receives' }), {
      target: { value: 'acme.client-asks.*.*' },
    });
    next(form);
    fireEvent.change(within(form).getByRole('textbox', { name: 'Its name' }), { target: { value: 'ops-board' } });
    next(form);
    const add = within(form).getByRole('button', { name: 'Add it' }) as HTMLButtonElement;
    await waitFor(() => expect(add.disabled).toBe(false));
    fireEvent.click(add);
    await waitFor(() => expect(callsOf(bridge, 'eventsSubscriberAdd')).toHaveLength(1));
    expect(callsOf(bridge, 'eventsSubscriberAdd')[0]).toMatchObject({ tenant: 'northwind' });
  });

  it('Add a subscriber… in All, among several workspaces, asks which', SLOW, async () => {
    renderApp(bridgeOn(null), { screen: 'deliveries' });
    const list = await openSubscribers();
    expect(list).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: SUBSCRIBERS_COPY.add }));
    const form = await screen.findByRole('dialog', { name: ADD_SUBSCRIBER_COPY.title });
    expect(within(form).getByText(ADD_SUBSCRIBER_COPY.workspace)).toBeTruthy();
    expect(within(form).getAllByRole('radio', { name: /^(Acme|northwind|Personal)/u })).toHaveLength(3);
    expect(form.querySelector('[data-slot="journey-step"]')?.textContent).toBe('Step 1 of 5');
  });
});
