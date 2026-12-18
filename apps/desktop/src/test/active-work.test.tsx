import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { WORK_STATE_WORDS } from '../active-work.ts';
import { COPY, SECTION_GROUPS } from '../copy.ts';
import { askFor } from '../navigation.tsx';
import { ACTIVE_WORK_COPY } from '../screens/ActiveWork.tsx';
import { WORK_PAGE_COPY } from '../screens/ActiveWorkPage.tsx';
import { STORY_COPY } from '../screens/MessageStory.tsx';
import { OVERVIEW_COPY } from '../screens/Overview.tsx';
import { TAKE_ACTIONS_COPY } from '../screens/TakeActions.tsx';
import { TENANT_VIEW_KEY } from '../tenants.ts';
import { scenarioBridge as bridgeAt } from './active-work-bridge.ts';
import { createFakeBridge, failed } from './fake-bridge.ts';
import { SCENARIO_ACCOUNTS, WORK_IDS } from './fixtures/active-work-scenario.ts';
import { renderApp } from './render.tsx';

/*
 * Active work (screens rework design 2026-11-16, phase 4; board `active-work.html`): the work in progress, waiting for
 * the person and completed, beside its journey, with the Queue folded in. Against the fake bridge and made-up work
 * (`fixtures/active-work-scenario.ts`): nothing runs, and nothing reaches a CLI, Gmail or Slack.
 */

const SLOW = { timeout: 30_000 };

const main = (): HTMLElement => screen.getByRole('main');

/** The list's one menu of what to show and when. */
const menuButton = (): HTMLElement =>
  document.querySelector<HTMLElement>('[data-slot="list-controls"] [data-slot="menu-button"]') as HTMLElement;

/** The rows shown, once there are any: their keys. */
async function rows(): Promise<HTMLElement[]> {
  await waitFor(() => expect(document.querySelector('[data-work]')).not.toBeNull(), SLOW);
  return Array.from(document.querySelectorAll<HTMLElement>('li[data-work]'));
}

const row = (key: string): HTMLElement => {
  const found = document.querySelector<HTMLElement>(`li[data-work="${key}"]`);
  if (found === null) throw new Error(`no row ${key}`);
  return found;
};

/** Picks the menu's choice whose id is `id` (`show:waiting`, `when:7d`). */
async function choose(id: string): Promise<void> {
  fireEvent.click(menuButton());
  const items = await screen.findAllByRole('menuitemcheckbox');
  const item = items.find((each) => each.dataset.choice === id);
  if (item === undefined) throw new Error(`no choice ${id}`);
  fireEvent.click(item);
  await waitFor(() => expect(screen.queryAllByRole('menuitemcheckbox')).toHaveLength(0));
}

/** The badge's count beside Active work in the sidebar. */
async function badge(): Promise<string> {
  const navigation = await screen.findByRole('navigation', { name: 'Sections' });
  return await waitFor(() => {
    const found = navigation.querySelector('[data-slot="queue-badge"] [aria-hidden="true"]');
    expect(found).not.toBeNull();
    return found?.textContent ?? '';
  }, SLOW);
}

afterEach(() => {
  cleanup();
});

describe('Active work in the sidebar', () => {
  it('Today is Overview, Active work and Approvals; Queue has no row of its own', () => {
    const today = SECTION_GROUPS.find((group) => group.label === 'Today');
    expect(today?.sections.map((section) => section.label)).toEqual(['Overview', 'Active work', 'Approvals']);
    expect(SECTION_GROUPS.flatMap((group) => group.sections).some((section) => section.label === 'Queue')).toBe(false);
  });

  it('opens at In progress, its rows calm: a name and when, one preview line and a dot and a word', SLOW, async () => {
    renderApp(bridgeAt(), { screen: 'active-work' });
    expect(await screen.findByRole('heading', { level: 1, name: ACTIVE_WORK_COPY.title })).toBeTruthy();
    const shown = await rows();
    expect(menuButton().querySelector('[data-slot="menu-button-label"]')?.textContent).toBe('In progress · 24 hours');
    expect(shown.map((each) => each.dataset.phase)).toEqual(Array(6).fill('progress'));
    const words = shown.map((each) => each.querySelector('[data-slot="status-mark"]')?.textContent);
    expect(new Set(words)).toEqual(
      new Set([
        WORK_STATE_WORDS.working,
        WORK_STATE_WORDS.approval,
        WORK_STATE_WORDS.waitingSession,
        WORK_STATE_WORDS.judging,
        WORK_STATE_WORDS.failed,
        WORK_STATE_WORDS.running,
      ]),
    );
    // Each row: its name and when on the first line, one preview and its state on the second (L4).
    const deploy = row(`event:${WORK_IDS.deploy}`);
    expect(deploy.querySelector('[data-slot="row-title"]')?.textContent).toContain(
      'Can you look at the deploy before 5?',
    );
    expect(deploy.querySelector('[data-slot="row-when"] time')).not.toBeNull();
    expect(deploy.querySelector('[data-slot="work-preview"]')?.textContent).not.toBe('');
    expect(deploy.querySelectorAll('[data-slot="row-meta"]')).toHaveLength(1);
  });
});

