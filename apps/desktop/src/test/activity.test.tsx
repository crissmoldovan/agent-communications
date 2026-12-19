import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { startOfToday } from '../activity.ts';
import { COPY } from '../copy.ts';
import type { Call } from '../ipc.ts';
import { askFor } from '../navigation.tsx';
import { ACTIVITY_COPY, ACTIVITY_HELP } from '../screens/Activity.tsx';
import { ADD_PROJECT_COPY } from '../screens/projects/AddProject.tsx';
import { TENANT_VIEW_KEY } from '../tenants.ts';
import {
  ACTIVITY_INSTALLATION,
  cliKinds,
  createFakeBridge,
  EXAMPLE_INSTALLATION,
  type FakeBridge,
  failed,
} from './fake-bridge.ts';
import projectsList from './fixtures/projects-list.v036.json';
import { renderApp } from './render.tsx';

const platform = vi.hoisted(() => ({ mac: false }));
vi.mock('../platform.ts', () => ({ isMac: () => platform.mac }));

const WINDOW = '3f9a1c2e7b4d5a60';
const DAEMON = 'a1b2c3d4e5f60718';
const COMMAND = '0c0ffee000000001';

const main = (): HTMLElement => screen.getByRole('main');

/** A bridge at 0.29.0, the first core with the activity log, answering from the fixtures. */
function bridgeAt(version = '0.29.0', handlers: Parameters<typeof createFakeBridge>[0] = {}): FakeBridge {
  return createFakeBridge({
    installation: async () => ({ ...ACTIVITY_INSTALLATION, version }),
    ...handlers,
  });
}

/** Every activity call made, in order. */
const activityCalls = (bridge: FakeBridge): Call[] =>
  bridge.calls
    .filter((call) => call.command === 'cli')
    .map((call) => call.args as Call)
    .filter((call) => call.kind.startsWith('activity'));

/** The sessions list's rows, by key. */
async function rows(): Promise<HTMLElement[]> {
  const page = await screen.findByRole('main');
  const list = await within(page).findByRole('region', { name: ACTIVITY_COPY.sessions });
  await within(list).findAllByRole('button');
  return Array.from(list.querySelectorAll<HTMLElement>('button[data-session]'));
}

/** A session's page, opened from its row: its header, its filters and its timeline. */
async function openSession(key: string): Promise<HTMLElement> {
  const row = (await rows()).find((each) => each.dataset.session === key);
  if (row === undefined) throw new Error(`no row for ${key}`);
  fireEvent.click(row);
  return within(main()).findByRole('region', { name: ACTIVITY_COPY.timeline });
}

/** The session open: its page. */
const sessionPage = (): HTMLElement =>
  main().querySelector<HTMLElement>('[data-slot="activity-session"]') as HTMLElement;

/** What an element shows, without what is said only to a screen reader. */
function seen(element: Element): string {
  const copy = element.cloneNode(true) as HTMLElement;
  for (const hidden of copy.querySelectorAll('.sr-only')) hidden.remove();
  return copy.textContent ?? '';
}

/** Each group of the list by project: what it is, and its caption. */
const groupHeads = (): [string | undefined, string][] =>
  Array.from(main().querySelectorAll<HTMLElement>('[data-slot="list-group"]')).map((group) => [
    group.dataset.place,
    seen(group.querySelector('h2') as HTMLElement),
  ]);

/** Picks `next` in the range's menu, which is labelled by `now`. */
async function pickRange(now: string, next: string): Promise<void> {
  fireEvent.click(within(main()).getByRole('button', { name: ACTIVITY_COPY.rangeIs(now) }));
  fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: next }));
}

/** Picks `item` in the filter menu named `label`. */
async function pick(label: RegExp, item: string): Promise<void> {
  fireEvent.click(within(main()).getByRole('button', { name: label }));
  fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: item }));
}

const PROJECTS = {
  projects: [
    {
      projectId: 'acme-site',
      tenant: 'acme',
      name: 'Acme website',
      repo: 'github.com/example/acme-site',
      profile: '',
      profileBy: null,
      profileAt: null,
      hints: { senderDomains: [], slackConversations: [], people: [] },
      folders: [
        { folder: '/example/home/work/acme-site', kind: 'checkout', defaultBranch: 'main', worktreeRoot: null },
      ],
      createdAt: 0,
      updatedAt: 0,
    },
  ],
};

