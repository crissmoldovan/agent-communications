import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CliResult } from '../ipc.ts';
import { STARTED_COPY } from '../screens/StartedSession.tsx';
import { SESSION_FOLLOW } from '../session-reads.ts';
import { scenarioBridge as bridgeAt } from './active-work-bridge.ts';
import { WORK_IDS } from './fixtures/active-work-scenario.ts';
import {
  HELD_TEXT,
  OTHER_RUN,
  runsWithStarted,
  STARTED_ID,
  STARTED_RUN,
  STARTED_SAID,
  STARTED_SUMMARY,
  startedList,
  startedRunShow,
  startedShow,
} from './fixtures/started-sessions.ts';
import { renderApp } from './render.tsx';

/*
 * Active work with a session Agent Comms started (native sessions design 2026-11-21 §9.3; board `native-sessions.html`,
 * states `#working`, `#ended`, `#needs`, `#held`, `#handover`, `#failed`): the row's third line, the journey's stages,
 * the session's area with Stop or Open session, the hand-over card, a held summary's Release and Drop, and a Start a
 * session refused. Against the fake bridge and a made-up session: nothing runs, nothing is handed over, nothing is read.
 */

const SLOW = { timeout: 30_000 };
const KEY = `event:${WORK_IDS.quote}`;

// The app acts as the person only on macOS; elsewhere Release is at the terminal. These run as macOS unless one says.
const platform = vi.hoisted(() => ({ mac: true }));
vi.mock('../platform.ts', () => ({ isMac: () => platform.mac }));

afterEach(() => {
  cleanup();
  SESSION_FOLLOW.ms = 8_000;
  platform.mac = true;
});

/** A bridge whose quote work has a started session, standing as `state` says. */
function startedBridge(state: 'working' | 'ended' | 'needs' | 'held', more: Record<string, unknown> = {}) {
  const now = Date.now();
  const shown = startedShow(now, state);
  return bridgeAt(
    {
      eventsRunsList: runsWithStarted(now),
      eventsSessionsStarted: { sessions: [shown.session], more: false },
      eventsSessionShow: shown,
      eventsRunShow: startedRunShow(now, { held: state === 'held' }),
      eventsSessionStop: { session: STARTED_ID, stopped: true },
      eventsSessionSummary: { run: STARTED_RUN, step: 'comment', settled: true },
      ...more,
    },
    now,
  );
}

async function row(key = KEY): Promise<HTMLElement> {
  return await waitFor(() => {
    const found = document.querySelector<HTMLElement>(`li[data-work="${key}"]`);
    expect(found).not.toBeNull();
    return found as HTMLElement;
  }, SLOW);
}

async function openWork(key = KEY): Promise<HTMLElement> {
  fireEvent.click(within(await row(key)).getByRole('button'));
  return await waitFor(() => {
    const found = document.querySelector<HTMLElement>(`[data-slot="work-page"][data-work="${key}"]`);
    expect(found).not.toBeNull();
    return found as HTMLElement;
  }, SLOW);
}

const stageTitles = (page: HTMLElement) =>
  Array.from(page.querySelectorAll<HTMLElement>('[data-slot="stage-title"]')).map((each) => each.textContent);

/** What a line reads, without the From outside mark a screen reader hears before a sender's words. */
const shown = (element: Element | null | undefined) => (element?.textContent ?? '').replaceAll('From outside: ', '');

async function area(page: HTMLElement): Promise<HTMLElement> {
  return await waitFor(() => {
    const found = page.querySelector<HTMLElement>('[data-slot="started-session"] [data-slot="session-area"]');
    expect(found?.querySelector('[data-slot="session-lines"]')).toBeTruthy();
    return found as HTMLElement;
  }, SLOW);
}

