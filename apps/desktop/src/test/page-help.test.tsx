import { Sheet } from '@cueplusplus/ui';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import links from '../../src-tauri/src/links.rs?raw';
import { BridgeProvider } from '../bridge-context.tsx';
import { PAGE_HELP_COPY, PageHelp, type PageHelpContent } from '../components/PageHelp.tsx';
import type { Screen } from '../copy.ts';
import { ACTIVE_WORK_HELP } from '../screens/ActiveWork.tsx';
import { ACTIVITY_HELP } from '../screens/Activity.tsx';
import { APPROVALS_HELP } from '../screens/Approvals.tsx';
import { CONNECTIONS_HELP } from '../screens/Connections.tsx';
import { DELIVERIES_HELP } from '../screens/Deliveries.tsx';
import { DOCTOR_HELP } from '../screens/Doctor.tsx';
import { ADD_SUBSCRIBER_HELP } from '../screens/events/AddSubscriber.tsx';
import { MESSAGES_HELP } from '../screens/Messages.tsx';
import { OVERVIEW_HELP } from '../screens/Overview.tsx';
import { PROJECTS_HELP } from '../screens/Projects.tsx';
import { SETTINGS_HELP } from '../screens/Settings.tsx';
import { PEOPLE_HELP } from '../screens/search/People.tsx';
import { SEARCH_HELP } from '../screens/search/Search.tsx';
import { WORKSPACE_HELP } from '../screens/tenant/WorkspacePage.tsx';
import { UPDATES_HELP } from '../screens/Updates.tsx';
import { WORKFLOWS_HELP } from '../screens/workflows/Workflows.tsx';
import { YOUR_AGENTS_HELP } from '../screens/YourAgents.tsx';
import { createFakeBridge, EXAMPLE_INSTALLATION, type FakeBridge, RECENT_SESSIONS } from './fake-bridge.ts';
import { renderApp } from './render.tsx';

/*
 * Page help (0.37 design §1, the owner's first test round): one info button, beside each page's title, opening a sheet
 * that says what the page is for and how to use it; and each screen's width (§2): a workspace, a list or a table fills
 * the window, a page of settings or reading keeps its measure.
 */

const SLOW = { timeout: 30_000 };

const main = (): HTMLElement => screen.getByRole('main');

/**
 * Each screen the sidebar opens: its page title, its help, and its width by the one width rule (0.37 test round 3, spec
 * §5.4): Settings and Updates read; every other fills the window.
 */
const SCREENS: readonly { screen: Screen; title: string; help: PageHelpContent; width: 'full' | 'reading' }[] = [
  { screen: 'overview', title: 'Overview', help: OVERVIEW_HELP, width: 'full' },
  { screen: 'active-work', title: 'Active work', help: ACTIVE_WORK_HELP, width: 'full' },
  { screen: 'messages', title: 'Messages', help: MESSAGES_HELP, width: 'full' },
  { screen: 'search', title: 'Messages', help: SEARCH_HELP, width: 'full' },
  { screen: 'people', title: 'People', help: PEOPLE_HELP, width: 'full' },
  { screen: 'projects', title: 'Projects', help: PROJECTS_HELP, width: 'full' },
  // Accounts are Workspace's own part (N14): with no workspaces on this core, Workspace lists them by channel.
  { screen: 'workspace', title: 'Workspace', help: WORKSPACE_HELP, width: 'full' },
  // The fake bridge's core is from before Tools for agents (0.35.0): the apps by server, as 0.34.0 showed them.
  { screen: 'connections', title: 'Tools for agents', help: CONNECTIONS_HELP, width: 'full' },
  { screen: 'approvals', title: 'Approvals', help: APPROVALS_HELP, width: 'full' },
  { screen: 'activity', title: 'Activity', help: ACTIVITY_HELP, width: 'full' },
  // Workflows and Deliveries, screens of their own since 0.37 test round 3 (spec §5.2). Workflows' help is for
  // an events service from before workflows were made in the app: an agent writes them.
  { screen: 'workflows', title: 'Workflows', help: WORKFLOWS_HELP.readOnly, width: 'full' },
  { screen: 'deliveries', title: 'Deliveries', help: DELIVERIES_HELP, width: 'full' },
  // Full width since its parts have a rail beside them (sub-navigation design): each part keeps a reading measure.
  { screen: 'settings', title: 'Settings', help: SETTINGS_HELP, width: 'full' },
];

/**
 * The screens that are Settings' parts now (screens rework design §4), each opened by the link that named it: its title
 * is the part's heading, its help beside it, and its width the part's.
 */
