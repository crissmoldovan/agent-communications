import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APPROVAL_COPY } from '../components/ApprovalCard.tsx';
import { SLOW_TO_ANSWER } from '../components/ScreenState.tsx';
import { COPY } from '../copy.ts';
import type { Bridge, Call, CliResult } from '../ipc.ts';
import { APPROVALS_COPY, NOTHING_WAITING } from '../screens/Approvals.tsx';
import { cliKinds, createFakeBridge, EXAMPLE_INSTALLATION, failed } from './fake-bridge.ts';
import populated from './fixtures/approvals-pending.populated.json';
import { renderApp } from './render.tsx';

/*
 * Approvals (screens rework design 2026-11-16; board `approvals.html`): the list beside the approval (L1), one row of
 * controls at the list's top (L2), each approval in words with names and never its id (W1), its page one approve card
 * (J2), and counts that agree (W4). Made-up names only.
 */

const GMAIL = 'ap_7M2K9Q4R8T1V5W3X6Y0Z2A4B6C';
const CHANGE = 'ap_0123456789ABCDEFGHJKMNPQRS';
const SLACK = 'ap_ZZZZZZZZZZZZZZZZZZZZZZZZZZ';

/** A bridge whose CLI reads all wait until `release`, then answer from the fixtures. */
function heldBridge(): { bridge: Bridge; release: () => void } {
  const answers = createFakeBridge();
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const bridge = createFakeBridge({
    cli: async (call: Call): Promise<CliResult> => {
      await gate;
      return answers.cli(call);
    },
  });
  return { bridge, release };
}

/** The work area as wide as `px`, as a window that size lays it out: what decides a list beside its detail. */
function workArea(px: number): () => void {
  const original = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    if (this.dataset.slot !== 'screen-host') return original.call(this);
    return { width: px, height: 780, top: 0, left: 0, right: px, bottom: 780, x: 0, y: 0, toJSON: () => ({}) };
  };
  return () => {
    HTMLElement.prototype.getBoundingClientRect = original;
  };
}

const main = (): HTMLElement => screen.getByRole('main');

/** The page, once the shell is up: the installation is read before anything else shows. */
const opened = (): Promise<HTMLElement> => screen.findByRole('main');

/** The list's rows, by the approval each is. */
const rows = (): HTMLElement[] => Array.from(main().querySelectorAll<HTMLElement>('li[data-approval]'));

/** The row of one approval, once it is listed. */
async function rowOf(approvalId: string): Promise<HTMLElement> {
  return waitFor(() => {
    const found = main().querySelector<HTMLElement>(`li[data-approval="${approvalId}"]`);
    if (found === null) throw new Error(`no row for ${approvalId}`);
    return found;
  });
}

/** Opens one approval beside the list, and its page. */
async function pageOf(approvalId: string): Promise<HTMLElement> {
  fireEvent.click(within(await rowOf(approvalId)).getByRole('button'));
  return waitFor(() => {
    const found = main().querySelector<HTMLElement>(`[data-slot="approval-page"][data-approval="${approvalId}"]`);
    if (found === null) throw new Error(`no page for ${approvalId}`);
    return found;
  });
}

/** The approve card on a page (J2). */
const cardOn = (page: HTMLElement): HTMLElement => within(page).getByRole('region', { name: /^Approve:/ });

/** The list's one menu of what to show, its label and its count. */
const showMenu = (): HTMLElement => within(main()).getByRole('button', { name: /^Show:/ });
const shown = (): { label: string | null; count: string | null } => ({
  label: showMenu().querySelector('[data-slot="menu-button-label"]')?.textContent ?? null,
  count: showMenu().querySelector('[data-slot="menu-button-count"]')?.textContent ?? null,
});

/** Picks one of the menu's views. */
async function showView(name: RegExp): Promise<void> {
  fireEvent.click(showMenu());
  fireEvent.click(await screen.findByRole('menuitemcheckbox', { name }));
}