describe('the list header (L2)', () => {
  it('is one row: one menu of what and when, labelled by its choice, then icons that never shrink', SLOW, async () => {
    renderApp(bridgeAt(), { screen: 'active-work' });
    await rows();
    const controls = document.querySelector('[data-slot="list-controls"]') as HTMLElement;
    expect(controls.className).toContain('flex-nowrap');
    expect(controls.className).toContain('h-control-sm');
    // One worded menu, which gives way; the rest are icons.
    const menus = controls.querySelectorAll('[data-slot="menu-button"]');
    const worded = Array.from(menus).filter((each) => each.querySelector('[data-slot="menu-button-label"]') !== null);
    expect(worded).toHaveLength(1);
    for (const icon of controls.querySelectorAll('[data-slot="list-icon"]'))
      expect(icon.className).toContain('shrink-0');
    // The one menu holds what to show and when.
    fireEvent.click(menuButton());
    const items = await screen.findAllByRole('menuitemcheckbox');
    expect(items.map((each) => each.dataset.choice)).toEqual([
      'show:progress',
      'show:waiting',
      'show:completed',
      'show:all',
      'when:24h',
      'when:7d',
      'when:30d',
      'when:range',
    ]);
    fireEvent.keyDown(items[0] as HTMLElement, { key: 'Escape' });
  });

  it('when narrows In progress and Completed; their counts agree with the rows', SLOW, async () => {
    renderApp(bridgeAt(), { screen: 'active-work' });
    await rows();
    await choose('show:completed');
    await waitFor(async () =>
      expect((await rows()).map((each) => each.dataset.phase)).toEqual(Array(3).fill('completed')),
    );
    expect(menuButton().querySelector('[data-slot="menu-button-count"]')?.textContent).toBe('3');
    await choose('when:7d');
    await waitFor(async () => expect(await rows()).toHaveLength(5));
    expect(menuButton().querySelector('[data-slot="menu-button-label"]')?.textContent).toBe('Completed · 7 days');
    expect(menuButton().querySelector('[data-slot="menu-button-count"]')?.textContent).toBe('5');
    const words = (await rows()).map((each) => each.querySelector('[data-slot="status-mark"]')?.textContent);
    expect(words).toContain(WORK_STATE_WORDS.dismissed);
    expect(words).toContain(WORK_STATE_WORDS.delivered);
    expect(words).toContain(WORK_STATE_WORDS.done);
  });
});

