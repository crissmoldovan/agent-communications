import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BridgeProvider } from '../bridge-context.tsx';
import { ChangePreview } from '../components/ChangePreview.tsx';
import { TerminalResult } from '../components/TerminalResult.tsx';
import { UntrustedText } from '../components/UntrustedText.tsx';
import { COPY } from '../copy.ts';
import { AppDataProvider, useAppData } from '../data.tsx';
import type { Call, CliResult, Installation } from '../ipc.ts';
import { askFor } from '../navigation.tsx';
import { FIRST_RUN_COPY } from '../screens/FirstRun.tsx';
import { APPEARANCE_COPY } from '../screens/settings/AppearancePart.tsx';
import { LOOKS, STORAGE_KEY } from '../theme.ts';
import { cliKinds, createFakeBridge, EXAMPLE_INSTALLATION } from './fake-bridge.ts';
import { renderApp } from './render.tsx';

const ID = 'ap_0123456789ABCDEFGHJKMNPQRS';

/** Lets every pending promise settle, and React render what they set. */
async function settle(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe('the app before anything is installed', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('with no core launcher only First run shows and nothing runs until Install', async () => {
    const notInstalled: Installation = { ...EXAMPLE_INSTALLATION, installed: false, version: null, present: [] };
    const bridge = createFakeBridge({ installation: async () => notInstalled });
    renderApp(bridge);
    await settle();
    expect(screen.getByRole('heading', { name: FIRST_RUN_COPY.welcome })).toBeTruthy();
    expect(screen.getByRole('heading', { name: FIRST_RUN_COPY.install })).toBeTruthy();
    expect(screen.getByText(FIRST_RUN_COPY.stepOf(1, 2))).toBeTruthy();
    expect(screen.getByRole('button', { name: FIRST_RUN_COPY.installButton })).toBeTruthy();
    // No sections: only First run, under its strip.
    expect(document.querySelector('[data-slot="first-run-strip"]')).not.toBeNull();
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(screen.queryByText('Overview')).toBeNull();
    // And nothing runs, now or later: no CLI call, and no install until the person asks.
    await advance(60_000);
    expect(bridge.calls.filter((call) => call.command === 'cli')).toEqual([]);
    expect(bridge.calls.filter((call) => call.command === 'installTools')).toEqual([]);
  });
});

