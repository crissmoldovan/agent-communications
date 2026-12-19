import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backupWhat, madeByNewer, readBackupList, readRestore, sizeWords } from '../backups.ts';
import type { UpdateStatus } from '../cli-types.ts';
import type { Call, CliResult } from '../ipc.ts';
import { CONNECTIONS_COPY } from '../screens/Connections.tsx';
import { updatesStanding } from '../screens/Updates.tsx';
import { BACKUPS_COPY, backupsInfo, STEP_POLL_MS } from '../screens/updates/Backups.tsx';
import { RESTORE_SHOWN } from '../screens/updates/restore-shown.ts';
import {
  cliKinds,
  createFakeBridge,
  EVENT_SERVICE,
  EXAMPLE_INSTALLATION,
  type FakeBridge,
  type Fixture,
} from './fake-bridge.ts';
import updateCheck from './fixtures/update-check.json';
import updateStatus from './fixtures/update-status.json';
import { renderApp } from './render.tsx';

/*
 * Settings › Updates › Backups (0.37.0, design 2026-11-20-backups-before-updates §5; board updates-backups.html): every
 * state the board draws, against a fake bridge. Every name, version, time and size here is made up. Nothing runs a
 * backup: each `backup …` call is answered by the fake.
 */

// The app approves a change itself only where it is attested (macOS). These tests run as macOS.
const platform = vi.hoisted(() => ({ mac: true }));
vi.mock('../platform.ts', () => ({ isMac: () => platform.mac }));
// Restore… ships later (the owner, 2026-11-20), behind `RESTORE_SHOWN`: these tests switch it on where they say so, as
// turning it on would, and off — as it ships — everywhere else.
const restore = vi.hoisted(() => ({ shown: false }));
vi.mock('../screens/updates/restore-shown.ts', () => ({
  get RESTORE_SHOWN() {
    return restore.shown;
  },
}));
afterEach(() => {
  platform.mac = true;
  restore.shown = false;
});

const SLOW = { timeout: 30_000 };
const ID = 'ap_0123456789ABCDEFGHJKMNPQRS';
const FOLDER = '/example/home/.local/share/agent-communications/backups';
const mb = (value: number) => Math.round(value * 1024 * 1024);

/** Core 0.37.0, which takes backups, a newer release known. */
const STATUS: UpdateStatus = {
  ...(updateStatus as UpdateStatus),
  running: '0.37.0',
  latest: '0.37.1',
  backups: { latest: '20261120T081400Z-0.36.2-to-0.37.0', lastFailure: null, timeMachine: 'excluded' },
};

/** A listed backup, as `backup list --json` gives it (core `BackupListed`). */
function listed(
  id: string,
  made: { at: string; from: string; to?: string | null; reason: string; size: number; before?: string | null },
) {
  const state = Math.round(made.size * 0.44);
  const search = Math.round(made.size * 0.51);
  return {
    id,
    path: `${FOLDER}/${id}`,
    manifest: {
      format: 1,
      id,
      createdAt: made.at,
      from: made.from,
      to: made.to ?? null,
      reason: made.reason,
      beforeRestoreOf: made.before ?? null,
      parts: [
        {
          part: 'config',
          from: '/example/home/.config/agent-communications',
          in: 'config',
          files: 9,
          bytes: 65_536,
          links: [],
        },
        {
          part: 'secrets',
          from: '/example/home/.config/agent-communications/secrets',
          in: 'secrets',
          files: 3,
          bytes: 12_288,
          links: [],
        },
        {
          part: 'state',
          from: '/example/home/.config/agent-communications/state',
          in: 'state',
          files: 40,
          bytes: state,
          links: [],
        },
        {
          part: 'search',
          from: '/example/home/.config/agent-communications/state/search',
          in: 'search',
          files: 4,
          bytes: search,
          links: [],
        },
      ],
      bytes: made.size,
    },
  };
}

const UPDATE_BACKUP = listed('20261120T081400Z-0.36.2-to-0.37.0', {
  at: '2026-11-20T08:14:00.000Z',
  from: '0.36.2',
  to: '0.37.0',
  reason: 'update',
  size: mb(48.6),
});
const JOB_BACKUP = listed('20261113T030000Z-0.36.1-to-0.36.2', {
  at: '2026-11-13T03:00:00.000Z',
  from: '0.36.1',
  to: '0.36.2',
  reason: 'background update',
  size: mb(45.1),
});
const HAND_BACKUP = listed('20261109T174000Z-0.36.1', {
  at: '2026-11-09T17:40:00.000Z',
  from: '0.36.1',
  reason: 'by hand',
  size: mb(44.8),
});
const SLOT = listed('before-restore', {
  at: '2026-11-20T10:41:00.000Z',
  from: '0.37.0',
  reason: 'before restore',
  size: mb(49.2),
  before: UPDATE_BACKUP.id,
});