describe('Waiting for you, the Queue folded in (W4)', () => {
  it(
    'the queue link opens Active work at Waiting for you, its count the badge’s and Overview’s tile’s',
    SLOW,
    async () => {
      const bridge = bridgeAt();
      renderApp(bridge, { screen: 'queue' });
      expect(await screen.findByRole('heading', { level: 1, name: ACTIVE_WORK_COPY.title })).toBeTruthy();
      const shown = await rows();
      expect(menuButton().querySelector('[data-slot="menu-button-label"]')?.textContent).toBe('Waiting for you');
      // Four open items and one message nobody took; the open one nobody took is said once.
      await waitFor(() => expect(menuButton().querySelector('[data-slot="menu-button-count"]')?.textContent).toBe('5'));
      expect(shown).toHaveLength(5);
      expect(await badge()).toBe('5');
      // The sidebar lights Active work, not a Queue row.
      const navigation = screen.getByRole('navigation', { name: 'Sections' });
      expect(within(navigation).queryByRole('button', { name: /^Queue/ })).toBeNull();
      // Overview's tile says the same.
      fireEvent.click(within(navigation).getByRole('button', { name: 'Overview' }));
      const tile = await waitFor(() => {
        const found = document.querySelector<HTMLElement>(`[data-tile="${OVERVIEW_COPY.waiting}"]`);
        expect(found?.querySelector('[data-slot="tile-reading"]')?.textContent).toBe('5');
        return found as HTMLElement;
      }, SLOW);
      expect(tile.querySelector('[data-slot="tile-sub"]')?.textContent).toBe('4 open · 1 nobody took');
      // And it opens Active work at Waiting for you.
      fireEvent.click(tile);
      expect(await screen.findByRole('heading', { level: 1, name: ACTIVE_WORK_COPY.title })).toBeTruthy();
      await waitFor(() =>
        expect(menuButton().querySelector('[data-slot="menu-button-label"]')?.textContent).toBe('Waiting for you'),
      );
    },
  );

  it('Done and Dismiss on an open item apply at once, each its exact call', SLOW, async () => {
    const bridge = bridgeAt();
    renderApp(bridge, { screen: 'queue' });
    await rows();
    fireEvent.click(within(row(`queue:${WORK_IDS.items.invoicePage}`)).getByRole('button'));
    const page = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(
        `[data-slot="work-page"][data-work="queue:${WORK_IDS.items.invoicePage}"]`,
      );
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    fireEvent.click(within(page).getByRole('button', { name: WORK_PAGE_COPY.done }));
    await waitFor(() =>
      expect(bridge.calls.map((call) => call.args)).toContainEqual({
        kind: 'queueDone',
        itemId: WORK_IDS.items.invoicePage,
      }),
    );
    fireEvent.click(within(row(`queue:${WORK_IDS.items.rider}`)).getByRole('button'));
    const rider = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(
        `[data-slot="work-page"][data-work="queue:${WORK_IDS.items.rider}"]`,
      );
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    fireEvent.click(within(rider).getByRole('button', { name: WORK_PAGE_COPY.dismiss }));
    await waitFor(() =>
      expect(bridge.calls.map((call) => call.args)).toContainEqual({
        kind: 'queueDismiss',
        itemId: WORK_IDS.items.rider,
      }),
    );
  });

  it('an item the queue no longer has says so', SLOW, async () => {
    const bridge = bridgeAt({}, Date.now());
    const gone = createFakeBridge(
      {
        installation: bridge.installation,
        cli: async (call) =>
          call.kind === 'queueDone' ? failed('NOT_FOUND', 'No such item.', null, 66) : bridge.cli(call),
      },
      {},
    );
    renderApp(gone, { screen: 'queue' });
    await rows();
    fireEvent.click(within(row(`queue:${WORK_IDS.items.invoicePage}`)).getByRole('button'));
    const page = await screen.findByRole('article');
    fireEvent.click(within(page).getByRole('button', { name: WORK_PAGE_COPY.done }));
    expect(await within(page).findByText(WORK_PAGE_COPY.gone)).toBeTruthy();
  });

  it('nobody took it: Give to… and I’ll handle it on its header, I’ll handle it its exact call', SLOW, async () => {
    const bridge = bridgeAt();
    renderApp(bridge, { screen: 'queue' });
    await rows();
    const late = row(`event:${WORK_IDS.siteVisit}`);
    expect(late.querySelector('[data-slot="status-mark"]')?.textContent).toBe(WORK_STATE_WORDS.nobodyTook);
    fireEvent.click(within(late).getByRole('button'));
    const page = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(
        `[data-slot="work-page"][data-work="event:${WORK_IDS.siteVisit}"]`,
      );
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    const header = page.querySelector('[data-slot="detail-actions"]') as HTMLElement;
    expect(within(header).getByRole('button', { name: TAKE_ACTIONS_COPY.giveTo })).toBeTruthy();
    fireEvent.click(within(header).getByRole('button', { name: TAKE_ACTIONS_COPY.handle }));
    await waitFor(() =>
      expect(bridge.calls.map((call) => call.args)).toContainEqual({
        kind: 'takesKeep',
        account: SCENARIO_ACCOUNTS.gmail.alias,
        message: '19a0f0a1b2c3d404',
      }),
    );
    // Its journey ends where it stands: nobody took it, in lane billing, with no session's area to open.
    const stages = Array.from(page.querySelectorAll<HTMLElement>('[data-stage]')).map((each) => each.dataset.stage);
    expect(stages.at(-1)).toBe('nobody');
  });

  it('Reopen puts a dismissed item back, from ⋯', SLOW, async () => {
    const bridge = bridgeAt();
    renderApp(bridge, { screen: 'active-work' });
    await rows();
    await choose('show:completed');
    await waitFor(() => row(`event:${WORK_IDS.lunch}`));
    fireEvent.click(within(row(`event:${WORK_IDS.lunch}`)).getByRole('button'));
    const page = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(`[data-slot="work-page"][data-work="event:${WORK_IDS.lunch}"]`);
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    fireEvent.click(within(page).getByRole('button', { name: WORK_PAGE_COPY.more }));
    fireEvent.click(await screen.findByRole('menuitem', { name: WORK_PAGE_COPY.reopen }));
    await waitFor(() =>
      expect(bridge.calls.map((call) => call.args)).toContainEqual({
        kind: 'queueReopen',
        itemId: WORK_IDS.items.lunch,
      }),
    );
  });
});