describe('the data the screens share', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('polls every 15 seconds while visible and stops when hidden', async () => {
    const bridge = createFakeBridge();
    renderApp(bridge);
    await settle();
    const count = (kind: Call['kind']) => cliKinds(bridge).filter((each) => each === kind).length;
    expect(count('approvalsPending')).toBe(1);
    expect(count('updateStatus')).toBe(1);
    expect(count('eventsStatus')).toBe(1);
    await advance(14_000);
    expect(count('approvalsPending')).toBe(1);
    await advance(1_000);
    expect(count('approvalsPending')).toBe(2);
    expect(count('updateStatus')).toBe(2);
    expect(count('eventsStatus')).toBe(2);
    // Hidden to the tray: nothing more runs.
    await act(async () => bridge.emit('window-visibility', { visible: false }));
    await advance(60_000);
    expect(count('approvalsPending')).toBe(2);
    // Shown again: at once, then every 15 seconds.
    await act(async () => bridge.emit('window-visibility', { visible: true }));
    await settle();
    expect(count('approvalsPending')).toBe(3);
    await advance(15_000);
    expect(count('approvalsPending')).toBe(4);
    // A document the browser hides counts as hidden too.
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    await advance(45_000);
    expect(count('approvalsPending')).toBe(4);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    await settle();
    expect(count('approvalsPending')).toBe(5);
    // A change the tray made, and the window's focus, each refresh at once.
    await act(async () => bridge.emit('data-changed', null));
    await settle();
    expect(count('approvalsPending')).toBe(6);
    await act(async () => window.dispatchEvent(new Event('focus')));
    await settle();
    expect(count('approvalsPending')).toBe(7);
  });

  it('a slow read holds back none of the others, and is not started again while it is out', async () => {
    // On the owner's busy Mac core's list of approvals took 3 to 30 seconds while the event service's status took a
    // tenth of a second, and the poll read none of them again until the slowest had answered (2026-11-16).
    const answers = createFakeBridge();
    let answerApprovals: (result: CliResult) => void = () => undefined;
    const bridge = createFakeBridge({
      cli: (call) =>
        call.kind === 'approvalsPending'
          ? new Promise<CliResult>((resolve) => (answerApprovals = resolve))
          : answers.cli(call),
    });
    renderApp(bridge);
    await settle();
    const count = (kind: Call['kind']) => cliKinds(bridge).filter((each) => each === kind).length;
    expect(count('approvalsPending')).toBe(1);
    expect(count('eventsStatus')).toBe(1);
    await advance(60_000);
    for (const kind of ['eventsStatus', 'updateStatus'] as const) expect(count(kind), kind).toBe(5);
    expect(count('approvalsPending')).toBe(1);
    // Once it answers, it is read again at its next turn.
    await act(async () => answerApprovals({ status: 'ok', exit: 0, data: [] }));
    await advance(15_000);
    expect(count('approvalsPending')).toBe(2);
    expect(count('eventsStatus')).toBe(6);
  });

  it('a slow read never puts back what a later one found gone', async () => {
    // The poll's read of the approvals is slow; meanwhile one is revoked, and a read after it finds it gone. When the
    // slow read answers at last, with the approval still in it, it is too late to count.
    const waiting = { approvalId: ID, kind: 'send', channel: 'gmail', state: 'pending' };
    let answerSlow: (result: CliResult) => void = () => undefined;
    let reads = 0;
    const answers = createFakeBridge();
    const bridge = createFakeBridge({
      cli: (call) => {
        if (call.kind !== 'approvalsPending') return answers.cli(call);
        reads += 1;
        if (reads === 1) return new Promise<CliResult>((resolve) => (answerSlow = resolve));
        return Promise.resolve({ status: 'ok', exit: 0, data: [] });
      },
    });
    const seen: { data: ReturnType<typeof useAppData> | null } = { data: null };
    function Probe() {
      seen.data = useAppData();
      return null;
    }
    render(
      <BridgeProvider bridge={bridge}>
        <AppDataProvider>
          <Probe />
        </AppDataProvider>
      </BridgeProvider>,
    );
    await settle();
    expect(reads).toBe(1);
    await act(async () => seen.data?.refresh('approvals'));
    expect(seen.data?.approvals).toEqual({ state: 'ready', value: [] });
    await act(async () => answerSlow({ status: 'ok', exit: 0, data: [waiting] }));
    await settle();
    expect(seen.data?.approvals).toEqual({ state: 'ready', value: [] });
  });

  it('polls only the reads this machine has: no events without its launcher', async () => {
    const bridge = createFakeBridge({
      installation: async () => ({ ...EXAMPLE_INSTALLATION, present: ['core', 'gmail'] }),
    });
    renderApp(bridge);
    await settle();
    await advance(15_000);
    expect(cliKinds(bridge).filter((kind) => kind === 'eventsStatus')).toEqual([]);
    expect(cliKinds(bridge).filter((kind) => kind === 'approvalsPending')).toHaveLength(2);
  });

  it("runs the doctors once at start, Gmail's never unasked", async () => {
    const bridge = createFakeBridge();
    renderApp(bridge);
    await settle();
    await advance(120_000);
    const doctors = bridge.calls
      .filter((call) => call.command === 'cli' && (call.args as Call).kind === 'doctor')
      .map((call) => (call.args as Extract<Call, { kind: 'doctor' }>).product)
      .sort();
    expect(doctors).toEqual(['core', 'events-daemon', 'resend', 'slack', 'whatsapp']);
  });

  it('runs a doctor that is not present never, even at start', async () => {
    const bridge = createFakeBridge({
      installation: async () => ({ ...EXAMPLE_INSTALLATION, present: ['core', 'slack'] }),
    });
    renderApp(bridge);
    await settle();
    const doctors = bridge.calls
      .filter((call) => call.command === 'cli' && (call.args as Call).kind === 'doctor')
      .map((call) => (call.args as Extract<Call, { kind: 'doctor' }>).product)
      .sort();
    expect(doctors).toEqual(['core', 'slack']);
  });

  it('a deep link opens Approvals with that id', async () => {
    const bridge = createFakeBridge();
    renderApp(bridge);
    await settle();
    expect(screen.getByRole('heading', { level: 1, name: 'Overview' })).toBeTruthy();
    await act(async () => bridge.emit('deep-link', { approvalId: ID }));
    await settle();
    expect(screen.getByRole('heading', { level: 1, name: 'Approvals' })).toBeTruthy();
    // The screen is handed the id: the shared data holds it until the screen clears it.
    let seen: string | null = null;
    function Probe() {
      seen = useAppData().deepLink?.approvalId ?? null;
      return null;
    }
    const launched = createFakeBridge({ takeDeepLink: async () => ({ approvalId: ID }) });
    render(
      <BridgeProvider bridge={launched}>
        <AppDataProvider>
          <Probe />
        </AppDataProvider>
      </BridgeProvider>,
    );
    await settle();
    expect(seen).toBe(ID);
  });

  it('a link that launched the app opens Approvals too', async () => {
    const bridge = createFakeBridge({ takeDeepLink: async () => ({ approvalId: ID }) });
    renderApp(bridge);
    await settle();
    expect(screen.getByRole('heading', { level: 1, name: 'Approvals' })).toBeTruthy();
  });
});

