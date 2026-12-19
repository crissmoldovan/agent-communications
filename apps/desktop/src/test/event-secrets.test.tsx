/*
 * A subscriber's or a webhook target's secret in the app (screens rework §8; board `workspace-settings.html`, states
 * rotate the secret and the new secret): the approve card, a generated value copied by Rust and never in the window
 * (security review of phase 7b, H1), an address typed into a password field and sent once, and the terminal where the
 * app cannot be attested. Sentinels stand in for every secret, and each test proves where they never go.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BridgeProvider } from '../bridge-context.tsx';
import { IN_APP_COPY } from '../components/ApproveInApp.tsx';
import {
  EVENT_SECRETS_COPY,
  type EventSecretKind,
  type EventSecretOwner,
  EventSecretSheet,
  exactWords,
  secretAtTerminal,
  secretRequest,
} from '../components/EventSecrets.tsx';
import { COPY } from '../copy.ts';
import { AppDataProvider } from '../data.tsx';
import type { CliResult, EventSecretRequest, SecretAction } from '../ipc.ts';
import { createFakeBridge, type FakeBridge, failed } from './fake-bridge.ts';
import { heldByReact } from './react-held.ts';

const platform = vi.hoisted(() => ({ mac: true }));
vi.mock('../platform.ts', () => ({ isMac: () => platform.mac }));
afterEach(() => {
  platform.mac = true;
});

const GENERATED = 'whsec_sentinel-generated-not-a-secret-4f2a';
const ADDRESS = 'https://hooks.invalid/sentinel-address-not-a-secret-9b1e';
const DASHBOARD: EventSecretOwner = { kind: 'subscriber', id: 'events-dashboard', version: 2 };
const ALERTS: EventSecretOwner = { kind: 'target', id: 'build-alerts', version: 1 };

function bridgeFor(
  answer: (secret: EventSecretRequest, address?: string) => CliResult,
  version = '0.37.0',
): FakeBridge {
  return createFakeBridge({ eventSecret: async (secret, address) => answer(secret, address) }, { version });
}

/** What Rust answers once it copied a generated value: the receipt, and that it was copied; never the value. */
const generated = (): CliResult => ({
  status: 'ok',
  exit: 0,
  data: { receipt: { kind: 'subscriber-secret', generation: 2 }, copied: true },
});

function sheet(
  bridge: FakeBridge,
  props: {
    secret: EventSecretKind;
    owner?: EventSecretOwner;
    action?: SecretAction;
    newVersion?: number;
    onClose?: () => void;
    onDone?: () => void;
  },
) {
  return render(
    <BridgeProvider bridge={bridge}>
      <AppDataProvider>
        <EventSecretSheet
          secret={props.secret}
          owner={props.owner ?? DASHBOARD}
          action={props.action}
          newVersion={props.newVersion}
          name="Dashboard"
          open
          onClose={props.onClose ?? (() => undefined)}
          onDone={props.onDone}
        />
      </AppDataProvider>
    </BridgeProvider>,
  );
}

const secretCalls = (bridge: FakeBridge) => bridge.calls.filter((each) => each.command === 'eventSecret');

