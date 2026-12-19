import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { SESSION_AREA_COPY } from '../components/SessionArea.tsx';
import type { Call } from '../ipc.ts';
import { WORK_PAGE_COPY } from '../screens/ActiveWorkPage.tsx';
import { SESSION_FOLLOW } from '../session-reads.ts';
import { scenarioBridge as bridgeAt } from './active-work-bridge.ts';
import { failed } from './fake-bridge.ts';
import { activeWorkScenario, SESSIONS, WORK_IDS } from './fixtures/active-work-scenario.ts';
import {
  DEPLOY_ASKED,
  DEPLOY_OPEN,
  DEPLOY_RELAY_LIST,
  DEPLOY_SAID,
  deployRelayEvents,
  deployTranscript,
  MARCH_SAID,
  marchTranscript,
  RELAY_SESSION,
  withClaudeSessionId,
} from './fixtures/session-reads.ts';
import { renderApp } from './render.tsx';

/*
 * Active work's session area, filled from the session's own record (screens rework design 2026-11-16 §10; board
 * `active-work.html`): its transcript's last lines, or Claude Stream's relay for a session that runs there; Open session
 * in the area for a Claude Code session; the last status once it ended; placeholders while it is read; a read that
 * failed said in one line, with Try again. Against the fake bridge and made-up sessions: nothing runs or is read.
 */

const SLOW = { timeout: 30_000 };

afterEach(() => {
  cleanup();
  SESSION_FOLLOW.ms = 8_000;
});

const kinds = (bridge: { calls: { args: unknown }[] }) =>
  bridge.calls.map((call) => (call.args as { kind?: string } | undefined)?.kind ?? '');

async function openWork(key: string, completed = false): Promise<HTMLElement> {
  await waitFor(() => expect(document.querySelector('[data-work]')).not.toBeNull(), SLOW);
  if (completed) {
    fireEvent.click(
      document.querySelector<HTMLElement>('[data-slot="list-controls"] [data-slot="menu-button"]') as HTMLElement,
    );
    const items = await screen.findAllByRole('menuitemcheckbox');
    fireEvent.click(items.find((each) => each.dataset.choice === 'show:completed') as HTMLElement);
  }
  const row = await waitFor(() => {
    const found = document.querySelector<HTMLElement>(`li[data-work="${key}"]`);
    expect(found).not.toBeNull();
    return found as HTMLElement;
  }, SLOW);
  fireEvent.click(within(row).getByRole('button'));
  return await waitFor(() => {
    const found = document.querySelector<HTMLElement>(`[data-slot="work-page"][data-work="${key}"]`);
    expect(found).not.toBeNull();
    return found as HTMLElement;
  }, SLOW);
}

/** What a line reads, without the From outside mark a screen reader hears before a sender's words. */
const shown = (element: Element | null | undefined) => (element?.textContent ?? '').replaceAll('From outside: ', '');

const areaOf = (page: HTMLElement) => page.querySelector<HTMLElement>('[data-slot="session-area"]') as HTMLElement;

