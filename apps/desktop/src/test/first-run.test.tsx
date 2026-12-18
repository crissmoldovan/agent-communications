/**
 * First run (screens rework design 2026-11-16 §9, board `first-run.html`): Install runs core's `install` in the app, its
 * progress a short list of steps as the frames say; Stop ends it by its id; where the app cannot run it, the exact
 * command it would run — Rust's, version and folder pins included — is shown to copy; either way the app notices by
 * itself that the tools are here, then asks to add Agent Comms to Claude Code on the approve card, then for the first
 * workspace through Add workspace's own journey. Every install here is the fake bridge's: nothing runs, nothing is
 * fetched.
 */
import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APPROVE_CARD_COPY } from '../components/ApproveCard.tsx';
import { COPY } from '../copy.ts';
import type { Call, CliResult, Installation, InstallOutcome, InstallProgress } from '../ipc.ts';
import { FIRST_RUN_COPY, NOTICE_EVERY_MS } from '../screens/FirstRun.tsx';
import { ADD_WORKSPACE_COPY } from '../screens/tenant/AddWorkspace.tsx';
import { createFakeBridge, EXAMPLE_INSTALLATION, FIRST_RUN_COMMAND } from './fake-bridge.ts';
import { renderApp } from './render.tsx';

const RUN = '0b7c9e2a-4d1f-4a3b-8c5d-6e7f8a9b0c1d';
const APPROVAL = 'ap_0123456789ABCDEFGHJKMNPQRS';
const PREVIEW = 'registers the core MCP server with claude-code as "agentcomms"';
const NOT_INSTALLED: Installation = { ...EXAMPLE_INSTALLATION, installed: false, version: null, present: [] };
const INSTALLED: Installation = { ...EXAMPLE_INSTALLATION, version: '0.37.0' };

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

const ok = (data: unknown): CliResult => ({ status: 'ok', exit: 0, data });

/**
 * A bridge whose install is held by the test — each frame it sends, and how it ends — and whose core answers adding
 * Agent Comms to Claude Code with a change to approve, then applies it once approved in the app.
 */
function heldInstall(options: { installed?: () => boolean; tenants?: () => unknown[] } = {}) {
  const held: { send: (progress: InstallProgress) => void; end: (outcome: InstallOutcome) => void } = {
    send: () => undefined,
    end: () => undefined,
  };
  const bridge = createFakeBridge(
    {
      installation: async () => (options.installed?.() === true ? INSTALLED : NOT_INSTALLED),
      installTools: (onProgress) => {
        held.send = (progress) => act(() => onProgress(progress));
        return {
          id: RUN,
          outcome: new Promise<InstallOutcome>((resolve) => {
            held.end = resolve;
          }),
        };
      },
      cli: async (call: Call) => {
        if (call.kind === 'mcpInstall')
          return { status: 'approvalPending', approvalId: APPROVAL, preview: PREVIEW, expiresAt: null };
        if (call.kind === 'mcpInstallApproved') return ok({ applied: true, restart: 'Restart claude-code to use it.' });
        if (call.kind === 'tenantsList') return ok(options.tenants?.() ?? []);
        return {
          status: 'failed',
          exit: 1,
          code: 'APP_NOT_BUILT',
          message: `no fixture answers ${call.kind}`,
          hint: null,
        };
      },
    },
    {},
  );
  return { bridge, held };
}

const steps = () => screen.getByRole('list', { name: FIRST_RUN_COPY.progress });
const stepState = (step: string) =>
  steps().querySelector(`[data-install-step="${step}"]`)?.getAttribute('data-state') ?? null;
const callsOf = (bridge: ReturnType<typeof createFakeBridge>, command: string) =>
  bridge.calls.filter((call) => call.command === command);
const cliCalls = (bridge: ReturnType<typeof createFakeBridge>) =>
  callsOf(bridge, 'cli').map((call) => call.args as Call);

/** Renders First run, and has the launcher appear: the tools noticed, Claude Code asked about. */
async function toolsHere(options: { tenants?: () => unknown[] } = {}) {
  let installed = false;
  const fake = heldInstall({ installed: () => installed, ...options });
  renderApp(fake.bridge);
  await settle();
  installed = true;
  await advance(NOTICE_EVERY_MS);
  await settle();
  return fake;
}

