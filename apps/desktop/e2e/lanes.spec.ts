import { expect, type Locator, type Page, test } from '@playwright/test';
import activityRecent from '../src/test/fixtures/activity-sessions-recent.json' with { type: 'json' };
import laneList from '../src/test/fixtures/lane-list.json' with { type: 'json' };
import queueCounts from '../src/test/fixtures/queue-counts.json' with { type: 'json' };
import queueDismissed from '../src/test/fixtures/queue-list-dismissed.json' with { type: 'json' };
import queueDone from '../src/test/fixtures/queue-list-done.json' with { type: 'json' };
import queueOpen from '../src/test/fixtures/queue-list-open.json' with { type: 'json' };
import { installMockIpc } from './support/mock-ipc.ts';
import { openSection, openSettings } from './support/sections.ts';

/*
 * Lanes against the built UI with Tauri's IPC mocked. Since the screens rework (design 2026-11-16, §2, §4, §6) the Queue
 * folded into Active work, whose Waiting for you names each item's lane in its row's preview line and filters by lane
 * behind its Filters icon; the Queue's Lanes tab became Settings → Your agents → Sessions, the agent sessions of the last
 * day, each with the lane bound to it. Nothing reaches Rust, a CLI or the network.
 */

const FOLDERS = {
  configDir: '/example/home/.config/agent-communications',
  stateDir: '/example/home/.config/agent-communications/state',
  dataDir: '/example/home/.local/share/agent-communications',
  secretsDir: '/example/home/.config/agent-communications/secrets',
};

/** The open fixture's items, by the rule each matched. */
const OPEN_BY_RULE = Object.fromEntries(queueOpen.items.map((item) => [item.rule.id, item.id]));

/** The window David's lane is bound to, and the one no lane is: their activity keys. */
const BOUND = '3f9a1c2e7b4d5a60';
const FREE = '7c1e5b9a0d2f4e68';

/** Active work reads the queue from the events service's 0.32.0 (`GATES.messages`); lanes are 0.31.0's. */
const WITH_ACTIVE_WORK = '0.32.0';

type Recorded = { cmd: string; args: { call?: Record<string, unknown>; command?: Record<string, unknown> } };

/** Core and the events service at `version`, with the queue's and the lanes' fixtures from the contract. */
function scenario(version: string, cli: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    installation: {
      installed: true,
      version,
      present: ['core', 'gmail', 'slack', 'resend', 'whatsapp', 'events-daemon'],
      folders: FOLDERS,
      problem: null,
      home: '/example/home',
    },
    take_deep_link: null,
    open_link: null,
    copy_text: null,
    open_in_terminal: { outcome: 'opened', via: 'Terminal', revoked: null },
    cli: {
      approvalsPending: [],
      // As `update status` answers with nothing newer to install (Settings' rail reads it).
      updateStatus: {
        level: 'auto',
        set: 'auto',
        by: 'default',
        cap: null,
        pausedUntil: null,
        lastChecked: null,
        latest: null,
        running: version,
        security: null,
        lastError: null,
        job: { state: 'not-set-up', where: null, installedAt: null, lastRun: null, working: null },
      },
      standingList: { approvals: [] },
      eventsStatus: { owner: 'not-running' },
      doctor: {},
      queueCounts,
      queueList: { open: queueOpen, done: queueDone, dismissed: queueDismissed },
      laneList,
      laneUnbind: { lane: 'david', unbound: true },
      activitySessions: activityRecent,
      // Active work's other reads: no messages and no activity, so its rows are the queue's.
      eventsMessagesList: { messages: [], next: null },
      activityItems: { items: {} },
      ...cli,
    },
    cliResults: { version: { status: 'version', version } },
  };
}

const recorded = (page: Page): Promise<Recorded[]> =>
  page.evaluate(() => (window as unknown as { __calls: Recorded[] }).__calls ?? []);

const cliCalls = async (page: Page) =>
  (await recorded(page)).filter((call) => call.cmd === 'cli').map((call) => call.args.call ?? {});

const laneCalls = async (page: Page) => (await cliCalls(page)).filter((call) => String(call.kind).startsWith('lane'));

const terminals = async (page: Page) =>
  (await recorded(page)).filter((call) => call.cmd === 'open_in_terminal').map((call) => call.args.command ?? {});

