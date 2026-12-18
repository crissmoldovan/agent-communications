import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Screen } from '../copy.ts';
import { COPY } from '../copy.ts';
import { GATES, supports } from '../gates.ts';
import { cliKinds, createFakeBridge, EXAMPLE_INSTALLATION } from './fake-bridge.ts';
import { renderApp } from './render.tsx';

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** Each section's row, by its name: a "New" beside it, for a section new in this release, until it has been opened. */
const LABELS: Partial<Record<Screen, string | RegExp>> = {
  // AI accounts (workspaces design §12), with its "New" tag, first in This Mac.
  'ai-accounts': /^AI accounts( ?New)?$/,
  overview: 'Overview',
  'active-work': /^Active work/,
  messages: /^Messages( ?New)?$/,
  // People (0.35.0), with its "New" tag, whose space is a screen reader's; Search has no row of its own: it is
  // Messages' second part.
  people: /^People( ?New)?$/,
  // Projects (0.36.0), with its "New" tag.
  projects: /^Projects( ?New)?$/,
  search: /^Messages( ?New)?$/,
  // Its button's name, with its "New" tag (0.32.0).
  connections: /^Tools for agents( ?New)?$/,
  approvals: 'Approvals',
  activity: 'Activity',
  // Workflows (0.36.0), a screen of its own since 0.37 test round 3, with its "New" tag.
  workflows: /^Workflows( ?New)?$/,
  // Deliveries (0.37 test round 3, spec §5.1): Automations' other one; Judges is the workspace's AI part.
  deliveries: 'Deliveries',
  settings: 'Settings',
};

/** The screens that moved (screens rework design §4): Settings' parts, by the part each is now. */
const SETTINGS_PARTS_OF: Partial<Record<Screen, string>> = { agent: 'agents', updates: 'updates', doctor: 'health' };

async function open(screenName: Screen): Promise<HTMLElement> {
  const navigation = screen.getByRole('navigation', { name: 'Sections' });
  const part = SETTINGS_PARTS_OF[screenName];
  if (screenName === 'workspace' || screenName === 'accounts') {
    // The workspace's settings, Accounts among them, behind the cog beside the switcher.
    fireEvent.click(navigation.querySelector('[data-slot="workspace-cog"]') as HTMLElement);
  } else if (part !== undefined) {
    fireEvent.click(within(navigation).getByRole('button', { name: 'Settings' }));
    await advance(0);
    fireEvent.click(document.querySelector(`[data-part="${part}"]`) as HTMLElement);
  } else {
    fireEvent.click(within(navigation).getByRole('button', { name: LABELS[screenName] as string | RegExp }));
  }
  await advance(0);
  return screen.getByRole('main');
}