describe('an item’s journey', () => {
  it(
    'a session at work: Arrived, Matched, Judge asked, Workflow steps, then its area with its last few actions',
    SLOW,
    async () => {
      const bridge = bridgeAt();
      renderApp(bridge, { screen: 'active-work' });
      await rows();
      fireEvent.click(within(row(`event:${WORK_IDS.deploy}`)).getByRole('button'));
      const page = await waitFor(() => {
        const found = document.querySelector<HTMLElement>(
          `[data-slot="work-page"][data-work="event:${WORK_IDS.deploy}"]`,
        );
        expect(found).not.toBeNull();
        return found as HTMLElement;
      });
      const stages = Array.from(page.querySelectorAll<HTMLElement>('[data-stage]')).map((each) => each.dataset.stage);
      expect(stages).toEqual(['arrived', 'matched', 'judged', 'workflow', 'session']);
      expect(within(page).getByText('Jev said yes, 71% sure')).toBeTruthy();
      expect(page.querySelector('[data-stage="workflow"]')?.textContent).toContain('ACME-142');
      // The judge's ⓘ says what it is, and what this workflow asked (I1), never a line on the page.
      expect(within(page).getByRole('button', { name: 'About Jev' })).toBeTruthy();
      // The session's area: its app, folder and lane; working; its lines from core's activity, newest last.
      const area = await waitFor(() => {
        const found = page.querySelector<HTMLElement>('[data-slot="session-area"]');
        expect(found?.querySelectorAll('[data-slot="session-lines"] li').length).toBeGreaterThan(0);
        return found as HTMLElement;
      });
      expect(area.textContent).toContain('Claude Code · ~/work/acme-site · lane david');
      expect(area.querySelector('[data-slot="status-mark"]')?.textContent).toBe(WORK_PAGE_COPY.working);
      await waitFor(() => expect(area.querySelectorAll('[data-slot="session-lines"] li')).toHaveLength(7));
      expect(within(area).getByRole('button', { name: 'Show all 9' })).toBeTruthy();
      // Its lines are core's activity for that session, read for the session the take names.
      expect(bridge.calls.map((call) => call.args)).toContainEqual(
        expect.objectContaining({ kind: 'activityShow', session: '3f9a1c2e7b4d5a61' }),
      );
      // No session record was read, so nothing gives a link that opens it: no Open session (screens rework design §10).
      expect(within(area).queryByRole('button', { name: 'Open session' })).toBeNull();
      // Open session never sits in the page's header.
      expect(
        within(page.querySelector('header') as HTMLElement).queryByRole('button', { name: 'Open session' }),
      ).toBeNull();
    },
  );

  it('finished, the area keeps the session’s last status', SLOW, async () => {
    renderApp(bridgeAt(), { screen: 'active-work' });
    await rows();
    await choose('show:completed');
    fireEvent.click(within(await waitFor(() => row(`event:${WORK_IDS.march}`))).getByRole('button'));
    const page = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(`[data-slot="work-page"][data-work="event:${WORK_IDS.march}"]`);
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    const stages = Array.from(page.querySelectorAll<HTMLElement>('[data-stage]')).map((each) => each.dataset.stage);
    expect(stages.at(-1)).toBe('done');
    const area = page.querySelector<HTMLElement>('[data-slot="session-area"]') as HTMLElement;
    expect(area.querySelector('[data-slot="status-mark"]')?.textContent).toBe('Marked it done');
    expect(area.textContent).not.toContain('Live');
  });

  it('a failed workflow says why, with the way to its run', SLOW, async () => {
    renderApp(bridgeAt(), { screen: 'active-work' });
    await rows();
    fireEvent.click(within(row(`event:${WORK_IDS.lead}`)).getByRole('button'));
    const page = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(`[data-slot="work-page"][data-work="event:${WORK_IDS.lead}"]`);
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    const failedStage = page.querySelector('[data-stage="failed"]') as HTMLElement;
    expect(failedStage.textContent).toContain('LINEAR_KEY_REFUSED');
    expect(within(failedStage).getByRole('button', { name: WORK_PAGE_COPY.openRun })).toBeTruthy();
  });
});

