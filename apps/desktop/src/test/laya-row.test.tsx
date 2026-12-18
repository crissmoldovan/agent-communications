/*
 * Laya's row in This Mac's AI accounts, on a Mac with the events service's 0.37.0 (screens rework §8, desktop design DA18
 * part 2): Turn on opens `LayaEnableSheet` — macOS's device-owner prompt, then `judge setup laya` — instead of the
 * terminal, and its status is read again once it is on. Off a Mac, and before 0.37.0, the row keeps E2's Turn on in
 * Terminal, which `events.test.tsx`'s frozen E2 contract tests pin. Every answer is a fixture.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LAYA_ENABLE_COPY } from '../components/LayaEnable.tsx';
import { COPY } from '../copy.ts';
import type { Call } from '../ipc.ts';
import { LAYA_COPY } from '../screens/Judges.tsx';
import { cliKinds, createFakeBridge, type FakeBridge } from './fake-bridge.ts';
import disabled from './fixtures/events-judge-model-status.disabled.json';
import { renderApp } from './render.tsx';

const platform = vi.hoisted(() => ({ mac: true }));
vi.mock('../platform.ts', () => ({ isMac: () => platform.mac }));
afterEach(() => {
  platform.mac = true;
});

const SLOW = { timeout: 30_000 };

/** AI accounts with the events service at `events`, Laya off, and the rest quiet. */
function bridgeAt(events: string): FakeBridge {
  return createFakeBridge(
    {},
    {
      version: (call: Call) => (call.kind === 'version' && call.product === 'events-daemon' ? events : '0.24.0'),
      eventsRules: [],
      eventsDeliveries: [],
      eventsJudgeModelStatus: disabled,
      judgeKindsList: [
        { kind: 'typesafe', state: 'disabled', version: null },
        { kind: 'laya', state: 'disabled', version: null },
        { kind: 'local-endpoint', state: 'disabled', version: null },
      ],
      judgesList: [],
      // AI accounts' own list, as `ai list` answers it from 0.37: nothing added, so Laya's row stands alone.
      eventsAiList: { accounts: [] },
      layaSetup: {
        kind: 'laya',
        enabled: true,
        enabledNow: true,
        destination: 'This Mac only.',
        approvedBy: 'desktop-app',
      },
    },
  );
}

/** Laya's row, once its status is read. */
async function laya(): Promise<HTMLElement> {
  const row = await waitFor(
    () => {
      const found = document.querySelector<HTMLElement>('[data-ai-row="laya"] button');
      if (found === null && screen.queryByRole('region', { name: LAYA_COPY.name }) === null) throw new Error('no Laya');
      return found;
    },
    { timeout: 10_000 },
  );
  if (row !== null) fireEvent.click(row);
  const region = await screen.findByRole('region', { name: LAYA_COPY.name }, { timeout: 10_000 });
  await waitFor(() => expect(within(region).queryByRole('status', { name: COPY.loading })).toBeNull());
  return region;
}

describe('Laya’s row, on a Mac', () => {
  it(
    'with the events service’s 0.37.0, Turn on opens the sheet, and the status is read again once it is on',
    SLOW,
    async () => {
      const bridge = bridgeAt('0.37.0');
      renderApp(bridge, { screen: 'ai-accounts' });
      const region = await laya();
      expect(within(region).queryByRole('button', { name: LAYA_COPY.turnOnInTerminal })).toBeNull();
      fireEvent.click(await within(region).findByRole('button', { name: LAYA_COPY.turnOn }));
      const sheet = await screen.findByRole('dialog', { name: LAYA_ENABLE_COPY.title });
      const reads = () => cliKinds(bridge).filter((kind) => kind === 'eventsJudgeModelStatus').length;
      const before = reads();
      fireEvent.click(within(sheet).getByRole('button', { name: LAYA_ENABLE_COPY.turnOn }));
      expect(await within(sheet).findByText(LAYA_ENABLE_COPY.on)).toBeTruthy();
      expect(bridge.calls.filter((call) => call.command === 'layaSetup')).toHaveLength(1);
      await waitFor(() => expect(reads()).toBeGreaterThan(before));
      // Nothing at the terminal, and no `cli` call turns it on.
      expect(bridge.calls.filter((call) => call.command === 'openInTerminal')).toEqual([]);
      expect(cliKinds(bridge)).not.toContain('layaSetup');
    },
  );

  it('before 0.37.0 the row keeps Turn on in Terminal', SLOW, async () => {
    const bridge = bridgeAt('0.36.0');
    renderApp(bridge, { screen: 'ai-accounts' });
    const region = await laya();
    fireEvent.click(await within(region).findByRole('button', { name: LAYA_COPY.turnOnInTerminal }));
    await waitFor(() =>
      expect(bridge.calls.filter((call) => call.command === 'openInTerminal').map((call) => call.args)).toEqual([
        { kind: 'eventsJudgeKindEnable' },
      ]),
    );
    expect(bridge.calls.filter((call) => call.command === 'layaSetup')).toEqual([]);
  });
});
