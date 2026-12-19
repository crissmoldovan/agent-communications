import { expect, type Locator, type Page, test } from '@playwright/test';
import queueCounts from '../src/test/fixtures/queue-counts.json' with { type: 'json' };
import queueDismissed from '../src/test/fixtures/queue-list-dismissed.json' with { type: 'json' };
import queueDone from '../src/test/fixtures/queue-list-done.json' with { type: 'json' };
import queueOpen from '../src/test/fixtures/queue-list-open.json' with { type: 'json' };
import { installMockIpc } from './support/mock-ipc.ts';
import { openSection } from './support/sections.ts';

/*
 * The Queue folded into Active work as its Waiting for you (screens rework design 2026-11-16, §4 and W4): the queue's
 * open items are its rows, the badge beside Active work counts them, and an opened item's page has the Queue's Done,
 * Dismiss, Reopen and its link; Clear done and dismissed is the list's ⋯ in Completed. Active work reads the event
 * service's messages, so it needs the events service that has them (`messages`, 0.32.0).
 */

const FOLDERS = {
  configDir: '/example/home/.config/agent-communications',
  stateDir: '/example/home/.config/agent-communications/state',
  dataDir: '/example/home/.local/share/agent-communications',
  secretsDir: '/example/home/.config/agent-communications/secrets',
};

const OPEN = queueOpen.items.map((item) => item.id);
const DONE = queueDone.items.map((item) => item.id);

/** The first core and events service with Active work: the event service's `messages list` (`gates.ts`, `messages`). */
const ACTIVE_WORK = '0.32.0';

type Recorded = { cmd: string; args: { call?: Record<string, unknown>; url?: string } };

const NO_MESSAGES = { messages: [], next: null };

/** A sender's words, as the event service wraps them. */
const env = (field: string, text: string) =>
  `<untrusted-content boundary="q7Tn2bXa" field="${field}">\n${text}\n</untrusted-content boundary="q7Tn2bXa">`;

/**
 * The message whose queue item is the first done one (`DONE[0]`, David on Slack), as `messages list` answers it: done
 * an hour ago, so it is in Completed, which keeps the last 24 hours.
 */
function doneMessage(now: number): Record<string, unknown> {
  const at = now - 60 * 60_000;
  return {
    eventId: 'e6e6e6e6e6e6e6e6e6e6e6e6e6e6e6e6',
    type: 'slack.message.received',
    channel: 'slack',
    accountId: 'ws_01EXAMPLE0000000000000000',
    accountAlias: 'example/slack',
    occurredAt: at,
    observedAt: at + 2000,
    source: { channel: 'slack', channelId: 'D0EXAMPLE001', ts: `${Math.floor(at / 1000)}.000100` },
    decisions: [{ ruleId: 'david-on-slack', ruleVersion: 1, outcome: 'matched', judge: null, decidedAt: at }],
    deliveries: [
      {
        deliveryId: 'dl_01EXAMPLEQ000000000000000006',
        targetKind: 'queue',
        targetId: 'david-queue',
        lane: 'david',
        state: 'delivered',
        deliveredAt: at,
      },
    ],
    queueItem: {
      itemId: DONE[0],
      state: 'done',
      stateAt: at + 5 * 60_000,
      lane: 'david',
      history: [{ at: at + 5 * 60_000, kind: 'done', actor: 'person', windowKey: null }],
    },
    kept: {
      from: { name: env('from-name', 'David Example'), address: null },
      subject: env('subject', 'Is the staging deploy green?'),
    },
  };
}

/** Core and the events service at `version`, with the queue's fixtures from the contract. */
function scenario(version: string, cli: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    installation: {
      installed: true,
      version,
      present: ['core', 'gmail', 'slack', 'resend', 'whatsapp', 'events-daemon'],
      folders: FOLDERS,
      problem: null,
    },
    take_deep_link: null,
    open_link: null,
    cli: {
      approvalsPending: [],
      updateStatus: null,
      standingList: { approvals: [] },
      eventsStatus: { owner: 'not-running' },
      doctor: {},
      eventsMessagesList: NO_MESSAGES,
      activityItems: { items: {} },
      queueCounts,
      queueList: { open: queueOpen, done: queueDone, dismissed: queueDismissed },
      queueDone: { item: { id: OPEN[0], state: 'done', stateAt: '2026-10-25T10:00:00.000Z' } },
      queueDismiss: { item: { id: OPEN[1], state: 'dismissed', stateAt: '2026-10-25T10:00:00.000Z' } },
      queueReopen: { item: { id: DONE[0], state: 'open', stateAt: '2026-10-25T10:00:00.000Z' } },
      queueClear: { cleared: 3 },
      ...cli,
    },
    cliResults: { version: { status: 'version', version } },
  };
}