/** `backup list --json`: the last 3, and the slot when there is one. */
function list(backups: unknown[] = [UPDATE_BACKUP, JOB_BACKUP, HAND_BACKUP], beforeRestore: unknown = null) {
  return {
    folder: FOLDER,
    keep: 3,
    backups,
    beforeRestore,
    recoverable: [],
    lastRestore: null,
    timeMachine: 'excluded',
  };
}

/** `backup restore --json` (core `RestoreResult`) for the data only. */
function restored(id: string) {
  return {
    id,
    before: 'before-restore',
    settings: false,
    restored: ['state', 'search'],
    left: [],
    keptLive: ['approvals', 'standing', 'sends', 'audit'],
    settingsRepaired: [],
    settingsLeft: [],
    settingsStrictest: false,
    approvalsVoided: false,
    approvalsExpired: 0,
    linksLeft: [],
    collection: 'off',
    eventSettings: 'live',
    service: 'started',
  };
}

/** A change the CLI prepared and holds for the person's approval, as the runner reads `APPROVAL_PENDING`. */
function pending(preview: string): CliResult {
  return { status: 'approvalPending', approvalId: ID, preview, expiresAt: null };
}

/**
 * A bridge at core 0.37.0 whose `cli` answers each kind in `results` with a whole result — a pending approval, a
 * failure, one that never comes, or a function of the call — and every other kind from `fixtures`.
 */
function backupsBridge(
  results: Partial<Record<Call['kind'], CliResult | Promise<CliResult> | ((call: Call) => Promise<CliResult>)>> = {},
  fixtures: Partial<Record<Call['kind'], Fixture>> = {},
): FakeBridge {
  const all: Partial<Record<Call['kind'], Fixture>> = {
    updateStatus: STATUS,
    updateCheck,
    backupList: list(),
    ...fixtures,
  };
  const inner = createFakeBridge({}, all);
  return createFakeBridge(
    {
      installation: async () => ({ ...EXAMPLE_INSTALLATION, version: '0.37.0' }),
      cli: (call) => {
        const result = results[call.kind];
        if (result === undefined) return inner.cli(call);
        return typeof result === 'function' ? result(call) : Promise.resolve(result);
      },
    },
    all,
  );
}

const cliCalls = (bridge: FakeBridge): Call[] =>
  bridge.calls.filter((call) => call.command === 'cli').map((call) => call.args as Call);
const count = (bridge: FakeBridge, kind: Call['kind']) => cliKinds(bridge).filter((each) => each === kind).length;

async function backupsPart(): Promise<HTMLElement> {
  return screen.findByRole('region', { name: BACKUPS_COPY.title }, { timeout: 10_000 });
}

/** The rows, in order: when (its instant), which update, its size, and whether Restore… is offered. */
function rows(part: HTMLElement) {
  return Array.from(part.querySelectorAll<HTMLElement>('[data-slot="backup-row"]')).map((row) => [
    row.querySelector('time')?.getAttribute('datetime') ?? null,
    row.querySelector('[data-slot="row-meta"]')?.textContent ?? null,
    row.querySelector('[data-slot="backup-size"]')?.textContent ?? null,
    within(row).queryByRole('button', { name: BACKUPS_COPY.restore }) !== null,
  ]);
}

const rowOf = (part: HTMLElement, id: string): HTMLElement => {
  const found = part.querySelector<HTMLElement>(`[data-backup="${id}"]`);
  if (found === null) throw new Error(`no row for ${id}`);
  return found;
};

/** Each step of the restore, as its `data-state` says it. */
const stepStates = (dialog: HTMLElement) =>
  Array.from(dialog.querySelectorAll('[data-slot="restore-step"]')).map((step) => step.getAttribute('data-state'));

/** A promise and the function that settles it. */
function later<T>(): { promise: Promise<T>; settle: (value: T) => void } {
  let settle: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    settle = resolve;
  });
  return { promise, settle };
}