describe('Activity', () => {
  it('sits last in Agents, after Tools for agents, and an older core gets the update line and none of its calls', async () => {
    const bridge = createFakeBridge({ installation: async () => ({ ...EXAMPLE_INSTALLATION, version: '0.28.0' }) });
    renderApp(bridge);
    const navigation = await screen.findByRole('navigation', { name: 'Sections' });
    const names = within(navigation)
      .getAllByRole('button')
      .map((button) => button.textContent?.trim());
    // Agents' group (screens rework design §4): Projects, Tools for agents, then Activity.
    const agents = names.indexOf('Projects New');
    expect(names.slice(agents, agents + 3)).toEqual(['Projects New', 'Tools for agents New', 'Activity']);
    fireEvent.click(within(navigation).getByRole('button', { name: 'Activity' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Activity' })).toBeTruthy();
    await within(main()).findByText(COPY.updateToUse);
    expect(within(main()).getByText('Needs 0.29.0 or later; this machine has 0.28.0.')).toBeTruthy();
    expect(activityCalls(bridge)).toEqual([]);
  });

  it('lists every session under its project, Home or the event service; a row is who ran it, then what it did, and one mark for its problems', async () => {
    const bridge = createFakeBridge(
      { installation: async () => ACTIVITY_INSTALLATION },
      { eventsProjectsList: PROJECTS },
    );
    renderApp(bridge, { screen: 'activity' });
    // Seven days unless the person chooses otherwise; by project unless the person chose otherwise before.
    await rows();
    expect(activityCalls(bridge)).toEqual([{ kind: 'activitySessions', since: '7d' }]);
    // The project's name heads its sessions, then Home, then the event service.
    await waitFor(() =>
      expect(groupHeads()).toEqual([
        ['project', 'Acme website'],
        ['home', 'Home'],
        ['service', ACTIVITY_COPY.eventService],
      ]),
    );
    const [window, command, daemon] = await rows();
    expect([window, command, daemon].map((row) => row?.dataset.session)).toEqual([WINDOW, COMMAND, DAEMON]);
    // A row is who ran it (its whole folder on hover, from Home), then what it did, and one mark: failed first, both on
    // hover.
    const agent = window as HTMLElement;
    expect(seen(agent.querySelector('[data-slot="row-title"]') as HTMLElement)).toBe('Claude Code');
    expect(agent.querySelector('[data-slot="row-title"] [title]')?.getAttribute('title')).toBe(
      'Home › work › acme-site',
    );
    expect(seen(agent.querySelector('[data-slot="row-meta"]') as HTMLElement)).toBe('Read 7 · Wrote 3');
    // No client version, no raw id (W1).
    expect(agent.textContent).not.toMatch(/2\.1\.0|3f9a1c2e/u);
    const marks = agent.querySelector('[data-slot="activity-marks"]') as HTMLElement;
    expect(marks.textContent).toBe('1 failed');
    expect(marks.getAttribute('title')).toBe('1 failed, 1 refused');
    // The event service runs on its own; a command at a terminal says so.
    expect(seen(daemon?.querySelector('[data-slot="row-title"]') as HTMLElement)).toBe(ACTIVITY_COPY.onItsOwn);
    expect(seen(daemon?.querySelector('[data-slot="row-meta"]') as HTMLElement)).toBe('Told 2');
    expect(seen(command?.querySelector('[data-slot="row-title"]') as HTMLElement)).toBe(ACTIVITY_COPY.aCommand);
    expect(command?.querySelector('[data-slot="activity-marks"]')).toBeNull();
    // These are days ago: the day, not the time.
    expect(seen(agent.querySelector('[data-slot="row-when"]') as HTMLElement)).not.toMatch(/:/u);
    // That an app names itself is the help's, not words on every row (screen text T1).
    expect(ACTIVITY_HELP.sections?.flatMap((section) => section.lines)).toContain(ACTIVITY_COPY.clientHint);
  });

  it('the range is today, 7 days or 30 days, each read again with its own since', async () => {
    const bridge = bridgeAt();
    renderApp(bridge, { screen: 'activity' });
    await rows();
    // A menu labelled by its choice (board), on the title's row.
    fireEvent.click(within(main()).getByRole('button', { name: ACTIVITY_COPY.rangeIs('7 days') }));
    const choices = await screen.findAllByRole('menuitemcheckbox');
    expect(choices.map((choice) => [choice.textContent, choice.getAttribute('aria-checked')])).toEqual([
      ['Today', 'false'],
      ['7 days', 'true'],
      ['30 days', 'false'],
    ]);
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: 'Today' }));
    await waitFor(() => expect(activityCalls(bridge)).toHaveLength(2));
    await pickRange('Today', '30 days');
    await waitFor(() => expect(activityCalls(bridge)).toHaveLength(3));
    expect(activityCalls(bridge)).toEqual([
      { kind: 'activitySessions', since: '7d' },
      { kind: 'activitySessions', since: { today: startOfToday() } },
      { kind: 'activitySessions', since: '30d' },
    ]);
    // Read again asks once more, with the same range.
    fireEvent.click(within(main()).getByRole('button', { name: ACTIVITY_COPY.refresh }));
    await waitFor(() => expect(activityCalls(bridge)).toHaveLength(4));
    expect(activityCalls(bridge).at(-1)).toEqual({ kind: 'activitySessions', since: '30d' });
  });

  it('Today moves on: read again after midnight, it starts at the new day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(2026, 9, 25, 23, 59, 0));
      const bridge = bridgeAt();
      renderApp(bridge, { screen: 'activity' });
      await rows();
      await pickRange('7 days', 'Today');
      await waitFor(() => expect(activityCalls(bridge)).toHaveLength(2));
      const before = startOfToday();
      expect(activityCalls(bridge).at(-1)).toEqual({ kind: 'activitySessions', since: { today: before } });
      vi.setSystemTime(new Date(2026, 9, 26, 0, 1, 0));
      fireEvent.click(within(main()).getByRole('button', { name: ACTIVITY_COPY.refresh }));
      await waitFor(() => expect(activityCalls(bridge)).toHaveLength(3));
      const after = startOfToday();
      expect(after).not.toBe(before);
      expect(activityCalls(bridge).at(-1)).toEqual({ kind: 'activitySessions', since: { today: after } });
    } finally {
      vi.useRealTimers();
    }
  });

  it("a session's page: one quiet line, and its timeline by minute, a sender's words outlined and marked From outside once", async () => {
    const bridge = bridgeAt();
    renderApp(bridge, { screen: 'activity' });
    const timeline = await openSession(WINDOW);
    await within(timeline).findAllByRole('listitem');
    expect(activityCalls(bridge).at(-1)).toEqual({ kind: 'activityShow', session: WINDOW, since: '7d' });
    const page = sessionPage();
    await waitFor(() =>
      expect(seen(page.querySelector('[data-slot="detail-title"]') as HTMLElement)).toBe('acme-site'),
    );
    // One quiet line: the app, when, what it did, how it went (L3); at the project's own folder, no folder, and never ~.
    const meta = seen(page.querySelector('[data-slot="detail-meta"]') as HTMLElement);
    for (const fact of ['Claude Code', 'Read 7', 'Wrote 3', '1 failed, 1 refused']) expect(meta).toContain(fact);
    expect(meta).not.toContain('~');
    // No chip in the header, no client version, no grouping jargon.
    expect(page.querySelector('[data-slot="detail-header"] [data-slot="chip"]')).toBeNull();
    expect(page.textContent).not.toMatch(/2\.1\.0|processes|One agent session/u);
    // Ten calls under eight minutes, newest first.
    const minutes = Array.from(timeline.querySelectorAll<HTMLElement>('[data-minute]'));
    expect(minutes).toHaveLength(8);
    const lines = Array.from(timeline.querySelectorAll<HTMLElement>('li[data-kind]'));
    expect(lines).toHaveLength(10);
    const sentences = lines.map((line) => seen(line.querySelector('[data-slot="line-words"]') as HTMLElement));
    expect(sentences[0]).toBe(
      'Failed: Gmail did not answer within 30 secondsSearched Gmail (example/gmail) for ‘from:david’',
    );
    expect(sentences[3]).toBe('Refused: the policy says confirmPosted a message in #production');
    expect(sentences[9]).toBe('Searched Gmail (example/gmail) for ‘invoice’ — 12 results');
    // Each line's channel is a mark, its account on hover.
    expect(lines[0]?.querySelector('[data-slot="line-channel"]')?.getAttribute('title')).toBe('Gmail · example/gmail');
    // What a sender wrote is outlined, each piece marked From outside, never as a chip, and never markup.
    const hostile = lines[2] as HTMLElement;
    const boxes = hostile.querySelectorAll('[data-slot="from-outside"]');
    expect(boxes).toHaveLength(2);
    for (const box of boxes) expect(box.getAttribute('title')).toBe(COPY.fromOutside);
    expect(main().querySelector('[data-slot="from-outside-label"]')).toBeNull();
    expect(main().querySelector('img,script,iframe,a[href]')).toBeNull();
    for (const hidden of ['untrusted-content boundary', 'mXgMaitk']) expect(main().textContent).not.toContain(hidden);
    expect(lines[0]?.dataset.outcome).toBe('failed');
    expect(lines[3]?.dataset.outcome).toBe('refused');
    // Every session stays beside it, the one open marked.
    expect((await rows()).find((row) => row.dataset.session === WINDOW)?.getAttribute('aria-current')).toBe('true');
  });

  it('on a Mac, ⋯ has Open its folder, which asks Finder for the session’s folder as core gave it', async () => {
    platform.mac = true;
    try {
      const bridge = bridgeAt();
      renderApp(bridge, { screen: 'activity' });
      await openSession(WINDOW);
      fireEvent.click(within(sessionPage()).getByRole('button', { name: ACTIVITY_COPY.more }));
      fireEvent.click(await screen.findByRole('menuitem', { name: ACTIVITY_COPY.openFolder }));
      // The full path the read gave, not the `~` the page shows: Rust reveals only what a read gave.
      await waitFor(() =>
        expect(bridge.calls.filter((call) => call.command === 'revealFolder')).toEqual([
          { command: 'revealFolder', args: '/example/home/work/acme-site' },
        ]),
      );
    } finally {
      platform.mac = false;
    }
  });

  it('⋯ has no Open its folder off a Mac, nor for the event service’s own session, which has no folder', async () => {
    const bridge = bridgeAt();
    renderApp(bridge, { screen: 'activity' });
    await openSession(WINDOW);
    fireEvent.click(within(sessionPage()).getByRole('button', { name: ACTIVITY_COPY.more }));
    await screen.findByRole('menuitem', { name: ACTIVITY_COPY.copyId });
    expect(screen.queryByRole('menuitem', { name: ACTIVITY_COPY.openFolder })).toBeNull();
    platform.mac = true;
    try {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
      await openSession(DAEMON);
      fireEvent.click(within(sessionPage()).getByRole('button', { name: ACTIVITY_COPY.more }));
      await screen.findByRole('menuitem', { name: ACTIVITY_COPY.copyId });
      expect(screen.queryByRole('menuitem', { name: ACTIVITY_COPY.openFolder })).toBeNull();
    } finally {
      platform.mac = false;
    }
    expect(bridge.calls.filter((call) => call.command === 'revealFolder')).toEqual([]);
  });

  it('⋯ copies the session’s id; Open project and Open connection go to them', async () => {
    const sessions = structuredClone((await import('./fixtures/activity-sessions.json')).default) as {
      sessions: Record<string, unknown>[];
    };
    const window = sessions.sessions.find((each) => each.key === WINDOW) as Record<string, unknown>;
    window.connection = { id: 'cn_01JB8Y3K7Q2M9XRF84TZWP8C5D', name: 'Work' };
    const bridge = createFakeBridge(
      { installation: async () => ACTIVITY_INSTALLATION },
      { activitySessions: sessions, eventsProjectsList: PROJECTS, connectionList: { connections: [], problems: [] } },
    );
    renderApp(bridge, { screen: 'activity' });
    await openSession(WINDOW);
    const page = sessionPage();
    await waitFor(() =>
      expect(seen(page.querySelector('[data-slot="detail-meta"]') as HTMLElement)).toContain('Claude Code · Work'),
    );
    fireEvent.click(within(page).getByRole('button', { name: ACTIVITY_COPY.more }));
    fireEvent.click(await screen.findByRole('menuitem', { name: ACTIVITY_COPY.copyId }));
    await waitFor(() =>
      expect(bridge.calls.filter((call) => call.command === 'copyText')).toEqual([
        { command: 'copyText', args: WINDOW },
      ]),
    );
    expect(within(page).getByRole('button', { name: ACTIVITY_COPY.openConnection })).toBeTruthy();
    fireEvent.click(await within(page).findByRole('button', { name: ACTIVITY_COPY.openProject }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Projects' })).toBeTruthy();
  });

  it('a link to one session opens it; one to a connection opens its newest session', async () => {
    askFor({ screen: 'activity', session: COMMAND });
    const first = renderApp(bridgeAt(), { screen: 'activity' });
    await waitFor(() => expect(sessionPage()?.dataset.session).toBe(COMMAND));
    first.unmount();
    const sessions = structuredClone((await import('./fixtures/activity-sessions.json')).default) as {
      sessions: Record<string, unknown>[];
    };
    for (const each of sessions.sessions)
      if (each.key === WINDOW || each.key === COMMAND)
        each.connection = { id: 'cn_01JB8Y3K7Q2M9XRF84TZWP8C5D', name: 'Work' };
    askFor({ screen: 'activity', connection: 'cn_01JB8Y3K7Q2M9XRF84TZWP8C5D' });
    renderApp(createFakeBridge({ installation: async () => ACTIVITY_INSTALLATION }, { activitySessions: sessions }), {
      screen: 'activity',
    });
    await waitFor(() => expect(sessionPage()?.dataset.session).toBe(WINDOW));
  });

  it("the event service's session says what it delivered, from which rule, to which target (S1)", async () => {
    renderApp(bridgeAt(), { screen: 'activity' });
    const timeline = await openSession(DAEMON);
    expect(seen(sessionPage().querySelector('[data-slot="detail-title"]') as HTMLElement)).toBe(
      ACTIVITY_COPY.eventService,
    );
    expect(await within(timeline).findByText('Delivered 3 events from ‘David on Slack’ to webhook')).toBeTruthy();
    expect(within(timeline).getByText('Could not deliver 1 event from ‘Mail subjects’ to dry-run log')).toBeTruthy();
    expect(within(timeline).getByText('the target answered 503')).toBeTruthy();
  });

  it('filters on one row: an account by name and a kind, passed on as they are; Problems only keeps the failed and refused', {
    timeout: 20_000,
  }, async () => {
    const bridge = bridgeAt();
    renderApp(bridge, { screen: 'activity' });
    const timeline = await openSession(WINDOW);
    await within(timeline).findAllByRole('listitem');
    const filters = within(main()).getByRole('group', { name: ACTIVITY_COPY.filters });
    expect(filters.className).toContain('flex-nowrap');
    await pick(/^Account:/u, 'example/slack');
    await pick(/^Kind:/u, 'Wrote');
    await waitFor(() =>
      expect(activityCalls(bridge).at(-1)).toEqual({
        kind: 'activityShow',
        session: WINDOW,
        since: '7d',
        activityKind: 'write',
        account: 'example/slack',
      }),
    );
    // The chosen one names the menu.
    expect(within(filters).getByRole('button', { name: 'Account: example/slack' })).toBeTruthy();
    await pick(/^Account:/u, ACTIVITY_COPY.everyAccount);
    await pick(/^Kind:/u, ACTIVITY_COPY.everyKind);
    await waitFor(() =>
      expect(activityCalls(bridge).at(-1)).toEqual({ kind: 'activityShow', session: WINDOW, since: '7d' }),
    );
    await waitFor(() => expect(timeline.querySelectorAll('li[data-kind]')).toHaveLength(10));
    fireEvent.click(within(filters).getByRole('button', { name: ACTIVITY_COPY.problemsOnly }));
    await waitFor(() => expect(timeline.querySelectorAll('li[data-kind]')).toHaveLength(2));
    expect(
      Array.from(timeline.querySelectorAll<HTMLElement>('li[data-kind]')).map((line) => line.dataset.outcome),
    ).toEqual(['failed', 'refused']);
  });

  it('a session in one account has no account to narrow it to', async () => {
    const answers = createFakeBridge();
    const bridge = bridgeAt('0.29.0', {
      cli: async (call: Call) => {
        const answered = await answers.cli(call);
        if (call.kind !== 'activityShow' || answered.status !== 'ok') return answered;
        const data = answered.data as { session: Record<string, unknown> };
        return {
          ...answered,
          data: { ...data, session: { ...data.session, channels: ['gmail'], accounts: ['example/gmail'] } },
        };
      },
    });
    renderApp(bridge, { screen: 'activity' });
    await openSession(WINDOW);
    const filters = within(main()).getByRole('group', { name: ACTIVITY_COPY.filters });
    await waitFor(() => expect(within(filters).queryByRole('button', { name: /^Account:/u })).toBeNull());
    expect(within(filters).getByRole('button', { name: /^Kind:/u })).toBeTruthy();
  });

  it('a session with nothing in the range says so; filters that match nothing say so; a failure says why', async () => {
    const answers = createFakeBridge();
    let answer: 'nothing' | 'none' | 'broken' | 'more' = 'nothing';
    const bridge = bridgeAt('0.29.0', {
      cli: async (call: Call) => {
        if (call.kind !== 'activityShow') return answers.cli(call);
        if (answer === 'nothing') return failed('NOT_FOUND', `no activity for session ${WINDOW}`, null, 66);
        if (answer === 'broken') return failed('APP_TIMEOUT', 'core did not answer within 30 seconds', null, -1);
        const shown = (await answers.cli(call)) as { status: 'ok'; exit: number; data: { lines: unknown[] } };
        return {
          ...shown,
          data: { ...shown.data, lines: answer === 'none' ? [] : shown.data.lines, more: answer === 'more' },
        };
      },
    });
    renderApp(bridge, { screen: 'activity' });
    const timeline = await openSession(WINDOW);
    expect(await within(timeline).findByText(ACTIVITY_COPY.nothingInRange)).toBeTruthy();
    // The head still names the session, from the list.
    expect(seen(sessionPage().querySelector('[data-slot="detail-title"]') as HTMLElement)).toBe('acme-site');
    answer = 'none';
    fireEvent.click(within(main()).getByRole('button', { name: ACTIVITY_COPY.refresh }));
    expect(await within(timeline).findByText(ACTIVITY_COPY.noMatch)).toBeTruthy();
    answer = 'more';
    fireEvent.click(within(main()).getByRole('button', { name: ACTIVITY_COPY.refresh }));
    expect(await within(main()).findByText(ACTIVITY_COPY.moreNotShown)).toBeTruthy();
    answer = 'broken';
    fireEvent.click(within(main()).getByRole('button', { name: ACTIVITY_COPY.refresh }));
    expect((await within(timeline).findByRole('alert')).textContent).toBe('core did not answer within 30 seconds');
  });

  it('none in the range: one empty state, with Show 30 days; an answer in no shape the app knows is an error with Try again', async () => {
    const none = createFakeBridge(
      { installation: async () => ACTIVITY_INSTALLATION },
      { activitySessions: { since: '2026-10-18T00:00:00.000Z', sessions: [] } },
    );
    const quiet = renderApp(none, { screen: 'activity' });
    const empty = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-slot="page-empty"]');
      if (found === null) throw new Error('no empty state');
      return found;
    });
    expect(empty.textContent).toContain(ACTIVITY_COPY.noActivity('7 days'));
    expect(document.querySelector('[data-slot="list-detail-list"]')).toBeNull();
    fireEvent.click(within(empty).getByRole('button', { name: ACTIVITY_COPY.showMonth }));
    await waitFor(() => expect(activityCalls(none).at(-1)).toEqual({ kind: 'activitySessions', since: '30d' }));
    expect(await screen.findByText(ACTIVITY_COPY.noActivity('30 days'))).toBeTruthy();
    // At 30 days there is no more to show.
    expect(screen.queryByRole('button', { name: ACTIVITY_COPY.showMonth })).toBeNull();
    quiet.unmount();
    renderApp(
      createFakeBridge({ installation: async () => ACTIVITY_INSTALLATION }, { activitySessions: { sessions: 'none' } }),
      { screen: 'activity' },
    );
    const error = await within(await screen.findByRole('main')).findByRole('alert');
    expect(error.textContent).toContain(ACTIVITY_COPY.couldNotRead);
    expect(error.textContent).toContain(ACTIVITY_COPY.unreadable);
    expect(within(error).getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('is read-only: it reads the activity log and the projects, and changes nothing', async () => {
    const bridge = bridgeAt();
    renderApp(bridge, { screen: 'activity' });
    await openSession(WINDOW);
    await within(main()).findAllByRole('listitem');
    for (const kind of cliKinds(bridge)) {
      expect([
        'activitySessions',
        'activityShow',
        'eventsProjectsList',
        // The names its lines need, read only: the People list, the Slack accounts, and Slack's people.
        'searchPeople',
        'accounts',
        'slackPeople',
        'slackChannels',
        'approvalsPending',
        'updateStatus',
        'eventsStatus',
        'doctor',
        'version',
      ]).toContain(kind);
    }
    expect(bridge.calls.filter((call) => call.command !== 'cli').map((call) => call.command)).not.toContain(
      'openInTerminal',
    );
  });
  describe('a Slack session polling a DM (owner, 2026-11-17)', () => {
    const SESSION = '5eed5eed5eed5eed';
    const wrap = (text: string, field: string) =>
      `<untrusted-content boundary="Ex4mpleB" field="${field}">\n${text}\n</untrusted-content boundary="Ex4mpleB">`;
    const today = (hour: number, minute: number) => new Date(new Date().setHours(hour, minute, 10, 0)).toISOString();
    const session = {
      key: SESSION,
      grouped: true,
      surfaces: ['mcp'],
      folder: '/example/home',
      folderShown: '~',
      client: { name: 'claude-code', version: '2.1.0' },
      parent: null,
      firstSeen: today(0, 5),
      lastSeen: today(0, 44),
      processes: 1,
      channels: ['slack'],
      accounts: ['example/slack'],
      counts: { kind: { read: 6, write: 0, told: 0, approval: 0 }, outcome: { ok: 6, refused: 0, failed: 0 } },
    };
    const line = (at: string, operation: string, from: string, conversation: string) => ({
      at,
      channel: 'slack',
      account: { id: 'T0EXAMPLE', alias: 'example/slack' },
      operation,
      kind: 'read',
      outcome: 'ok',
      session: { key: SESSION, client: session.client, folder: session.folder, grouped: true, surface: 'mcp' },
      ms: 200,
      items: [
        { id: `${at}-1`, from: { name: wrap(from, 'from-name') }, conversation: wrap(conversation, 'conversation') },
      ],
      count: 1,
    });
    const show = {
      session,
      since: '7d',
      lines: [
        // The same thread read every ten minutes.
        ...[44, 34, 24, 14].map((minute) => line(today(0, minute), 'slack.thread', 'mira', 'D0EXAMPLE01')),
        line(today(0, 10), 'slack.read', 'U0EXAMPLE05', 'C0EXAMPLE02'),
        line(today(0, 5), 'slack.read', 'B0EXAMPLE06', 'G0EXAMPLE03'),
      ],
      more: false,
    };
    const bridge = () =>
      createFakeBridge(
        { installation: async () => ({ ...ACTIVITY_INSTALLATION, version: '0.37.0' }) },
        {
          activitySessions: { since: '7d', sessions: [session] },
          activityShow: show,
          // Slack names the DM and #general; it does not know the private channel.
          slackChannels: (call: Call) => ({
            channels: [
              { id: 'D0EXAMPLE01', isIm: true, withUserId: 'U0EXAMPLE05' },
              { id: 'C0EXAMPLE02', name: wrap('general', 'name'), memberCount: 12 },
            ].filter((each) => (call as Extract<Call, { kind: 'slackChannels' }>).ids.includes(each.id)),
            complete: true,
          }),
          slackPeople: { people: [{ id: 'U0EXAMPLE05', displayName: { text: 'Mira Example' } }], complete: true },
        },
      );
    const SLACK_ID = /\b[BCDGUW][A-Z0-9]{8,}\b/u;

    it('names the conversations and people, never an id, and the home folder is Home', async () => {
      const fake = bridge();
      renderApp(fake, { screen: 'activity' });
      const [row] = await rows();
      expect(groupHeads()).toEqual([['home', 'Home']]);
      expect(seen(row?.querySelector('[data-slot="row-title"]') as HTMLElement)).toBe('Claude Code');
      const timeline = await openSession(SESSION);
      await waitFor(() =>
        expect(
          Array.from(
            timeline.querySelectorAll<HTMLElement>('li[data-kind] > [data-slot="line-words"] > span:first-child'),
          ).map((words) => seen(words)),
        ).toEqual([
          expect.stringMatching(/^Read mira’s message in DM with Mira Example ×4 · /u),
          'Read Mira Example’s message in #general',
          'Read a Slack app’s message in a Slack channel',
        ]),
      );
      expect(seen(sessionPage().querySelector('[data-slot="detail-meta"]') as HTMLElement)).toContain(
        'Claude Code · Home',
      );
      // Each id asked of Slack once, for the account that read it.
      expect(
        fake.calls
          .filter((call) => call.command === 'cli' && (call.args as Call).kind === 'slackChannels')
          .map((call) => call.args),
      ).toEqual([
        { kind: 'slackChannels', workspace: 'example/slack', ids: ['C0EXAMPLE02', 'D0EXAMPLE01', 'G0EXAMPLE03'] },
      ]);
      // A name is someone else's words: boxed, marked From outside.
      const names = Array.from(timeline.querySelectorAll('[data-slot="from-outside"]')).map((box) => seen(box));
      expect(names).toEqual(expect.arrayContaining(['Mira Example', 'general', 'mira']));
      // Guard: no id anywhere a person reads, a screen reader hears, or hovers.
      fireEvent.click(within(timeline).getByRole('button', { name: /^4 times/u }));
      expect(timeline.textContent).not.toMatch(SLACK_ID);
      for (const titled of timeline.querySelectorAll('[title]'))
        expect(titled.getAttribute('title')).not.toMatch(SLACK_ID);
      expect(seen(sessionPage())).not.toMatch(SLACK_ID);
    });

    it('a repeat is one row, ×4 and its span; pressed, each call by its time', async () => {
      renderApp(bridge(), { screen: 'activity' });
      const timeline = await openSession(SESSION);
      const repeats = await within(timeline).findByRole('button', { name: /^4 times/u });
      expect(timeline.querySelectorAll('li[data-kind]')).toHaveLength(3);
      expect(timeline.querySelectorAll('li[data-repeats]')).toHaveLength(1);
      expect(repeats.textContent).toMatch(/^×4 · .+–.+$/u);
      expect(repeats.getAttribute('aria-expanded')).toBe('false');
      expect(timeline.querySelector('[data-slot="line-repeated"]')).toBeNull();
      fireEvent.click(repeats);
      expect(repeats.getAttribute('aria-expanded')).toBe('true');
      const each = timeline.querySelectorAll('[data-slot="line-repeated"] > li');
      expect(each).toHaveLength(4);
      expect(seen(each[0] as HTMLElement)).toMatch(/Read mira’s message in (DM with Mira Example|a Slack DM)$/u);
      expect(each[0]?.querySelector('time')).not.toBeNull();
      fireEvent.click(repeats);
      expect(timeline.querySelector('[data-slot="line-repeated"]')).toBeNull();
    });
  });
});