/** Active work, from the sidebar, at Waiting for you: where the Queue's open items are now. */
async function openWaiting(page: Page): Promise<void> {
  await page.goto('/');
  await openSection(page, /^Active work/);
  await expect(page.getByRole('heading', { level: 1, name: 'Active work' })).toBeVisible();
  // Nothing is in progress here, so the page opens at its empty state, whose action shows what waits.
  await page.getByRole('button', { name: 'Show waiting for you' }).click();
  await expect(page.getByRole('button', { name: 'What to show, and when: Waiting for you' })).toBeVisible();
}

/** A queue item's row in Active work. */
const workRow = (page: Page, id: string): Locator => page.locator(`li[data-work="queue:${id}"]`);

/** Picks one choice of the list's Filters menu, by its id (`lane:billing`, `lane:` for All lanes). */
async function filterBy(page: Page, choice: string): Promise<void> {
  await page.getByRole('button', { name: /^Filters/ }).click();
  await page.locator(`[role="menuitemcheckbox"][data-choice="${choice}"]`).click();
  await expect(page.getByRole('menuitemcheckbox')).toHaveCount(0);
}

/** Settings → Your agents → Sessions, where the lanes moved (screens rework §6), once its sessions are listed. */
async function openSessions(page: Page): Promise<void> {
  await page.goto('/');
  await openSettings(page, /^Your agents/);
  await page
    .getByRole('group', { name: 'Your agents’ parts' })
    .getByRole('button', { name: /^Sessions/ })
    .click();
}

/** A session's row in Sessions, by its activity key. */
const sessionRow = (page: Page, key: string): Locator => page.locator(`li[data-session="${key}"]`);

/** Opens a session from its row: its page beside the list. */
async function openSession(page: Page, key: string): Promise<Locator> {
  await sessionRow(page, key).getByRole('button').first().click();
  const opened = page.locator('[data-slot="session-page"]');
  await expect(opened.locator('[data-slot="session-lane"]')).toBeVisible();
  return opened;
}

test("Active work's Waiting for you names each item's lane in its row, and filters by lane", async ({ page }) => {
  await installMockIpc(page, scenario(WITH_ACTIVE_WORK));
  await openWaiting(page);
  const preview = (rule: string) => workRow(page, OPEN_BY_RULE[rule] as string).locator('[data-slot="work-preview"]');
  await expect(page.locator('li[data-work]')).toHaveCount(5);
  // The lane is a word of the row's one preview line (rows are calm, no chips: L4), as the event service names it.
  await expect(preview('david-on-slack')).toHaveText(
    'David on Slack · lane david · Local model: yes, 0.71, uncalibrated',
  );
  await expect(preview('invoices')).toHaveText('Invoices · lane billing · Answer not kept');
  await expect(preview('receipts')).toHaveText('Receipts · lane billing · You let it through');
  await expect(preview('mail-asks')).toHaveText('Mail that asks something · Jev: yes, 86%');
  await expect(preview('family-chat')).toHaveText('Family chat');
  // The lane filter: All lanes, then the lanes the items are in, by name.
  await page.getByRole('button', { name: /^Filters/ }).click();
  await expect(page.locator('[role="menuitemcheckbox"][data-choice^="lane:"]')).toHaveText([
    'All lanes',
    'billing',
    'david',
  ]);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menuitemcheckbox')).toHaveCount(0);
  await filterBy(page, 'lane:billing');
  await expect(page.locator('li[data-work]')).toHaveCount(2);
  await expect(workRow(page, OPEN_BY_RULE.invoices as string)).toBeVisible();
  await expect(workRow(page, OPEN_BY_RULE.receipts as string)).toBeVisible();
  await filterBy(page, 'lane:david');
  await expect(page.locator('li[data-work]')).toHaveCount(1);
  await expect(workRow(page, OPEN_BY_RULE['david-on-slack'] as string)).toBeVisible();
  await filterBy(page, 'lane:');
  await expect(page.locator('li[data-work]')).toHaveCount(5);
  // The filter is the list's own: every read of the queue is the open list, narrowed by no rule.
  const reads = (await cliCalls(page)).filter((call) => call.kind === 'queueList');
  expect(reads.length).toBeGreaterThan(0);
  for (const call of reads) expect(call).toEqual({ kind: 'queueList', state: 'open', limit: 200 });
  // Reading changes nothing: the lanes are not even read here.
  expect(await laneCalls(page)).toEqual([]);
});

