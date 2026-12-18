/*
 * Settings › Integrations › Agent sessions (native sessions design 2026-11-21 §9.4, board `native-sessions.html` states
 * `#settings` and `#settings-check`): the Start sessions switch, Programs, Running now, Limits and the folders a session
 * may work in; no Claude Stream row. The answers are the event service's builders' shapes (`agent-sessions.ts`,
 * `native-programs.ts`, `native-session-control.ts`), made up: no program runs and nothing reaches a relay.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { INTEGRATIONS_COPY, INTEGRATIONS_HELP } from '../components/Integrations.tsx';
import type { Bridge, Call } from '../ipc.ts';
import { askFor } from '../navigation.tsx';
import { createFakeBridge, failed } from './fake-bridge.ts';
import { renderApp } from './render.tsx';
import { LINEAR } from './rule-editor-bridge.ts';

// The app acts as the person only on macOS, which attests it; elsewhere each setup is offered at the terminal. These
// tests run as macOS unless one says otherwise.
const platform = vi.hoisted(() => ({ mac: true }));
vi.mock('../platform.ts', () => ({ isMac: () => platform.mac }));
afterEach(() => {
  platform.mac = true;
});

/** The relay's part while Claude Stream is off (design 2026-11-19 §4): kept, never read. */
const RELAY_OFF = {
  found: false,
  home: null,
  source: null,
  url: null,
  ready: false,
  version: null,
  allowedRoots: null,
  rootsIgnored: null,
  addFoldersLink: null,
  problem: 'CLAUDE_STREAM_OFF',
};

const LIMITS = {
  turnsPerWorkflowHour: 6,
  turnsPerHour: 20,
  turnsAtOnce: 3,
  turnsPerSenderHour: 3,
  waitingMax: 5,
  turnMinutes: 20,
};

/** `integration show agent-sessions` from an event service with native sessions: Claude Code as `claude` says. */
function shown(claude: { version: string | null; status: string; signedIn?: boolean | null }, on = true) {
  return {
    integration: 'agent-sessions',
    settings: {
      relayHome: null,
      relayPort: null,
      allowedFolders: ['/example/home/work/acme-site', '/example/home/code'],
    },
    relay: RELAY_OFF,
    waiting: 0,
    programs: [
      { id: 'claude', signedIn: true, checked: ['2.1.311'], ...claude },
      { id: 'codex', version: null, signedIn: null, status: 'not-offered', checked: [] },
    ],
    startSessions: on ? 'on' : 'off',
    limits: LIMITS,
    turnsThisHour: 4,
  };
}

const RUNNING = '0f8fad5b-d9cb-469f-a165-70867728950e';
const WAITING = '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d';
const ENDED = '2b3c4d5e-6f7a-4b2c-9d3e-4f5a6b7c8d9e';

/** A started session as `sessions started` lists it. */
function session(id: string, more: Record<string, unknown>) {
  return {
    id,
    workflow: 'client-asks',
    version: 5,
    run: 'wfr_0123456789abcdefghjkmnpqrs',
    workspace: 'acme',
    project: 'acme-site',
    worktree: '/example/home/work/acme-site-wt/ns-4f2a91c0',
    worktreeKind: 'detached',
    mode: 'manual',
    state: 'ready',
    reason: null,
    senderVerified: true,
    turns: 1,
    running: false,
    lastOutcome: null,
    handedOver: false,
    waiting: 0,
    turnStartedAt: null,
    ...more,
  };
}

const STARTED = {
  sessions: [
    session(RUNNING, { running: true, turnStartedAt: '2026-11-21T03:00:00.000Z' }),
    // Started by a rule's folder target, with no run (native sessions §5.1): shown all the same, by its workflow.
    session(WAITING, {
      project: 'billing-tool',
      worktree: '/example/home/code/billing-tool-wt/ns-9a8b7c6d',
      waiting: 1,
      run: null,
    }),
    // Ended, and one handed over with an item still waiting: neither is running now.
    session(ENDED, { state: 'ended', lastOutcome: 'completed' }),
    session('3c4d5e6f-7a8b-4c3d-8e4f-5a6b7c8d9e0f', { handedOver: true, state: 'handed-over', waiting: 1 }),
  ],
  more: false,
};