describe('the shell', () => {
  it('the sidebar has its sections in their groups (screens rework design §4): Today, Conversations, Automations, Agents, This Mac', async () => {
    renderApp(createFakeBridge());
    const navigation = await screen.findByRole('navigation', { name: 'Sections' });
    // Each section's name, as its label holds it: a count or a New tag beside it is not its name. The cog beside the
    // switcher is no section.
    const items = within(navigation)
      .getAllByRole('button')
      .flatMap((button) => button.querySelector('[data-slot="sidebar-item-label"]')?.textContent?.trim() ?? []);
    expect(items).toEqual([
      'Overview',
      'Active work',
      'Approvals',
      'Messages',
      'People',
      'Workflows',
      'Deliveries',
      'Projects',
      'Tools for agents',
      'Activity',
      'AI accounts',
      'Settings',
    ]);
    // Each opens its screen.
    fireEvent.click(within(navigation).getByRole('button', { name: 'Settings' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeTruthy();
    expect(within(navigation).getByRole('button', { name: 'Settings' }).getAttribute('aria-current')).toBe('page');
  });

  it("Settings → Appearance offers Soft, Black and white and Terminal, soft's two typefaces, every density and three modes", async () => {
    askFor({ screen: 'settings', section: 'appearance' });
    renderApp(createFakeBridge(), { screen: 'settings' });
    const part = await screen.findByRole('region', { name: APPEARANCE_COPY.title });
    const themes = Array.from(part.querySelectorAll('[data-theme-choice]')).map((button) => button.textContent?.trim());
    expect(themes).toEqual(['Soft', 'Black and white', 'Terminal']);
    // Under soft, its typeface (0.34.0): Inter or SF Pro.
    const faces = within(part).getByRole('group', { name: APPEARANCE_COPY.typeface });
    expect(
      within(faces)
        .getAllByRole('button')
        .map((button) => button.textContent?.trim()),
    ).toEqual(['Inter', 'SF Pro']);
    const densities = within(part).getByRole('group', { name: APPEARANCE_COPY.density });
    expect(within(densities).getAllByRole('button')).toHaveLength(5);
    const modes = within(part).getByRole('group', { name: APPEARANCE_COPY.mode });
    expect(
      within(modes)
        .getAllByRole('button')
        .map((button) => button.textContent?.trim()),
    ).toEqual(['Light', 'Dark', 'Same as this Mac']);
    // The defaults are chosen: soft in Inter, normal, the Mac's own mode.
    expect(within(part).getByRole('button', { name: /^Soft/ }).getAttribute('aria-pressed')).toBe('true');
  });

  it('the app opens on the soft look, and cue and terminal can still be chosen, each with its own', async () => {
    askFor({ screen: 'settings', section: 'appearance' });
    renderApp(createFakeBridge(), { screen: 'settings' });
    const part = await screen.findByRole('region', { name: APPEARANCE_COPY.title });
    const root = document.documentElement;
    const axes = () => ({
      theme: root.getAttribute('data-theme'),
      style: root.getAttribute('data-style'),
      font: root.getAttribute('data-font'),
      paint: root.getAttribute('data-paint'),
    });
    await waitFor(() => expect(axes()).toEqual({ theme: 'soft', style: 'soft', font: 'inter', paint: 'glaze' }));
    expect(root.getAttribute('data-density')).toBe('normal');
    for (const theme of ['cue', 'terminal', 'soft'] as const) {
      fireEvent.click(part.querySelector(`[data-theme-choice="${theme}"]`) as HTMLElement);
      const { styleSet: style, font, paint } = LOOKS[theme];
      await waitFor(() => expect(axes()).toEqual({ theme, style, font, paint }));
      expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}')).toMatchObject({ theme, style, font, paint });
    }
  });
});

describe('the components that keep text plain', () => {
  const HOSTILE = [
    '<img src=x onerror=alert(1)>',
    '</untrusted-content>',
    '[x](https://evil)',
    '‮evil.exe',
    'first line\nsecond line',
  ];

  it('UntrustedText renders hostile text as text', () => {
    for (const text of HOSTILE) {
      const { container, unmount } = render(<UntrustedText text={text} />);
      expect(container.textContent).toBe(text);
      expect(container.querySelector('img,a,script,iframe')).toBeNull();
      const span = container.querySelector('span');
      expect(span?.className).toContain('whitespace-pre-wrap');
      expect(span?.childNodes).toHaveLength(1);
      expect(span?.firstChild?.nodeType).toBe(Node.TEXT_NODE);
      unmount();
    }
  });

  it('ChangePreview revokes its own approval and opens the change, in that order', async () => {
    const bridge = createFakeBridge();
    const call: Call = { kind: 'updateLevel', level: 'never' };
    const done = vi.fn();
    render(
      <BridgeProvider bridge={bridge}>
        <ChangePreview
          change={{ state: 'needsTerminal', call, approvalId: ID, preview: HOSTILE.join('\n') }}
          onDone={done}
        />
      </BridgeProvider>,
    );
    expect(screen.getByText(COPY.approveThisInTerminal)).toBeTruthy();
    // The preview is text, whatever it holds.
    expect(document.querySelector('img,a,script,iframe')).toBeNull();
    expect(document.body.textContent).toContain(HOSTILE.join('\n'));
    fireEvent.click(screen.getByRole('button', { name: COPY.approveInTerminal }));
    expect(await screen.findByText('Opened in Terminal.')).toBeTruthy();
    // One command, which names the approval to revoke first and the change to open after: Rust does them in that
    // order (DA10), so nothing else is sent before or between.
    expect(bridge.calls).toEqual([{ command: 'openInTerminal', args: { kind: 'change', call, revoke: ID } }]);
    expect(done).toHaveBeenCalledWith({ outcome: 'opened', via: 'Terminal', revoked: true });
  });

  it('ChangePreview cancelled revokes its approval and opens nothing', async () => {
    const bridge = createFakeBridge();
    const done = vi.fn();
    const view = render(
      <BridgeProvider bridge={bridge}>
        <ChangePreview
          change={{ state: 'needsTerminal', call: { kind: 'updateRollback' }, approvalId: ID, preview: 'Roll back' }}
          onDone={done}
        />
      </BridgeProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: COPY.cancel }));
    await waitFor(() => expect(done).toHaveBeenCalledWith('cancelled'));
    // Through the command that revokes only an approval one of the app's own previews waits on.
    expect(bridge.calls).toEqual([{ command: 'revokePreview', args: ID }]);
    // Once handled, leaving it revokes nothing more.
    view.unmount();
    await new Promise((settled) => setTimeout(settled, 20));
    expect(bridge.calls).toHaveLength(1);
  });

  it('ChangePreview cancelled says so only when the revoke worked, and otherwise shows what went wrong', async () => {
    const answers = [
      { status: 'failed', exit: 75, code: 'TRANSIENT', message: 'the approvals store is busy', hint: 'Try again.' },
    ] as const;
    const bridge = createFakeBridge({ revokePreview: async () => answers[0] });
    const done = vi.fn();
    render(
      <BridgeProvider bridge={bridge}>
        <ChangePreview
          change={{ state: 'needsTerminal', call: { kind: 'updateRollback' }, approvalId: ID, preview: 'Roll back' }}
          onDone={done}
        />
      </BridgeProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: COPY.cancel }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('the approvals store is busy');
    expect(alert.textContent).toContain('Try again.');
    expect(done).not.toHaveBeenCalled();
    // The preview stays, to try again.
    expect(screen.getByRole('button', { name: COPY.cancel })).toBeTruthy();

    // A refusal from the app itself says so too.
    const refused = createFakeBridge({
      revokePreview: async () => {
        throw { code: 'APP_REFUSED', message: 'that approval is not one a preview of the app is waiting on' };
      },
    });
    const elsewhere = vi.fn();
    render(
      <BridgeProvider bridge={refused}>
        <ChangePreview
          change={{ state: 'needsTerminal', call: { kind: 'updateRollback' }, approvalId: ID, preview: 'Roll back' }}
          onDone={elsewhere}
        />
      </BridgeProvider>,
    );
    fireEvent.click(screen.getAllByRole('button', { name: COPY.cancel })[1] as HTMLElement);
    expect(await screen.findByText('that approval is not one a preview of the app is waiting on')).toBeTruthy();
    expect(elsewhere).not.toHaveBeenCalled();
  });

  it('ChangePreview left without Approve or Cancel, or replaced, revokes its own approval once', async () => {
    const OTHER = 'ap_ZZZZZZZZZZZZZZZZZZZZZZZZZZ';
    const bridge = createFakeBridge();
    const preview = (approvalId: string) => (
      <BridgeProvider bridge={bridge}>
        <StrictMode>
          <ChangePreview
            key={approvalId}
            change={{ state: 'needsTerminal', call: { kind: 'updateRollback' }, approvalId, preview: 'Roll back' }}
          />
        </StrictMode>
      </BridgeProvider>
    );
    const view = render(preview(ID));
    // StrictMode's rehearsal of an unmount is not one: nothing is revoked while it shows.
    await new Promise((settled) => setTimeout(settled, 20));
    expect(bridge.calls).toEqual([]);
    // Replaced by another preview: the first one's approval goes.
    view.rerender(preview(OTHER));
    await waitFor(() => expect(bridge.calls).toEqual([{ command: 'revokePreview', args: ID }]));
    // Left: the second's goes too, once.
    view.unmount();
    await waitFor(() =>
      expect(bridge.calls).toEqual([
        { command: 'revokePreview', args: ID },
        { command: 'revokePreview', args: OTHER },
      ]),
    );
    await new Promise((settled) => setTimeout(settled, 20));
    expect(bridge.calls).toHaveLength(2);

    // Approved in Terminal: Rust revoked it there, so leaving revokes nothing.
    const approved = createFakeBridge();
    const done = render(
      <BridgeProvider bridge={approved}>
        <ChangePreview
          change={{ state: 'needsTerminal', call: { kind: 'updateRollback' }, approvalId: ID, preview: 'Roll back' }}
        />
      </BridgeProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: COPY.approveInTerminal }));
    expect(await screen.findByText('Opened in Terminal.')).toBeTruthy();
    done.unmount();
    await new Promise((settled) => setTimeout(settled, 20));
    expect(approved.calls.map((call) => call.command)).toEqual(['openInTerminal']);
  });

  it('TerminalResult says the command was copied', () => {
    const { rerender } = render(
      <TerminalResult outcome={{ outcome: 'copied', reason: 'noTerminal', revoked: null }} />,
    );
    expect(
      screen.getByText('No terminal app was found. The command is copied: paste it into a terminal.'),
    ).toBeTruthy();
    rerender(<TerminalResult outcome={{ outcome: 'copied', reason: 'noSafeLine', revoked: true }} />);
    expect(
      screen.getByText('This command cannot be written as one safe line. Its words are copied as JSON.'),
    ).toBeTruthy();
    rerender(<TerminalResult outcome={{ outcome: 'opened', via: 'Windows Terminal', revoked: null }} />);
    expect(screen.getByText('Opened in Windows Terminal.')).toBeTruthy();
  });
});