describe('a subscriber’s or target’s secret in the app', () => {
  it('builds the event service’s own operation, and its terminal line where one exists', () => {
    expect(secretRequest('token', DASHBOARD, 'create')).toEqual({
      kind: 'subscriberToken',
      subscriberId: 'events-dashboard',
      version: 2,
      action: 'create',
    });
    expect(secretRequest('signing-secret', DASHBOARD, 'rotate')).toEqual({
      kind: 'subscriberSecret',
      subscriberId: 'events-dashboard',
      version: 2,
      action: 'rotate',
    });
    expect(secretRequest('address', DASHBOARD, 'create', 3)).toEqual({
      kind: 'subscriberUrl',
      subscriberId: 'events-dashboard',
      version: 3,
    });
    expect(secretRequest('signing-secret', ALERTS, 'rotate')).toEqual({
      kind: 'targetSecret',
      targetId: 'build-alerts',
      version: 1,
      action: 'rotate',
    });
    expect(secretRequest('address', ALERTS, 'create', 2)).toEqual({
      kind: 'targetUrl',
      targetId: 'build-alerts',
      predecessorVersion: 1,
      newVersion: 2,
    });
    // A target has no token, and its address needs the new version it goes into.
    expect(secretRequest('token', ALERTS, 'create')).toBeNull();
    expect(secretRequest('address', ALERTS, 'create')).toBeNull();
    const rotate = secretRequest('signing-secret', DASHBOARD, 'rotate');
    if (rotate === null) throw new Error('no request');
    expect(exactWords(rotate)).toBe('subscriber secret rotate events-dashboard --version 2');
    expect(secretAtTerminal(rotate)).toEqual({
      kind: 'subscriberSecret',
      subscriberId: 'events-dashboard',
      version: 2,
      action: 'rotate',
    });
    const target = secretRequest('signing-secret', ALERTS, 'create');
    if (target === null) throw new Error('no request');
    expect(secretAtTerminal(target)).toBeNull();
  });

  it('a generated secret: the approve card, then Copied — the value never in the window, no Copy of the app’s', async () => {
    const bridge = bridgeFor(generated);
    const done = vi.fn();
    const closed = vi.fn();
    sheet(bridge, { secret: 'signing-secret', action: 'rotate', onDone: done, onClose: closed });
    const card = await screen.findByRole('region', { name: /^Approve: a new signing secret for .*Dashboard$/ });
    expect(card.querySelector('h3 [data-slot="from-outside"]')?.textContent).toBe(`${COPY.fromOutside}: Dashboard`);
    expect(card.querySelector('[data-slot="approve-lines"]')?.textContent).toContain(
      EVENT_SECRETS_COPY.secretNowAgain(`${COPY.fromOutside}: Dashboard`),
    );
    expect(document.body.textContent).not.toContain('sentinel');
    expect(secretCalls(bridge)).toEqual([]);
    fireEvent.click(within(card).getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText(EVENT_SECRETS_COPY.copied)).toBeTruthy();
    expect(screen.getByRole('dialog').textContent).toContain(
      EVENT_SECRETS_COPY.shownSecret(`${COPY.fromOutside}: Dashboard`),
    );
    expect(document.querySelector('[data-slot="secret-value"]')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull();
    expect(secretCalls(bridge)).toEqual([
      {
        command: 'eventSecret',
        args: { kind: 'subscriberSecret', subscriberId: 'events-dashboard', version: 2, action: 'rotate' },
      },
    ]);
    // Nothing went to the window's clipboard path: Rust's pasteboard is the only copy.
    expect(bridge.calls.filter((each) => each.command === 'copyText')).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: EVENT_SECRETS_COPY.done }));
    expect(done).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledTimes(1);
    expect(done.mock.calls.flat()).toEqual([]);
    expect(document.body.textContent).not.toContain('sentinel');
    expect(JSON.stringify(bridge.calls)).not.toContain('sentinel');
  });

  it('an answer that carries a value anyway is never drawn, and says it could not be read', async () => {
    // Rust takes the value out; were a value ever to come through, the sheet has nowhere to draw it.
    const bridge = bridgeFor(() => ({
      status: 'ok',
      exit: 0,
      data: { receipt: { kind: 'subscriber-token', generation: 1 }, shownOnce: GENERATED },
    }));
    sheet(bridge, { secret: 'token', action: 'create' });
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    expect((await screen.findByRole('alert')).textContent).toBe(EVENT_SECRETS_COPY.unreadable);
    expect(document.body.textContent).not.toContain('sentinel');
  });

  it('while macOS asks for the device’s owner the sheet says so; a cancelled prompt makes nothing, in one line', async () => {
    let answer: ((result: CliResult) => void) | null = null;
    const bridge = createFakeBridge(
      { eventSecret: () => new Promise<CliResult>((resolve) => (answer = resolve)) },
      { version: '0.37.0' },
    );
    sheet(bridge, { secret: 'signing-secret', action: 'rotate' });
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    expect((await screen.findByRole('status')).textContent).toBe(IN_APP_COPY.confirming);
    (answer as unknown as (result: CliResult) => void)(
      failed('APP_NOT_CONFIRMED', 'Not done: macOS didn’t confirm it was you.', null, -1),
    );
    expect((await screen.findByRole('alert')).textContent).toBe('Not done: macOS didn’t confirm it was you.');
    expect(screen.queryByRole('status')).toBeNull();
    expect(document.querySelector('[data-slot="secret-value"]')).toBeNull();
    // Still the card, to try again.
    expect(screen.getByRole('button', { name: 'Approve' })).toBeTruthy();
  });

  it('the subscriber’s name is boxed as from outside wherever the sheet names it, its envelope’s tags never shown', async () => {
    const bridge = bridgeFor(generated);
    const enveloped =
      '<untrusted-content boundary="T3st0001" field="name">\nDash</h3>board\n</untrusted-content boundary="T3st0001">';
    render(
      <BridgeProvider bridge={bridge}>
        <AppDataProvider>
          <EventSecretSheet
            secret="signing-secret"
            action="rotate"
            owner={DASHBOARD}
            name={enveloped}
            open
            onClose={() => undefined}
          />
        </AppDataProvider>
      </BridgeProvider>,
    );
    const card = await screen.findByRole('region', { name: /^Approve: a new signing secret for/ });
    const heading = card.querySelector('h3') as HTMLElement;
    const boxed = heading.querySelector('[data-slot="from-outside"]') as HTMLElement;
    expect(boxed.textContent).toBe(`${COPY.fromOutside}: Dash</h3>board`);
    expect(heading.querySelectorAll('h3')).toHaveLength(0);
    // The title and each line say it the same way: boxed, and never the envelope's tags.
    const dialog = screen.getByRole('dialog');
    expect(dialog.querySelectorAll('[data-slot="from-outside"]').length).toBeGreaterThanOrEqual(4);
    expect(dialog.textContent).not.toContain('untrusted-content');
  });

  it('a token for a live subscriber, made for the first time, says so in its card and its title', async () => {
    const bridge = bridgeFor(generated);
    sheet(bridge, { secret: 'token', action: 'create' });
    expect(await screen.findByRole('region', { name: /^Approve: an access token for .*Dashboard$/ })).toBeTruthy();
    expect(screen.getByRole('dialog').textContent).toContain(
      EVENT_SECRETS_COPY.tokenTitle(`${COPY.fromOutside}: Dashboard`),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await screen.findByText(EVENT_SECRETS_COPY.copied);
    expect(screen.getByRole('dialog').textContent).toContain(
      EVENT_SECRETS_COPY.shownToken(`${COPY.fromOutside}: Dashboard`),
    );
    expect(screen.getByText(EVENT_SECRETS_COPY.copied)).toBeTruthy();
    expect(secretCalls(bridge).map((each) => each.args)).toEqual([
      { kind: 'subscriberToken', subscriberId: 'events-dashboard', version: 2, action: 'create' },
    ]);
  });

  it('a secret address: typed into a password field, emptied as it is sent, and only its host comes back', async () => {
    const bridge = bridgeFor((secret) =>
      secret.kind === 'subscriberUrl'
        ? { status: 'ok', exit: 0, data: { scheme: 'https', host: 'hooks.invalid', port: 443, sha256: 'a'.repeat(64) } }
        : failed('APP_REFUSED', 'not this one'),
    );
    const view = sheet(bridge, { secret: 'address', newVersion: 3 });
    const field = (await screen.findByLabelText(EVENT_SECRETS_COPY.addressLabel)) as HTMLInputElement;
    expect(field.type).toBe('password');
    expect(field.getAttribute('autocomplete')).toBe('off');
    // 7a's bare `SecretField`, not an input inside Base UI's Field, which commits the value to React state on Enter (L5).
    expect(field.closest('[data-slot="secret-field"]')).not.toBeNull();
    fireEvent.change(field, { target: { value: ADDRESS } });
    // As Enter submits it: the key, then the form's submit; Base UI's Field would have kept it in React here (L5).
    await act(async () => {
      fireEvent.keyDown(field, { key: 'Enter', code: 'Enter' });
      fireEvent.submit(field.form as HTMLFormElement);
    });
    expect(field.value).toBe('');
    await screen.findByText(EVENT_SECRETS_COPY.kept('hooks.invalid'));
    // Beside the operation, never in it: the address is the second argument, as Rust's stdin takes it.
    expect(secretCalls(bridge)).toEqual([
      {
        command: 'eventSecret',
        args: [{ kind: 'subscriberUrl', subscriberId: 'events-dashboard', version: 3 }, ADDRESS],
      },
    ]);
    expect(document.body.textContent).not.toContain('sentinel');
    expect(JSON.stringify(bridge.calls.filter((each) => each.command === 'cli'))).not.toContain('sentinel');
    // The fake bridge's own record of the call is the test's, not the app's: once read, nothing of the app holds it,
    // React's state included (Base UI's Field kept it there on Enter, L5).
    bridge.calls.splice(0);
    const held = heldByReact(view.container);
    expect(held.length).toBeGreaterThan(0);
    expect(held.filter((text) => text.includes('sentinel'))).toEqual([]);
  });

  it('off a Mac, a subscriber’s secret opens at the terminal and nothing is sent from the app; a target’s says so', async () => {
    platform.mac = false;
    const bridge = bridgeFor(generated);
    sheet(bridge, { secret: 'signing-secret', action: 'rotate' });
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Do it in Terminal' }));
    await waitFor(() =>
      expect(bridge.calls.filter((each) => each.command === 'openInTerminal').map((each) => each.args)).toEqual([
        { kind: 'subscriberSecret', subscriberId: 'events-dashboard', version: 2, action: 'rotate' },
      ]),
    );
    expect(secretCalls(bridge)).toEqual([]);
  });

  it('where the event service refuses the app as unattested, the terminal is offered, and nothing is shown', async () => {
    const bridge = bridgeFor(() =>
      failed('APPROVAL_REQUIRED', 'nothing on this platform attests that the Agent Comms app started this', null, 10),
    );
    sheet(bridge, { secret: 'token', action: 'rotate' });
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    expect(await screen.findByRole('button', { name: 'Do it in Terminal' })).toBeTruthy();
    expect(document.querySelector('[data-slot="secret-value"]')).toBeNull();
  });

  it('a target’s secret where the app cannot be attested says it is made at the terminal', async () => {
    platform.mac = false;
    sheet(bridgeFor(generated), { secret: 'signing-secret', owner: ALERTS });
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    expect(await screen.findByText(EVENT_SECRETS_COPY.targetAtTerminal)).toBeTruthy();
  });

  it('an events service before 0.37.0 asks for an update and sends nothing', async () => {
    const bridge = bridgeFor(generated, '0.36.0');
    sheet(bridge, { secret: 'signing-secret' });
    expect(await screen.findByText('Update agent-communications to use this')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(secretCalls(bridge)).toEqual([]);
  });
});
