import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UpdateStatus } from '../cli-types.ts';
import { APPROVE_CARD_COPY } from '../components/ApproveCard.tsx';
import { DRAFT_COPY } from '../components/DraftKit.tsx';
import { COPY } from '../copy.ts';
import type { Call, CliResult } from '../ipc.ts';
import { CONNECTIONS_COPY } from '../screens/Connections.tsx';
import { AUTO_ONLY_HINT, LEVEL_HINT, ROLLBACK_HINT, UPDATES_JOB_COPY } from '../screens/Updates.tsx';
import {
  cliKinds,
  createFakeBridge,
  EXAMPLE_INSTALLATION,
  type FakeBridge,
  type Fixture,
  failed,
} from './fake-bridge.ts';
import updateCheck from './fixtures/update-check.json';
import updateStatus from './fixtures/update-status.json';
import { renderApp } from './render.tsx';

// The app approves a change itself only where it is attested (macOS). These tests run as macOS.
const platform = vi.hoisted(() => ({ mac: true }));
vi.mock('../platform.ts', () => ({ isMac: () => platform.mac }));
afterEach(() => {
  platform.mac = true;
});

const ID = 'ap_0123456789ABCDEFGHJKMNPQRS';
const STATUS = updateStatus as UpdateStatus;

/** A change the CLI prepared and holds for the person's approval, as the runner reads `APPROVAL_PENDING`. */
function pending(preview: string): CliResult {
  return { status: 'approvalPending', approvalId: ID, preview, expiresAt: null };
}

/**
 * A fake bridge whose `cli` answers the kinds in `results` with a whole result (a pending approval, a failure, or one
 * that never comes), and every other kind from `fixtures`.
 */
function bridgeWith(
  results: Partial<Record<Call['kind'], CliResult | Promise<CliResult>>>,
  fixtures: Partial<Record<Call['kind'], Fixture>> = {},
): FakeBridge {
  const inner = createFakeBridge({}, fixtures);
  return createFakeBridge(
    {
      cli: (call) => {
        const result = results[call.kind];
        return result === undefined ? inner.cli(call) : Promise.resolve(result);
      },
    },
    fixtures,
  );
}

const count = (bridge: FakeBridge, kind: Call['kind']): number =>
  cliKinds(bridge).filter((each) => each === kind).length;

const cliCalls = (bridge: FakeBridge): Call[] =>
  bridge.calls.filter((call) => call.command === 'cli').map((call) => call.args as Call);

const region = (name: string): HTMLElement => screen.getByRole('region', { name });

/** The page's banner's count, while its draft holds changes. */
const barCount = () => document.querySelector('[data-slot="draft-bar"] [data-slot="draft-count"]')?.textContent ?? null;

/** Review and approve: the dialog, once open. */
async function review(): Promise<HTMLElement> {
  const bar = await waitFor(() => {
    const found = document.querySelector<HTMLElement>('[data-slot="draft-bar"]');
    if (found === null) throw new Error('no banner');
    return found;
  });
  fireEvent.click(within(bar).getByRole('button', { name: DRAFT_COPY.review }));
  return screen.findByRole('dialog', { name: DRAFT_COPY.reviewTitle });
}

/** What the review lists: each change's title, Now, After and whether it waits. */
function reviewed(dialog: HTMLElement): (string | null | undefined | boolean)[][] {
  return Array.from(dialog.querySelectorAll<HTMLElement>('[data-slot="review-change"]')).map((each) => [
    each.querySelector('[data-slot="review-title"]')?.textContent,
    each.querySelector('[data-slot="review-now"]')?.textContent,
    each.querySelector('[data-slot="review-after"]')?.textContent,
    each.hasAttribute('data-waits'),
  ]);
}