const recorded = (page: Page): Promise<Recorded[]> =>
  page.evaluate(() => (window as unknown as { __calls: Recorded[] }).__calls ?? []);

const cliCalls = async (page: Page) =>
  (await recorded(page)).filter((call) => call.cmd === 'cli').map((call) => call.args.call ?? {});

const queueCalls = async (page: Page) => (await cliCalls(page)).filter((call) => String(call.kind).startsWith('queue'));

/** The list's one menu of what to show and when. */
const menu = (page: Page): Locator => page.locator('[data-slot="list-controls"] [data-slot="menu-button"]').first();

/** Picks what the list shows from its menu: `waiting`, `completed`, … */
async function show(page: Page, what: 'progress' | 'waiting' | 'completed' | 'all'): Promise<void> {
  await menu(page).click();
  await page.locator(`[role="menuitemcheckbox"][data-choice="show:${what}"]`).click();
  await expect(page.getByRole('menuitemcheckbox')).toHaveCount(0);
}

/**
 * Active work at Waiting for you, where the Queue's open items are now, through Overview's Waiting for you tile (the
 * way in that names that view; Active work from the sidebar opens at In progress).
 */
async function openWaiting(page: Page): Promise<void> {
  await page.goto('/');
  await openSection(page, /^Overview/);
  await page.locator('[data-tile="Waiting for you"]').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Active work' })).toBeVisible();
}

/** Waiting for you is the view chosen: its menu says so, once the list has something to show. */
async function waitingChosen(page: Page): Promise<void> {
  await expect(menu(page).locator('[data-slot="menu-button-label"]')).toHaveText('Waiting for you');
}

const row = (page: Page, id: string): Locator => page.locator(`li[data-work="queue:${id}"]`);

/** Opens a queue item's page beside the list. */
async function openItem(page: Page, id: string): Promise<Locator> {
  await row(page, id).getByRole('button').first().click();
  const opened = page.locator(`[data-slot="work-page"][data-work="queue:${id}"]`);
  await expect(opened).toBeVisible();
  return opened;
}