describe('what each CLI version supports', () => {
  it('a feature is there from the version that brings it', () => {
    expect(GATES).toEqual({
      behaviour: '0.22.0',
      profiles: '0.22.0',
      standing: '0.23.0',
      updateStatus: '0.24.0',
      layaJudge: '0.25.0',
      judges: '0.17.0',
      activity: '0.29.0',
      queue: '0.30.0',
      lanes: '0.31.0',
      judgeSetup: '0.32.0',
      messages: '0.32.0',
      ruleEditor: '0.33.0',
      labelChanges: '0.34.0',
      severalServers: '0.34.0',
      bringUpToDate: '0.34.0',
      collectionSwitch: '0.34.0',
      accountAppApproval: '0.34.0',
      taking: '0.35.0',
      search: '0.35.0',
      connections: '0.35.0',
      workflows: '0.36.0',
      decisionModels: '0.37.0',
      tenants: '0.37.0',
      searchSeveralAccounts: '0.37.0',
      messageText: '0.37.0',
      searchFill: '0.37.0',
      sessionReads: '0.37.0',
      appApprovals: '0.37.0',
      channelInstall: '0.37.0',
      discoverProjects: '0.37.0',
      discoverPeople: '0.37.0',
      backups: '0.37.0',
      discoverWorkflows: '0.37.0',
    });
    // Discover workflows needs both 0.37.0's reads and the event service's ask (`allowlist.rs`).
    expect(supports('0.36.9', 'discoverWorkflows')).toBe(false);
    expect(supports('0.37.0', 'discoverWorkflows')).toBe(true);
    // Backups in Settings › Updates are core's from 0.37.0 (`backups.rs`, `BACKUP_VERSION`).
    expect(supports('0.36.2', 'backups')).toBe(false);
    expect(supports('0.37.0', 'backups')).toBe(true);
    // A channel not on this Mac is offered and installed from Add an account from core 0.37.0.
    expect(supports('0.36.0', 'channelInstall')).toBe(false);
    expect(supports('0.37.0', 'channelInstall')).toBe(true);
    // Fill from the past 30 days is core's from 0.37.0: an older core offers none on People.
    expect(supports('0.36.0', 'searchFill')).toBe(false);
    expect(supports('0.37.0', 'searchFill')).toBe(true);
    expect(supports('0.36.0', 'sessionReads')).toBe(false);
    expect(supports('0.37.0', 'sessionReads')).toBe(true);
    // Several accounts kept by Search in one change are core's from 0.37.0; before it, one per change.
    expect(supports('0.36.0', 'searchSeveralAccounts')).toBe(false);
    expect(supports('0.37.0', 'searchSeveralAccounts')).toBe(true);
    // Taking messages is core's from 0.35.0, a pull request's build of it included.
    expect(supports('0.34.0', 'taking')).toBe(false);
    expect(supports('0.35.0', 'taking')).toBe(true);
    expect(supports('0.35.0-feat-0.35-take-app', 'taking')).toBe(true);
    // Search on this machine is core's from 0.35.0, a pull request's build of it included.
    expect(supports('0.34.0', 'search')).toBe(false);
    expect(supports('0.35.0', 'search')).toBe(true);
    expect(supports('0.35.0-feat-0.35-search-app', 'search')).toBe(true);
    // Workflows — their checks and tries, runs, projects, Describe it and subscribers given events — are the event
    // service's from 0.36.0, a pull request's build of it included.
    expect(supports('0.35.0', 'workflows')).toBe(false);
    expect(supports('0.35.9', 'workflows')).toBe(false);
    expect(supports('0.36.0', 'workflows')).toBe(true);
    expect(supports('0.36.0-feat-0.36-workflows', 'workflows')).toBe(true);
    // Events → Service's Switch on… approved in the app, and Switch off, are the event service's from 0.34.0.
    expect(supports('0.33.0', 'collectionSwitch')).toBe(false);
    expect(supports('0.34.0', 'collectionSwitch')).toBe(true);
    expect(supports('0.34.0-feat-0.34-ui-events', 'collectionSwitch')).toBe(true);
    // An account page's loosenings are approved in the app from core 0.34.0, a pull request's build of it included.
    expect(supports('0.33.0', 'accountAppApproval')).toBe(false);
    expect(supports('0.34.0-feat-0.34-soft', 'accountAppApproval')).toBe(true);
    // Judge setup and AI provider keys are the event service's from 0.32.0, a pull request's build of it included.
    expect(supports('0.31.0', 'judgeSetup')).toBe(false);
    expect(supports('0.32.0', 'judgeSetup')).toBe(true);
    expect(supports('0.32.0-feat-0.32-judges', 'judgeSetup')).toBe(true);
    // Messages reads core's activity by message and the event service's messages, each from 0.32.0.
    expect(supports('0.31.0', 'messages')).toBe(false);
    expect(supports('0.32.0', 'messages')).toBe(true);
    expect(supports('0.32.0-feat-0.32', 'messages')).toBe(true);
    // Lanes are the event service's from 0.31.0, read from its own version, a pull request's build of it included.
    expect(supports('0.30.0', 'lanes')).toBe(false);
    expect(supports('0.30.9', 'lanes')).toBe(false);
    expect(supports('0.31.0', 'lanes')).toBe(true);
    expect(supports('0.31.0-feat-0.31', 'lanes')).toBe(true);
    expect(supports(null, 'lanes')).toBe(false);
    // The queue is the event service's from 0.30.0, read from its own version, a pull request's build of it included.
    expect(supports('0.29.0', 'queue')).toBe(false);
    expect(supports('0.29.9', 'queue')).toBe(false);
    expect(supports('0.30.0', 'queue')).toBe(true);
    expect(supports('0.30.0-feat-0.30', 'queue')).toBe(true);
    expect(supports(null, 'queue')).toBe(false);
    // The activity log is core's from 0.29.0, a pull request's build of it included.
    expect(supports('0.28.0', 'activity')).toBe(false);
    expect(supports('0.29.0', 'activity')).toBe(true);
    expect(supports('0.29.0-feat-0.29', 'activity')).toBe(true);
    // The Judges section reads the events service's own version: 0.17.0 is the first with judges at all.
    expect(supports('0.16.0', 'judges')).toBe(false);
    expect(supports('0.17.0', 'judges')).toBe(true);
    expect(supports('0.21.0', 'behaviour')).toBe(false);
    expect(supports('0.22.0', 'behaviour')).toBe(true);
    expect(supports('0.22.0', 'profiles')).toBe(true);
    expect(supports('0.22.9', 'standing')).toBe(false);
    expect(supports('0.23.0', 'standing')).toBe(true);
    expect(supports('0.23.5', 'updateStatus')).toBe(false);
    expect(supports('0.24.0', 'updateStatus')).toBe(true);
    expect(supports('1.0.0', 'updateStatus')).toBe(true);
    // A pull request's build of the release that brings it has it too.
    expect(supports('0.24.0-feat-desktop', 'updateStatus')).toBe(true);
    // A version that cannot be read has nothing.
    for (const installed of [null, '', '0.24', 'v0.24.0', 'latest']) {
      expect(supports(installed, 'behaviour')).toBe(false);
    }
  });
});