describe('Updates', () => {
  it('Updates: each state; pause 7 runs updatePause 7; the level and Remove wait in the draft, applied in one review', async () => {
    // Loading: the status has not come yet.
    const waiting = bridgeWith({ updateStatus: new Promise<CliResult>(() => undefined) });
    const first = renderApp(waiting, { screen: 'updates' });
    expect(await within(await screen.findByRole('main')).findByRole('status', { name: COPY.loading })).toBeTruthy();
    first.unmount();

    // An error: what went wrong, as text.
    const broken = bridgeWith({ updateStatus: failed('CONFIG', 'the update record could not be read') });
    const second = renderApp(broken, { screen: 'updates' });
    expect(await screen.findByText('the update record could not be read')).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Update level' })).toBeNull();
    second.unmount();

    // Populated, from the fixture: the level set, the versions, the job and its last run.
    let pausedUntil: string | null = null;
    const bridge = bridgeWith(
      { updateLevel: pending('Update less often: every-14-days to never\n<img src=x onerror=alert(1)>') },
      {
        updateStatus: () => ({ ...STATUS, pausedUntil }),
        updatePause: (call: Call) => {
          pausedUntil = '2026-10-26T08:00:00.000Z';
          return { days: (call as Extract<Call, { kind: 'updatePause' }>).days, pausedUntil, security: null };
        },
        updateBackgroundJob: { backgroundJob: 'off', changed: true, where: STATUS.job.where, schedule: null },
        updateLevelApproved: { level: 'never', changed: true },
      },
    );
    renderApp(bridge, { screen: 'updates' });
    const level = await screen.findByRole('group', { name: 'Update level' });
    const pressed = within(level)
      .getAllByRole('button')
      .filter((button) => button.getAttribute('aria-pressed') === 'true')
      .map((button) => button.textContent);
    expect(pressed).toEqual(['Every 14 days']);
    expect(within(region('Versions')).getByText('0.24.1')).toBeTruthy();
    expect(within(region('Versions')).getByText('0.24.0')).toBeTruthy();
    const job = region('Background updates');
    expect(within(job).getByText('set up')).toBeTruthy();
    expect(within(job).getByText(STATUS.job.where ?? '')).toBeTruthy();
    expect(job.querySelector(`time[datetime="${STATUS.job.lastRun}"]`)).not.toBeNull();
    expect(within(region('Pause')).getByText('Update notices are on.')).toBeTruthy();

    // Pause for 7 days: `updatePause` with 7, at once, then the status read again, which shows the pause.
    const reads = count(bridge, 'updateStatus');
    fireEvent.click(within(region('Pause')).getByRole('button', { name: 'Pause for 7 days' }));
    expect(await within(region('Pause')).findByText(/^Update notices are paused until/)).toBeTruthy();
    expect(cliCalls(bridge)).toContainEqual({ kind: 'updatePause', days: 7 });
    expect(count(bridge, 'updateStatus')).toBeGreaterThan(reads);
    expect(region('Pause').querySelector('time[datetime="2026-10-26T08:00:00.000Z"]')).not.toBeNull();
    expect(within(region('Pause')).getByRole('button', { name: 'Resume' })).toBeTruthy();

    // The level and the job change the page's draft: nothing is sent until Review and approve.
    fireEvent.click(within(level).getByRole('button', { name: 'Never' }));
    fireEvent.click(within(region('Background updates')).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(barCount()).toBe(DRAFT_COPY.notApplied(2)));
    expect(
      cliCalls(bridge).filter((call) => call.kind === 'updateLevel' || call.kind === 'updateBackgroundJob'),
    ).toEqual([]);
    const dialog = await review();
    expect(reviewed(dialog)).toEqual([
      ['Level', 'Every 14 days', 'Never', true],
      ['Background updates', 'set up', 'removed', false],
    ]);
    fireEvent.click(within(dialog).getByRole('button', { name: APPROVE_CARD_COPY.approve }));
    expect(await screen.findByText(DRAFT_COPY.applied)).toBeTruthy();
    // A less frequent level waits for the person's yes, answered in the one set; Remove applied as it was sent.
    expect(cliCalls(bridge).filter((call) => call.kind !== 'updateStatus' && call.kind !== 'updatePause')).toEqual(
      expect.arrayContaining([
        { kind: 'updateLevel', level: 'never' },
        { kind: 'updateBackgroundJob', on: false },
        { kind: 'approvalSetAnswer', answers: [{ kind: 'updateLevelApproved', level: 'never', approvalId: ID }] },
      ]),
    );
    expect(bridge.calls.filter((call) => call.command === 'openInTerminal')).toEqual([]);
  });

  it('a more frequent level applies at once, asks nobody, and the status is read again', async () => {
    const bridge = bridgeWith({}, { updateLevel: { level: 'auto', changed: true } });
    renderApp(bridge, { screen: 'updates' });
    const level = await screen.findByRole('group', { name: 'Update level' });
    fireEvent.click(within(level).getByRole('button', { name: 'Auto' }));
    // Back to what is saved is no change; Auto again is.
    fireEvent.click(within(level).getByRole('button', { name: 'Every 14 days' }));
    await waitFor(() => expect(barCount()).toBeNull());
    fireEvent.click(within(level).getByRole('button', { name: 'Auto' }));
    const dialog = await review();
    const before = count(bridge, 'updateStatus');
    fireEvent.click(within(dialog).getByRole('button', { name: APPROVE_CARD_COPY.approve }));
    await waitFor(() => expect(count(bridge, 'updateStatus')).toBeGreaterThan(before));
    expect(cliCalls(bridge)).toContainEqual({ kind: 'updateLevel', level: 'auto' });
    expect(count(bridge, 'approvalSetAnswer')).toBe(0);
  });

  it('a change not applied holds the way out: Stay keeps it, Discard and leave goes', async () => {
    const bridge = bridgeWith({});
    renderApp(bridge, { screen: 'updates' });
    const level = await screen.findByRole('group', { name: 'Update level' });
    fireEvent.click(within(level).getByRole('button', { name: 'Never' }));
    await waitFor(() => expect(barCount()).toBe(DRAFT_COPY.notApplied(1)));
    const navigation = screen.getByRole('navigation', { name: 'Sections' });
    fireEvent.click(within(navigation).getByRole('button', { name: 'Overview' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: DRAFT_COPY.stay }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(barCount()).toBe(DRAFT_COPY.notApplied(1));
    fireEvent.click(within(navigation).getByRole('button', { name: 'Overview' }));
    fireEvent.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: DRAFT_COPY.discardAndLeave }),
    );
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Update level' })).toBeNull());
    expect(count(bridge, 'updateLevel')).toBe(0);
  });

  it('a paused machine says until when, and Resume ends it at once', async () => {
    const bridge = bridgeWith(
      {},
      {
        updateStatus: { ...STATUS, pausedUntil: '2026-10-20T08:00:00.000Z', security: '0.24.2' },
        updateResume: { resumed: true },
      },
    );
    renderApp(bridge, { screen: 'updates' });
    const pause = await screen.findByRole('region', { name: 'Pause' });
    expect(await within(pause).findByText(/^Update notices are paused until/)).toBeTruthy();
    expect(within(pause).getByText(/0\.24\.2/)).toBeTruthy();
    const before = count(bridge, 'updateStatus');
    fireEvent.click(within(pause).getByRole('button', { name: 'Resume' }));
    await waitFor(() => expect(count(bridge, 'updateStatus')).toBeGreaterThan(before));
    expect(cliCalls(bridge)).toContainEqual({ kind: 'updateResume' });
  });

  it('a level an environment variable or an organisation decides says so', async () => {
    renderApp(
      createFakeBridge({}, { updateStatus: { ...STATUS, level: 'never', set: 'auto', by: 'AGENT_COMMS_UPDATES' } }),
      { screen: 'updates' },
    );
    expect(await screen.findByText('AGENT_COMMS_UPDATES decides the level here: Never.')).toBeTruthy();
  });

  it('the background job, set up at a level other than Auto, says it would install nothing: Needs Auto', async () => {
    renderApp(
      createFakeBridge(
        {},
        {
          updateStatus: {
            ...STATUS,
            level: 'every-14-days',
            set: 'every-14-days',
            job: { state: 'not-set-up', where: null, installedAt: null, lastRun: null, working: null },
          },
        },
      ),
      { screen: 'updates' },
    );
    const job = await screen.findByRole('region', { name: 'Background updates' });
    const chip = await waitFor(() => {
      const found = job.querySelector('[data-slot="auto-only"]');
      if (found === null) throw new Error('no chip yet');
      return found;
    });
    expect(chip.textContent).toBe(UPDATES_JOB_COPY.needsAuto);
    // Why, on hover and for a screen reader, with the chip.
    expect(chip.closest('[data-slot="status-say"]')?.textContent).toContain(AUTO_ONLY_HINT);
  });

  it('the background job: set up is approved in the app with the set; a system without one offers nothing', async () => {
    const bridge = bridgeWith(
      { updateBackgroundJob: pending('Set up the background update job') },
      {
        updateStatus: {
          ...STATUS,
          level: 'auto',
          set: 'auto',
          job: { state: 'not-set-up', where: null, installedAt: null, lastRun: null, working: null },
        },
        updateBackgroundJobApproved: { backgroundJob: 'on', changed: true, where: null, schedule: null },
      },
    );
    const view = renderApp(bridge, { screen: 'updates' });
    const job = await screen.findByRole('region', { name: 'Background updates' });
    expect(await within(job).findByText('not set up')).toBeTruthy();
    expect(within(job).queryByRole('button', { name: 'Remove' })).toBeNull();
    // At Auto, nothing warns: a job set up now installs.
    expect(job.querySelector('[data-slot="auto-only"]')).toBeNull();
    fireEvent.click(within(job).getByRole('button', { name: 'Set up background updates' }));
    expect(job.querySelector('[data-slot="draft-changed"]')).not.toBeNull();
    const dialog = await review();
    fireEvent.click(within(dialog).getByRole('button', { name: APPROVE_CARD_COPY.approve }));
    expect(await screen.findByText(DRAFT_COPY.applied)).toBeTruthy();
    expect(cliCalls(bridge)).toContainEqual({ kind: 'updateBackgroundJob', on: true });
    expect(cliCalls(bridge)).toContainEqual({
      kind: 'approvalSetAnswer',
      answers: [{ kind: 'updateBackgroundJobApproved', approvalId: ID }],
    });
    expect(bridge.calls.filter((call) => call.command === 'openInTerminal')).toEqual([]);
    view.unmount();

    renderApp(
      createFakeBridge(
        {},
        {
          updateStatus: {
            ...STATUS,
            job: { state: 'unsupported', where: null, installedAt: null, lastRun: null, working: null },
          },
        },
      ),
      { screen: 'updates' },
    );
    const none = await screen.findByRole('region', { name: 'Background updates' });
    // Its chip says it, and why is the chip's hover: no line repeats it (screen text design T2, T4).
    expect(await within(none).findByText('not offered')).toBeTruthy();
    expect(none.querySelector('[data-slot="status-say"]')?.textContent).toContain(
      "Background updates aren't offered on this system.",
    );
    expect(within(none).queryAllByRole('button')).toEqual([]);
  });

  it('a rollback’s preview left behind with its screen revokes its own approval', async () => {
    const OTHER = 'ap_ZZZZZZZZZZZZZZZZZZZZZZZZZZ';
    const inner = createFakeBridge({}, { updateLevel: { level: 'auto', changed: true } });
    const bridge = createFakeBridge({
      cli: (call) => {
        if (call.kind === 'updateLevel' && call.level === 'never') return Promise.resolve(pending('Never check'));
        if (call.kind === 'updateRollback') {
          return Promise.resolve({
            status: 'approvalPending',
            approvalId: OTHER,
            preview: 'Roll back',
            expiresAt: null,
          });
        }
        return inner.cli(call);
      },
    });
    const revokes = () => bridge.calls.filter((call) => call.command === 'revokePreview').map((call) => call.args);
    renderApp(bridge, { screen: 'updates' });
    await screen.findByRole('group', { name: 'Update level' });
    // A preview left showing when the screen changes: revoked as it goes.
    fireEvent.click(within(region('Rollback')).getByRole('button', { name: 'Roll back to the release before' }));
    expect(await within(region('Rollback')).findByText('Roll back')).toBeTruthy();
    const navigation = screen.getByRole('navigation', { name: 'Sections' });
    fireEvent.click(within(navigation).getByRole('button', { name: 'Overview' }));
    await waitFor(() => expect(revokes()).toEqual([OTHER]));
    // Never through a revoke of the app's own choosing, and never approved.
    expect(count(bridge, 'approvalRevoke')).toBe(0);
    expect(bridge.calls.filter((call) => call.command === 'openInTerminal')).toEqual([]);
  });

  it('a rollback with nothing to go back to says so, in the words the CLI uses', async () => {
    const bridge = bridgeWith({
      updateRollback: {
        status: 'ok',
        exit: 69,
        data: {
          status: 'nothing',
          steps: [],
          left: [{ channel: 'core', launcher: '/example/launch/core', reason: 'it has no release before' }],
          ok: false,
          next: null,
        },
      },
    });
    renderApp(bridge, { screen: 'updates' });
    const rollback = await screen.findByRole('region', { name: 'Rollback' });
    fireEvent.click(within(rollback).getByRole('button', { name: 'Roll back to the release before' }));
    const said = await within(rollback).findByRole('status');
    expect(said.textContent).toContain('Nothing was changed: no stable launcher here has a release before.');
    expect(said.textContent).toContain('Left as it is: /example/launch/core: it has no release before.');
    expect(within(rollback).queryByText(COPY.approveThisInTerminal)).toBeNull();
  });

  it('a background job that could not be read says why, and offers nothing to change', async () => {
    const reason = 'the background job could not be read: EACCES: permission denied, open';
    renderApp(
      createFakeBridge(
        {},
        {
          updateStatus: {
            ...STATUS,
            job: { state: 'unreadable', where: null, installedAt: null, lastRun: null, working: null, reason },
          },
        },
      ),
      { screen: 'updates' },
    );
    const job = await screen.findByRole('region', { name: 'Background updates' });
    expect(await within(job).findByText('could not be read')).toBeTruthy();
    expect(within(job).getByText(reason)).toBeTruthy();
    expect(within(job).queryAllByRole('button')).toEqual([]);
    // The rest of the status still shows.
    expect(within(region('Versions')).getByText('0.24.1')).toBeTruthy();
  });

  it('rollback goes to Terminal, and a failure says what went wrong', async () => {
    const bridge = bridgeWith({
      updateRollback: pending('Roll back agent-communications from 0.24.0 to 0.23.0'),
      updatePause: failed('UNAVAILABLE', 'the update record is locked', 'Try again in a moment.'),
    });
    renderApp(bridge, { screen: 'updates' });
    const rollback = await screen.findByRole('region', { name: 'Rollback' });
    fireEvent.click(within(rollback).getByRole('button', { name: 'Roll back to the release before' }));
    expect(await within(rollback).findByText('Roll back agent-communications from 0.24.0 to 0.23.0')).toBeTruthy();
    fireEvent.click(within(rollback).getByRole('button', { name: COPY.approveInTerminal }));
    expect(await within(rollback).findByText('Opened in Terminal.')).toBeTruthy();
    expect(bridge.calls.filter((call) => call.command === 'openInTerminal')).toEqual([
      { command: 'openInTerminal', args: { kind: 'change', call: { kind: 'updateRollback' }, revoke: ID } },
    ]);

    fireEvent.click(within(region('Pause')).getByRole('button', { name: 'Pause for 1 day' }));
    expect(await within(region('Pause')).findByText('the update record is locked')).toBeTruthy();
    expect(within(region('Pause')).getByText('Try again in a moment.')).toBeTruthy();
    expect(cliCalls(bridge)).toContainEqual({ kind: 'updatePause', days: 1 });
  });
});