test('Queue lists the open items as cards, the judge as a chip and every sender-written string as text', async ({
  page,
}) => {
  const dialogs: string[] = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });
  await installMockIpc(page, scenario(ACTIVE_WORK));
  await openWaiting(page);
  await waitingChosen(page);
  // In the sidebar, Active work has the open count as its badge; the Queue has no row of its own.
  const navigation = page.getByRole('navigation', { name: 'Sections' });
  await expect(navigation.getByRole('button', { name: /^Active work/ })).toBeVisible();
  await expect(navigation.locator('[data-slot="queue-badge"]')).toContainText('5');
  await expect(navigation.getByRole('button', { name: /^Queue/ })).toHaveCount(0);
  // The views the menu offers: Waiting for you chosen, with the open count, beside In progress, Completed and All.
  await expect(menu(page).locator('[data-slot="menu-button-count"]')).toHaveText('5');
  await menu(page).click();
  const choices = page.getByRole('menuitemcheckbox');
  await expect(choices).toHaveCount(4);
  expect(await choices.evaluateAll((items) => items.map((item) => (item as HTMLElement).dataset.choice))).toEqual([
    'show:progress',
    'show:waiting',
    'show:completed',
    'show:all',
  ]);
  await expect(page.locator('[role="menuitemcheckbox"][data-choice="show:waiting"]')).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await page.keyboard.press('Escape');
  await expect(choices).toHaveCount(0);
  // Each open item is a row, newest first, each waiting.
  const rows = page.locator('li[data-work]');
  await expect(rows).toHaveCount(5);
  expect(await rows.evaluateAll((items) => items.map((item) => (item as HTMLElement).dataset.work))).toEqual(
    OPEN.map((id) => `queue:${id}`),
  );
  expect(await rows.evaluateAll((items) => items.map((item) => (item as HTMLElement).dataset.phase))).toEqual(
    Array(5).fill('waiting'),
  );
  await expect(row(page, OPEN[0] as string).locator('[data-slot="row-title"]')).toHaveText(
    'From outside: Can you send the March invoice?',
  );
  // Each judge's answer, on the row's preview line after its workflow and lane.
  const preview = (id: string) => row(page, id).locator('[data-slot="work-preview"]');
  await expect(preview(OPEN[0] as string)).toHaveText('Mail that asks something · Jev: yes, 86%');
  await expect(preview(OPEN[1] as string)).toHaveText(
    'David on Slack · lane david · Local model: yes, 0.71, uncalibrated',
  );
  await expect(preview(OPEN[2] as string)).toHaveText('Invoices · lane billing · Answer not kept');
  await expect(preview(OPEN[3] as string)).toHaveText('Family chat');
  await expect(preview(OPEN[4] as string)).toHaveText('Receipts · lane billing · You let it through');
  // Where it came in, on its page.
  const first = await openItem(page, OPEN[0] as string);
  await expect(first.locator('[data-stage="arrived"]')).toContainText('Gmail · example/gmail');
  // The hostile item's sender and subject are text, marked From outside: no element came of them, nothing ran.
  const hostile = await openItem(page, OPEN[2] as string);
  await expect(row(page, OPEN[2] as string).locator('[data-slot="sender-words"] span.whitespace-pre-wrap')).toHaveText(
    '<img src=x onerror=alert(1)> Overdue: pay now',
  );
  const words = hostile.locator('[data-slot="sender-words"]');
  await expect(words.locator('span.whitespace-pre-wrap')).toContainText([
    '<img src=x onerror=alert(1)> Overdue: pay now',
    '<script>alert(1)</script> Accounts',
  ]);
  for (const each of await words.all()) await expect(each).toHaveAttribute('title', 'From outside');
  await expect(page.locator('main img, main script, main iframe, main a[href]')).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText('untrusted-content boundary');
  // Its link is on another host: it is offered no Open.
  await expect(hostile.getByRole('button', { name: /^Open in/ })).toHaveCount(0);
  expect(dialogs).toEqual([]);
  // Only reads ran: the queue's, each with closed words, and the shared ones Active work reads beside them.
  expect(await queueCalls(page)).toEqual(
    expect.arrayContaining([{ kind: 'queueCounts' }, { kind: 'queueList', state: 'open', limit: 200 }]),
  );
  for (const call of await queueCalls(page)) expect(['queueList', 'queueCounts']).toContain(call.kind);
  for (const call of await cliCalls(page)) {
    expect([
      'queueList',
      'queueCounts',
      'approvalsPending',
      'updateStatus',
      'eventsStatus',
      'standingList',
      'doctor',
      'version',
      // Active work's reads (0.32.0): the event service's messages, core's activity by message, and the accounts; and
      // the workflows Overview reads, on the way in.
      'eventsMessagesList',
      'activityItems',
      'accounts',
      'eventsRules',
    ]).toContain(call.kind);
  }
});

