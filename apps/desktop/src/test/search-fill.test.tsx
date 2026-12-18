import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { BridgeProvider } from '../bridge-context.tsx';
import { AppDataProvider } from '../data.tsx';
import type { Call, CliResult, Installation } from '../ipc.ts';
import { FILL_BATCH, FILL_COPY, FillOffer, readFill } from '../screens/search/FillOffer.tsx';
import { createFakeBridge, EXAMPLE_INSTALLATION, type FakeBridge, failed, ok } from './fake-bridge.ts';

/*
 * People's Fill from the past 30 days (0.37.0, design 2026-11-11-sub-navigation T2; board `People`): the offer, the
 * confirm that says what it will read, progress a few reads at a time, and what it came to — against a fake bridge
 * answering in core's `search fill` shape. Nothing runs, and nothing reaches a CLI, Gmail or Slack. Names are made up.
 */

const SLOW = { timeout: 30_000 };
const AT_037: Installation = { ...EXAMPLE_INSTALLATION, version: '0.37.0' };
const NONE = { read: 0, gone: 0, failed: 0, waiting: [] };

function fillResult(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    state: 'ready',
    since: 1_790_000_000_000,
    days: 30,
    filledAt: null,
    accounts: [
      { id: 'ibx_AAAAAAAAAAAAAAAA', alias: 'acme/gmail', channel: 'gmail', messages: 3 },
      { id: 'acc_AAAAAAAAAAAAAAAA', alias: 'acme/slack', channel: 'slack', messages: 5 },
    ],
    messages: 8,
    capped: false,
    run: null,
    ...over,
  };
}

type Answer = (call: Call) => CliResult | Promise<CliResult>;

function bridgeWith(answers: Partial<Record<Call['kind'], Answer>>, installation: Installation = AT_037): FakeBridge {
  const base = createFakeBridge({ installation: async () => installation });
  return createFakeBridge({
    installation: async () => installation,
    cli: async (call) => (await answers[call.kind]?.(call)) ?? base.cli(call),
  });
}

function asked<K extends Call['kind']>(bridge: FakeBridge, kind: K): Extract<Call, { kind: K }>[] {
  return bridge.calls
    .filter((call) => call.command === 'cli' && (call.args as Call).kind === kind)
    .map((call) => call.args as Extract<Call, { kind: K }>);
}

function show(bridge: FakeBridge, node: ReactNode) {
  return render(
    <BridgeProvider bridge={bridge}>
      <AppDataProvider>{node}</AppDataProvider>
    </BridgeProvider>,
  );
}

/** Runs that read `steps` messages each, then fill: what `search fill --confirm` answers, run after run. */
function runs(steps: readonly (Record<string, unknown> | 'filled')[]): (call: Call) => CliResult {
  let left = 8;
  let at = 0;
  return () => {
    const step = steps[Math.min(at, steps.length - 1)] as Record<string, unknown> | 'filled';
    at += 1;
    if (step === 'filled')
      return ok(fillResult({ state: 'filled', messages: 0, accounts: [], run: { ...NONE, read: left } }));
    const run = { ...NONE, ...step };
    left -= Number(run.read) + Number(run.gone) + Number(run.failed);
    return ok(fillResult({ messages: left, run }));
  };
}