/** Who Claude is signed in as, on the person's own check: a made-up person. */
const AI_LIST = {
  accounts: [
    { id: 'claude', kind: 'subscription', hasCredential: true, in: 'all', identity: { email: 'jo@example.com' } },
    { id: 'codex', kind: 'subscription', hasCredential: true, in: 'all', identity: { via: 'chatgpt' } },
  ],
};

function sessionsBridge(
  options: {
    readonly claude?: { version: string | null; status: string; signedIn?: boolean | null };
    readonly version?: string;
    readonly handlers?: Partial<Bridge>;
    readonly integrationShow?: unknown;
  } = {},
) {
  let on = false;
  return createFakeBridge(options.handlers ?? {}, {
    version: options.version ?? '0.37.0',
    judgesList: [],
    eventsAiList: AI_LIST,
    eventsSessionsStarted: STARTED,
    eventsSessionStop: (call: Call) => ({
      session: (call as Extract<Call, { kind: 'eventsSessionStop' }>).session,
      stopped: true,
    }),
    integrationSessionsOn: () => {
      on = true;
      return { startSessions: 'on', limits: LIMITS };
    },
    integrationSessionsOff: () => {
      on = false;
      return { startSessions: 'off', limits: LIMITS };
    },
    integrationAllowFolder: { integration: 'agent-sessions' },
    integrationShow: (call: Call) =>
      (call as Extract<Call, { kind: 'integrationShow' }>).integration === 'linear'
        ? LINEAR.disconnected
        : (options.integrationShow ?? shown(options.claude ?? { version: '2.1.311', status: 'ready' }, on)),
  });
}

/** Settings, opened at Integrations as the rule editor's link opens it. */
function renderAtIntegrations(bridge: Bridge) {
  askFor({ screen: 'settings', section: 'integrations' });
  return renderApp(bridge, { screen: 'settings' });
}

async function page(): Promise<HTMLElement> {
  return screen.findByRole('region', { name: INTEGRATIONS_COPY.sessions });
}

const cliKinds = (bridge: { calls: { command: string; args: unknown }[] }) =>
  bridge.calls.filter((each) => each.command === 'cli').map((each) => (each.args as Call).kind);

const group = (inside: HTMLElement, name: string) => within(inside).findByRole('region', { name });