describe('Settings › Updates › Backups', () => {
  it('lists the last 3 — when, which update, the size — with Back up now at the top', SLOW, async () => {
    const bridge = backupsBridge();
    renderApp(bridge, { screen: 'updates' });
    const part = await backupsPart();
    await waitFor(() => expect(rows(part)).toHaveLength(3));
    expect(rows(part)).toEqual([
      ['2026-11-20T08:14:00.000Z', '0.36.2 → 0.37.0', '48.6 MB', false],
      ['2026-11-13T03:00:00.000Z', '0.36.1 → 0.36.2', '45.1 MB', false],
      ['2026-11-09T17:40:00.000Z', 'By hand · 0.36.1', '44.8 MB', false],
    ]);
    expect(within(part).getByRole('button', { name: BACKUPS_COPY.backUpNow })).toBeTruthy();
    // What backups are is the ⓘ's, never a line on the page (screen text design T3).
    expect(within(part).getByRole('button', { name: BACKUPS_COPY.about })).toBeTruthy();
    expect(part.textContent).not.toContain('The last 3 are kept');
    // It sits under Versions, before Level.
    const PARTS = ['Versions', 'Backups', 'Level', 'Pause', 'Background updates', 'Rollback'];
    const order = Array.from(document.querySelectorAll('section[aria-label]'))
      .map((each) => each.getAttribute('aria-label'))
      .filter((label) => label !== null && PARTS.includes(label));
    expect(order).toEqual(PARTS);
    expect(cliCalls(bridge)).toContainEqual({ kind: 'backupList' });
  });

  it(
    'as it ships, Restore is not shown: no Restore…, no Before a restore row, no Newer version, no word of restoring',
    SLOW,
    async () => {
      expect(RESTORE_SHOWN).toBe(false);
      const newer = listed('20261120T093000Z-0.37.2', {
        at: '2026-11-20T09:30:00.000Z',
        from: '0.37.2',
        reason: 'by hand',
        size: mb(48.9),
      });
      const bridge = backupsBridge({}, { backupList: list([newer, UPDATE_BACKUP, JOB_BACKUP], SLOT) });
      renderApp(bridge, { screen: 'updates' });
      const part = await backupsPart();
      await waitFor(() => expect(rows(part)).toHaveLength(3));
      expect(rows(part).map((row) => row[1])).toEqual(['By hand · 0.37.2', '0.36.2 → 0.37.0', '0.36.1 → 0.36.2']);
      expect(part.querySelector('[data-backup="before-restore"]')).toBeNull();
      expect(within(part).queryByRole('button', { name: BACKUPS_COPY.restore })).toBeNull();
      expect(part.textContent).not.toContain(BACKUPS_COPY.newer);
      expect(screen.getByRole('main').textContent ?? '').not.toMatch(/restor/i);
      // The ⓘ says nothing of restoring either, until Restore… is shown.
      expect(backupsInfo(false).join(' ')).not.toMatch(/restor/i);
      expect(backupsInfo(true).join(' ')).toMatch(/Restore puts a backup’s data back/);
      expect(count(bridge, 'backupRestore')).toBe(0);
    },
  );

  it('with none yet, it says No backups yet, and Back up now is there', SLOW, async () => {
    renderApp(backupsBridge({}, { backupList: list([]) }), { screen: 'updates' });
    const part = await backupsPart();
    expect(await within(part).findByText(BACKUPS_COPY.none)).toBeTruthy();
    expect(within(part).queryByRole('button', { name: BACKUPS_COPY.restore })).toBeNull();
    expect(within(part).getByRole('button', { name: BACKUPS_COPY.backUpNow })).toBeTruthy();
  });

  it('an older core takes no backups: no part, and nothing is asked', SLOW, async () => {
    const bridge = createFakeBridge(
      { installation: async () => ({ ...EXAMPLE_INSTALLATION, version: '0.36.2' }) },
      { updateStatus: STATUS, updateCheck },
    );
    renderApp(bridge, { screen: 'updates' });
    await screen.findByRole('region', { name: 'Versions' }, { timeout: 10_000 });
    expect(screen.queryByRole('region', { name: BACKUPS_COPY.title })).toBeNull();
    expect(count(bridge, 'backupList')).toBe(0);
  });

  it('Back up now spins while it works, takes one by hand, and the list shows it', SLOW, async () => {
    const made = later<CliResult>();
    let backups = list();
    const bridge = backupsBridge({ backupCreate: () => made.promise }, { backupList: () => backups });
    renderApp(bridge, { screen: 'updates' });
    const part = await backupsPart();
    await waitFor(() => expect(rows(part)).toHaveLength(3));
    const button = within(part).getByRole('button', { name: BACKUPS_COPY.backUpNow });
    fireEvent.click(button);
    // Busy, never disabled as well: cue-ui draws no spinner on a disabled button.
    await waitFor(() => expect(button.getAttribute('aria-busy')).toBe('true'));
    expect(button.hasAttribute('disabled')).toBe(false);
    expect(cliCalls(bridge)).toContainEqual({ kind: 'backupCreate', reason: 'by hand' });
    const fresh = listed('20261120T104100Z-0.37.0', {
      at: '2026-11-20T10:41:00.000Z',
      from: '0.37.0',
      reason: 'by hand',
      size: mb(48.9),
    });
    backups = list([fresh, UPDATE_BACKUP, JOB_BACKUP]);
    await act(async () => {
      made.settle({ status: 'ok', exit: 0, data: { id: fresh.id, path: fresh.path, manifest: fresh.manifest } });
    });
    expect(await screen.findByText(BACKUPS_COPY.backedUp)).toBeTruthy();
    await waitFor(() =>
      expect(rows(part)[0]).toEqual(['2026-11-20T10:41:00.000Z', 'By hand · 0.37.0', '48.9 MB', false]),
    );
    expect(rows(part)).toHaveLength(3);
    expect(button.getAttribute('aria-busy')).toBeNull();
  });

  it('a backup by hand that fails says what core said', SLOW, async () => {
    const bridge = backupsBridge({
      backupCreate: {
        status: 'failed',
        exit: 78,
        code: 'CONFIG',
        message: 'the backup could not be made: not enough space on this Mac',
        hint: null,
      },
    });
    renderApp(bridge, { screen: 'updates' });
    const part = await backupsPart();
    fireEvent.click(await within(part).findByRole('button', { name: BACKUPS_COPY.backUpNow }));
    expect((await within(part).findByRole('alert')).textContent).toContain(
      'the backup could not be made: not enough space on this Mac',
    );
  });
});