describe('Fill from the past 30 days', () => {
  it('reads core’s answer strictly, and nothing else', () => {
    expect(readFill(fillResult())?.messages).toBe(8);
    expect(readFill(fillResult({ state: 'everything' }))).toBeNull();
    expect(readFill(fillResult({ messages: -1 }))).toBeNull();
    expect(
      readFill(fillResult({ accounts: [{ alias: 'acme/whatsapp', channel: 'whatsapp', messages: 1 }] })),
    ).toBeNull();
    expect(
      readFill(fillResult({ run: { ...NONE, waiting: [{ alias: 'acme/gmail', reason: 'whenever' }] } })),
    ).toBeNull();
    expect(readFill(null)).toBeNull();
  });

  it('a core older than 0.37.0 is offered nothing, and asked nothing', SLOW, async () => {
    const bridge = bridgeWith({ searchFill: () => ok(fillResult()) }, { ...AT_037, version: '0.36.0' });
    show(bridge, <FillOffer />);
    await waitFor(() => expect(bridge.calls.some((call) => call.command === 'installation')).toBe(true));
    expect(screen.queryByRole('button', { name: FILL_COPY.offer })).toBeNull();
    expect(asked(bridge, 'searchFill')).toHaveLength(0);
  });

  it('nothing is offered while Search is off, with nothing to fill, or once filled', SLOW, async () => {
    for (const state of ['off', 'nothing', 'filled']) {
      const bridge = bridgeWith({ searchFill: () => ok(fillResult({ state, messages: 0, accounts: [] })) });
      const { unmount } = show(bridge, <FillOffer />);
      await waitFor(() => expect(asked(bridge, 'searchFill')).toHaveLength(1));
      expect(screen.queryByRole('button', { name: FILL_COPY.offer })).toBeNull();
      unmount();
    }
  });

  it('the confirm says what it will read, and Cancel reads nothing', SLOW, async () => {
    const bridge = bridgeWith({ searchFill: () => ok(fillResult()) });
    show(bridge, <FillOffer />);
    fireEvent.click(await screen.findByRole('button', { name: FILL_COPY.offer }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByRole('heading', { name: FILL_COPY.title })).toBeTruthy();
    expect(dialog.textContent).toContain(
      'Each message agents read in the past 30 days, read again from Gmail or Slack and kept.',
    );
    expect(dialog.textContent).toContain('8 messages: acme/gmail, 3; acme/slack, 5.');
    expect(dialog.textContent).toContain('It never copies a whole inbox or a whole Slack');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(asked(bridge, 'searchFillRun')).toHaveLength(0);
  });

  it(
    'yes reads a few at a time until it is filled, then indexes, says so in the board’s words, and is gone',
    SLOW,
    async () => {
      let filled = false;
      const onFilled = vi.fn();
      const bridge = bridgeWith({
        searchFill: () => ok(filled ? fillResult({ state: 'filled', messages: 0, accounts: [] }) : fillResult()),
        searchFillRun: (() => {
          const next = runs([{ read: 4 }, { read: 2, gone: 1 }, 'filled']);
          return (call: Call) => {
            const answer = next(call);
            if (answer.status === 'ok' && (answer.data as { state: string }).state === 'filled') filled = true;
            return answer;
          };
        })(),
        searchIndex: () => ok({ ran: true, busy: false }),
      });
      show(bridge, <FillOffer onFilled={onFilled} />);
      fireEvent.click(await screen.findByRole('button', { name: FILL_COPY.offer }));
      fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: FILL_COPY.yes }));
      await screen.findByText('Filled from the past 30 days: 7 messages read again and kept. 1 was no longer there.');
      expect(asked(bridge, 'searchFillRun')).toEqual([
        { kind: 'searchFillRun', limit: FILL_BATCH },
        { kind: 'searchFillRun', limit: FILL_BATCH },
        { kind: 'searchFillRun', limit: FILL_BATCH },
      ]);
      expect(asked(bridge, 'searchIndex')).toHaveLength(1);
      await waitFor(() => expect(onFilled).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(screen.queryByRole('button', { name: FILL_COPY.offer })).toBeNull());
    },
  );

  it('progress shows while it reads, and Stop leaves the rest for later', SLOW, async () => {
    let release: (() => void) | null = null;
    const next = runs([{ read: 3 }]);
    const bridge = bridgeWith({
      searchFill: () => ok(fillResult()),
      searchFillRun: (call) =>
        new Promise<CliResult>((resolve) => {
          release = () => resolve(next(call));
        }),
      searchIndex: () => ok({ ran: true, busy: false }),
    });
    show(bridge, <FillOffer />);
    fireEvent.click(await screen.findByRole('button', { name: FILL_COPY.offer }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: FILL_COPY.yes }));
    await screen.findByText(FILL_COPY.filling(0, 8));
    fireEvent.click(screen.getByRole('button', { name: FILL_COPY.stop }));
    await waitFor(() => expect(release).not.toBeNull());
    (release as unknown as () => void)();
    await screen.findByText(FILL_COPY.stopped(5));
    expect(asked(bridge, 'searchFillRun')).toHaveLength(1);
    // The offer stays, to go on where it stopped.
    await screen.findByRole('button', { name: FILL_COPY.offer });
  });

  it('a sign-in or a rate limit stops it with what waits, and the offer stays', SLOW, async () => {
    const bridge = bridgeWith({
      searchFill: () => ok(fillResult()),
      searchFillRun: () =>
        ok(
          fillResult({
            run: {
              ...NONE,
              waiting: [
                { alias: 'acme/gmail', reason: 'sign-in' },
                { alias: 'acme/slack', reason: 'busy' },
              ],
            },
          }),
        ),
    });
    show(bridge, <FillOffer />);
    fireEvent.click(await screen.findByRole('button', { name: FILL_COPY.offer }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: FILL_COPY.yes }));
    await screen.findByText(
      'acme/gmail needs signing in again; acme/slack asked to wait a moment: 8 messages wait. Fill from the past 30 days… goes on where it stopped.',
    );
    expect(asked(bridge, 'searchFillRun')).toHaveLength(1);
    expect(asked(bridge, 'searchIndex')).toHaveLength(0);
    await screen.findByRole('button', { name: FILL_COPY.offer });
  });

  // The security review of 2026-11-11 (M2): a run where any account waits ends the fill there, so an account that keeps
  // failing is never run again and again while the others read; the person goes on with the offer.
  it('any account that waits stops the fill after that run, even while another reads', SLOW, async () => {
    const bridge = bridgeWith({
      searchFill: () => ok(fillResult()),
      searchFillRun: () =>
        ok(
          fillResult({
            messages: 4,
            run: { ...NONE, read: 4, waiting: [{ alias: 'acme/gmail', reason: 'failed' }] },
          }),
        ),
      searchIndex: () => ok({ ran: true, busy: false }),
    });
    show(bridge, <FillOffer />);
    fireEvent.click(await screen.findByRole('button', { name: FILL_COPY.offer }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: FILL_COPY.yes }));
    await screen.findByText(
      '4 messages read again and kept. acme/gmail could not be read: 4 messages wait. Fill from the past 30 days… goes on where it stopped.',
    );
    expect(asked(bridge, 'searchFillRun')).toHaveLength(1);
    // What was read is made searchable all the same.
    expect(asked(bridge, 'searchIndex')).toHaveLength(1);
    await screen.findByRole('button', { name: FILL_COPY.offer });
  });

  it('a read whose capture could not keep it, and core’s problems, are said', SLOW, async () => {
    expect(
      readFill(fillResult({ run: { ...NONE, waiting: [{ alias: 'acme/slack', reason: 'not-kept' }] } }))?.run?.waiting,
    ).toEqual([{ alias: 'acme/slack', reason: 'not-kept' }]);
    const bridge = bridgeWith({
      searchFill: () => ok(fillResult()),
      searchFillRun: () =>
        ok(
          fillResult({
            run: { ...NONE, waiting: [{ alias: 'acme/slack', reason: 'not-kept' }] },
            problems: ['fill.json beside what Search keeps could not be read'],
          }),
        ),
    });
    show(bridge, <FillOffer />);
    fireEvent.click(await screen.findByRole('button', { name: FILL_COPY.offer }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: FILL_COPY.yes }));
    await screen.findByText(
      'acme/slack was read, but Search could not keep it: 8 messages wait. Fill from the past 30 days… goes on where it stopped. fill.json beside what Search keeps could not be read.',
    );
  });

  it('a refusal is said as core says it, as text', SLOW, async () => {
    const bridge = bridgeWith({
      searchFill: () => ok(fillResult()),
      searchFillRun: () =>
        failed('APPROVAL_REQUIRED', 'only a person can fill Search on this Mac', 'Do it in the <b>app</b>.', 10),
    });
    const { container } = show(bridge, <FillOffer />);
    fireEvent.click(await screen.findByRole('button', { name: FILL_COPY.offer }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: FILL_COPY.yes }));
    await screen.findByText('only a person can fill Search on this Mac Do it in the <b>app</b>.');
    expect(container.querySelector('b')).toBeNull();
    expect(asked(bridge, 'searchFillRun')).toHaveLength(1);
  });
});