describe('Approvals', () => {
  it('is loading, empty, an error, slow and populated from the fixtures', async () => {
    // Loading: rows in the shape of the list's.
    const held = heldBridge();
    const loading = renderApp(held.bridge, { screen: 'approvals' });
    await screen.findByRole('heading', { level: 1, name: 'Approvals' });
    await waitFor(() => expect(main().querySelector('[data-slot="rows-skeleton"]')).not.toBeNull());
    expect(within(main()).getAllByRole('status', { name: COPY.loading }).length).toBeGreaterThan(0);
    held.release();
    loading.unmount();

    // Empty: one empty state for the page, with the way to what no longer waits (L6).
    const empty = renderApp(createFakeBridge({}, { approvalsPending: [] }), { screen: 'approvals' });
    expect(await within(await opened()).findByRole('heading', { name: NOTHING_WAITING })).toBeTruthy();
    expect(within(main()).getByRole('button', { name: APPROVALS_COPY.seeRecent })).toBeTruthy();
    expect(rows()).toEqual([]);
    empty.unmount();

    // An error: what went wrong, as text, with Try again.
    const answers = createFakeBridge();
    const broken = renderApp(
      createFakeBridge({
        cli: async (call: Call) =>
          call.kind === 'approvalsPending'
            ? failed('IO_ERROR', 'the approvals folder could not be read', null, 1)
            : answers.cli(call),
      }),
      { screen: 'approvals' },
    );
    const alert = await within(await opened()).findByRole('alert');
    expect(alert.textContent).toContain('the approvals folder could not be read');
    expect(within(alert).getByRole('button', { name: COPY.tryAgain })).toBeTruthy();
    broken.unmount();

    // One that only ran out of time is slow, not broken (owner feedback 2026-11-02).
    const slow = renderApp(
      createFakeBridge({
        cli: async (call: Call) =>
          call.kind === 'approvalsPending'
            ? failed('APP_TIMEOUT', 'core did not answer within 30 seconds', null, -1)
            : answers.cli(call),
      }),
      { screen: 'approvals' },
    );
    expect(await within(await opened()).findByText(SLOW_TO_ANSWER)).toBeTruthy();
    expect(within(main()).queryByRole('alert')).toBeNull();
    slow.unmount();

    // Populated: a row each, saying what it does in words.
    renderApp(createFakeBridge(), { screen: 'approvals' });
    await rowOf(GMAIL);
    expect(rows().map((row) => row.dataset.approval)).toEqual([GMAIL, CHANGE, SLACK]);
    expect(rows().map((row) => row.querySelector('[data-slot="row-title"]')?.textContent)).toEqual([
      'Send to From outside: jo@example.com',
      'From outside: updates: every-14-days → never',
      'Download From outside: plan.pdf',
    ]);
    const send = await pageOf(GMAIL);
    const card = cardOn(send);
    expect(within(card).getByRole('heading', { name: 'Approve: send this message' })).toBeTruthy();
    expect(within(card).getByText('To')).toBeTruthy();
    expect(within(card).getByText('Subject')).toBeTruthy();
    // Each string the CLI enveloped stands as the sender's, as text, none of its tag.
    expect(
      Array.from(card.querySelectorAll('[data-slot="sender-words"] span.whitespace-pre-wrap')).map(
        (span) => span.textContent,
      ),
    ).toEqual(['jo@example.com', 'The figures you asked for']);

    const change = cardOn(await pageOf(CHANGE));
    expect(within(change).getByRole('heading', { name: 'Approve: this change' })).toBeTruthy();
    expect(within(change).getByText(APPROVAL_COPY.appliesTo)).toBeTruthy();
    // Core's exact change, folded.
    const exact = change.querySelector<HTMLDetailsElement>('[data-slot="approve-exact"]');
    expect(exact?.open).toBe(false);
    expect(exact?.textContent).toContain('updates: every-14-days → never');

    const download = cardOn(await pageOf(SLACK));
    expect(within(download).getByText(APPROVAL_COPY.files)).toBeTruthy();
    expect(download.textContent).toContain('plan.pdf');

    // Nothing in any row or page is markup, and no envelope's tag or boundary shows.
    expect(main().querySelector('img,a,script,iframe')).toBeNull();
    for (const hidden of ['untrusted-content', 'boundary', 'Q1w2E3r4', 'T5y6U7i8', 'O9p0A1s2']) {
      expect(main().textContent).not.toContain(hidden);
    }
  });

  it('beside the list, the first approval is open until another is picked', async () => {
    const restore = workArea(1300);
    try {
      renderApp(createFakeBridge(), { screen: 'approvals' });
      await opened();
      const first = await waitFor(() => {
        const page = document.querySelector<HTMLElement>('[data-slot="approval-page"]');
        if (page === null) throw new Error('nothing open');
        return page;
      });
      const listed = rows().map((row) => row.dataset.approval);
      expect(first.dataset.approval).toBe(listed[0]);
      const other = listed.find((id) => id !== listed[0]) as string;
      const picked = await pageOf(other);
      expect(picked.dataset.approval).toBe(other);
    } finally {
      restore();
    }
  });

  it('one at a time (a work area under a list’s and an item’s least), the list shows with nothing open', async () => {
    const restore = workArea(560);
    try {
      renderApp(createFakeBridge(), { screen: 'approvals' });
      await opened();
      await rowOf(GMAIL);
      expect(document.querySelector('[data-slot="approval-page"]')).toBeNull();
    } finally {
      restore();
    }
  });

  it('shows no approval’s id on the screen: it is behind ⋯ → Copy the approval’s id (W1)', async () => {
    const bridge = createFakeBridge();
    renderApp(bridge, { screen: 'approvals' });
    const page = await pageOf(GMAIL);
    expect(main().textContent).not.toMatch(/ap_[0-9A-Z]{26}/);
    fireEvent.click(within(page).getByRole('button', { name: APPROVALS_COPY.more }));
    fireEvent.click(await screen.findByRole('menuitem', { name: APPROVALS_COPY.copyId }));
    await waitFor(() =>
      expect(bridge.calls.filter((call) => call.command === 'copyText').map((call) => call.args)).toEqual([GMAIL]),
    );
  });

  it('is one row of controls at the list’s top, the icon never shrinking (L2)', async () => {
    renderApp(createFakeBridge(), { screen: 'approvals' });
    await rowOf(GMAIL);
    const row = main().querySelector<HTMLElement>('[data-slot="list-controls"]') as HTMLElement;
    expect(row.className).toContain('flex-nowrap');
    expect(within(row).getByRole('button', { name: APPROVALS_COPY.refresh }).className).toContain('shrink-0');
    expect(within(row).getByRole('button', { name: /^Show:/ }).className).toContain('min-w-0');
    expect(row.querySelectorAll('button')).toHaveLength(2);
  });

  it('Turn down runs approvalRevoke with that id and reads the list again; the counts follow (W4)', async () => {
    const revoked = new Set<string>();
    const bridge = createFakeBridge(
      {},
      {
        approvalsPending: () => populated.filter((approval) => !revoked.has(approval.approvalId)),
        approvalRevoke: (call: Call) => {
          const { approvalId } = call as Extract<Call, { kind: 'approvalRevoke' }>;
          revoked.add(approvalId);
          return { approvalId, state: 'revoked' };
        },
      },
    );
    renderApp(bridge, { screen: 'approvals' });
    const page = await pageOf(GMAIL);
    // The menu's count is the rows shown, and the menu's Waiting says the same.
    expect(shown()).toEqual({ label: APPROVALS_COPY.waiting, count: '3' });
    expect(rows()).toHaveLength(3);
    const before = bridge.calls.length;
    fireEvent.click(within(cardOn(page)).getByRole('button', { name: APPROVAL_COPY.turnDown }));
    await waitFor(() => expect(main().querySelector(`li[data-approval="${GMAIL}"]`)).toBeNull());
    // Turned down, then the list read again: nothing else, and nothing sent to Terminal.
    expect(bridge.calls.slice(before)).toEqual([
      { command: 'cli', args: { kind: 'approvalRevoke', approvalId: GMAIL } },
      { command: 'cli', args: { kind: 'approvalsPending' } },
    ]);
    expect(rows()).toHaveLength(2);
    expect(shown().count).toBe('2');
    fireEvent.click(showMenu());
    const waiting = await screen.findByRole('menuitemcheckbox', { name: /^Waiting/ });
    expect(waiting.textContent).toBe('Waiting2');
  });

  it('a turn-down that fails says why and keeps the approval', async () => {
    const answers = createFakeBridge();
    const bridge = createFakeBridge({
      cli: async (call: Call) =>
        call.kind === 'approvalRevoke'
          ? failed('NOT_FOUND', 'no approval has that id', 'It may have expired.')
          : answers.cli(call),
    });
    renderApp(bridge, { screen: 'approvals' });
    const card = cardOn(await pageOf(SLACK));
    fireEvent.click(within(card).getByRole('button', { name: APPROVAL_COPY.turnDown }));
    const alert = await within(card).findByRole('alert');
    expect(alert.textContent).toContain('no approval has that id');
    expect(alert.textContent).toContain('It may have expired.');
    expect(cliKinds(bridge).filter((kind) => kind === 'approvalsPending')).toHaveLength(1);
  });

  it("Approve in Terminal opens that channel's approve", async () => {
    const bridge = createFakeBridge();
    renderApp(bridge, { screen: 'approvals' });
    for (const id of [GMAIL, CHANGE, SLACK]) {
      const card = cardOn(await pageOf(id));
      fireEvent.click(within(card).getByRole('button', { name: COPY.approveInTerminal }));
      expect(await within(card).findByText('Opened in Terminal.')).toBeTruthy();
    }
    expect(bridge.calls.filter((call) => call.command === 'openInTerminal')).toEqual([
      { command: 'openInTerminal', args: { kind: 'approve', product: 'gmail', approvalId: GMAIL } },
      { command: 'openInTerminal', args: { kind: 'approve', product: 'core', approvalId: CHANGE } },
      { command: 'openInTerminal', args: { kind: 'approve', product: 'slack', approvalId: SLACK } },
    ]);
    // The app approved nothing and changed nothing itself: only reads went to the CLI — with the events service's own
    // version, which says whether it has the queue (0.30.0).
    for (const kind of cliKinds(bridge))
      expect(['approvalsPending', 'updateStatus', 'eventsStatus', 'doctor', 'version']).toContain(kind);
  });

  it('says so when no terminal opens and the command is copied', async () => {
    const bridge = createFakeBridge({
      openInTerminal: async () => ({ outcome: 'copied', reason: 'noTerminal', revoked: null }),
    });
    renderApp(bridge, { screen: 'approvals' });
    const card = cardOn(await pageOf(GMAIL));
    fireEvent.click(within(card).getByRole('button', { name: COPY.approveInTerminal }));
    expect(await within(card).findByText(COPY.noTerminal)).toBeTruthy();
  });

  it("no Approve in Terminal when the channel's launcher is missing; Turn down stays", async () => {
    const bridge = createFakeBridge({
      installation: async () => ({ ...EXAMPLE_INSTALLATION, present: ['core', 'gmail'] }),
    });
    renderApp(bridge, { screen: 'approvals' });
    const slack = cardOn(await pageOf(SLACK));
    expect(within(slack).queryByRole('button', { name: COPY.approveInTerminal })).toBeNull();
    expect(within(slack).getByRole('button', { name: APPROVAL_COPY.turnDown })).toBeTruthy();
    expect(within(cardOn(await pageOf(GMAIL))).getByRole('button', { name: COPY.approveInTerminal })).toBeTruthy();
    expect(within(cardOn(await pageOf(CHANGE))).getByRole('button', { name: COPY.approveInTerminal })).toBeTruthy();
  });

  it("an earlier release's approval, or one for a channel the app has no launcher for, is shown and never sent to Terminal", async () => {
    const legacy = {
      approvalId: 'ap_1111111111111111111111111A',
      kind: 'send',
      channel: 'gmail',
      state: 'pending',
      legacy: true,
      said: 'an earlier release’s Gmail approval: shown, and never used here',
    };
    const unknown = { approvalId: 'ap_2222222222222222222222222B', kind: 'change', channel: 'teams', state: 'pending' };
    renderApp(createFakeBridge({}, { approvalsPending: [legacy, unknown] }), { screen: 'approvals' });
    const old = cardOn(await pageOf(legacy.approvalId));
    expect(within(old).getByText(legacy.said)).toBeTruthy();
    expect(within(old).queryByRole('button', { name: COPY.approveInTerminal })).toBeNull();
    expect(within(old).getByRole('button', { name: APPROVAL_COPY.turnDown })).toBeTruthy();
    expect((await rowOf(legacy.approvalId)).textContent).toContain(APPROVAL_COPY.earlier);
    const other = await pageOf(unknown.approvalId);
    expect(other.querySelector('[data-slot="detail-meta"]')?.textContent).toContain('teams');
    expect(within(cardOn(other)).queryByRole('button', { name: COPY.approveInTerminal })).toBeNull();
  });

  it('Waiting comes first, with its count in the menu; Recent is read only when it is chosen', async () => {
    const bridge = createFakeBridge();
    renderApp(bridge, { screen: 'approvals' });
    await rowOf(GMAIL);
    expect(shown()).toEqual({ label: APPROVALS_COPY.waiting, count: '3' });
    fireEvent.click(showMenu());
    const items = await screen.findAllByRole('menuitemcheckbox');
    expect(items.map((item) => [item.textContent, item.getAttribute('aria-checked')])).toEqual([
      ['Waiting3', 'true'],
      [APPROVALS_COPY.recentChoice, 'false'],
    ]);
    fireEvent.keyDown(items[0] as HTMLElement, { key: 'Escape' });
    // Until Recent is chosen, only what waits is read.
    expect(new Set(cliKinds(bridge).filter((kind) => kind.startsWith('approval')))).toEqual(
      new Set(['approvalsPending']),
    );
  });

  it('a row says how long it still waits, and a send from another workspace says so', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-19T09:15:00.000Z'));
    try {
      const other = { ...populated[0], otherWorkspaceLine: 'This session is working on a message in acme.' };
      renderApp(createFakeBridge({}, { approvalsPending: [other, populated[1], populated[2]] }), {
        screen: 'approvals',
      });
      const marks = async (id: string) => (await rowOf(id)).querySelector('[data-slot="status-mark"]')?.textContent;
      expect(await marks(GMAIL)).toBe(APPROVAL_COPY.otherWorkspace);
      expect(await marks(CHANGE)).toBe(APPROVAL_COPY.minutesLeft(35));
      expect(await marks(SLACK)).toBe(APPROVAL_COPY.minutesLeft(25));
    } finally {
      vi.useRealTimers();
    }
  });

  it('an answer in no shape the app knows is an error, not a crash', async () => {
    renderApp(createFakeBridge({}, { approvalsPending: { approvals: 'none' } }), { screen: 'approvals' });
    expect((await within(await opened()).findByRole('alert')).textContent).toContain(APPROVALS_COPY.unreadable);
  });
});