test("a plain queue's item from a rule that sends to a lane too shows no lane, and no lane filter keeps it", async ({
  page,
}) => {
  const david = queueOpen.items.find((item) => item.rule.id === 'david-on-slack') as (typeof queueOpen.items)[number];
  const plain = { ...david, id: 'qi_01JBH7Z3K9000000000000000P', lane: null };
  await installMockIpc(
    page,
    scenario(WITH_ACTIVE_WORK, { queueList: { open: { items: [david, plain], more: false } } }),
  );
  await openWaiting(page);
  await expect(page.locator('li[data-work]')).toHaveCount(2);
  await expect(workRow(page, david.id).locator('[data-slot="work-preview"]')).toHaveText(
    'David on Slack · lane david · Local model: yes, 0.71, uncalibrated',
  );
  await expect(workRow(page, plain.id).locator('[data-slot="work-preview"]')).toHaveText(
    'David on Slack · Local model: yes, 0.71, uncalibrated',
  );
  await filterBy(page, 'lane:david');
  await expect(page.locator('li[data-work]')).toHaveCount(1);
  await expect(workRow(page, david.id)).toBeVisible();
});

test('Sessions lists each session with its lane; Unbind asks first and runs exactly its call', async ({ page }) => {
  const dialogs: string[] = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });
  await installMockIpc(page, scenario('0.31.0'));
  await openSessions(page);
  // The grouped windows of the last day, newest first, each with the lane bound to it; the switch counts them.
  await expect(page.locator('li[data-session]')).toHaveCount(2);
  await expect(page.locator('[data-slot="sessions-count"]')).toHaveText('2');
  const davidRow = sessionRow(page, BOUND);
  await expect(davidRow).toHaveAttribute('data-lane', 'david');
  await expect(davidRow.locator('[data-slot="row-title"]')).toHaveText('acme-site');
  await expect(davidRow.locator('[data-slot="row-meta"]')).toHaveText('Claude Code');
  await expect(davidRow.locator('[data-slot="status-mark"]')).toHaveText('Lane david');
  await expect(sessionRow(page, FREE).locator('[data-slot="status-mark"]')).toHaveText('No lane');
  // billing has no session: said above the rows, with Bind….
  const unbound = page.locator('[data-slot="sessions-unbound"]');
  await expect(unbound).toHaveText(/^billing has no session/);
  await expect(unbound.getByRole('button', { name: 'Bind…' })).toBeVisible();
  // David's session: its lane with its open count and its workflow by name and channel, its folder, its app, since when.
  const david = await openSession(page, BOUND);
  await expect(david.locator('[data-slot="detail-title"]')).toHaveText('acme-site');
  await expect(david.locator('[data-slot="detail-meta"]')).toContainText('Claude Code');
  await expect(david.locator('[data-slot="detail-meta"]')).toContainText('~/work/acme-site');
  const lane = david.locator('[data-slot="session-lane"]');
  await expect(lane).toContainText('david');
  await expect(lane).toContainText('1 open');
  await expect(lane).toContainText('David on Slack · Slack');
  await expect(david.locator('time')).toHaveAttribute('datetime', '2026-10-25T09:12:03.000Z');
  // No raw id on the page (W1): its whole id is copied from its ⋯, and nothing else is.
  for (const id of [BOUND, '3f9a1c2e', '0f8b5c3e']) await expect(david).not.toContainText(id);
  await david.getByRole('button', { name: 'More for acme-site' }).click();
  await page.getByRole('menuitem', { name: 'Copy the session’s id' }).click();
  await expect
    .poll(async () => (await recorded(page)).filter((call) => call.cmd === 'copy_text'))
    .toEqual([{ cmd: 'copy_text', args: { text: BOUND } }]);
  // Unbind: Cancel runs nothing; Unbind runs `lane unbind david`, once.
  await lane.getByRole('button', { name: 'Unbind…' }).click();
  const confirm = page.getByRole('dialog', { name: 'Unbind david' });
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText(
    'Unbind the lane “david” from the agent session in ~/work/acme-site (claude-code 2.1.0).',
  );
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  await expect(confirm).toHaveCount(0);
  expect((await laneCalls(page)).filter((call) => call.kind === 'laneUnbind')).toEqual([]);
  await lane.getByRole('button', { name: 'Unbind…' }).click();
  await page.getByRole('dialog', { name: 'Unbind david' }).getByRole('button', { name: 'Unbind', exact: true }).click();
  await expect(page.getByRole('main').getByText('Unbound david.')).toBeVisible();
  expect((await laneCalls(page)).filter((call) => call.kind === 'laneUnbind')).toEqual([
    { kind: 'laneUnbind', lane: 'david' },
  ]);
  // A tightening the app applies: no terminal opened.
  expect(await terminals(page)).toEqual([]);
  expect(dialogs).toEqual([]);
});