describe('Updates: the redesign (D3)', () => {
  it('each pause shows its length after the "Pause for" they share, and its name says the whole of it', async () => {
    renderApp(createFakeBridge(), { screen: 'updates' });
    const pause = await screen.findByRole('region', { name: 'Pause' });
    expect(within(pause).getByText('Pause for')).toBeTruthy();
    expect(
      within(pause)
        .getAllByRole('button')
        .map((button) => [button.getAttribute('aria-label'), button.textContent]),
    ).toEqual([
      ['Pause for 1 day', '1 day'],
      ['Pause for 7 days', '7 days'],
      ['Pause for 14 days', '14 days'],
    ]);
  });

  it('what each level means is a hint beside its heading; versions and the job’s place are literal values, in mono', async () => {
    renderApp(createFakeBridge(), { screen: 'updates' });
    const level = await screen.findByRole('region', { name: 'Level' });
    // No line under the control (screen text design T1): the hint beside the heading says each level.
    expect(within(level).queryByText('Checks every 14 days at most; installs only with your yes.')).toBeNull();
    expect(within(level).getByRole('button', { name: 'About level' })).toBeTruthy();
    expect(LEVEL_HINT).toContain('Every 14 days: Checks every 14 days at most; installs only with your yes.');
    // What the background job needs is a hint beside its heading too.
    expect(within(region('Background updates')).getByRole('button', { name: 'About background updates' })).toBeTruthy();
    expect(region('Background updates').textContent).not.toContain(AUTO_ONLY_HINT);
    const versions = region('Versions');
    expect(within(versions).getByText('0.24.0').closest('.font-mono')).not.toBeNull();
    expect(within(versions).getByText('0.24.1').closest('.font-mono')).not.toBeNull();
    const job = region('Background updates');
    expect(
      within(job)
        .getByText(STATUS.job.where ?? '')
        .closest('.font-mono'),
    ).not.toBeNull();
  });

  it('what rolling back does is a hover or focus away, beside its heading', async () => {
    renderApp(createFakeBridge(), { screen: 'updates' });
    const rollback = await screen.findByRole('region', { name: 'Rollback' });
    expect(within(rollback).queryByText(ROLLBACK_HINT)).toBeNull();
    const trigger = within(rollback).getByRole('button', { name: 'About rollback' });
    fireEvent.pointerEnter(trigger, { pointerType: 'mouse' });
    fireEvent.mouseEnter(trigger);
    fireEvent.mouseMove(trigger);
    expect((await screen.findByRole('tooltip', {}, { timeout: 3000 })).textContent).toBe(ROLLBACK_HINT);
    expect(ROLLBACK_HINT).toBe('Puts back the release this machine ran before its last update.');
  });
});