/** Chooses Recent, as a person would, and waits for what it read. */
async function openRecent(): Promise<void> {
  await opened();
  await waitFor(() => expect(within(main()).queryByRole('button', { name: /^Show:/ })).not.toBeNull());
  await showView(/^Recent/);
  await waitFor(() => expect(main().querySelector('[data-slot="rows-skeleton"]')).toBeNull());
}

describe('Approvals → Recent (S5)', () => {
  // Only the clock is held, at noon on the fixtures' last day: the 30 days are counted back from it.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-25T12:00:00.000Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('lists what no longer waits from the last 30 days, newest first: which it was, where, how it ended, when', async () => {
    const bridge = createFakeBridge();
    renderApp(bridge, { screen: 'approvals' });
    await openRecent();
    // One list for each finished state, and no other state, read only once Recent is chosen.
    const asked = bridge.calls
      .filter((call) => call.command === 'cli' && (call.args as Call).kind === 'approvalsFinished')
      .map((call) => (call.args as Extract<Call, { kind: 'approvalsFinished' }>).state);
    expect(asked).toEqual(['approved', 'used', 'failed', 'unknown', 'expired', 'revoked']);
    await waitFor(() => expect(rows()).toHaveLength(6));
    // The one decided in September is past the 30 days.
    expect(rows().map((row) => [row.dataset.approval, row.dataset.state])).toEqual([
      ['ap_01RECENT000000000000000004', 'approved'],
      ['ap_01RECENT000000000000000001', 'used'],
      ['ap_01RECENT000000000000000002', 'revoked'],
      ['ap_01RECENT000000000000000003', 'expired'],
      ['ap_01RECENT000000000000000005', 'failed'],
      ['ap_01RECENT000000000000000006', 'unknown'],
    ]);
    const decision = (row: HTMLElement | undefined) =>
      row?.querySelector('[data-slot="decision"]')?.textContent ?? null;
    // The board's words: a turned-down one, and a send nobody knows went (screens rework, board `approvals.html`).
    expect(rows().map(decision)).toEqual(['Approved', 'Sent', 'Turned down', 'Expired', 'Failed', 'Not known if sent']);
    // The menu's count is the rows shown (W4).
    expect(shown()).toEqual({ label: APPROVALS_COPY.recent, count: '6' });
    // Which send it was (screens rework design: "Recent says which send"), a sender's words as text; no id on screen.
    const sent = rows()[1] as HTMLElement;
    expect(sent.querySelector('[data-slot="row-title"]')?.textContent).toBe('Send to From outside: jo@example.com');
    expect(sent.querySelector('[data-slot="row-meta"]')?.textContent).toBe('Gmail');
    expect(sent.querySelector('time[datetime="2026-10-25T09:24:02.000Z"]')).not.toBeNull();
    expect(main().textContent).not.toMatch(/ap_01RECENT|in_01EXAMPLE/);
    // A failure says what went wrong, and what it was, as plain sections.
    fireEvent.click(within(rows()[4] as HTMLElement).getByRole('button'));
    const page = await waitFor(() => {
      const found = main().querySelector<HTMLElement>('[data-slot="approval-page"]');
      if (found === null) throw new Error('no page');
      return found;
    });
    expect(within(page).getByRole('region', { name: APPROVALS_COPY.wentWrong }).textContent).toContain(
      'the domain is not verified',
    );
    expect(page.querySelector('[data-slot="detail-meta"] [data-slot="status-mark"]')?.textContent).toBe('Failed');
    // Read-only, and no markup from a sender anywhere.
    expect(within(page).queryByRole('region', { name: /^Approve:/ })).toBeNull();
    expect(main().querySelector('img,script,iframe')).toBeNull();
    for (const kind of cliKinds(bridge)) {
      expect(['approvalsPending', 'approvalsFinished', 'updateStatus', 'eventsStatus', 'doctor', 'version']).toContain(
        kind,
      );
    }
  });

  it('nothing finished says so; a list that fails is said beside what the others found', async () => {
    const empty = renderApp(createFakeBridge({}, { approvalsFinished: [] }), { screen: 'approvals' });
    await openRecent();
    expect(await within(main()).findByRole('heading', { name: APPROVALS_COPY.nothingRecent })).toBeTruthy();
    empty.unmount();

    const answers = createFakeBridge();
    renderApp(
      createFakeBridge({
        cli: async (call: Call) =>
          call.kind === 'approvalsFinished' && call.state === 'expired'
            ? failed('IO', 'the approvals folder could not be read')
            : answers.cli(call),
      }),
      { screen: 'approvals' },
    );
    await openRecent();
    expect((await within(main()).findByRole('alert')).textContent).toBe(
      'Some finished approvals could not be read: the approvals folder could not be read',
    );
    expect(rows().map((row) => row.dataset.state)).toEqual(['approved', 'used', 'revoked', 'failed', 'unknown']);
  });

  it('every list failing is an error, as text', async () => {
    renderApp(createFakeBridge({}, { approvalsFinished: { approvals: 'none' } }), { screen: 'approvals' });
    await openRecent();
    expect((await within(main()).findByRole('alert')).textContent).toContain('The approvals list could not be read.');
  });

  it('a deep link opens Waiting again, over Recent, at its approval', async () => {
    const bridge = createFakeBridge();
    renderApp(bridge, { screen: 'approvals' });
    await openRecent();
    await act(async () => bridge.emit('deep-link', { approvalId: SLACK }));
    await waitFor(() => expect(shown().label).toBe(APPROVALS_COPY.waiting));
    const row = await rowOf(SLACK);
    await waitFor(() => expect(row.hasAttribute('data-current')).toBe(true));
  });
});