test('Bind… offers the grouped sessions only, and Bind in Terminal opens the bind command', async ({ page }) => {
  await installMockIpc(page, scenario('0.31.0'));
  await openSessions(page);
  await page.locator('[data-slot="sessions-unbound"]').getByRole('button', { name: 'Bind…' }).click();
  const journey = page.getByRole('dialog', { name: 'Bind a session to billing' });
  await expect(journey).toBeVisible();
  // The grouped windows only: the event service's and a command's are not agent sessions.
  const choices = journey.getByRole('radio');
  await expect(choices).toHaveCount(2);
  await expect(journey.locator('[data-choice="a1b2c3d4e5f60718"]')).toHaveCount(0);
  await expect(journey.locator('[data-choice="0c0ffee000000001"]')).toHaveCount(0);
  // The one bound to david already: shown with its lane, and not offered.
  const taken = journey.locator(`[data-choice="${BOUND}"]`);
  await expect(taken).toContainText('Lane david');
  await expect(taken).toHaveAttribute('aria-disabled', 'true');
  await expect(journey.locator(`[data-choice="${FREE}"]`)).toContainText('billing-tool');
  // No raw ids in the picker (W1).
  for (const id of [BOUND, FREE, '3f9a1c2e', '7c1e5b9a']) await expect(journey).not.toContainText(id);
  expect(await cliCalls(page)).toContainEqual({ kind: 'activitySessions', since: '24h' });
  const next = journey.getByRole('button', { name: 'Continue' });
  // Pressing it anyway chooses nothing (a click Playwright would refuse on a disabled control, sent as the DOM's own).
  await taken.dispatchEvent('click');
  await expect(taken).toHaveAttribute('aria-checked', 'false');
  await expect(next).toBeDisabled();
  await journey.locator(`[data-choice="${FREE}"]`).click();
  await next.click();
  const card = journey.locator('[data-slot="approve-card"]');
  await expect(card).toContainText('billing wakes billing-tool');
  await card.getByRole('button', { name: 'Bind in Terminal' }).click();
  await expect(journey.getByText('Opened in Terminal.')).toBeVisible();
  // The command is the bind and nothing else: the person confirms it there by typing the lane's name.
  expect(await terminals(page)).toEqual([{ kind: 'laneBind', lane: 'billing', window: FREE }]);
  await expect(journey.getByText('Type billing in Terminal to confirm, then come back here.')).toBeVisible();
  // The app never binds itself: every lane call it made was a read.
  for (const call of await laneCalls(page)) expect(call).toEqual({ kind: 'laneList' });
});

test('an events service older than 0.31.0 gets the update line in Sessions, no lane in Active work, and no lane call', async ({
  page,
}) => {
  await installMockIpc(page, scenario('0.30.0'));
  await openSessions(page);
  await expect(page.getByText('Update agent-communications to use this')).toBeVisible();
  await expect(page.getByText('Needs 0.31.0 or later; this machine has 0.30.0.')).toBeVisible();
  await expect(page.locator('li[data-session]')).toHaveCount(0);
  // Active work, where the queue's items are now, needs 0.32.0: it says so, and names no lane.
  await openSection(page, /^Active work/);
  await expect(page.getByText('Needs 0.32.0 or later; this machine has 0.30.0.')).toBeVisible();
  await expect(page.locator('li[data-work]')).toHaveCount(0);
  await expect(page.getByRole('main')).not.toContainText(/lane/i);
  await expect(page.getByRole('button', { name: /^Filters/ })).toHaveCount(0);
  expect(await laneCalls(page)).toEqual([]);
});