test('Done, Dismiss, Reopen and Clear make exactly their calls, and links open through open_link', async ({ page }) => {
  await installMockIpc(
    page,
    scenario(ACTIVE_WORK, { eventsMessagesList: { messages: [doneMessage(Date.now())], next: null } }),
  );
  await openWaiting(page);
  await waitingChosen(page);
  const first = await openItem(page, OPEN[0] as string);
  await first.getByRole('button', { name: 'Open in Gmail' }).click();
  const second = await openItem(page, OPEN[1] as string);
  await second.getByRole('button', { name: 'Open in Slack' }).click();
  await expect
    .poll(async () => (await recorded(page)).filter((call) => call.cmd === 'open_link').map((call) => call.args.url))
    .toEqual([
      'https://mail.google.com/mail/u/0/#all/18c2f0a1b2c3d4e5',
      'https://app.slack.com/client/T0123ABCD/C0123ABCD/thread/C0123ABCD-1792921860.000100',
    ]);
  await (await openItem(page, OPEN[0] as string)).getByRole('button', { name: 'Done', exact: true }).click();
  await expect
    .poll(async () => (await queueCalls(page)).filter((call) => call.kind === 'queueDone'))
    .toEqual([{ kind: 'queueDone', itemId: OPEN[0] }]);
  await (await openItem(page, OPEN[1] as string)).getByRole('button', { name: 'Dismiss', exact: true }).click();
  await expect
    .poll(async () => (await queueCalls(page)).filter((call) => call.kind === 'queueDismiss'))
    .toEqual([{ kind: 'queueDismiss', itemId: OPEN[1] }]);
  // Completed: Reopen from the done item's ⋯, and Clear behind its question.
  await show(page, 'completed');
  const done = page.locator('li[data-work]');
  await expect(done).toHaveCount(1);
  await done.getByRole('button').first().click();
  const opened = page.locator('[data-slot="work-page"]');
  await expect(opened).toContainText('Is the staging deploy green?');
  await opened.getByRole('button', { name: 'More for this work' }).click();
  await page.getByRole('menuitem', { name: 'Reopen' }).click();
  await expect
    .poll(async () => (await queueCalls(page)).filter((call) => call.kind === 'queueReopen'))
    .toEqual([{ kind: 'queueReopen', itemId: DONE[0] }]);
  const clearDone = async () => {
    await page.getByRole('button', { name: 'More for Active work' }).click();
    await page.getByRole('menuitem', { name: 'Clear done and dismissed…' }).click();
  };
  await clearDone();
  const dialog = page.getByRole('alertdialog', { name: 'Clear done and dismissed items?' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  expect((await queueCalls(page)).filter((call) => call.kind === 'queueClear')).toEqual([]);
  await clearDone();
  await page
    .getByRole('alertdialog', { name: 'Clear done and dismissed items?' })
    .getByRole('button', { name: 'Clear', exact: true })
    .click();
  await expect(page.getByRole('main').getByText('Cleared 3 items.')).toBeVisible();
  expect((await queueCalls(page)).filter((call) => call.kind === 'queueClear')).toEqual([{ kind: 'queueClear' }]);
  // Every change named the item by its id and nothing else; nothing approved, and no terminal opened.
  for (const call of await queueCalls(page)) {
    expect(Object.keys(call).sort()).toEqual(
      call.kind === 'queueList'
        ? ['kind', 'limit', 'state']
        : call.kind === 'queueCounts' || call.kind === 'queueClear'
          ? ['kind']
          : ['itemId', 'kind'],
    );
  }
  expect((await recorded(page)).map((call) => call.cmd)).not.toContain('open_in_terminal');
});

test('an older events service gets the update line, and the Queue reads nothing', async ({ page }) => {
  await installMockIpc(page, scenario('0.29.0'));
  await page.goto('/');
  await openSection(page, /^Active work/);
  await expect(page.getByRole('heading', { level: 1, name: 'Active work' })).toBeVisible();
  await expect(page.getByText('Update agent-communications to use this')).toBeVisible();
  await expect(page.getByText('Needs 0.32.0 or later; this machine has 0.29.0.')).toBeVisible();
  expect(await queueCalls(page)).toEqual([]);
});

test('with no rule sending to a queue, it says how to add one', async ({ page }) => {
  await installMockIpc(
    page,
    scenario(ACTIVE_WORK, {
      queueCounts: { open: 0, done: 0, dismissed: 0, byRule: [] },
      queueList: { items: [], more: false },
    }),
  );
  await openWaiting(page);
  // Nothing anywhere: its one empty state, and the way to where a workflow that sends to the queue is made.
  const empty = page.getByRole('main').locator('[data-slot="page-empty"]');
  await expect(empty).toHaveCount(1);
  await expect(empty.getByRole('heading', { name: 'Nothing waits for you' })).toBeVisible();
  await expect(page.locator('li[data-work]')).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Sections' }).locator('[data-slot="queue-badge"]')).toHaveCount(0);
  await empty.getByRole('button', { name: 'Open Workflows' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Workflows' })).toBeVisible();
});

test('with rules but nothing open, it says nothing is waiting', async ({ page }) => {
  await installMockIpc(
    page,
    scenario(ACTIVE_WORK, {
      queueCounts: { ...queueCounts, open: 0 },
      queueList: { open: { items: [], more: false }, done: queueDone, dismissed: queueDismissed },
      eventsMessagesList: { messages: [doneMessage(Date.now())], next: null },
    }),
  );
  await openWaiting(page);
  const empty = page.getByRole('main').locator('[data-slot="page-empty"]');
  await expect(empty.getByRole('heading', { name: 'Nothing waits for you' })).toBeVisible();
  await expect(page.locator('li[data-work]')).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Sections' }).locator('[data-slot="queue-badge"]')).toHaveCount(0);
  // What it did finish is a choice away.
  await empty.getByRole('button', { name: 'Show completed' }).click();
  await expect(page.locator('li[data-work]')).toHaveCount(1);
  await expect(menu(page).locator('[data-slot="menu-button-label"]')).toHaveText('Completed · 24 hours');
});