describe('a deep link on Approvals', () => {
  const scrollIntoView = vi.fn();
  beforeEach(() => {
    scrollIntoView.mockClear();
    Element.prototype.scrollIntoView = scrollIntoView;
  });
  afterEach(() => {
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  it('a deep link opens its approval, and an unknown id says it is no longer waiting', async () => {
    const bridge = createFakeBridge({ takeDeepLink: async () => ({ approvalId: SLACK }) });
    renderApp(bridge);
    await screen.findByRole('heading', { level: 1, name: 'Approvals' });
    const page = await waitFor(() => {
      const found = main().querySelector<HTMLElement>(`[data-slot="approval-page"][data-approval="${SLACK}"]`);
      if (found === null) throw new Error('no page');
      return found;
    });
    // Only that one is marked, its page is scrolled to, and it has the focus.
    await waitFor(() =>
      expect((main().querySelector(`li[data-approval="${SLACK}"]`) as HTMLElement).hasAttribute('data-current')).toBe(
        true,
      ),
    );
    for (const other of [GMAIL, CHANGE]) expect((await rowOf(other)).hasAttribute('data-current')).toBe(false);
    expect(scrollIntoView.mock.contexts).toContain(page);
    expect(document.activeElement).toBe(page);
    expect(screen.queryByText(APPROVALS_COPY.gone)).toBeNull();

    // A link to an approval that is not waiting any more.
    await act(async () => bridge.emit('deep-link', { approvalId: 'ap_9999999999999999999999999Z' }));
    expect(await screen.findByText(APPROVALS_COPY.gone)).toBeTruthy();
    expect(rows().filter((row) => row.hasAttribute('data-current'))).toEqual([]);
  });
});