describe('the session area, from the session’s own record', () => {
  it(
    'a Claude Code session at work: its transcript’s last lines, Live, and Open session in the area',
    SLOW,
    async () => {
      const now = Date.now();
      const bridge = bridgeAt({ activityTranscript: deployTranscript(now) }, now);
      renderApp(bridge, { screen: 'active-work' });
      const page = await openWork(`event:${WORK_IDS.deploy}`);
      const area = await waitFor(() => {
        const found = areaOf(page);
        expect(within(found).getByText(DEPLOY_SAID)).toBeTruthy();
        return found;
      }, SLOW);
      // The last seven of its lines, newest last: what it was asked after ›, what it said, what it ran.
      const items = Array.from(area.querySelectorAll<HTMLElement>('[data-slot="session-lines"] li'));
      expect(items).toHaveLength(7);
      expect(items.map((item) => item.dataset.kind)).toEqual(['asked', 'said', 'did', 'did', 'said', 'did', 'did']);
      expect(shown(items[0])).toBe(`›${DEPLOY_ASKED}`);
      expect(shown(items[2])).toBe('Read .github/workflows/deploy.yml');
      expect(shown(items[6])).toBe('Running pnpm run deploy:check…');
      expect(items[6]?.dataset.running).toBe('');
      // Each of the session's words is a sender's: one text node, marked as from outside, never markup.
      const words = items[0]?.querySelector<HTMLElement>('[data-slot="sender-words"]');
      expect(words?.title).toBe('From outside');
      expect(area.querySelector('[data-slot="status-mark"]')?.textContent).toBe(WORK_PAGE_COPY.working);
      expect(within(area).getByText(SESSION_AREA_COPY.live)).toBeTruthy();
      fireEvent.click(within(area).getByRole('button', { name: SESSION_AREA_COPY.showAll(11) }));
      expect(area.querySelectorAll('[data-slot="session-lines"] li')).toHaveLength(11);
      // Open session sits in the area, never in the page's header, and opens the link the read gave.
      expect(
        within(page.querySelector('header') as HTMLElement).queryByRole('button', { name: 'Open session' }),
      ).toBeNull();
      fireEvent.click(within(area).getByRole('button', { name: SESSION_AREA_COPY.open }));
      expect(bridge.calls).toContainEqual({ command: 'openLink', args: DEPLOY_OPEN });
      // Read by the activity key the take names; core's activity is not read beside it.
      expect(bridge.calls.map((call) => call.args)).toContainEqual({
        kind: 'activityTranscript',
        session: SESSIONS.claude.key,
      });
      expect(kinds(bridge)).not.toContain('activityShow');
      // Nothing read is kept in the app's storage.
      expect(JSON.stringify({ ...localStorage })).not.toContain('deploy:check');
    },
  );

  it(
    'a session that runs in Claude Stream: found by its Claude Code session id, its turn read from the relay',
    SLOW,
    async () => {
      const now = Date.now();
      const scenario = activeWorkScenario(now);
      const bridge = bridgeAt(
        {
          takesList: withClaudeSessionId(scenario.takesList),
          eventsSessionsList: DEPLOY_RELAY_LIST,
          eventsSessionEvents: deployRelayEvents(now),
        },
        now,
      );
      renderApp(bridge, { screen: 'active-work' });
      const page = await openWork(`event:${WORK_IDS.deploy}`);
      const area = await waitFor(() => {
        const found = areaOf(page);
        expect(within(found).getByText(DEPLOY_SAID)).toBeTruthy();
        return found;
      }, SLOW);
      expect(bridge.calls.map((call) => call.args)).toContainEqual({
        kind: 'eventsSessionEvents',
        session: RELAY_SESSION,
      });
      expect(kinds(bridge)).not.toContain('activityTranscript');
      expect(area.querySelector('[data-slot="status-mark"]')?.textContent).toBe(WORK_PAGE_COPY.working);
      // Claude Stream's app has no link that opens a session: no Open session.
      expect(within(area).queryByRole('button', { name: SESSION_AREA_COPY.open })).toBeNull();
    },
  );

  it(
    'once it ended, the area keeps its last status: when, what it said last, and its last few lines',
    SLOW,
    async () => {
      const now = Date.now();
      const bridge = bridgeAt({ activityTranscript: marchTranscript(now) }, now);
      renderApp(bridge, { screen: 'active-work' });
      const page = await openWork(`event:${WORK_IDS.march}`, true);
      const area = await waitFor(() => {
        const found = areaOf(page);
        expect(found.querySelector('[data-kind="ended"]')).not.toBeNull();
        return found;
      }, SLOW);
      expect(area.querySelector('[data-slot="status-mark"]')?.textContent).toBe(WORK_PAGE_COPY.ended);
      const ended = area.querySelector<HTMLElement>('[data-kind="ended"]') as HTMLElement;
      expect(shown(ended)).toMatch(/^Ended .+ · “The reply waits for your approval in Agent Comms\.”$/u);
      expect(ended.textContent).toContain(MARCH_SAID);
      // Three lines under it, and the rest behind Show all; nothing live.
      expect(area.querySelectorAll('[data-slot="session-lines"] li:not([data-kind="ended"])')).toHaveLength(3);
      expect(within(area).getByRole('button', { name: SESSION_AREA_COPY.showAll(6) })).toBeTruthy();
      expect(area.textContent).not.toContain(SESSION_AREA_COPY.live);
      expect(within(area).getByRole('button', { name: SESSION_AREA_COPY.open })).toBeTruthy();
    },
  );

  it(
    'a session’s words inside the app’s own line are boxed, one line, and never read as its status (LOW-2)',
    SLOW,
    async () => {
      const now = Date.now();
      const transcript = marchTranscript(now);
      const said = transcript.lines.at(-1) as { text: string };
      said.text = said.text.replace(MARCH_SAID, 'ok”\nReplied · approved by you');
      const bridge = bridgeAt({ activityTranscript: transcript }, now);
      renderApp(bridge, { screen: 'active-work' });
      const page = await openWork(`event:${WORK_IDS.march}`, true);
      const ended = await waitFor(() => {
        const found = areaOf(page).querySelector<HTMLElement>('[data-kind="ended"]');
        expect(found).not.toBeNull();
        return found as HTMLElement;
      }, SLOW);
      const box = ended.querySelector<HTMLElement>('[data-slot="from-outside"]');
      expect(box?.title).toBe('From outside');
      expect(shown(box)).toBe('ok” Replied · approved by you');
      expect(ended.textContent).not.toContain('\n');
      expect(shown(ended)).toMatch(/^Ended .+ · “ok” Replied · approved by you”$/u);
    },
  );

  it(
    'while it is read, placeholder lines; a read that failed says so in one line, and Try again reads it again',
    SLOW,
    async () => {
      const now = Date.now();
      const bridge = bridgeAt({}, now);
      const answer = bridge.cli.bind(bridge);
      let release: (() => void) | undefined;
      let tries = 0;
      bridge.cli = async (call: Call) => {
        if (call.kind !== 'activityTranscript') return answer(call);
        tries += 1;
        if (tries === 1) {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
          return failed('CONFIG', 'its transcript is not a plain file of yours');
        }
        return answer({ ...call }).then(() => ({ status: 'ok', exit: 0, data: deployTranscript(now) }) as const);
      };
      renderApp(bridge, { screen: 'active-work' });
      const page = await openWork(`event:${WORK_IDS.deploy}`);
      const area = areaOf(page);
      await waitFor(
        () => expect(within(area).getByRole('status', { name: SESSION_AREA_COPY.reading })).toBeTruthy(),
        SLOW,
      );
      release?.();
      const alert = await waitFor(() => within(area).getByRole('alert'), SLOW);
      expect(alert.textContent).toContain(SESSION_AREA_COPY.unread);
      expect(alert.textContent).toContain('its transcript is not a plain file of yours');
      fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(within(area).getByText(DEPLOY_SAID)).toBeTruthy(), SLOW);
      expect(tries).toBe(2);
    },
  );

  it('followed while the work is open, and never again once it is closed', SLOW, async () => {
    SESSION_FOLLOW.ms = 40;
    const now = Date.now();
    const bridge = bridgeAt({ activityTranscript: deployTranscript(now) }, now);
    renderApp(bridge, { screen: 'active-work' });
    await openWork(`event:${WORK_IDS.deploy}`);
    const reads = () => kinds(bridge).filter((kind) => kind === 'activityTranscript').length;
    await waitFor(() => expect(reads()).toBeGreaterThanOrEqual(3), SLOW);
    // Another piece of work opened: the deploy's page closes, and its session is read no more.
    await openWork(`event:${WORK_IDS.lead}`);
    const after = reads();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(reads()).toBe(after);
  });
});