describe('the gated sections', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('a 0.21.0 CLI gets the update line in every gated section and none of their calls', async () => {
    const bridge = createFakeBridge({ installation: async () => ({ ...EXAMPLE_INSTALLATION, version: '0.21.0' }) });
    renderApp(bridge);
    await advance(0);
    const expectations: [Screen, string[]][] = [
      // Workspace: no workspaces before 0.37.0, and its accounts' pages need 0.22.0 for what agents may do.
      [
        'workspace',
        ['Needs 0.37.0 or later; this machine has 0.21.0.', 'Needs 0.22.0 or later; this machine has 0.21.0.'],
      ],
      // Your agents shows the label read-only before 0.34.0, and reads nothing behaviour needs before 0.22.0.
      ['agent', ['Needs 0.34.0 or later; this machine has 0.21.0.']],
      ['updates', ['Needs 0.24.0 or later; this machine has 0.21.0.']],
      ['activity', ['Needs 0.29.0 or later; this machine has 0.21.0.']],
      // Active work is gated on the events service's own version, which the fake bridge gives as 0.24.0.
      ['active-work', ['Needs 0.32.0 or later; this machine has 0.24.0.']],
      // People is Search on this machine's, core's from 0.35.0.
      ['people', ['Needs 0.35.0 or later; this machine has 0.21.0.']],
    ];
    for (const [name, lines] of expectations) {
      const main = await open(name);
      expect(within(main).getAllByText(COPY.updateToUse)).toHaveLength(lines.length);
      for (const line of lines) expect(within(main).getByText(line)).toBeTruthy();
    }
    // Every screen visited, and a minute of polling: none of the gated calls ran.
    await advance(60_000);
    const gated = [
      'behaviour',
      'behaviourAllow',
      'behaviourClear',
      'profileView',
      'profileInit',
      'standingList',
      'standingRevoke',
      'standingOff',
      'updateStatus',
      'activitySessions',
      'activityShow',
      'queueList',
      'queueCounts',
      'queueDone',
      'queueDismiss',
      'queueReopen',
      'queueClear',
      'labelWord',
      'labelName',
      'labelRuleAdd',
      'labelRuleRemove',
      'takesList',
      'takesRelease',
      'takesGive',
      'takesKeep',
      'taking',
      'takingChange',
      'searchStatus',
      'searchQuery',
      'searchPeople',
      'searchPerson',
      'searchIndex',
    ];
    expect(cliKinds(bridge).filter((kind) => gated.includes(kind))).toEqual([]);
    // The ungated reads still ran.
    expect(cliKinds(bridge)).toContain('approvalsPending');
  });

  it('a 0.24.0 CLI gets no update line anywhere, and its update status is polled', async () => {
    const bridge = createFakeBridge();
    renderApp(bridge);
    await advance(0);
    // Your agents changes the label from 0.34.0 (`your-agents.test.tsx`): before it, its update line is the one there.
    for (const name of ['overview', 'updates'] as const) {
      const main = await open(name);
      expect(within(main).queryByText(COPY.updateToUse)).toBeNull();
    }
    // Workspace's only line is for workspaces themselves: its accounts' pages need nothing newer.
    const workspace = await open('workspace');
    expect(within(workspace).getAllByText(COPY.updateToUse)).toHaveLength(1);
    expect(within(workspace).getByText('Needs 0.37.0 or later; this machine has 0.24.0.')).toBeTruthy();
    expect(cliKinds(bridge)).toContain('updateStatus');
  });

  // The owner, 2026-11-15: on a busy Mac the version read ran out of time, and every screen, Updates too, said to update
  // an install that was current. A version nobody read is not an old one.
  it('a version that cannot be read says so, never to update, and Try again reads it again', async () => {
    let reads = 0;
    const bridge = createFakeBridge({
      installation: async () => {
        reads += 1;
        return reads === 1
          ? { ...EXAMPLE_INSTALLATION, version: null, problem: 'core printed no version' }
          : EXAMPLE_INSTALLATION;
      },
    });
    renderApp(bridge);
    await advance(0);
    const main = await open('updates');
    expect(within(main).getByText(COPY.versionUnread)).toBeTruthy();
    expect(within(main).queryByText(COPY.updateToUse)).toBeNull();
    expect(cliKinds(bridge)).not.toContain('updateStatus');

    fireEvent.click(within(main).getByRole('button', { name: COPY.tryAgain }));
    await advance(0);
    expect(reads).toBe(2);
    expect(within(screen.getByRole('main')).queryByText(COPY.versionUnread)).toBeNull();
    await advance(0);
    expect(cliKinds(bridge)).toContain('updateStatus');
  });

  // The owner, 2026-11-15: each screen read the event service's version as it opened, 4 to 16 seconds a time on a busy Mac.
  it("the event service's version is read once, whichever of the screens that gate on it open", async () => {
    const bridge = createFakeBridge();
    renderApp(bridge);
    await advance(0);
    for (const name of ['workflows', 'ai-accounts', 'workspace', 'active-work', 'settings'] as const) {
      await open(name);
      await advance(0);
    }
    await advance(1_000);
    const versions = bridge.calls.filter(
      (call) =>
        call.command === 'cli' &&
        (call.args as { kind: string; product?: string }).kind === 'version' &&
        (call.args as { product?: string }).product === 'events-daemon',
    );
    expect(versions).toHaveLength(1);
  });

  it('a version that cannot be read is read again by itself, every 15 seconds, until it is', async () => {
    let reads = 0;
    const bridge = createFakeBridge({
      installation: async () => {
        reads += 1;
        return reads < 3 ? { ...EXAMPLE_INSTALLATION, version: null, problem: 'timed out' } : EXAMPLE_INSTALLATION;
      },
    });
    renderApp(bridge);
    await advance(0);
    const main = await open('updates');
    expect(within(main).getAllByText(COPY.versionUnread).length).toBeGreaterThan(0);
    await advance(15_000);
    expect(reads).toBe(2);
    await advance(15_000);
    expect(reads).toBe(3);
    expect(within(screen.getByRole('main')).queryByText(COPY.versionUnread)).toBeNull();
    // Once it is known, it is not read again.
    await advance(45_000);
    expect(reads).toBe(3);
  });
});