describe('the page’s states (L6) and what never shows (W1)', () => {
  it('no work at all: one empty state, with the way to where work starts', SLOW, async () => {
    renderApp(
      bridgeAt({
        eventsMessagesList: { messages: [], next: null },
        queueList: { items: [], more: false },
        queueCounts: { open: 0, done: 0, dismissed: 0, byRule: [] },
        taking: { accounts: [], problems: [] },
        takesList: { since: null, takes: [] },
        activityItems: { items: {} },
      }),
      { screen: 'active-work' },
    );
    expect(
      await within(await screen.findByRole('main', {}, SLOW)).findByText(ACTIVE_WORK_COPY.nothing.progress, {}, SLOW),
    ).toBeTruthy();
    expect(main().querySelectorAll('[data-slot="page-empty"]')).toHaveLength(1);
    expect(within(main()).getByRole('button', { name: ACTIVE_WORK_COPY.openWorkflows })).toBeTruthy();
  });

  it('a read that fails: one error state, with Try again', SLOW, async () => {
    renderApp(bridgeAt({ eventsMessagesList: () => ({ nothing: true }) }), { screen: 'active-work' });
    const error = await waitFor(() => {
      const found = main().querySelector('[data-slot="page-error"]');
      expect(found).not.toBeNull();
      return found as HTMLElement;
    }, SLOW);
    expect(within(error).getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('shows no raw ids, and nothing a sender wrote as markup', SLOW, async () => {
    renderApp(bridgeAt(), { screen: 'active-work' });
    await rows();
    fireEvent.click(within(row(`event:${WORK_IDS.po}`)).getByRole('button'));
    await screen.findByRole('article');
    const text = document.body.textContent ?? '';
    for (const id of [
      SCENARIO_ACCOUNTS.gmail.id,
      SCENARIO_ACCOUNTS.slack.id,
      WORK_IDS.po,
      'qi_',
      'untrusted-content',
    ]) {
      expect(text, id).not.toContain(id);
    }
    expect(main().querySelector('script, img, iframe')).toBeNull();
  });
});

describe('Open in Active work, from a message’s story', () => {
  it(
    'opens Active work at that item, in the view and over the span that hold it, opened beside the list',
    SLOW,
    async () => {
      renderApp(bridgeAt(), { screen: 'messages' });
      // The stage plot was delivered four days ago: Completed, past the first day.
      const key = `event:${WORK_IDS.stagePlot}`;
      const listed = await waitFor(() => {
        const found = document.querySelector<HTMLElement>(`[data-message="${key}"]`);
        if (found === null) throw new Error('not listed yet');
        return found;
      }, SLOW);
      fireEvent.click(listed.closest('button') as HTMLElement);
      const link = await waitFor(() => {
        const found = document.querySelector<HTMLElement>('[data-slot="story-to-work"]');
        if (found === null) throw new Error('no link yet');
        return found;
      }, SLOW);
      expect(link.textContent).toBe(STORY_COPY.openInWork);
      fireEvent.click(link);
      await waitFor(() => expect(row(key).dataset.current).toBe(''), SLOW);
      expect(menuButton().querySelector('[data-slot="menu-button-label"]')?.textContent).toBe('Completed · 7 days');
      expect(document.querySelector(`[data-slot="work-page"][data-work="${key}"]`)).not.toBeNull();
    },
  );

  it('the story’s ⋯ has it too, above Copy the message’s id, and it opens the same item', SLOW, async () => {
    renderApp(bridgeAt(), { screen: 'messages' });
    const key = `event:${WORK_IDS.stagePlot}`;
    const listed = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(`[data-message="${key}"]`);
      if (found === null) throw new Error('not listed yet');
      return found;
    }, SLOW);
    fireEvent.click(listed.closest('button') as HTMLElement);
    const story = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-slot="message-story"]');
      if (found === null) throw new Error('no story yet');
      return found;
    }, SLOW);
    fireEvent.click(within(story).getByRole('button', { name: STORY_COPY.more }));
    const items = await screen.findAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual([STORY_COPY.openInWork, STORY_COPY.copyId]);
    fireEvent.click(items[0] as HTMLElement);
    await waitFor(() => expect(row(key).dataset.current).toBe(''), SLOW);
    expect(document.querySelector(`[data-slot="work-page"][data-work="${key}"]`)).not.toBeNull();
  });

  it('a link to a piece of work by its message opens it while Active work is open too', SLOW, async () => {
    renderApp(bridgeAt(), { screen: 'active-work' });
    await rows();
    const key = `event:${WORK_IDS.march}`;
    act(() => askFor({ screen: 'active-work', item: key }));
    await waitFor(() => expect(row(key).dataset.current).toBe(''), SLOW);
    expect(document.querySelector(`[data-slot="work-page"][data-work="${key}"]`)).not.toBeNull();
  });

  it('a story whose message no workflow acted on has no link: there is no work to open', SLOW, async () => {
    renderApp(bridgeAt(), { screen: 'messages' });
    const key = `event:${WORK_IDS.newsletter}`;
    const listed = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(`[data-message="${key}"]`);
      if (found === null) throw new Error('not listed yet');
      return found;
    }, SLOW);
    fireEvent.click(listed.closest('button') as HTMLElement);
    const story = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-slot="message-story"]');
      if (found === null) throw new Error('no story yet');
      return found;
    }, SLOW);
    expect(document.querySelector('[data-slot="story-to-work"]')).toBeNull();
    fireEvent.click(within(story).getByRole('button', { name: STORY_COPY.more }));
    const items = await screen.findAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual([STORY_COPY.copyId]);
  });
});