describe('First run', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // The app approves here on macOS only.
    vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('Install runs in the app: its steps as the frames say, and Stop ends it by its id', async () => {
    const { bridge, held } = heldInstall();
    renderApp(bridge);
    await settle();
    fireEvent.click(screen.getByRole('button', { name: FIRST_RUN_COPY.installButton }));
    await settle();
    expect(callsOf(bridge, 'installTools')).toHaveLength(1);
    expect(screen.getByText(FIRST_RUN_COPY.installing)).toBeTruthy();
    expect(stepState('fetch')).toBe('pending');

    held.send({ step: 'fetch', state: 'running' });
    expect(stepState('fetch')).toBe('running');
    expect(within(steps()).getByText(FIRST_RUN_COPY.steps.fetch.running)).toBeTruthy();
    // A later step done marks every one before it done; adding to Claude Code is not the install's.
    held.send({ step: 'check', state: 'done' });
    expect(['fetch', 'check', 'install', 'connect'].map(stepState)).toEqual(['done', 'done', 'pending', 'pending']);

    fireEvent.click(screen.getByRole('button', { name: FIRST_RUN_COPY.stop }));
    await settle();
    expect(callsOf(bridge, 'installToolsStop').map((call) => call.args)).toEqual([RUN]);
    await act(async () => held.end({ outcome: 'stopped' }));
    await settle();
    expect(screen.getByRole('button', { name: FIRST_RUN_COPY.installButton })).toBeTruthy();
    expect(screen.queryByRole('list', { name: FIRST_RUN_COPY.progress })).toBeNull();
    // Nothing was asked of core: adding to Claude Code waits for the tools.
    expect(cliCalls(bridge).filter((call) => call.kind === 'mcpInstall')).toEqual([]);
  });

  it('the tools noticed by itself, it asks to add Agent Comms to Claude Code on the approve card, then the workspace', async () => {
    const { bridge } = await toolsHere();
    expect(cliCalls(bridge).filter((call) => call.kind.startsWith('mcpInstall'))).toEqual([
      { kind: 'mcpInstall', client: 'claude-code', server: 'core' },
    ]);
    expect(screen.getByText(FIRST_RUN_COPY.toolsInstalled('0.37.0'))).toBeTruthy();
    expect(['fetch', 'check', 'install', 'connect'].map(stepState)).toEqual(['done', 'done', 'done', 'running']);
    const part = screen.getByRole('region', { name: FIRST_RUN_COPY.connect });
    expect(within(part).getByText(APPROVE_CARD_COPY.heading(FIRST_RUN_COPY.connectWhat))).toBeTruthy();
    // Core's own preview, the exact text it acts on, under Exact change.
    expect(part.textContent).toContain(PREVIEW);
    // Still First run: nothing is approved until Add it is pressed.
    expect(screen.queryByRole('button', { name: FIRST_RUN_COPY.next })).toBeNull();
    fireEvent.click(within(part).getByRole('button', { name: FIRST_RUN_COPY.addIt }));
    await settle();
    expect(cliCalls(bridge).filter((call) => call.kind === 'mcpInstallApproved')).toEqual([
      { kind: 'mcpInstallApproved', client: 'claude-code', server: 'core', approvalId: APPROVAL },
    ]);
    expect(screen.getByText(FIRST_RUN_COPY.installed('0.37.0'))).toBeTruthy();
    expect(['fetch', 'check', 'install', 'connect'].map(stepState)).toEqual(['done', 'done', 'done', 'done']);
    expect(within(steps()).getByText(`${FIRST_RUN_COPY.steps.fetch.done} 0.37.0`)).toBeTruthy();
    expect(screen.queryByRole('navigation')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: FIRST_RUN_COPY.next }));
    expect(screen.getByText(FIRST_RUN_COPY.stepOf(2, 2))).toBeTruthy();
    expect(screen.getByText(FIRST_RUN_COPY.toolsInstalled('0.37.0'))).toBeTruthy();
    expect(screen.getByRole('heading', { name: FIRST_RUN_COPY.workspace })).toBeTruthy();
    // Asked once: no second registration was prepared.
    expect(cliCalls(bridge).filter((call) => call.kind === 'mcpInstall')).toHaveLength(1);
  });

  it('Cancel on the card revokes it: not added, it can be added again, and First run goes on', async () => {
    const { bridge } = await toolsHere();
    const part = screen.getByRole('region', { name: FIRST_RUN_COPY.connect });
    fireEvent.click(within(part).getByRole('button', { name: APPROVE_CARD_COPY.cancel }));
    await settle();
    expect(callsOf(bridge, 'revokePreview').map((call) => call.args)).toEqual([APPROVAL]);
    expect(within(part).getByText(FIRST_RUN_COPY.notConnected)).toBeTruthy();
    expect(screen.getByRole('button', { name: FIRST_RUN_COPY.next })).toBeTruthy();
    fireEvent.click(within(part).getByRole('button', { name: FIRST_RUN_COPY.addIt }));
    await settle();
    expect(cliCalls(bridge).filter((call) => call.kind === 'mcpInstall')).toHaveLength(2);
    expect(within(part).getByText(APPROVE_CARD_COPY.heading(FIRST_RUN_COPY.connectWhat))).toBeTruthy();
  });

  it('declined at macOS’s prompt, Add it leaves the approval waiting: the card stays, nothing is revoked, and Add it again adds it', async () => {
    let installed = false;
    const fake = heldInstall({ installed: () => installed });
    const { cli } = fake.bridge;
    let asked = 0;
    // Rust answers the first Add it as macOS declined: nothing ran, and the app's record of the approval is kept.
    fake.bridge.cli = async (call) => {
      if (call.kind === 'mcpInstallApproved' && asked++ === 0)
        return {
          status: 'failed',
          exit: -1,
          code: 'APP_NOT_CONFIRMED',
          message: "Not done: macOS didn't confirm it was you.",
          hint: null,
        };
      return cli(call);
    };
    renderApp(fake.bridge);
    await settle();
    installed = true;
    await advance(NOTICE_EVERY_MS);
    await settle();
    const part = screen.getByRole('region', { name: FIRST_RUN_COPY.connect });
    fireEvent.click(within(part).getByRole('button', { name: FIRST_RUN_COPY.addIt }));
    await settle();
    expect(asked).toBe(1);
    expect(within(part).getByText(APPROVE_CARD_COPY.heading(FIRST_RUN_COPY.connectWhat))).toBeTruthy();
    expect(within(part).getByRole('alert').textContent).toContain("macOS didn't confirm it was you");
    expect(callsOf(fake.bridge, 'revokePreview')).toEqual([]);
    expect(screen.queryByRole('button', { name: FIRST_RUN_COPY.next })).toBeNull();
    fireEvent.click(within(part).getByRole('button', { name: FIRST_RUN_COPY.addIt }));
    await settle();
    expect(asked).toBe(2);
    expect(cliCalls(fake.bridge).filter((call) => call.kind === 'mcpInstallApproved')).toEqual([
      { kind: 'mcpInstallApproved', client: 'claude-code', server: 'core', approvalId: APPROVAL },
    ]);
    expect(screen.getByText(FIRST_RUN_COPY.installed('0.37.0'))).toBeTruthy();
    // Prepared once: the same approval was answered the second time.
    expect(cliCalls(fake.bridge).filter((call) => call.kind === 'mcpInstall')).toHaveLength(1);
  });

  it.each(['notFound', 'needsYes'] as const)(
    'ended %s, the exact command it would run is shown to copy, and the tools are still noticed',
    async (outcome) => {
      let installed = false;
      const { bridge, held } = heldInstall({ installed: () => installed });
      renderApp(bridge);
      await settle();
      fireEvent.click(screen.getByRole('button', { name: FIRST_RUN_COPY.installButton }));
      await settle();
      await act(async () => held.end({ outcome, command: FIRST_RUN_COMMAND }));
      await settle();
      const shown = document.querySelector('[data-slot="install-command"]') as HTMLElement;
      // Rust's command, core pinned and the folder pins with it: never the README's unpinned line.
      expect(within(shown).getByText(FIRST_RUN_COMMAND)).toBeTruthy();
      expect(shown.textContent).toContain('@0.37.0 install --json --config-dir ');
      expect(shown.textContent).not.toContain('mcp install');
      expect(screen.getByText(FIRST_RUN_COPY.waiting)).toBeTruthy();
      fireEvent.click(within(shown).getByRole('button', { name: COPY.copy }));
      await settle();
      expect(callsOf(bridge, 'copyText').map((call) => call.args)).toEqual([FIRST_RUN_COMMAND]);
      // Nothing is run again by itself: one install, the person's.
      await advance(NOTICE_EVERY_MS * 3);
      expect(callsOf(bridge, 'installTools')).toHaveLength(1);
      installed = true;
      await advance(NOTICE_EVERY_MS);
      await settle();
      expect(document.querySelector('[data-slot="install-command"]')).toBeNull();
      expect(screen.getByRole('region', { name: FIRST_RUN_COPY.connect })).toBeTruthy();
    },
  );

  it("a failure's message is core's, drawn as text; Try again runs it again", async () => {
    const { bridge, held } = heldInstall();
    renderApp(bridge);
    await settle();
    fireEvent.click(screen.getByRole('button', { name: FIRST_RUN_COPY.installButton }));
    await settle();
    const line = '<img src=x onerror="alert(1)"> nothing was installed';
    await act(async () => held.end({ outcome: 'failed', exit: 1, line }));
    await settle();
    expect(screen.getByText(FIRST_RUN_COPY.failed)).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain(line);
    expect(document.querySelector('img')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: FIRST_RUN_COPY.tryAgain }));
    await settle();
    expect(callsOf(bridge, 'installTools')).toHaveLength(2);
  });

  it("the first workspace is Add workspace's journey, at the way chosen; closed with none it is step 2 again", async () => {
    let tenants: unknown[] = [];
    const { bridge } = await toolsHere({ tenants: () => tenants });
    // Installed elsewhere, at a terminal: noticed without an Install here.
    expect(callsOf(bridge, 'installTools')).toHaveLength(0);
    fireEvent.click(
      within(screen.getByRole('region', { name: FIRST_RUN_COPY.connect })).getByRole('button', {
        name: FIRST_RUN_COPY.addIt,
      }),
    );
    await settle();
    fireEvent.click(screen.getByRole('button', { name: FIRST_RUN_COPY.next }));
    fireEvent.click(screen.getByRole('button', { name: new RegExp(ADD_WORKSPACE_COPY.emptyChoice) }));
    await settle();
    const journey = screen.getByRole('dialog', { name: ADD_WORKSPACE_COPY.title });
    // At an empty one's own question: how to start was answered on First run.
    expect(within(journey).getAllByText(ADD_WORKSPACE_COPY.emptyName).length).toBeGreaterThan(0);
    expect(within(journey).queryByText(ADD_WORKSPACE_COPY.howTitle)).toBeNull();
    fireEvent.click(within(journey).getByRole('button', { name: 'Close' }));
    await settle();
    expect(screen.queryByRole('dialog', { name: ADD_WORKSPACE_COPY.title })).toBeNull();
    expect(screen.getByRole('heading', { name: FIRST_RUN_COPY.workspace })).toBeTruthy();
    expect(screen.queryByRole('navigation')).toBeNull();

    // With a workspace there, closing it opens the app.
    tenants = [{ word: 'acme', label: 'Acme Studio', hasProfile: false, accounts: [] }];
    fireEvent.click(screen.getByRole('button', { name: new RegExp(ADD_WORKSPACE_COPY.fromFile) }));
    await settle();
    const again = screen.getByRole('dialog', { name: ADD_WORKSPACE_COPY.title });
    expect(within(again).getByText(ADD_WORKSPACE_COPY.steps.pick)).toBeTruthy();
    fireEvent.click(within(again).getByRole('button', { name: 'Close' }));
    await settle();
    expect(screen.queryByRole('heading', { name: FIRST_RUN_COPY.welcome })).toBeNull();
  });

  it('Folders › is Settings, and back again the install is shown as it stands', async () => {
    const { bridge, held } = heldInstall();
    renderApp(bridge);
    await settle();
    fireEvent.click(screen.getByRole('button', { name: FIRST_RUN_COPY.installButton }));
    await settle();
    held.send({ step: 'fetch', state: 'done' });
    fireEvent.click(screen.getByRole('button', { name: FIRST_RUN_COPY.folders }));
    await settle();
    expect(screen.queryByRole('heading', { name: FIRST_RUN_COPY.welcome })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: COPY.back }));
    await settle();
    expect(screen.getByText(FIRST_RUN_COPY.installing)).toBeTruthy();
    expect(stepState('fetch')).toBe('done');
    expect(callsOf(bridge, 'installTools')).toHaveLength(1);
  });
});