describe('Settings › Integrations › Agent sessions', () => {
  it('shows the switch, the programs, what runs now, the limits and the folders, and no Claude Stream row', async () => {
    const bridge = sessionsBridge();
    renderAtIntegrations(bridge);
    const sessions = await page();
    const programs = await within(sessions).findByRole('region', { name: INTEGRATIONS_COPY.programs });
    // Claude Code: its version and who it is signed in as, and its chip.
    const claude = await waitFor(() => {
      const row = programs.querySelector<HTMLElement>('[data-program="claude"]');
      if (row === null || !(row.textContent ?? '').includes('jo@example.com')) throw new Error('not drawn yet');
      return row;
    });
    expect(claude.textContent).toContain('2.1.311 · jo@example.com');
    expect(claude.textContent).toContain(INTEGRATIONS_COPY.ready);
    expect(within(claude).getByRole('button', { name: INTEGRATIONS_COPY.moreClaude })).toBeTruthy();
    // Codex: not offered yet, and why behind its ⓘ; never who it is signed in as.
    const codex = programs.querySelector<HTMLElement>('[data-program="codex"]') as HTMLElement;
    expect(codex.textContent).toContain(INTEGRATIONS_COPY.notOffered);
    expect(within(codex).getByRole('button', { name: INTEGRATIONS_COPY.whyCodex })).toBeTruthy();
    expect(codex.textContent).not.toContain('chatgpt');
    // No version not checked: no banner.
    expect(sessions.querySelector('[data-slot="not-checked"]')).toBeNull();
    // The switch, on, as the event service says.
    expect(within(sessions).getByRole('switch', { name: INTEGRATIONS_COPY.startSessionsName })).toBeTruthy();

    // Running now: the session with a turn running, and the one with a turn waiting; neither the ended nor the handed over.
    const running = await group(sessions, INTEGRATIONS_COPY.running);
    await waitFor(() => expect(running.querySelectorAll('[data-started-session]')).toHaveLength(2));
    const working = running.querySelector<HTMLElement>(`[data-started-session="${RUNNING}"]`) as HTMLElement;
    expect(working.textContent).toContain('acme-site · ns-4f2a91c0');
    expect(working.textContent).toContain('Claude Code · client-asks · since');
    expect(working.textContent).toContain(INTEGRATIONS_COPY.working);
    expect(within(working).getByRole('button', { name: INTEGRATIONS_COPY.stop })).toBeTruthy();
    const waiting = running.querySelector<HTMLElement>(`[data-started-session="${WAITING}"]`) as HTMLElement;
    expect(waiting.textContent).toContain('Claude Code · client-asks · 1 waiting');
    expect(waiting.textContent).toContain(INTEGRATIONS_COPY.waiting);
    expect(within(waiting).queryByRole('button', { name: INTEGRATIONS_COPY.stop })).toBeNull();
    expect(within(waiting).getByRole('button', { name: INTEGRATIONS_COPY.openWork })).toBeTruthy();

    // Limits: at once, each turn, this hour, from one sender.
    const limits = await group(sessions, INTEGRATIONS_COPY.limits);
    const limit = (key: string) => limits.querySelector(`[data-limit="${key}"]`)?.textContent;
    expect(limit('at-once')).toBe(`${INTEGRATIONS_COPY.atOnce}3 turns`);
    expect(limit('each-turn')).toBe(`${INTEGRATIONS_COPY.eachTurn}Up to 20 minutes`);
    expect(limit('this-hour')).toBe(`${INTEGRATIONS_COPY.thisHour}4 of 20 turns`);
    expect(limit('one-sender')).toBe(`${INTEGRATIONS_COPY.fromOneSender}3 turns an hour`);

    // The folders a session may work in, the person's own list, with Allow a folder….
    const folders = await group(sessions, INTEGRATIONS_COPY.allowed);
    expect(
      [...folders.querySelectorAll<HTMLElement>('[data-session-folder]')].map((each) => each.dataset.sessionFolder),
    ).toEqual(['/example/home/work/acme-site', '/example/home/code']);
    expect(within(folders).getByRole('button', { name: INTEGRATIONS_COPY.allowFolder })).toBeTruthy();

    // No Claude Stream row, and nothing of the relay.
    for (const gone of ['Claude Stream', 'claude-stream', 'CLAUDE_STREAM_OFF', 'Found at', 'relay'])
      expect(sessions.textContent).not.toContain(gone);
    expect(within(sessions).queryByRole('textbox')).toBeNull();
    // Explanations are the ⓘ's and Settings' help, not lines on the page (screen text design T3).
    expect(within(sessions).getByRole('button', { name: INTEGRATIONS_COPY.about })).toBeTruthy();
    expect(sessions.textContent).not.toContain(INTEGRATIONS_COPY.aboutText);
    expect(sessions.textContent).not.toContain(INTEGRATIONS_COPY.codexWhy);
    expect(INTEGRATIONS_HELP.lines.join(' ')).toContain('A session you open yourself keeps access to everything.');
    // The rail says the part is ready.
    expect(document.querySelector('[data-part="integrations"]')?.textContent).toContain(INTEGRATIONS_COPY.ready);
    // Nothing was changed by looking.
    expect(cliKinds(bridge)).not.toContain('integrationSessionsOff');
    expect(bridge.calls.some((each) => each.command === 'sessionsOn')).toBe(false);
  });

  it('a version not checked is the page’s one banner, with Updates ›, and the rail says 1', async () => {
    const bridge = sessionsBridge({ claude: { version: '2.1.320', status: 'not-checked', signedIn: null } });
    renderAtIntegrations(bridge);
    const sessions = await page();
    const banner = await waitFor(() => {
      const found = sessions.querySelector<HTMLElement>('[data-slot="not-checked"]');
      if (found === null) throw new Error('no banner yet');
      return found;
    });
    expect(banner.textContent).toContain('Claude Code 2.1.320 isn’t checked yet, so no Claude Code session starts.');
    expect(sessions.querySelectorAll('[data-slot="not-checked"]')).toHaveLength(1);
    const claude = sessions.querySelector<HTMLElement>('[data-program="claude"]') as HTMLElement;
    expect(claude.textContent).toContain(INTEGRATIONS_COPY.notChecked);
    // What the chip means is its hover: the versions sessions start on.
    expect(claude.querySelector('[data-slot="row-say"]')?.textContent).toContain('Sessions start on 2.1.311 only');
    expect(document.querySelector('[data-part="integrations"]')?.textContent).toContain('1');
    // Updates › opens Settings' Updates.
    fireEvent.click(within(banner).getByRole('button', { name: INTEGRATIONS_COPY.updates }));
    await waitFor(() =>
      expect(document.querySelector('[data-part-shown]')?.getAttribute('data-part-shown')).toBe('updates'),
    );
  });

  it('each other state of Claude Code is its chip: not signed in, not on this Mac', async () => {
    for (const [claude, words] of [
      [{ version: '2.1.311', status: 'not-signed-in', signedIn: false }, INTEGRATIONS_COPY.notSignedIn],
      [{ version: null, status: 'not-on-this-mac', signedIn: null }, INTEGRATIONS_COPY.notOnThisMac],
    ] as const) {
      const { unmount } = renderAtIntegrations(sessionsBridge({ claude }));
      const sessions = await page();
      await waitFor(() => expect(sessions.querySelector('[data-program="claude"]')?.textContent).toContain(words));
      expect(sessions.querySelector('[data-slot="not-checked"]')).toBeNull();
      unmount();
    }
  });

  it('Claude Code on this Mac but in a folder Agent Comms won’t trust: its own chip, why behind its ⓘ', async () => {
    renderAtIntegrations(sessionsBridge({ claude: { version: null, status: 'not-trusted', signedIn: null } }));
    const sessions = await page();
    const claude = await waitFor(() => {
      const found = sessions.querySelector<HTMLElement>('[data-program="claude"]');
      expect(found?.textContent).toContain(INTEGRATIONS_COPY.notTrusted);
      return found as HTMLElement;
    });
    expect(claude.textContent).not.toContain(INTEGRATIONS_COPY.notOnThisMac);
    expect(within(claude).getByRole('button', { name: INTEGRATIONS_COPY.whyNotTrusted })).toBeTruthy();
    // The why is the ⓘ's, not a line on the page.
    expect(claude.textContent).not.toContain(INTEGRATIONS_COPY.notTrustedWhy);
  });

  it('Start sessions on is the person’s act behind macOS’s prompt, never a cli call; off is one, applied at once', async () => {
    const bridge = sessionsBridge();
    // Off, as it starts.
    renderAtIntegrations(bridge);
    const sessions = await page();
    const toggle = await within(sessions).findByRole('switch', { name: INTEGRATIONS_COPY.startSessionsName });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(toggle);
    await waitFor(() => expect(bridge.calls.filter((each) => each.command === 'sessionsOn')).toHaveLength(1));
    expect(cliKinds(bridge)).not.toContain('integrationSessionsOn');
    await waitFor(() =>
      expect(
        within(sessions)
          .getByRole('switch', { name: INTEGRATIONS_COPY.startSessionsName })
          .getAttribute('aria-checked'),
      ).toBe('true'),
    );
    fireEvent.click(within(sessions).getByRole('switch', { name: INTEGRATIONS_COPY.startSessionsName }));
    await waitFor(() => expect(cliKinds(bridge)).toContain('integrationSessionsOff'));
    expect(bridge.calls.filter((each) => each.command === 'sessionsOn')).toHaveLength(1);
  });

  it('a prompt macOS did not confirm turns nothing on, in its one line', async () => {
    const bridge = sessionsBridge({
      handlers: {
        async sessionsOn() {
          return failed('APP_NOT_CONFIRMED', 'Not done: macOS didn’t confirm it was you.');
        },
      },
    });
    renderAtIntegrations(bridge);
    const sessions = await page();
    fireEvent.click(await within(sessions).findByRole('switch', { name: INTEGRATIONS_COPY.startSessionsName }));
    await within(sessions).findByText('Not done: macOS didn’t confirm it was you.');
    expect(
      within(sessions).getByRole('switch', { name: INTEGRATIONS_COPY.startSessionsName }).getAttribute('aria-checked'),
    ).toBe('false');
  });

  it('on Windows and Linux, Start sessions on is done in Terminal, and the app runs nothing', async () => {
    platform.mac = false;
    const bridge = sessionsBridge();
    renderAtIntegrations(bridge);
    const sessions = await page();
    fireEvent.click(await within(sessions).findByRole('switch', { name: INTEGRATIONS_COPY.startSessionsName }));
    fireEvent.click(await within(sessions).findByRole('button', { name: 'Do it in Terminal' }));
    await waitFor(() =>
      expect(bridge.calls.filter((each) => each.command === 'openInTerminal').map((each) => each.args)).toEqual([
        { kind: 'atTerminal', call: { kind: 'integrationSessionsOn' } },
      ]),
    );
    expect(bridge.calls.some((each) => each.command === 'sessionsOn')).toBe(false);
  });

  it('on a Mac, macOS’s prompt is the only way: a refusal as unattested is said, and no terminal is offered', async () => {
    const refusing = sessionsBridge({
      handlers: {
        async sessionsOn() {
          return failed('APPROVAL_REQUIRED', 'turning sessions on, or raising a limit, is yours at your terminal');
        },
      },
    });
    renderAtIntegrations(refusing);
    const sessions = await page();
    fireEvent.click(await within(sessions).findByRole('switch', { name: INTEGRATIONS_COPY.startSessionsName }));
    await within(sessions).findByText('turning sessions on, or raising a limit, is yours at your terminal');
    expect(within(sessions).queryByRole('button', { name: 'Do it in Terminal' })).toBeNull();
    expect(refusing.calls.filter((each) => each.command === 'sessionsOn')).toHaveLength(1);
    expect(refusing.calls.some((each) => each.command === 'openInTerminal')).toBe(false);
  });

  it('Stop ends the running turn at once, and the button spins while it does', async () => {
    let finish: () => void = () => undefined;
    const answers = sessionsBridge();
    const slow = createFakeBridge({
      async cli(call: Call) {
        if (call.kind === 'eventsSessionStop')
          await new Promise<void>((resolve) => {
            finish = resolve;
          });
        return answers.cli(call);
      },
    });
    renderAtIntegrations(slow);
    const sessions = await page();
    const running = await group(sessions, INTEGRATIONS_COPY.running);
    const stop = await within(running).findByRole('button', { name: INTEGRATIONS_COPY.stop });
    fireEvent.click(stop);
    await waitFor(() =>
      expect(
        slow.calls
          .filter((each) => each.command === 'cli' && (each.args as Call).kind === 'eventsSessionStop')
          .map((each) => each.args),
      ).toEqual([{ kind: 'eventsSessionStop', session: RUNNING }]),
    );
    // Still there, and loading rather than gone or disabled.
    const spinning = within(running).getByRole('button', { name: INTEGRATIONS_COPY.stop });
    expect(spinning.getAttribute('aria-busy')).toBe('true');
    finish();
    await waitFor(() =>
      expect(within(running).getByRole('button', { name: INTEGRATIONS_COPY.stop }).getAttribute('aria-busy')).not.toBe(
        'true',
      ),
    );
  });

  it('Allow a folder… adds the folder chosen in this Mac’s dialog to the person’s list', async () => {
    const bridge = sessionsBridge({
      handlers: {
        async pickFolder() {
          return '/example/home/notes';
        },
      },
    });
    renderAtIntegrations(bridge);
    const folders = await group(await page(), INTEGRATIONS_COPY.allowed);
    fireEvent.click(await within(folders).findByRole('button', { name: INTEGRATIONS_COPY.allowFolder }));
    await waitFor(() =>
      expect(
        bridge.calls
          .filter((each) => each.command === 'cli' && (each.args as Call).kind === 'integrationAllowFolder')
          .map((each) => each.args),
      ).toEqual([{ kind: 'integrationAllowFolder', folder: '/example/home/notes' }]),
    );
  });

  it('an event service before native sessions: its folders alone, and no switch', async () => {
    const older = {
      integration: 'agent-sessions',
      settings: { relayHome: null, relayPort: null, allowedFolders: ['/example/home/work'] },
      relay: RELAY_OFF,
      waiting: 0,
    };
    const bridge = sessionsBridge({ integrationShow: older });
    renderAtIntegrations(bridge);
    const sessions = await page();
    await waitFor(() => expect(sessions.querySelector('[data-session-folder="/example/home/work"]')).not.toBeNull());
    expect(within(sessions).queryByRole('switch')).toBeNull();
    expect(within(sessions).queryByRole('region', { name: INTEGRATIONS_COPY.programs })).toBeNull();
    expect(cliKinds(bridge)).not.toContain('eventsSessionsStarted');
    expect(sessions.textContent).not.toContain('Claude Stream');
  });

  it('holds no Linear: each workspace has its own', async () => {
    renderAtIntegrations(sessionsBridge());
    const sessions = await page();
    expect(within(sessions).queryByRole('region', { name: 'Linear' })).toBeNull();
    expect(sessions.textContent).not.toContain('Connect Linear');
  });

  it('before 0.33.0 the part says what it needs, and reads nothing', async () => {
    const bridge = sessionsBridge({ version: '0.32.0' });
    renderAtIntegrations(bridge);
    const sessions = await page();
    await within(sessions).findByText('Update agent-communications to use this');
    expect(sessions.textContent).toContain('Needs 0.33.0 or later; this machine has 0.32.0.');
    expect(cliKinds(bridge)).not.toContain('integrationShow');
  });

  it('Anthropic’s key is on AI accounts, and Linear’s is never a row there', async () => {
    const bridge = createFakeBridge(
      {
        async providerKeySet(provider) {
          return { status: 'ok', exit: 0, data: { provider, hasKey: true, judges: 0 } };
        },
      },
      {
        version: '0.37.0',
        judgesList: [],
        eventsAiList: {
          accounts: [
            { id: 'openrouter', kind: 'key', hasCredential: true, in: [] },
            { id: 'anthropic', kind: 'key', hasCredential: false, in: [] },
            // Not an AI account: the app passes over a row like it, should a list ever name one.
            { id: 'linear', kind: 'key', hasCredential: true, in: [] },
          ],
        },
      },
    );
    renderApp(bridge, { screen: 'ai-accounts' });
    // An account with no key yet is offered by + Add (AI accounts' journey), not listed.
    await waitFor(() => {
      if (document.querySelector('[data-ai-row="openrouter"]') === null) throw new Error('no list yet');
    });
    expect(document.querySelector('[data-ai-row="anthropic"]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add an AI account…' }));
    const journey = await screen.findByRole('dialog', { name: 'Add an AI account' });
    fireEvent.click(journey.querySelector('[data-choice="anthropic"]') as HTMLElement);
    fireEvent.click(within(journey).getByRole('button', { name: 'Next' }));
    const field = (await within(journey).findByLabelText('Anthropic key')) as HTMLInputElement;
    field.value = 'fake-anthropic-key';
    fireEvent.click(within(journey).getByRole('button', { name: 'Save it' }));
    await waitFor(() =>
      expect(bridge.calls.filter((each) => each.command === 'providerKeySet').map((each) => each.args)).toEqual([
        ['anthropic', 'fake-anthropic-key'],
      ]),
    );
    expect(field.value).toBe('');
    expect(document.querySelector('[data-ai-row="linear"]')).toBeNull();
    expect(document.querySelector('[data-tenant-row="linear"]')).toBeNull();
  });
});