describe('Clear done and dismissed, as the Queue had it', () => {
  it(
    'in Completed, with All workspaces: asks first; Cancel runs nothing; Clear runs it once, and says so',
    SLOW,
    async () => {
      localStorage.removeItem(TENANT_VIEW_KEY);
      const bridge = bridgeAt();
      renderApp(bridge, { screen: 'active-work' });
      await rows();
      // Not in the other views: it touches only what is done and dismissed.
      expect(screen.queryByRole('button', { name: ACTIVE_WORK_COPY.moreLabel })).toBeNull();
      await choose('show:completed');
      const more = await screen.findByRole('button', { name: ACTIVE_WORK_COPY.moreLabel });
      const clears = () => bridge.calls.filter((call) => (call.args as { kind?: string })?.kind === 'queueClear');
      fireEvent.click(more);
      fireEvent.click(await screen.findByRole('menuitem', { name: ACTIVE_WORK_COPY.clearDone }));
      let ask = await screen.findByRole('alertdialog', { name: ACTIVE_WORK_COPY.clearTitle });
      expect(within(ask).getByText(ACTIVE_WORK_COPY.clearBody)).toBeTruthy();
      fireEvent.click(within(ask).getByRole('button', { name: COPY.cancel }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(clears()).toEqual([]);
      fireEvent.click(await screen.findByRole('button', { name: ACTIVE_WORK_COPY.moreLabel }));
      fireEvent.click(await screen.findByRole('menuitem', { name: ACTIVE_WORK_COPY.clearDone }));
      ask = await screen.findByRole('alertdialog', { name: ACTIVE_WORK_COPY.clearTitle });
      fireEvent.click(within(ask).getByRole('button', { name: ACTIVE_WORK_COPY.clearAction }));
      expect(await screen.findByText(ACTIVE_WORK_COPY.cleared(3))).toBeTruthy();
      expect(clears()).toHaveLength(1);
    },
  );

  it('in one workspace it is not offered: it clears the whole Mac’s', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    try {
      renderApp(bridgeAt(), { screen: 'active-work' });
      await waitFor(() => expect(menuButton()).not.toBeNull(), SLOW);
      await choose('show:completed');
      await waitFor(() => expect(menuButton().textContent).toContain('Completed'));
      expect(screen.queryByRole('button', { name: ACTIVE_WORK_COPY.moreLabel })).toBeNull();
    } finally {
      localStorage.removeItem(TENANT_VIEW_KEY);
    }
  });
});