describe('Settings › Updates › Backups: Restore… (behind RESTORE_SHOWN, switched on)', () => {
  beforeEach(() => {
    restore.shown = true;
  });

  it('the copy kept before a restore is its own row, Before a restore, above the 3', SLOW, async () => {
    renderApp(backupsBridge({}, { backupList: list(undefined, SLOT) }), { screen: 'updates' });
    const part = await backupsPart();
    await waitFor(() => expect(rows(part)).toHaveLength(4));
    expect(rows(part)).toEqual([
      ['2026-11-20T10:41:00.000Z', 'Before a restore · 0.37.0', '49.2 MB', true],
      ['2026-11-20T08:14:00.000Z', '0.36.2 → 0.37.0', '48.6 MB', true],
      ['2026-11-13T03:00:00.000Z', '0.36.1 → 0.36.2', '45.1 MB', true],
      ['2026-11-09T17:40:00.000Z', 'By hand · 0.36.1', '44.8 MB', true],
    ]);
  });

  it('while Back up now works, Restore… waits', SLOW, async () => {
    const made = later<CliResult>();
    renderApp(backupsBridge({ backupCreate: () => made.promise }), { screen: 'updates' });
    const part = await backupsPart();
    await waitFor(() => expect(rows(part)).toHaveLength(3));
    const button = within(part).getByRole('button', { name: BACKUPS_COPY.backUpNow });
    fireEvent.click(button);
    await waitFor(() => expect(button.getAttribute('aria-busy')).toBe('true'));
    for (const each of within(part).getAllByRole('button', { name: BACKUPS_COPY.restore })) {
      expect(each.hasAttribute('disabled')).toBe(true);
    }
    await act(async () => {
      made.settle({ status: 'ok', exit: 0, data: { id: UPDATE_BACKUP.id } });
    });
  });

  it(
    'Restore… asks first, in four steps: the data only, its parts and sizes, and Cancel or Escape closes it',
    SLOW,
    async () => {
      const bridge = backupsBridge();
      renderApp(bridge, { screen: 'updates' });
      const part = await backupsPart();
      await waitFor(() => expect(rows(part)).toHaveLength(3));
      fireEvent.click(within(rowOf(part, UPDATE_BACKUP.id)).getByRole('button', { name: BACKUPS_COPY.restore }));
      const dialog = await screen.findByRole('alertdialog', {
        name: new RegExp(BACKUPS_COPY.confirmTitle.replace('?', '\\?')),
      });
      const steps = Array.from(dialog.querySelectorAll('[data-slot="restore-step"]')).map(
        (step) => step.querySelector('.font-medium')?.textContent,
      );
      expect(steps).toEqual([
        'Keep your current data aside',
        'Stop the event service',
        'Put back the data',
        'Start it again',
      ]);
      // Collection off, and every workflow, judge and subscriber off until approved again: the confirm's own words (T6).
      expect(dialog.textContent).toContain(BACKUPS_COPY.startSay);
      // What goes back is the data: its two parts, never settings or the secrets folder.
      const parts = dialog.querySelector('[data-slot="restore-parts"]')?.textContent ?? '';
      expect(parts).toContain('Event service and activity');
      expect(parts).toContain('Search');
      expect(parts).not.toContain('Secrets');
      expect(parts).not.toContain('Settings');
      expect(within(dialog).getByRole('button', { name: BACKUPS_COPY.aboutAside })).toBeTruthy();
      expect(stepStates(dialog)).toEqual(['idle', 'idle', 'idle', 'idle']);
      fireEvent.click(within(dialog).getByRole('button', { name: BACKUPS_COPY.cancel }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      // Escape closes it too, while nothing works.
      fireEvent.click(within(rowOf(part, UPDATE_BACKUP.id)).getByRole('button', { name: BACKUPS_COPY.restore }));
      const again = await screen.findByRole('alertdialog');
      fireEvent.keyDown(again, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(count(bridge, 'backupRestore')).toBe(0);
    },
  );

  it(
    'while a restore works its button spins, Cancel and Escape are off, the current step spins; then Restored, and collection is off',
    SLOW,
    async () => {
      const done = later<CliResult>();
      let backups = list();
      const bridge = backupsBridge({ backupRestore: () => done.promise }, { backupList: () => backups });
      renderApp(bridge, { screen: 'updates' });
      const part = await backupsPart();
      await waitFor(() => expect(rows(part)).toHaveLength(3));
      fireEvent.click(within(rowOf(part, UPDATE_BACKUP.id)).getByRole('button', { name: BACKUPS_COPY.restore }));
      const dialog = await screen.findByRole('alertdialog');
      const restore = within(dialog).getByRole('button', { name: BACKUPS_COPY.restoreButton });
      fireEvent.click(restore);
      // The data only: the backup's name, and nothing else.
      await waitFor(() => expect(cliCalls(bridge)).toContainEqual({ kind: 'backupRestore', id: UPDATE_BACKUP.id }));
      expect(cliCalls(bridge).filter((call) => call.kind === 'backupRestore')).toEqual([
        { kind: 'backupRestore', id: UPDATE_BACKUP.id },
      ]);
      await waitFor(() => expect(restore.getAttribute('aria-busy')).toBe('true'));
      expect(restore.hasAttribute('disabled')).toBe(false);
      const cancel = within(dialog).getByRole('button', { name: BACKUPS_COPY.cancel });
      expect(cancel.hasAttribute('disabled')).toBe(true);
      // Escape does nothing while it works, and a second press starts nothing.
      fireEvent.keyDown(dialog, { key: 'Escape' });
      fireEvent.click(restore);
      expect(screen.getByRole('alertdialog')).toBe(dialog);
      expect(count(bridge, 'backupRestore')).toBe(1);
      // The first step is under way, with its spinner.
      expect(stepStates(dialog)).toEqual(['now', 'wait', 'wait', 'wait']);
      expect(dialog.querySelectorAll('[data-slot="restore-step-spinner"]')).toHaveLength(1);
      // The event service stops for it: Stop is done, what is there still being kept aside.
      act(() => bridge.emit('event-service:changed', { ...EVENT_SERVICE.running, status: 'stopped', since: null }));
      await waitFor(() => expect(stepStates(dialog)).toEqual(['now', 'done', 'wait', 'wait']));
      // It runs again: the data is back, and Start it again is under way until core answers.
      act(() => bridge.emit('event-service:changed', EVENT_SERVICE.running));
      await waitFor(() => expect(stepStates(dialog)).toEqual(['done', 'done', 'done', 'now']));
      backups = list(undefined, SLOT);
      await act(async () => {
        done.settle({ status: 'ok', exit: 0, data: restored(UPDATE_BACKUP.id) });
      });
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(await screen.findByText(BACKUPS_COPY.restoredToast)).toBeTruthy();
      // Restored, on its row; what was there before is the new Before a restore, above the 3.
      await waitFor(() => expect(rows(part)).toHaveLength(4));
      expect(rowOf(part, UPDATE_BACKUP.id).textContent).toContain(BACKUPS_COPY.restored);
      expect(rowOf(part, 'before-restore').textContent).not.toContain(BACKUPS_COPY.restored);
      // Collection and workflows are off, with the way to the event service.
      const off = part.querySelector<HTMLElement>('[data-slot="restored-off"]');
      expect(off?.textContent).toContain(BACKUPS_COPY.switchedOff);
      fireEvent.click(within(off as HTMLElement).getByRole('button', { name: BACKUPS_COPY.eventService }));
      expect(await screen.findByRole('region', { name: 'Event service' }, { timeout: 10_000 })).toBeTruthy();
    },
  );

  it('a restore core refuses keeps the dialog, says why, and can be tried again', SLOW, async () => {
    const bridge = backupsBridge({
      backupRestore: {
        status: 'failed',
        exit: 10,
        code: 'APPROVAL_REQUIRED',
        message:
          "only a person can restore a backup of Agent Comms' data: in the Agent Comms app, or at an interactive terminal",
        hint: 'Do it in the app, or run this at your own terminal.',
      },
    });
    renderApp(bridge, { screen: 'updates' });
    const part = await backupsPart();
    await waitFor(() => expect(rows(part)).toHaveLength(3));
    fireEvent.click(within(rowOf(part, HAND_BACKUP.id)).getByRole('button', { name: BACKUPS_COPY.restore }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: BACKUPS_COPY.restoreButton }));
    const said = await within(dialog).findByRole('alert');
    expect(said.textContent).toContain('only a person can restore a backup');
    expect(said.textContent).toContain('Do it in the app, or run this at your own terminal.');
    const restore = within(dialog).getByRole('button', { name: BACKUPS_COPY.restoreButton });
    expect(restore.getAttribute('aria-busy')).toBeNull();
    expect(within(dialog).getByRole('button', { name: BACKUPS_COPY.cancel }).hasAttribute('disabled')).toBe(false);
    expect(stepStates(dialog)).toEqual(['idle', 'idle', 'idle', 'idle']);
  });

  it(
    'a backup a newer version made is refused before anything runs: Made by, This Mac runs, Close and Update…',
    SLOW,
    async () => {
      const newer = listed('20261120T093000Z-0.37.2', {
        at: '2026-11-20T09:30:00.000Z',
        from: '0.37.2',
        reason: 'by hand',
        size: mb(48.9),
      });
      const bridge = backupsBridge(
        { update: pending('Bring every app to 0.37.1') },
        { backupList: list([newer, UPDATE_BACKUP]) },
      );
      renderApp(bridge, { screen: 'updates' });
      const part = await backupsPart();
      await waitFor(() => expect(rows(part)).toHaveLength(2));
      // Its row says so, with what made it on hover.
      expect(rowOf(part, newer.id).textContent).toContain(BACKUPS_COPY.newer);
      fireEvent.click(within(rowOf(part, newer.id)).getByRole('button', { name: BACKUPS_COPY.restore }));
      const dialog = await screen.findByRole('alertdialog', { name: BACKUPS_COPY.refusedTitle });
      expect(dialog.textContent).toContain(BACKUPS_COPY.madeBy);
      expect(dialog.textContent).toContain('0.37.2');
      expect(dialog.textContent).toContain(BACKUPS_COPY.thisMacRuns);
      expect(dialog.textContent).toContain('0.37.0');
      expect(dialog.textContent).toContain(BACKUPS_COPY.updateFirst('0.37.2'));
      expect(within(dialog).getByRole('button', { name: BACKUPS_COPY.close })).toBeTruthy();
      // Update… goes to the update: the dialog closes and the update's button has the focus.
      fireEvent.click(within(dialog).getByRole('button', { name: BACKUPS_COPY.update }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      const versions = screen.getByRole('region', { name: 'Versions' });
      const update = await within(versions).findByRole('button', { name: CONNECTIONS_COPY.bringUpToDate });
      await waitFor(() => expect(document.activeElement).toBe(update));
      expect(count(bridge, 'backupRestore')).toBe(0);
    },
  );
});

describe('Settings › Updates › Backups: during an update', () => {
  it('the update says Backing up until its backup lands, then Installing', { timeout: 60_000 }, async () => {
    const installed = later<CliResult>();
    let backups = list();
    const bridge = backupsBridge(
      { update: pending('Bring every app to 0.37.1'), updateApproved: () => installed.promise },
      { backupList: () => backups },
    );
    renderApp(bridge, { screen: 'updates' });
    const versions = await screen.findByRole('region', { name: 'Versions' }, { timeout: 10_000 });
    await waitFor(() => expect(rows(screen.getByRole('region', { name: BACKUPS_COPY.title }))).toHaveLength(3));
    fireEvent.click(await within(versions).findByRole('button', { name: CONNECTIONS_COPY.bringUpToDate }));
    fireEvent.click(await within(versions).findByRole('button', { name: CONNECTIONS_COPY.approveAndUpdate }));
    const working = await waitFor(() => {
      const found = versions.querySelector('[data-slot="change-working"]');
      if (found === null) throw new Error('no word yet');
      return found;
    });
    expect(working.textContent).toBe(BACKUPS_COPY.backingUp);
    const approve = within(versions).getByRole('button', { name: CONNECTIONS_COPY.approveAndUpdate });
    expect(approve.getAttribute('aria-busy')).toBe('true');
    expect(approve.hasAttribute('disabled')).toBe(false);
    // Its backup lands: the update installs.
    const reads = count(bridge, 'backupList');
    backups = list([
      listed('20261120T104100Z-0.37.0-to-0.37.1', {
        at: '2026-11-20T10:41:00.000Z',
        from: '0.37.0',
        to: '0.37.1',
        reason: 'update',
        size: mb(48.9),
      }),
      UPDATE_BACKUP,
      JOB_BACKUP,
    ]);
    await waitFor(() => expect(working.textContent).toBe(BACKUPS_COPY.installing), {
      timeout: STEP_POLL_MS * 4,
    });
    expect(count(bridge, 'backupList')).toBeGreaterThan(reads);
    await act(async () => {
      installed.settle({ status: 'ok', exit: 0, data: { ok: true, status: 'updated' } });
    });
    expect(await within(versions).findByText(CONNECTIONS_COPY.updated)).toBeTruthy();
    expect(cliCalls(bridge)).toContainEqual({ kind: 'updateApproved', approvalId: ID });
  });

  it(
    'a backup that failed stops the update: Couldn’t back up · not updated, why, and the two ways on',
    SLOW,
    async () => {
      const failure = {
        at: '2026-11-20T10:41:00.000Z',
        reason: 'Not enough space on this Mac: 52 MB needed, 18 MB free.',
      };
      const installed = later<CliResult>();
      const bridge = backupsBridge(
        {
          update: pending('Bring every app to 0.37.1, with no backup first'),
          updateApproved: () => installed.promise,
        },
        { updateStatus: { ...STATUS, backups: { latest: UPDATE_BACKUP.id, lastFailure: failure } } },
      );
      renderApp(bridge, { screen: 'updates' });
      const versions = await screen.findByRole('region', { name: 'Versions' }, { timeout: 10_000 });
      const box = await waitFor(() => {
        const found = versions.querySelector<HTMLElement>('[data-slot="backup-failed"]');
        if (found === null) throw new Error('no box yet');
        return found;
      });
      expect(box.querySelector('[data-slot="backup-failed-title"]')?.textContent).toBe(BACKUPS_COPY.notUpdated);
      expect(box.textContent).toContain(failure.reason);
      expect(box.querySelector(`time[datetime="${failure.at}"]`)).not.toBeNull();
      // In place of the update's button, and said once: not again in Backups.
      expect(within(versions).queryByRole('button', { name: CONNECTIONS_COPY.bringUpToDate })).toBeNull();
      expect(
        screen.getByRole('region', { name: BACKUPS_COPY.title }).querySelector('[data-slot="backup-failed"]'),
      ).toBeNull();
      expect(within(box).getByRole('button', { name: BACKUPS_COPY.tryAgain })).toBeTruthy();
      // Update without a backup: `update --no-backup`, prepared and approved in the app, installing at once.
      fireEvent.click(within(box).getByRole('button', { name: BACKUPS_COPY.withoutBackup }));
      fireEvent.click(await within(versions).findByRole('button', { name: CONNECTIONS_COPY.approveAndUpdate }));
      const working = await waitFor(() => {
        const found = versions.querySelector('[data-slot="change-working"]');
        if (found === null) throw new Error('no word yet');
        return found;
      });
      expect(working.textContent).toBe(BACKUPS_COPY.installing);
      expect(cliCalls(bridge)).toContainEqual({ kind: 'update', noBackup: true });
      expect(cliCalls(bridge)).toContainEqual({ kind: 'updateApproved', approvalId: ID, noBackup: true });
      await act(async () => {
        installed.settle({ status: 'ok', exit: 0, data: { ok: true, status: 'updated', backup: null } });
      });
      expect(await within(versions).findByText(CONNECTIONS_COPY.updated)).toBeTruthy();
    },
  );

  it('Try again prepares the update with its backup', SLOW, async () => {
    const failure = { at: '2026-11-20T10:41:00.000Z', reason: 'Not enough space on this Mac.' };
    const bridge = backupsBridge(
      { update: pending('Bring every app to 0.37.1') },
      { updateStatus: { ...STATUS, backups: { latest: UPDATE_BACKUP.id, lastFailure: failure } } },
    );
    renderApp(bridge, { screen: 'updates' });
    const versions = await screen.findByRole('region', { name: 'Versions' }, { timeout: 10_000 });
    fireEvent.click(await within(versions).findByRole('button', { name: BACKUPS_COPY.tryAgain }));
    expect(await within(versions).findByRole('button', { name: CONNECTIONS_COPY.approveAndUpdate })).toBeTruthy();
    expect(cliCalls(bridge).filter((call) => call.kind === 'update')).toEqual([{ kind: 'update' }]);
  });

  it(
    'an update whose backup fails as it runs drops its preview for the failure, once the note is read',
    SLOW,
    async () => {
      let lastFailure: { at: string; reason: string } | null = null;
      const bridge = backupsBridge(
        {
          update: pending('Bring every app to 0.37.1'),
          updateApproved: async () => {
            lastFailure = { at: new Date().toISOString(), reason: 'the secrets part could not be copied (EACCES)' };
            return {
              status: 'failed',
              exit: 78,
              code: 'CONFIG',
              message:
                'nothing was updated: a backup could not be made first (the secrets part could not be copied (EACCES))',
              hint: 'Fix what stopped it and update again.',
            };
          },
        },
        { updateStatus: () => ({ ...STATUS, backups: { latest: UPDATE_BACKUP.id, lastFailure } }) },
      );
      renderApp(bridge, { screen: 'updates' });
      const versions = await screen.findByRole('region', { name: 'Versions' }, { timeout: 10_000 });
      fireEvent.click(await within(versions).findByRole('button', { name: CONNECTIONS_COPY.bringUpToDate }));
      fireEvent.click(await within(versions).findByRole('button', { name: CONNECTIONS_COPY.approveAndUpdate }));
      const box = await waitFor(() => {
        const found = versions.querySelector<HTMLElement>('[data-slot="backup-failed"]');
        if (found === null) throw new Error('no box yet');
        return found;
      });
      expect(box.textContent).toContain('the secrets part could not be copied (EACCES)');
      expect(within(versions).queryByRole('button', { name: CONNECTIONS_COPY.approveAndUpdate })).toBeNull();
      expect(within(box).getByRole('button', { name: BACKUPS_COPY.withoutBackup })).toBeTruthy();
    },
  );

  it(
    'with no update waiting, a backup that failed is said in Backups, with no way on but Back up now',
    SLOW,
    async () => {
      const failure = { at: '2026-11-20T10:41:00.000Z', reason: 'the backups folder could not be written (EACCES)' };
      const bridge = backupsBridge(
        {},
        {
          updateStatus: {
            ...STATUS,
            latest: STATUS.running,
            backups: { latest: UPDATE_BACKUP.id, lastFailure: failure },
          },
        },
      );
      renderApp(bridge, { screen: 'updates' });
      const part = await backupsPart();
      const box = await waitFor(() => {
        const found = part.querySelector<HTMLElement>('[data-slot="backup-failed"]');
        if (found === null) throw new Error('no box yet');
        return found;
      });
      expect(box.querySelector('[data-slot="backup-failed-title"]')?.textContent).toBe(BACKUPS_COPY.couldNotBackUp);
      expect(box.textContent).toContain(failure.reason);
      expect(within(box).queryAllByRole('button')).toEqual([]);
      expect(count(bridge, 'updateCheck')).toBe(0);
    },
  );

  it('Settings’ rail counts a backup that failed as one to look at', () => {
    const failure = { at: '2026-11-20T10:41:00.000Z', reason: 'no space' };
    const current = { ...STATUS, latest: STATUS.running };
    expect(updatesStanding({ state: 'ready', value: current })).toEqual({});
    expect(
      updatesStanding({ state: 'ready', value: { ...current, backups: { latest: null, lastFailure: failure } } }),
    ).toEqual({ count: 1, countTone: 'warn' });
  });

  it('Settings’ rail says nothing of a status that answered with nothing', () => {
    expect(updatesStanding({ state: 'ready', value: null as unknown as UpdateStatus })).toEqual({});
  });
});

describe('backups.ts: the readers', () => {
  it('reads core’s list: the 3, the slot, the last restore; a manifest that does not read is listed, never restorable', () => {
    const view = readBackupList({
      ...list([UPDATE_BACKUP, { id: '20261101T000000Z-0.36.0', path: `${FOLDER}/x`, manifest: null }], SLOT),
      lastRestore: { id: UPDATE_BACKUP.id, state: 'failed', at: '2026-11-20T10:45:00.000Z' },
    });
    expect(view?.backups.map((each) => [each.id, each.readable])).toEqual([
      [UPDATE_BACKUP.id, true],
      ['20261101T000000Z-0.36.0', false],
    ]);
    expect(view?.beforeRestore?.id).toBe('before-restore');
    expect(view?.lastRestore).toEqual({ id: UPDATE_BACKUP.id, state: 'failed', at: '2026-11-20T10:45:00.000Z' });
    expect(readBackupList({ backups: 'none' })).toBeNull();
    expect(readBackupList(null)).toBeNull();
    expect(readBackupList({ backups: [], lastRestore: { id: 'x', state: 'gone' } })?.lastRestore).toBeNull();
  });

  it('says which update a backup was for, its size, and which a newer version made', () => {
    const [update, job, hand] = readBackupList(list())?.backups ?? [];
    expect([update, job, hand].map((each) => (each === undefined ? null : backupWhat(each)))).toEqual([
      '0.36.2 → 0.37.0',
      '0.36.1 → 0.36.2',
      'By hand · 0.36.1',
    ]);
    const slot = readBackupList(list([], SLOT))?.beforeRestore;
    expect(slot === null || slot === undefined ? null : backupWhat(slot)).toBe('Before a restore · 0.37.0');
    const app = readBackupList(
      list([
        listed('20261120T081400Z-0.37.0', {
          at: '2026-11-20T08:14:00.000Z',
          from: '0.37.0',
          reason: 'update',
          size: 1,
        }),
      ]),
    )?.backups[0];
    expect(app === undefined ? null : backupWhat(app)).toBe('Update · 0.37.0');
    expect([sizeWords(12), sizeWords(65_536), sizeWords(mb(48.6)), sizeWords(mb(2048))]).toEqual([
      '12 B',
      '64 KB',
      '48.6 MB',
      '2.0 GB',
    ]);
    expect(madeByNewer('0.37.2', '0.37.0')).toBe(true);
    expect(madeByNewer('0.37.0', '0.37.0')).toBe(false);
    expect(madeByNewer('0.36.1', '0.37.0')).toBe(false);
    // A version that cannot be compared is refused, as core refuses it.
    expect(madeByNewer('not-a-version', '0.37.0')).toBe(true);
  });

  it('reads a restore’s result: collection off, and how the service came back', () => {
    expect(readRestore(restored(UPDATE_BACKUP.id))).toEqual({
      id: UPDATE_BACKUP.id,
      collection: 'off',
      service: 'started',
    });
    expect(readRestore({ ...restored('x'), collection: 'unchanged', service: 'not-started' })).toEqual({
      id: 'x',
      collection: 'unchanged',
      service: 'not-started',
    });
    expect(readRestore({})).toBeNull();
  });
});