describe('Activity grouped by project, day or tool (board activity-1117, 2026-11-17)', () => {
  const INSIDE = 'aa00000000000001';
  const WORKTREE = 'aa00000000000002';
  const FOLDER = 'aa00000000000003';
  const FOLDER_BEFORE = 'aa00000000000004';
  const HOME = 'aa00000000000005';
  const SERVICE = 'aa00000000000006';
  const WORK = { id: 'cn_01JB8Y3K7Q2M9XRF84TZWP8C5D', name: 'Work' };

  /** `days` ago at `hour`, this machine's time. */
  const at = (days: number, hour: number): string => {
    const date = new Date();
    date.setDate(date.getDate() - days);
    date.setHours(hour, 0, 0, 0);
    return date.toISOString();
  };

  /** A session as `activity sessions` lists it, in a made-up folder under `/example/home`. */
  function session(
    key: string,
    folder: string | null,
    when: string,
    more: Record<string, unknown> = {},
  ): Record<string, unknown> {
    return {
      key,
      grouped: true,
      surfaces: ['mcp'],
      folder,
      folderShown: folder === null ? null : folder === '/example/home' ? '~' : folder.replace('/example/home/', '~/'),
      client: { name: 'claude-code', version: '2.1.0' },
      parent: null,
      firstSeen: when,
      lastSeen: when,
      processes: 1,
      channels: ['gmail'],
      accounts: ['acme/gmail'],
      counts: { kind: { read: 2, write: 0, told: 0, approval: 0 }, outcome: { ok: 2, refused: 0, failed: 0 } },
      ...more,
    };
  }

  const counts = (read: number, write: number, told = 0, failed = 0, refused = 0) => ({
    kind: { read, write, told, approval: 0 },
    outcome: { ok: read + write + told - failed - refused, refused, failed },
  });

  /**
   * One inside a project's folder, one in a worktree in the folder the project names for its worktrees, two in a folder
   * in no project, one in the home folder, and the event service's.
   */
  const SESSIONS = [
    session(INSIDE, '/example/home/work/acme-site/apps/desktop/src-tauri', at(0, 15), {
      connection: WORK,
      counts: counts(31, 3, 0, 1, 1),
    }),
    session(WORKTREE, '/example/home/work/acme-site-wt/ac-acme-200', at(0, 14), {
      client: { name: 'codex', version: '0.9.0' },
      counts: counts(4, 1),
    }),
    session(SERVICE, null, at(0, 13), {
      surfaces: ['daemon'],
      client: null,
      counts: counts(0, 0, 12, 1),
    }),
    session(FOLDER, '/example/home/code/inventory', at(1, 16), {
      client: { name: 'codex', version: '0.9.0' },
      counts: counts(6, 1),
    }),
    session(HOME, '/example/home', at(1, 11)),
    session(FOLDER_BEFORE, '/example/home/code/inventory', at(3, 10), { counts: counts(3, 0) }),
  ];

  /** What `activity show` says of each: the session itself, with no calls. */
  const show = (call: Call) => ({
    session: SESSIONS.find((each) => each.key === (call as Extract<Call, { kind: 'activityShow' }>).session),
    since: '7d',
    lines: [],
    more: false,
  });

  function groupsBridge(fixtures: Parameters<typeof createFakeBridge>[1] = {}, version = '0.29.0'): FakeBridge {
    return createFakeBridge(
      { installation: async () => ({ ...ACTIVITY_INSTALLATION, version }) },
      { activitySessions: { since: '7d', sessions: SESSIONS }, activityShow: show, version: '0.37.0', ...fixtures },
    );
  }

  /** The list's groups once the projects are read: what each is and its caption. */
  const heads = (): [string | undefined, string][] =>
    Array.from(main().querySelectorAll<HTMLElement>('[data-slot="list-group"]')).map((group) => [
      group.dataset.place ?? group.dataset.group,
      seen(group.querySelector('h2') as HTMLElement),
    ]);

  /** A group's rows: each session's key, its two lines, and its mark. */
  const rowsOf = (group: string): string[][] =>
    Array.from(
      main().querySelectorAll<HTMLElement>(`[data-slot="list-group"][data-group="${group}"] button[data-session]`),
    ).map((row) => [
      row.dataset.session ?? '',
      seen(row.querySelector('[data-slot="row-title"]') as HTMLElement),
      seen(row.querySelector('[data-slot="row-meta"]') as HTMLElement),
      row.querySelector('[data-slot="activity-marks"]')?.textContent ?? '',
    ]);

  const groupBy = (name: 'Project' | 'Day' | 'Tool') =>
    fireEvent.click(
      within(within(main()).getByRole('group', { name: ACTIVITY_COPY.groupBy })).getByRole('button', { name }),
    );

  it('by project: its sessions under each project, newest first, then the folders in no project, then Home, then the event service', async () => {
    renderApp(groupsBridge(), { screen: 'activity' });
    await rows();
    await waitFor(() =>
      expect(heads()).toEqual([
        ['project', 'acme-site'],
        ['folder', 'inventory'],
        ['home', 'Home'],
        ['service', ACTIVITY_COPY.eventService],
      ]),
    );
    // Group by is a switch under the list's title, Project chosen.
    const switcher = within(main()).getByRole('group', { name: ACTIVITY_COPY.groupBy });
    expect(
      within(switcher)
        .getAllByRole('button')
        .map((each) => [each.textContent, each.getAttribute('aria-pressed')]),
    ).toEqual([
      ['Project', 'true'],
      ['Day', 'false'],
      ['Tool', 'false'],
    ]);
    // A folder inside the project's and a worktree where the project keeps them are the project's (resolved, nearest).
    expect(rowsOf('project:acme-site')).toEqual([
      [INSIDE, 'Claude Code · Work', 'Read 31 · Wrote 3', '1 failed'],
      [WORKTREE, 'Codex', 'Read 4 · Wrote 1', ''],
    ]);
    expect(rowsOf('folder:~/code/inventory')).toEqual([
      [FOLDER, 'Codex', 'Read 6 · Wrote 1', ''],
      [FOLDER_BEFORE, 'Claude Code', 'Read 3', ''],
    ]);
    expect(rowsOf('service')).toEqual([[SERVICE, ACTIVITY_COPY.onItsOwn, 'Told 12', '1 failed']]);
    // Yesterday's is Yesterday; today's its time.
    const when = (key: string) =>
      seen(main().querySelector(`button[data-session="${key}"] [data-slot="row-when"]`) as HTMLElement);
    expect(when(FOLDER)).toBe(ACTIVITY_COPY.yesterday);
    expect(when(INSIDE)).toMatch(/\d/u);
    // A folder in no project has its ⋯; a project, Home and the event service none. Each says what it is on hover.
    const group = (place: string) =>
      main().querySelector<HTMLElement>(`[data-slot="list-group"][data-place="${place}"]`);
    expect(within(group('folder') as HTMLElement).getByRole('button', { name: ACTIVITY_COPY.moreFor('inventory') }));
    for (const place of ['project', 'home', 'service'])
      expect(group(place)?.querySelector('[data-slot="row-menu"]')).toBeNull();
    expect(group('folder')?.querySelector('h2')?.getAttribute('title')).toBe(ACTIVITY_COPY.folderHint);
    expect(group('home')?.querySelector('h2')?.getAttribute('title')).toBe(ACTIVITY_COPY.homeHint);
    expect(group('project')?.querySelector('h2')?.getAttribute('title')).toBe(ACTIVITY_COPY.projectHint('acme-site'));
  });

  it('by day: where, then who ran it; by tool: where, then its connection and what it did; the choice is kept', async () => {
    const first = renderApp(groupsBridge(), { screen: 'activity' });
    await rows();
    await waitFor(() => expect(heads()[0]).toEqual(['project', 'acme-site']));
    groupBy('Day');
    expect(heads()).toEqual([
      ['today', ACTIVITY_COPY.today],
      ['yesterday', ACTIVITY_COPY.yesterday],
      ['earlier', ACTIVITY_COPY.earlier],
    ]);
    expect(rowsOf('today')).toEqual([
      [INSIDE, 'acme-site', 'Claude Code · Work', '1 failed'],
      [WORKTREE, 'acme-site', 'Codex', ''],
      [SERVICE, ACTIVITY_COPY.eventService, ACTIVITY_COPY.onItsOwn, '1 failed'],
    ]);
    expect(rowsOf('yesterday')).toEqual([
      [FOLDER, 'inventory', 'Codex', ''],
      [HOME, 'Home', 'Claude Code', ''],
    ]);
    groupBy('Tool');
    expect(heads()).toEqual([
      ['Claude Code', 'Claude Code'],
      ['Codex', 'Codex'],
      [ACTIVITY_COPY.eventService, ACTIVITY_COPY.eventService],
    ]);
    expect(rowsOf('Claude Code')).toEqual([
      [INSIDE, 'acme-site', 'Work · Read 31 · Wrote 3', '1 failed'],
      [HOME, 'Home', 'Read 2', ''],
      [FOLDER_BEFORE, 'inventory', 'Read 3', ''],
    ]);
    expect(rowsOf(ACTIVITY_COPY.eventService)).toEqual([[SERVICE, ACTIVITY_COPY.onItsOwn, 'Told 12', '1 failed']]);
    // Opened again, the list is as the person left it.
    first.unmount();
    renderApp(groupsBridge(), { screen: 'activity' });
    await rows();
    const switcher = within(main()).getByRole('group', { name: ACTIVITY_COPY.groupBy });
    expect(within(switcher).getByRole('button', { name: 'Tool' }).getAttribute('aria-pressed')).toBe('true');
    expect(heads()[0]).toEqual(['Claude Code', 'Claude Code']);
  });

  it("a session's page is titled by its project, its folder or Home; its folder inside a project is relative to it, else from Home, never ~", async () => {
    renderApp(groupsBridge(), { screen: 'activity' });
    await rows();
    await waitFor(() => expect(heads()[0]).toEqual(['project', 'acme-site']));
    const page = async (key: string) => {
      await openSession(key);
      await waitFor(() => expect(sessionPage()?.dataset.session).toBe(key));
      const shown = sessionPage();
      return {
        title: seen(shown.querySelector('[data-slot="detail-title"]') as HTMLElement),
        meta: seen(shown.querySelector('[data-slot="detail-meta"] > span') as HTMLElement),
        actions: within(shown.querySelector('[data-slot="detail-actions"]') as HTMLElement)
          .getAllByRole('button')
          .map((button) => button.getAttribute('aria-label') ?? button.textContent),
      };
    };
    expect(await page(INSIDE)).toEqual({
      title: 'acme-site',
      meta: 'Claude Code · Work · apps/desktop/src-tauri',
      actions: [ACTIVITY_COPY.openProject, ACTIVITY_COPY.openConnection, ACTIVITY_COPY.more],
    });
    expect(await page(WORKTREE)).toMatchObject({ title: 'acme-site', meta: 'Codex · Worktree ac-acme-200' });
    expect(await page(FOLDER)).toEqual({
      title: 'inventory',
      meta: 'Codex · Home › code › inventory',
      actions: [ACTIVITY_COPY.makeProject, ACTIVITY_COPY.more],
    });
    // Home is never offered as a project.
    expect(await page(HOME)).toEqual({ title: 'Home', meta: 'Claude Code · Home', actions: [ACTIVITY_COPY.more] });
    expect(await page(SERVICE)).toEqual({
      title: ACTIVITY_COPY.eventService,
      meta: ACTIVITY_COPY.onItsOwn,
      actions: [ACTIVITY_COPY.more],
    });
    // The quiet line's facts: the span, what it did, how it went.
    await page(INSIDE);
    const line = seen(sessionPage().querySelector('[data-slot="detail-meta"]') as HTMLElement);
    for (const fact of ['Read 31', 'Wrote 3', '1 failed, 1 refused']) expect(line).toContain(fact);
    expect(main().querySelector('[data-slot="detail-meta"]')?.textContent).not.toContain('~');
  });

  it('Make it a project… is offered only where the event service has projects, and only for a folder a read gave whole', async () => {
    const older = renderApp(groupsBridge({ version: '0.35.0' }), { screen: 'activity' });
    await rows();
    await waitFor(() => expect(heads()[1]).toEqual(['folder', 'inventory']));
    // Off a Mac, with nothing to offer, a folder has no ⋯ at all.
    expect(within(main()).queryByRole('button', { name: ACTIVITY_COPY.moreFor('inventory') })).toBeNull();
    await openSession(FOLDER);
    expect(within(sessionPage()).queryByRole('button', { name: ACTIVITY_COPY.makeProject })).toBeNull();
    older.unmount();
    // A folder core showed but gave no whole path for.
    const partial = SESSIONS.map((each) => (each.key === FOLDER ? { ...each, folder: null } : each));
    renderApp(
      groupsBridge({
        activitySessions: { since: '7d', sessions: partial },
        activityShow: (call: Call) => ({ ...show(call), session: partial.find((each) => each.key === FOLDER) }),
      }),
      { screen: 'activity' },
    );
    await rows();
    await openSession(FOLDER);
    await waitFor(() => expect(sessionPage()?.dataset.place).toBe('folder'));
    expect(within(sessionPage()).queryByRole('button', { name: ACTIVITY_COPY.makeProject })).toBeNull();
  });

  it('on a Mac, a folder’s ⋯ opens it in Finder as core gave it', async () => {
    platform.mac = true;
    try {
      const bridge = groupsBridge();
      renderApp(bridge, { screen: 'activity' });
      await rows();
      await waitFor(() => expect(heads()[1]).toEqual(['folder', 'inventory']));
      fireEvent.click(within(main()).getByRole('button', { name: ACTIVITY_COPY.moreFor('inventory') }));
      fireEvent.click(await screen.findByRole('menuitem', { name: ACTIVITY_COPY.openFolder }));
      await waitFor(() =>
        expect(bridge.calls.filter((call) => call.command === 'revealFolder')).toEqual([
          { command: 'revealFolder', args: '/example/home/code/inventory' },
        ]),
      );
    } finally {
      platform.mac = false;
    }
  });

  describe('Make it a project… (Projects’ Add, the folder already chosen)', () => {
    const TENANTS = [
      { word: 'acme', label: 'Acme', implied: false, hasProfile: false, accounts: [acme()], jobs: {} },
      { word: 'northwind', label: 'Northwind', implied: false, hasProfile: false, accounts: [], jobs: {} },
    ];
    function acme() {
      return { name: 'acme/gmail', id: 'ibx_ACME', platform: 'gmail' };
    }

    /** At 0.37.0, workspaces and all: the projects as the event service has them, and the one added after. */
    function makingBridge(): FakeBridge {
      const added: Record<string, unknown>[] = [];
      return groupsBridge(
        {
          tenantsList: TENANTS,
          eventsProjectFolder: { state: 'plain' },
          eventsProjectsList: () => ({ projects: [...projectsList.projects, ...added] }),
          eventsProjectAdd: (call: Call) => {
            const { document, tenant } = call as Extract<Call, { kind: 'eventsProjectAdd' }>;
            const project = { ...document, tenant, profileBy: null, profileAt: null, createdAt: 1, updatedAt: 1 };
            added.push(project);
            return project;
          },
        },
        '0.37.0',
      );
    }

    const callsOf = <K extends Call['kind']>(bridge: FakeBridge, kind: K): Extract<Call, { kind: K }>[] =>
      bridge.calls
        .filter((call) => call.command === 'cli' && (call.args as Call).kind === kind)
        .map((call) => call.args as Extract<Call, { kind: K }>);

    it('from a folder’s ⋯, in the workspace in view: at its name, the folder ticked, named after it; added, its group is the project’s', async () => {
      localStorage.setItem(TENANT_VIEW_KEY, 'acme');
      const bridge = makingBridge();
      renderApp(bridge, { screen: 'activity' });
      await rows();
      await waitFor(() => expect(heads()[1]).toEqual(['folder', 'inventory']));
      fireEvent.click(within(main()).getByRole('button', { name: ACTIVITY_COPY.moreFor('inventory') }));
      fireEvent.click(await screen.findByRole('menuitem', { name: ACTIVITY_COPY.makeProject }));
      const dialog = await screen.findByRole('dialog', { name: ADD_PROJECT_COPY.titleIn('Acme') });
      expect(within(dialog).getByText('Step 2 of 2')).toBeTruthy();
      // The folder is read against the workspace, and ticked with what it is, with Change.
      await waitFor(() =>
        expect(dialog.querySelector('[data-done="own"]')?.textContent).toContain('Home › code › inventory · A folder'),
      );
      expect(callsOf(bridge, 'eventsProjectFolder').at(-1)).toEqual({
        kind: 'eventsProjectFolder',
        path: '/example/home/code/inventory',
        tenant: 'acme',
      });
      expect(
        within(dialog.querySelector('[data-done="own"]') as HTMLElement).getByRole('button', { name: /Change/u }),
      ).toBeTruthy();
      const name = within(dialog).getByRole('textbox', { name: ADD_PROJECT_COPY.name }) as HTMLInputElement;
      expect(name.value).toBe('inventory');
      const add = within(dialog).getByRole('button', { name: ADD_PROJECT_COPY.add }) as HTMLButtonElement;
      await waitFor(() => expect(add.disabled).toBe(false));
      fireEvent.click(add);
      await waitFor(() => expect(callsOf(bridge, 'eventsProjectAdd')).toHaveLength(1));
      expect(callsOf(bridge, 'eventsProjectAdd')[0]).toMatchObject({
        tenant: 'acme',
        document: {
          projectId: 'inventory',
          name: 'inventory',
          repo: null,
          folders: [
            { folder: '/example/home/code/inventory', kind: 'folder', defaultBranch: null, worktreeRoot: null },
          ],
        },
      });
      // Added: the journey closes, the folder's group is the project's, its newest session open, saying so.
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await waitFor(() =>
        expect(heads().slice(0, 2)).toEqual([
          ['project', 'acme-site'],
          ['project', 'inventory'],
        ]),
      );
      await waitFor(() => expect(sessionPage()?.dataset.session).toBe(FOLDER));
      expect(sessionPage().dataset.place).toBe('project');
      expect(within(sessionPage()).getByRole('status').textContent).toBe('Added inventory.');
      expect(within(sessionPage()).getByRole('button', { name: ACTIVITY_COPY.openProject })).toBeTruthy();
    });

    it('in All, among two workspaces, it asks which first, then goes on to the folder; Change goes back to choosing one', async () => {
      const bridge = makingBridge();
      renderApp(bridge, { screen: 'activity' });
      await openSession(FOLDER);
      fireEvent.click(await within(sessionPage()).findByRole('button', { name: ACTIVITY_COPY.makeProject }));
      const dialog = await screen.findByRole('dialog', { name: ADD_PROJECT_COPY.title });
      expect(within(dialog).getByText('Step 1 of 3')).toBeTruthy();
      expect(callsOf(bridge, 'eventsProjectFolder')).toEqual([]);
      fireEvent.click(within(dialog).getByRole('radio', { name: /Acme/u }));
      fireEvent.click(within(dialog).getByRole('button', { name: ADD_PROJECT_COPY.continue }));
      await within(dialog).findByText('Step 3 of 3');
      await waitFor(() => expect(dialog.querySelector('[data-done="own"]')?.textContent).toContain('A folder'));
      expect((within(dialog).getByRole('textbox', { name: ADD_PROJECT_COPY.name }) as HTMLInputElement).value).toBe(
        'inventory',
      );
      fireEvent.click(
        within(dialog.querySelector('[data-done="own"]') as HTMLElement).getByRole('button', { name: /Change/u }),
      );
      expect(await within(dialog).findByText(ADD_PROJECT_COPY.ownFolder)).toBeTruthy();
      expect(within(dialog).queryByRole('textbox', { name: ADD_PROJECT_COPY.name })).toBeNull();
      expect(callsOf(bridge, 'eventsProjectAdd')).toEqual([]);
    });
  });
});