describe('Updates: installing the release that is newer', () => {
  /** Core at 0.34.0, the first that brings everything up to date (`update`), with a newer release known. */
  function newerBridge(status: UpdateStatus = STATUS): FakeBridge {
    const fixtures: Partial<Record<Call['kind'], Fixture>> = {
      updateStatus: status,
      updateCheck,
      updateApproved: { ok: true, status: 'updated' },
    };
    const inner = createFakeBridge({}, fixtures);
    return createFakeBridge(
      {
        installation: async () => ({ ...EXAMPLE_INSTALLATION, version: '0.34.0' }),
        cli: (call) =>
          call.kind === 'update' ? Promise.resolve(pending('Bring every app to 0.32.0')) : inner.cli(call),
      },
      fixtures,
    );
  }

  it('offers Bring everything up to date, approved in the app, as Tools for agents does', async () => {
    const bridge = newerBridge();
    renderApp(bridge, { screen: 'updates' });
    const versions = await screen.findByRole('region', { name: 'Versions' });
    // Screen audit 2026-11-16: Latest 0.24.1 showed, with no way to install it.
    fireEvent.click(await within(versions).findByRole('button', { name: CONNECTIONS_COPY.bringUpToDate }));
    expect(await within(versions).findByText(CONNECTIONS_COPY.updateTitle)).toBeTruthy();
    fireEvent.click(within(versions).getByRole('button', { name: CONNECTIONS_COPY.approveAndUpdate }));
    expect(await within(versions).findByText(CONNECTIONS_COPY.updated)).toBeTruthy();
    expect(cliCalls(bridge).filter((call) => call.kind === 'update' || call.kind === 'updateApproved')).toEqual([
      { kind: 'update' },
      { kind: 'updateApproved', approvalId: ID },
    ]);
    expect(bridge.calls.filter((call) => call.command === 'openInTerminal')).toEqual([]);
  });

  it('with nothing newer known, it asks the registry nothing and offers nothing', async () => {
    const bridge = newerBridge({ ...STATUS, latest: STATUS.running });
    renderApp(bridge, { screen: 'updates' });
    const versions = await screen.findByRole('region', { name: 'Versions' });
    await within(versions).findAllByText(STATUS.running);
    expect(count(bridge, 'updateCheck')).toBe(0);
    expect(within(versions).queryByRole('button', { name: CONNECTIONS_COPY.bringUpToDate })).toBeNull();
  });
});
