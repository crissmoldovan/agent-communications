/*
 * Turning Laya on in the app (screens rework §8): the approve card, then `laya_setup` — macOS's device-owner prompt, then
 * `judge setup laya`, judge setup's attested path (DA18 part 2) — on a Mac with the events service's 0.37.0; the
 * terminal's `judge kind enable laya` everywhere else, and where the app is refused as unattested.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BridgeProvider } from '../bridge-context.tsx';
import { IN_APP_COPY } from '../components/ApproveInApp.tsx';
import { LAYA_ENABLE_COPY, LayaEnableSheet } from '../components/LayaEnable.tsx';
import { AppDataProvider } from '../data.tsx';
import type { Call, CliResult, PersonAct } from '../ipc.ts';
import { createFakeBridge, type FakeBridge, type Fixture, failed } from './fake-bridge.ts';

const platform = vi.hoisted(() => ({ mac: true }));
vi.mock('../platform.ts', () => ({ isMac: () => platform.mac }));
afterEach(() => {
  platform.mac = true;
});

function bridgeAt(
  version: string,
  fixtures: Partial<Record<Call['kind'] | PersonAct['kind'], Fixture>> = {},
  handlers = {},
): FakeBridge {
  return createFakeBridge(handlers, { version, ...fixtures });
}

function sheet(bridge: FakeBridge, onEnabled?: () => void) {
  return render(
    <BridgeProvider bridge={bridge}>
      <AppDataProvider>
        <LayaEnableSheet open onClose={() => undefined} onEnabled={onEnabled} />
      </AppDataProvider>
    </BridgeProvider>,
  );
}

const cliKindsOf = (bridge: FakeBridge) =>
  bridge.calls.filter((each) => each.command === 'cli').map((each) => (each.args as Call).kind);
/** How many times the window asked Rust to turn Laya on: its own command, never a `cli` call. */
const setups = (bridge: FakeBridge) => bridge.calls.filter((each) => each.command === 'layaSetup').length;
const terminals = (bridge: FakeBridge) =>
  bridge.calls.filter((each) => each.command === 'openInTerminal').map((each) => each.args);

describe('Laya, turned on in the app', () => {
  it('on a Mac: the card, then Turn on runs judge setup laya, and the sheet says Laya is on', async () => {
    const bridge = bridgeAt('0.37.0', {
      layaSetup: {
        kind: 'laya',
        enabled: true,
        enabledNow: true,
        destination: 'This Mac only.',
        approvedBy: 'desktop-app',
      },
    });
    const enabled = vi.fn();
    sheet(bridge, enabled);
    const card = await screen.findByRole('region', { name: 'Approve: turn Laya on' });
    expect(within(card).getByText(LAYA_ENABLE_COPY.now)).toBeTruthy();
    expect(setups(bridge)).toBe(0);
    fireEvent.click(await within(card).findByRole('button', { name: LAYA_ENABLE_COPY.turnOn }));
    expect(await screen.findByText(LAYA_ENABLE_COPY.on)).toBeTruthy();
    expect(setups(bridge)).toBe(1);
    expect(enabled).toHaveBeenCalledTimes(1);
    // It never opens a terminal, never goes through `cli`, and carries nothing: no approval of the app's rides on it.
    expect(terminals(bridge)).toEqual([]);
    expect(cliKindsOf(bridge)).not.toContain('layaSetup');
    expect(bridge.calls.filter((each) => each.command === 'layaSetup').map((each) => each.args)).toEqual([undefined]);
  });

  it('on a Mac: while macOS asks for the device’s owner the sheet says so, and a cancelled prompt turns nothing on', async () => {
    let answer: ((result: CliResult) => void) | null = null;
    const enabled = vi.fn();
    sheet(
      bridgeAt('0.37.0', {}, { layaSetup: () => new Promise<CliResult>((resolve) => (answer = resolve)) }),
      enabled,
    );
    fireEvent.click(await screen.findByRole('button', { name: LAYA_ENABLE_COPY.turnOn }));
    expect((await screen.findByRole('status')).textContent).toBe(IN_APP_COPY.confirming);
    (answer as unknown as (result: CliResult) => void)(
      failed('APP_NOT_CONFIRMED', 'Not done: macOS didn’t confirm it was you.', null, -1),
    );
    expect((await screen.findByRole('alert')).textContent).toBe('Not done: macOS didn’t confirm it was you.');
    expect(screen.queryByText(LAYA_ENABLE_COPY.on)).toBeNull();
    expect(enabled).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: LAYA_ENABLE_COPY.turnOn })).toBeTruthy();
  });

  it('already on: it says so', async () => {
    sheet(
      bridgeAt('0.37.0', {
        layaSetup: { kind: 'laya', enabled: true, enabledNow: false, destination: 'x', approvedBy: 'desktop-app' },
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: LAYA_ENABLE_COPY.turnOn }));
    expect(await screen.findByText(LAYA_ENABLE_COPY.onAlready)).toBeTruthy();
  });

  it('refused as unattested, or off a Mac, or with an older events service: the terminal’s enable', async () => {
    const refused = bridgeAt(
      '0.37.0',
      {},
      {
        layaSetup: async () =>
          failed(
            'APPROVAL_REQUIRED',
            'nothing on this platform attests that the Agent Comms app started this',
            null,
            10,
          ),
      },
    );
    const view = sheet(refused);
    fireEvent.click(await screen.findByRole('button', { name: LAYA_ENABLE_COPY.turnOn }));
    fireEvent.click(await screen.findByRole('button', { name: 'Do it in Terminal' }));
    await waitFor(() => expect(terminals(refused)).toEqual([{ kind: 'eventsJudgeKindEnable' }]));
    view.unmount();

    platform.mac = false;
    const offMac = bridgeAt('0.37.0');
    const second = sheet(offMac);
    fireEvent.click(await screen.findByRole('button', { name: 'Approve in Terminal' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Do it in Terminal' }));
    await waitFor(() => expect(terminals(offMac)).toEqual([{ kind: 'eventsJudgeKindEnable' }]));
    expect(setups(offMac)).toBe(0);
    second.unmount();

    platform.mac = true;
    const older = bridgeAt('0.36.0');
    sheet(older);
    fireEvent.click(await screen.findByRole('button', { name: 'Approve in Terminal' }));
    expect(await screen.findByRole('button', { name: 'Do it in Terminal' })).toBeTruthy();
    expect(setups(older)).toBe(0);
  });

  it('a Mac where Laya is not offered says why, and turns nothing on', async () => {
    const bridge = bridgeAt(
      '0.37.0',
      {},
      {
        layaSetup: async () => failed('CONFIG', 'Laya is not offered on this Mac, so nothing was turned on', null, 78),
      },
    );
    sheet(bridge);
    fireEvent.click(await screen.findByRole('button', { name: LAYA_ENABLE_COPY.turnOn }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Laya is not offered on this Mac, so nothing was turned on',
    );
  });
});