describe('Active work with a session Agent Comms started', () => {
  it(
    'working: the row says so, with Claude Code’s latest line; its area follows the transcript, with Stop',
    SLOW,
    async () => {
      const bridge = startedBridge('working');
      renderApp(bridge, { screen: 'active-work' });
      const listed = await row();
      await waitFor(
        () => expect(listed.querySelector('[data-slot="status-mark"]')?.textContent).toBe('Session working'),
        SLOW,
      );
      // The third line: Claude Code's mark and what it is doing, the session's own words boxed in the app's line.
      await waitFor(() => {
        const third = listed.querySelector('[data-slot="started-row-line"]');
        expect(shown(third)).toContain('Claude Code is editing src/routes/pricing.tsx');
        expect(third?.querySelector('[data-slot="app-mark"]')?.textContent).toBe('C');
      }, SLOW);

      const page = await openWork();
      await waitFor(() => expect(stageTitles(page)).toContain('Session working'), SLOW);
      expect(stageTitles(page)).toContain('Session started');
      expect(page.textContent).toContain('Claude Code · Ask first');
      const found = await area(page);
      expect(found.querySelector('[data-slot="status-mark"]')?.textContent).toBe('Working');
      // Its lines are plain text: a sender's markup and link are words, never an element.
      expect(within(found).getByText(STARTED_SAID)).toBeTruthy();
      expect(found.querySelector('b, i, a[href]')).toBeNull();
      // Stop, while the turn runs: it spins and stays pressable, and stops this session's turn by its id.
      const stop = within(found).getByRole('button', { name: STARTED_COPY.stop });
      expect(within(found).queryByRole('button', { name: STARTED_COPY.open })).toBeNull();
      fireEvent.click(stop);
      await waitFor(
        () =>
          expect(bridge.calls.map((call) => call.args)).toContainEqual({
            kind: 'eventsSessionStop',
            session: STARTED_ID,
          }),
        SLOW,
      );
      expect(stop.hasAttribute('disabled')).toBe(false);
      // Read by its id from the run that started it; the hand-over never runs from a read.
      expect(bridge.calls.map((call) => call.args)).toContainEqual({ kind: 'eventsSessionShow', session: STARTED_ID });
      expect(bridge.calls.some((call) => call.command === 'openInTerminal')).toBe(false);
      expect(JSON.stringify({ ...localStorage })).not.toContain('pricing.tsx');
    },
  );

  it(
    'turn ended: its word, the files it changed or made, the summary marked as Claude Code’s, Open session',
    SLOW,
    async () => {
      const bridge = startedBridge('ended');
      renderApp(bridge, { screen: 'active-work' });
      await waitFor(
        async () => expect((await row()).querySelector('[data-slot="status-mark"]')?.textContent).toBe('Turn ended'),
        SLOW,
      );
      const page = await openWork();
      await waitFor(() => expect(stageTitles(page)).toContain('Turn ended · done'), SLOW);
      expect(page.textContent).toContain('Claude Code · Edit files');
      const files = page.querySelector<HTMLElement>('[data-slot="started-files"]');
      expect(files?.textContent).toContain('Changed 1 file, made 1');
      expect(
        Array.from(files?.querySelectorAll<HTMLElement>('[data-change]') ?? []).map((each) => shown(each)),
      ).toEqual(['Newsrc/content/pricing-faq.md', 'Changedsrc/routes/pricing.tsx']);
      const summary = page.querySelector<HTMLElement>('[data-slot="started-summary"]');
      expect(shown(summary)).toContain('Written by Claude Code, steered by alexandria@northwind.example');
      expect(within(summary as HTMLElement).getByText(STARTED_SUMMARY)).toBeTruthy();
      expect(summary?.querySelector('b, a[href]')).toBeNull();
      const found = await area(page);
      expect(found.querySelector('[data-slot="status-mark"]')?.textContent).toBe('Ended');
      expect(within(found).getByRole('button', { name: STARTED_COPY.open })).toBeTruthy();
      expect(within(found).queryByRole('button', { name: STARTED_COPY.stop })).toBeNull();
    },
  );

  it(
    'needs you: what it wanted, and Open session’s card first; Open in Terminal and Copy hand it over in Rust, by id',
    SLOW,
    async () => {
      const bridge = startedBridge('needs');
      renderApp(bridge, { screen: 'active-work' });
      const listed = await row();
      await waitFor(
        () => expect(listed.querySelector('[data-slot="status-mark"]')?.textContent).toBe('Needs you'),
        SLOW,
      );
      await waitFor(
        () =>
          expect(shown(listed.querySelector('[data-slot="started-row-line"]'))).toBe(
            'CClaude Code wanted to change 1 file',
          ),
        SLOW,
      );
      const page = await openWork();
      await waitFor(() => expect(stageTitles(page)).toContain('Needs you'), SLOW);
      expect(page.textContent).toContain('Wanted to change 1 file');
      const found = await area(page);
      // What it was refused, last among its lines, with the mode that refused it.
      expect(shown(found)).toContain(
        'Not allowed to change /example/home/work/acme-site-wt/ns-01234567/invoices/acme-1031.md · Ask first',
      );
      fireEvent.click(within(found).getByRole('button', { name: STARTED_COPY.open }));
      const card = await screen.findByRole('dialog', {}, SLOW);
      expect(within(card).getByText(STARTED_COPY.handoverTitle)).toBeTruthy();
      // The design's order: files, what it wanted, who steered it; what Terminal gives it; Cancel, Copy, Open.
      expect(Array.from(card.querySelectorAll('dt')).map((each) => each.textContent)).toEqual([
        STARTED_COPY.files,
        STARTED_COPY.wanted,
        STARTED_COPY.steeredBy,
      ]);
      expect(card.textContent).toContain('No files changed');
      expect(shown(card)).toContain('Change /example/home/work/acme-site-wt/ns-01234567/invoices/acme-1031.md');
      expect(shown(card)).toContain('alexandria@northwind.example');
      expect(card.textContent).toContain(STARTED_COPY.verified);
      for (const line of [STARTED_COPY.inTerminal, STARTED_COPY.planMode, STARTED_COPY.noMoreWork])
        expect(within(card).getByText(line)).toBeTruthy();
      const buttons = within(card)
        .getAllByRole('button')
        .map((each) => each.textContent)
        .filter((name) => name !== '');
      expect(buttons.slice(-3)).toEqual([COPY_CANCEL, STARTED_COPY.copyCommand, STARTED_COPY.openInTerminal]);
      // Nothing is handed over until the person asks.
      expect(bridge.calls.some((call) => call.command === 'openInTerminal')).toBe(false);
      fireEvent.click(within(card).getByRole('button', { name: STARTED_COPY.openInTerminal }));
      await waitFor(
        () =>
          expect(bridge.calls).toContainEqual({
            command: 'openInTerminal',
            args: { kind: 'resumeSession', session: STARTED_ID, copy: false },
          }),
        SLOW,
      );
      expect(await within(card).findByText('Opened in Terminal.', { exact: false }, SLOW)).toBeTruthy();
      // The window sends the session's id alone: never a worktree, a program or a command line.
      const sent = JSON.stringify(bridge.calls.filter((call) => call.command === 'openInTerminal'));
      expect(sent).not.toContain('acme-site-wt');
      expect(sent).not.toContain('--resume');
      expect(bridge.calls.map((call) => call.args)).not.toContainEqual(
        expect.objectContaining({ kind: 'eventsSessionHandOver' }),
      );
    },
  );

  it('Copy the command: through the same card, by id, and the copy said', SLOW, async () => {
    const bridge = startedBridge('ended');
    renderApp(bridge, { screen: 'active-work' });
    const page = await openWork();
    const found = await area(page);
    fireEvent.click(within(found).getByRole('button', { name: STARTED_COPY.more }));
    fireEvent.click(await screen.findByRole('menuitem', { name: STARTED_COPY.copyCommand }, SLOW));
    const card = await screen.findByRole('dialog', {}, SLOW);
    expect(within(card).getByText('Changed 1 file, made 1')).toBeTruthy();
    fireEvent.click(within(card).getByRole('button', { name: STARTED_COPY.copyCommand }));
    await waitFor(
      () =>
        expect(bridge.calls).toContainEqual({
          command: 'openInTerminal',
          args: { kind: 'resumeSession', session: STARTED_ID, copy: true },
        }),
      SLOW,
    );
  });

  it('a summary held: Show it, then Release — the person’s act — or Drop', SLOW, async () => {
    let release: ((result: CliResult) => void) | undefined;
    const bridge = startedBridge('held', {
      eventsSessionSummary: () => ({ run: STARTED_RUN, step: 'comment', settled: true }),
    });
    const held = bridge as unknown as { summaryRelease: (run: string, step: string) => Promise<CliResult> };
    const original = held.summaryRelease.bind(bridge);
    held.summaryRelease = (run, step) => {
      void original(run, step);
      return new Promise<CliResult>((resolve) => {
        release = resolve;
      });
    };
    renderApp(bridge, { screen: 'active-work' });
    await waitFor(
      async () => expect((await row()).querySelector('[data-slot="status-mark"]')?.textContent).toBe('Summary held'),
      SLOW,
    );
    const page = await openWork();
    await waitFor(() => expect(stageTitles(page)).toContain('Summary held'), SLOW);
    expect(stageTitles(page)).toContain('Turn ended · done');
    const part = page.querySelector<HTMLElement>('[data-slot="started-held"]') as HTMLElement;
    expect(part.textContent).toContain('It may hold a secret, so');
    // Hidden until the person asks; the turn's stage does not show it either.
    expect(page.textContent).not.toContain('PO-7731');
    expect(page.textContent).not.toContain('example-only-not-a-key');
    fireEvent.click(within(part).getByRole('button', { name: STARTED_COPY.showIt }));
    // What Show it shows is the hold's own text, by its run and step — what Release sends — never the latest summary.
    expect(within(part).getByText(HELD_TEXT)).toBeTruthy();
    expect(within(part).queryByText(STARTED_SUMMARY)).toBeNull();
    expect(part.querySelector('i, a[href]')).toBeNull();
    const press = within(part).getByRole('button', { name: STARTED_COPY.release });
    fireEvent.click(press);
    await waitFor(() => expect(release).toBeDefined(), SLOW);
    expect(press.hasAttribute('disabled')).toBe(false);
    release?.({ status: 'ok', exit: 0, data: { run: STARTED_RUN, step: 'comment', settled: true } });
    expect(bridge.calls).toContainEqual({ command: 'summaryRelease', args: [STARTED_RUN, 'comment'] });
    // Release is never a cli call; Drop is.
    expect(bridge.calls.map((call) => call.args)).not.toContainEqual(expect.objectContaining({ answer: 'release' }));
    fireEvent.click(within(part).getByRole('button', { name: STARTED_COPY.drop }));
    await waitFor(
      () =>
        expect(bridge.calls.map((call) => call.args)).toContainEqual({
          kind: 'eventsSessionSummary',
          answer: 'drop',
          runId: STARTED_RUN,
          stepId: 'comment',
        }),
      SLOW,
    );
  });

  it(
    'a summary another run holds marks neither this work’s row nor its page, and offers no Release here',
    SLOW,
    async () => {
      const now = Date.now();
      const shown = startedShow(now, 'ended');
      // The session served a later run too, whose comment step holds its summary: that run's work, not this one's.
      const session = { ...shown.session, summaryHeld: true, heldRuns: [OTHER_RUN] };
      const bridge = bridgeAt(
        {
          eventsRunsList: runsWithStarted(now),
          eventsSessionsStarted: { sessions: [session], more: false },
          eventsSessionShow: {
            ...shown,
            session,
            held: [{ run: OTHER_RUN, step: 'comment', summary: shown.summary }],
          },
          eventsRunShow: startedRunShow(now),
        },
        now,
      );
      renderApp(bridge, { screen: 'active-work' });
      await waitFor(
        async () => expect((await row()).querySelector('[data-slot="status-mark"]')?.textContent).toBe('Turn ended'),
        SLOW,
      );
      const page = await openWork();
      await waitFor(() => expect(stageTitles(page)).toContain('Turn ended · done'), SLOW);
      expect(stageTitles(page)).not.toContain('Summary held');
      expect(page.querySelector('[data-slot="started-held"]')).toBeNull();
      expect(within(page).queryByRole('button', { name: STARTED_COPY.release })).toBeNull();
      // Its own turn's summary shows, as any turn's does: nothing of this run is held.
      expect(page.querySelector('[data-slot="started-summary"]')).not.toBeNull();
    },
  );

  it('a hold whose text can’t be read offers only Drop: nothing is released unseen', SLOW, async () => {
    const now = Date.now();
    const shown = startedShow(now, 'held');
    const bridge = bridgeAt(
      {
        eventsRunsList: runsWithStarted(now),
        eventsSessionsStarted: { sessions: [shown.session], more: false },
        eventsSessionShow: { ...shown, held: [{ run: STARTED_RUN, step: 'comment', summary: null }] },
        eventsRunShow: startedRunShow(now, { held: true }),
        eventsSessionSummary: { run: STARTED_RUN, step: 'comment', settled: true },
      },
      now,
    );
    renderApp(bridge, { screen: 'active-work' });
    const page = await openWork();
    const part = await waitFor(() => {
      const found = page.querySelector<HTMLElement>('[data-slot="started-held"] [data-slot="held-unread"]');
      expect(found).not.toBeNull();
      return found?.closest<HTMLElement>('[data-slot="started-held"]') as HTMLElement;
    }, SLOW);
    expect(within(part).queryByRole('button', { name: STARTED_COPY.showIt })).toBeNull();
    expect(within(part).queryByRole('button', { name: STARTED_COPY.release })).toBeNull();
    expect(within(part).getByRole('button', { name: STARTED_COPY.drop })).toBeTruthy();
  });

  it(
    'off a Mac, Release is Do it in Terminal with the same run and step, and the app releases nothing',
    SLOW,
    async () => {
      platform.mac = false;
      const bridge = startedBridge('held');
      renderApp(bridge, { screen: 'active-work' });
      const page = await openWork();
      const part = await waitFor(() => {
        const found = page.querySelector<HTMLElement>('[data-slot="started-held"]');
        expect(found && within(found).queryByRole('button', { name: STARTED_COPY.release })).toBeTruthy();
        return found as HTMLElement;
      }, SLOW);
      fireEvent.click(within(part).getByRole('button', { name: STARTED_COPY.release }));
      fireEvent.click(await within(part).findByRole('button', { name: 'Do it in Terminal' }, SLOW));
      await waitFor(
        () =>
          expect(bridge.calls.filter((call) => call.command === 'openInTerminal').map((call) => call.args)).toEqual([
            {
              kind: 'atTerminal',
              call: { kind: 'eventsSessionSummary', answer: 'release', runId: STARTED_RUN, stepId: 'comment' },
            },
          ]),
        SLOW,
      );
      expect(bridge.calls.some((call) => call.command === 'summaryRelease')).toBe(false);
    },
  );

  it(
    'while its changes can’t be read, the cards never say No files changed, and offer neither command nor folder',
    SLOW,
    async () => {
      const now = Date.now();
      // The list names the session; its show could not be read.
      const bridge = bridgeAt(
        {
          eventsRunsList: runsWithStarted(now),
          eventsSessionsStarted: { sessions: [startedShow(now, 'ended').session], more: false },
          eventsRunShow: startedRunShow(now),
        },
        now,
      );
      renderApp(bridge, { screen: 'active-work' });
      const page = await openWork();
      const found = await waitFor(() => {
        const area = page.querySelector<HTMLElement>('[data-slot="started-session"]');
        expect(area && within(area).queryByRole('button', { name: STARTED_COPY.open })).toBeTruthy();
        return area as HTMLElement;
      }, SLOW);
      expect(page.textContent).not.toContain('No files changed');
      fireEvent.click(within(found).getByRole('button', { name: STARTED_COPY.open }));
      const card = await screen.findByRole('dialog', {}, SLOW);
      expect(card.textContent).toContain(STARTED_COPY.changesUnread);
      expect(card.textContent).not.toContain('No files changed');
      for (const name of [STARTED_COPY.copyCommand, STARTED_COPY.openInTerminal])
        expect(within(card).getByRole('button', { name }).hasAttribute('disabled')).toBe(true);
      // Try again reads it again.
      const reads = () =>
        bridge.calls.filter((call) => (call.args as { kind?: string } | undefined)?.kind === 'eventsSessionShow');
      const before = reads().length;
      fireEvent.click(within(card).getByRole('button', { name: STARTED_COPY.tryAgain }));
      await waitFor(() => expect(reads().length).toBeGreaterThan(before), SLOW);
      expect(bridge.calls.some((call) => call.command === 'openInTerminal')).toBe(false);
      fireEvent.click(within(card).getByRole('button', { name: COPY_CANCEL }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), SLOW);
      // Open its folder, the same: the changes first, and no folder until they are read.
      fireEvent.click(within(found).getByRole('button', { name: STARTED_COPY.more }));
      fireEvent.click(await screen.findByRole('menuitem', { name: STARTED_COPY.openFolder }, SLOW));
      const folder = await screen.findByRole('dialog', {}, SLOW);
      expect(folder.textContent).toContain(STARTED_COPY.changesUnread);
      expect(within(folder).getByRole('button', { name: STARTED_COPY.openFolder }).hasAttribute('disabled')).toBe(true);
      expect(bridge.calls.some((call) => call.command === 'revealFolder')).toBe(false);
    },
  );

  it('a session no run started (a rule’s folder target) is listed and shown, with no run to open', SLOW, async () => {
    const now = Date.now();
    const shown = startedShow(now, 'ended');
    const runless = { ...shown.session, id: '7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', run: null };
    const bridge = bridgeAt(
      {
        eventsRunsList: runsWithStarted(now),
        // One session has no run: the list still reads, and the other is still this work's.
        eventsSessionsStarted: { sessions: [runless, shown.session], more: false },
        eventsSessionShow: shown,
        eventsRunShow: startedRunShow(now),
      },
      now,
    );
    renderApp(bridge, { screen: 'active-work' });
    await waitFor(
      async () => expect((await row()).querySelector('[data-slot="status-mark"]')?.textContent).toBe('Turn ended'),
      SLOW,
    );
  });

  it('a Start a session refused: the reason in words, and its fix', SLOW, async () => {
    const now = Date.now();
    const bridge = bridgeAt(
      {
        eventsRunsList: runsWithStarted(now),
        eventsSessionsStarted: { sessions: [], more: false },
        eventsRunShow: startedRunShow(now, { refused: 'NOT_SIGNED_IN' }),
      },
      now,
    );
    renderApp(bridge, { screen: 'active-work' });
    const page = await openWork();
    await waitFor(() => expect(stageTitles(page)).toContain('Start a session'), SLOW);
    expect(page.querySelector('[data-slot="started-failure"]')?.textContent).toBe(
      'Claude Code isn’t signed in on this Mac.',
    );
    expect(within(page).getByRole('button', { name: STARTED_COPY.signIn })).toBeTruthy();
    expect(within(page).getByRole('button', { name: STARTED_COPY.openRun })).toBeTruthy();
    // No session was made, so none is read.
    expect(bridge.calls.map((call) => call.args)).not.toContainEqual(
      expect.objectContaining({ kind: 'eventsSessionShow' }),
    );
  });

  it('a list without sessions leaves every row as it was', SLOW, async () => {
    const bridge = bridgeAt({ eventsSessionsStarted: startedList({ run: 'wfr_0123456789abcdefghjkmnpzzz' }) });
    renderApp(bridge, { screen: 'active-work' });
    const listed = await row();
    await waitFor(() => expect(listed.querySelector('[data-slot="status-mark"]')).not.toBeNull(), SLOW);
    expect(listed.querySelector('[data-slot="started-row-line"]')).toBeNull();
  });
});

/** Cancel's word, as every card says it. */
const COPY_CANCEL = 'Cancel';