const PARTS: readonly { screen: Screen; title: string; help: PageHelpContent; width: 'full' | 'reading' }[] = [
  { screen: 'agent', title: 'Your agents', help: YOUR_AGENTS_HELP, width: 'full' },
  { screen: 'updates', title: 'Updates', help: UPDATES_HELP, width: 'reading' },
  { screen: 'doctor', title: 'Health', help: DOCTOR_HELP, width: 'full' },
];

/** The page's heading, once it is there. */
async function heading(title: string): Promise<HTMLElement> {
  await screen.findByRole('heading', { level: 1, name: title }, { timeout: 10_000 });
  // A list's rows are read first: a list that turns out empty, or unread, gives its heading back to the page (L6).
  await waitFor(() => expect(document.querySelector('[data-slot="rows-skeleton"], [aria-busy="true"]')).toBeNull(), {
    timeout: 10_000,
  });
  return screen.findByRole('heading', { level: 1, name: title }, { timeout: 10_000 });
}

/** The help button that sits beside `title`'s heading. */
function helpButton(title: HTMLElement): HTMLElement {
  const header = title.closest<HTMLElement>(
    '[data-slot="page-shell-header"], [data-slot="list-detail-head"], [data-slot="rail-head"]',
  );
  if (header === null) throw new Error('the heading is in no page header');
  return within(header).getByRole('button', { name: PAGE_HELP_COPY.open });
}

/** Opens a page's help, and gives back its sheet. */
async function openHelp(button: HTMLElement, name: string): Promise<HTMLElement> {
  fireEvent.click(button);
  return screen.findByRole('dialog', { name });
}

const opened = (bridge: FakeBridge): string[] =>
  bridge.calls.filter((call) => call.command === 'openLink').map((call) => String(call.args));

describe('PageHelp', () => {
  const HELP: PageHelpContent = {
    what: ['What a page of examples is for.'],
    steps: ['Do the first thing.', 'Then the second.'],
  };

  it('opens a sheet saying what the page is for and how to use it, and Escape ends it, with focus back on the button', async () => {
    render(
      <BridgeProvider bridge={createFakeBridge()}>
        <PageHelp title="Examples" help={HELP} />
      </BridgeProvider>,
    );
    const button = screen.getByRole('button', { name: PAGE_HELP_COPY.open });
    expect(screen.queryByRole('dialog')).toBeNull();
    const sheet = await openHelp(button, 'Examples');
    expect(within(sheet).getByRole('heading', { name: PAGE_HELP_COPY.what })).toBeTruthy();
    expect(within(sheet).getByText(HELP.what[0] ?? '')).toBeTruthy();
    const how = within(sheet).getByRole('region', { name: PAGE_HELP_COPY.how });
    expect(
      within(how)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(HELP.steps);
    // No page of its own to read: no Learn more.
    expect(within(sheet).queryByRole('heading', { name: PAGE_HELP_COPY.more })).toBeNull();
    fireEvent.keyDown(sheet, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it('a screen with parts lists them under The parts, between what it is for and how to use it', async () => {
    render(
      <BridgeProvider bridge={createFakeBridge()}>
        <PageHelp title="Examples" help={{ ...HELP, parts: ['First: the first part.', 'Second: the second.'] }} />
      </BridgeProvider>,
    );
    const sheet = await openHelp(screen.getByRole('button', { name: PAGE_HELP_COPY.open }), 'Examples');
    const parts = within(sheet).getByRole('region', { name: PAGE_HELP_COPY.parts });
    expect(
      within(parts)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['First: the first part.', 'Second: the second.']);
    const headings = within(sheet)
      .getAllByRole('heading', { level: 3 })
      .map((heading) => heading.textContent);
    expect(headings).toEqual([PAGE_HELP_COPY.what, PAGE_HELP_COPY.parts, PAGE_HELP_COPY.how]);
  });

  it('without parts, the sheet has no such list', async () => {
    render(
      <BridgeProvider bridge={createFakeBridge()}>
        <PageHelp title="Examples" help={HELP} />
      </BridgeProvider>,
    );
    const sheet = await openHelp(screen.getByRole('button', { name: PAGE_HELP_COPY.open }), 'Examples');
    expect(within(sheet).queryByRole('heading', { name: PAGE_HELP_COPY.parts })).toBeNull();
  });

  it('its close button ends it too, with focus back on the button', async () => {
    render(
      <BridgeProvider bridge={createFakeBridge()}>
        <PageHelp title="Examples" help={HELP} />
      </BridgeProvider>,
    );
    const button = screen.getByRole('button', { name: PAGE_HELP_COPY.open });
    const sheet = await openHelp(button, 'Examples');
    fireEvent.click(within(sheet).getByRole('button', { name: PAGE_HELP_COPY.close }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it('opened from inside another open sheet, as the adoption sheet’s header has it, is there for assistive tech', async () => {
    render(
      <BridgeProvider bridge={createFakeBridge()}>
        <Sheet.Root open>
          <Sheet.Content side="right" showCloseButton={false}>
            <Sheet.Title>An open sheet</Sheet.Title>
            <PageHelp title="Examples" help={HELP} />
          </Sheet.Content>
        </Sheet.Root>
      </BridgeProvider>,
    );
    const outer = await screen.findByRole('dialog', { name: 'An open sheet' });
    // Found by its role only while nothing around it is hidden from assistive tech.
    const sheet = await openHelp(within(outer).getByRole('button', { name: PAGE_HELP_COPY.open }), 'Examples');
    expect(within(sheet).getByRole('heading', { name: PAGE_HELP_COPY.what })).toBeTruthy();
    expect(sheet.closest('[aria-hidden="true"], [inert]')).toBeNull();
  });

  it('a section of its own stands under its heading, before How to use it when it comes first, else after', async () => {
    const help: PageHelpContent = {
      ...HELP,
      sections: [
        { heading: 'After the steps', lines: ['Said after.'] },
        { heading: 'Before the steps', lines: ['Said before.'], first: true },
      ],
    };
    render(
      <BridgeProvider bridge={createFakeBridge()}>
        <PageHelp title="Examples" help={help} />
      </BridgeProvider>,
    );
    const sheet = await openHelp(screen.getByRole('button', { name: PAGE_HELP_COPY.open }), 'Examples');
    expect(
      within(sheet)
        .getAllByRole('heading', { level: 3 })
        .map((heading) => heading.textContent),
    ).toEqual([PAGE_HELP_COPY.what, 'Before the steps', PAGE_HELP_COPY.how, 'After the steps']);
    expect(
      within(within(sheet).getByRole('region', { name: 'After the steps' })).getByText('Said after.'),
    ).toBeTruthy();
  });

  it('its page can open it as well as its button, and hears when it ends', async () => {
    const closed: boolean[] = [];
    function Page() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Why?
          </button>
          <PageHelp
            title="Examples"
            help={HELP}
            open={open}
            onOpenChange={(next) => {
              closed.push(next);
              setOpen(next);
            }}
          />
        </>
      );
    }
    render(
      <BridgeProvider bridge={createFakeBridge()}>
        <Page />
      </BridgeProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Why?' }));
    const sheet = await screen.findByRole('dialog', { name: 'Examples' });
    fireEvent.keyDown(sheet, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(closed).toEqual([false]);
  });

  it('Learn more opens its page in the browser, through open_link, and says why when that fails', async () => {
    const refused = createFakeBridge({
      openLink: async () => {
        throw { code: 'REFUSED', message: 'the app opens only these links' };
      },
    });
    render(
      <BridgeProvider bridge={refused}>
        <PageHelp
          title="Examples"
          help={{ ...HELP, more: { label: 'The examples, in the README', url: 'https://example.invalid/readme' } }}
        />
      </BridgeProvider>,
    );
    const sheet = await openHelp(screen.getByRole('button', { name: PAGE_HELP_COPY.open }), 'Examples');
    const more = within(sheet).getByRole('region', { name: PAGE_HELP_COPY.more });
    fireEvent.click(within(more).getByRole('link', { name: /The examples, in the README/ }));
    expect(await within(more).findByRole('alert')).toBeTruthy();
    expect(opened(refused)).toEqual(['https://example.invalid/readme']);
  });
});

describe('Every screen has its help beside its title', () => {
  for (const { screen: name, title, help, width } of SCREENS) {
    it(`${name}: the button is beside the title, outside the heading, and its help is the page's`, SLOW, async () => {
      renderApp(createFakeBridge(), { screen: name });
      const shown = await heading(title);
      // Outside the heading, so the heading keeps the page's name alone.
      expect(shown.querySelector('button')).toBeNull();
      const button = helpButton(shown);
      // Right after the title: the next thing in the header, not at its far end beyond anything else.
      const header = shown.closest<HTMLElement>(
        '[data-slot="page-shell-header"], [data-slot="list-detail-head"], [data-slot="rail-head"]',
      );
      const buttons = within(header as HTMLElement).getAllByRole('button');
      expect(buttons[0]).toBe(button);
      // Its words are the help's alone: what the page is for is not also a paragraph on the page.
      for (const line of help.what) expect(within(main()).queryByText(line)).toBeNull();
      const sheet = await openHelp(button, help.title ?? title);
      for (const line of help.what) expect(within(sheet).getByText(line)).toBeTruthy();
      // A screen with parts lists them, under "The parts" (sub-navigation design N9).
      const how = within(sheet).getByRole('region', { name: help.stepsTitle ?? PAGE_HELP_COPY.how });
      expect(within(how).getAllByRole('listitem')).toHaveLength(help.steps.length);
      expect(help.steps.length).toBeGreaterThan(0);
      fireEvent.keyDown(sheet, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      // And its width, by the one width rule.
      const frame =
        shown.closest('[data-slot="page-shell"]') ??
        document.querySelector('[data-slot="page-shell"][data-head="list"]');
      expect(frame?.getAttribute('data-width')).toBe(width);
    });
  }

  for (const { screen: name, title, help, width } of PARTS) {
    it(`${name}: a part of Settings, its help beside the part's title, and its help is the part's`, SLOW, async () => {
      renderApp(createFakeBridge(), { screen: name });
      expect(await heading('Settings')).toBeTruthy();
      const shown = await screen.findByRole('heading', { level: 2, name: title }, { timeout: 10_000 });
      expect(shown.querySelector('button')).toBeNull();
      const header = shown.closest<HTMLElement>('[data-slot="part-heading"]') as HTMLElement;
      const button = within(header).getAllByRole('button')[0] as HTMLElement;
      expect(button.getAttribute('aria-label') ?? button.textContent).toBe(PAGE_HELP_COPY.open);
      for (const line of help.what) expect(within(main()).queryByText(line)).toBeNull();
      const sheet = await openHelp(button, help.title ?? title);
      for (const line of help.what) expect(within(sheet).getByText(line)).toBeTruthy();
      fireEvent.keyDown(sheet, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(shown.closest('[data-slot="screen-part"]')?.getAttribute('data-width')).toBe(width);
    });
  }

  it('Workflows: where the event service makes workflows here, its help says how to make one', SLOW, async () => {
    renderApp(createFakeBridge({}, { version: '0.36.0', eventsRules: [] }), { screen: 'workflows' });
    const shown = await heading('Workflows');
    // New workflow on the title's row, or, with none yet, the page's one empty state offering Describe it… (L6).
    await screen.findByRole('button', { name: /New workflow|Describe it/ }, { timeout: 10_000 });
    const sheet = await openHelp(helpButton(shown), WORKFLOWS_HELP.editable.title ?? 'Workflows');
    const how = within(sheet).getByRole('region', { name: PAGE_HELP_COPY.how });
    expect(
      within(how)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(WORKFLOWS_HELP.editable.steps);
  });

  it('every Learn more is a page open_link takes as it is: one links.rs names exactly', () => {
    const all = [
      ...[...SCREENS, ...PARTS].map(({ help }) => help),
      ...Object.values(WORKFLOWS_HELP),
      ADD_SUBSCRIBER_HELP,
    ];
    // The Judges screen's README link went with it (screens rework design §4); any help that links out again is held here.
    const urls = all.flatMap(({ more }) => (more === undefined ? [] : [more.url]));
    for (const url of urls) expect(links, url).toContain(`"${url}"`);
  });
});

describe('A sub-page with its own heading has its help beside that heading', () => {
  it(
    'Add a project: a journey with one title, whose words explain nothing on it; the help stays the page’s',
    SLOW,
    async () => {
      const bridge = createFakeBridge(
        { installation: async () => ({ ...EXAMPLE_INSTALLATION, version: '0.36.0' }) },
        { version: '0.36.0', activitySessions: RECENT_SESSIONS },
      );
      renderApp(bridge, { screen: 'projects' });
      fireEvent.click(await screen.findByRole('button', { name: 'Add a project' }, { timeout: 10_000 }));
      const dialog = await screen.findByRole('dialog', { name: 'Add a project' });
      // The screen's own title stays: the journey's is its dialog's.
      expect(screen.getByRole('heading', { level: 1, name: 'Projects', hidden: true })).toBeTruthy();
      for (const line of [...PROJECTS_HELP.what, ...PROJECTS_HELP.steps])
        expect(within(dialog).queryByText(line)).toBeNull();
    },
  );
});
