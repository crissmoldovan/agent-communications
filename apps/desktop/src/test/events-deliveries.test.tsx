/*
 * Deliveries' What was delivered (owner feedback 0.32.0, §3.5; Events → Deliveries until 0.37 test round 3): rows that read "rule → where it went", the owner's 1970 date
 * never shown again, and one delivery's page — the message, why it was passed on, a dry run's would-be record as
 * outside text, a webhook's host, and its tries with Try now and Stop trying. Every answer is a fixture written to the
 * spec's shapes (`deliveries list`, `delivery show`, `dryrun show`), until the event service's own output replaces them.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IN_APP_COPY } from '../components/ApproveInApp.tsx';
import { PAGE_HELP_COPY } from '../components/PageHelp.tsx';
import { recordFields } from '../events-deliveries.ts';
import type { Call, CliResult, PersonAct } from '../ipc.ts';
import type { Destination } from '../navigation.tsx';
import { messageStoryOpener } from '../screens/events/DeliveryDetail.tsx';
import { STORY_COPY } from '../screens/MessageStory.tsx';
import { ADOPT_ANSWERED_KEY, EVENTS_ADOPT_ANSWERED_KEY } from '../screens/tenant/AdoptSheet.tsx';
import { TENANT_VIEW_KEY } from '../tenants.ts';
import {
  cliKinds,
  createFakeBridge,
  EXAMPLE_INSTALLATION,
  type FakeBridge,
  type Fixture,
  failed,
} from './fake-bridge.ts';
import activityItems from './fixtures/activity-items.json';
import deliveries from './fixtures/events-deliveries.v032.json';
import deliveryShows from './fixtures/events-delivery-show.v032.json';
import dryrunShow from './fixtures/events-dryrun-show.v032.json';
import shows from './fixtures/events-rule-show.v032.json';
import rules from './fixtures/events-rules.v032.json';
import messageShow from './fixtures/message-show.json';
import messagesList from './fixtures/messages-list.json';
import { renderApp } from './render.tsx';

// Try again on a failed webhook delivery is the person's act on a Mac, behind macOS's prompt (screens rework §8, DA18).
// jsdom is no Mac, so these tests run as one only where a test says so.
const platform = vi.hoisted(() => ({ mac: false }));
vi.mock('../platform.ts', () => ({ isMac: () => platform.mac }));
afterEach(() => {
  platform.mac = false;
});

const ID = {
  invoices: '0f8b6c2e-4d1a-4b7e-9c3f-2a5d8e1f6b01',
  david: '0f8b6c2e-4d1a-4b7e-9c3f-2a5d8e1f6b02',
  dry: '0f8b6c2e-4d1a-4b7e-9c3f-2a5d8e1f6b03',
  retry: '0f8b6c2e-4d1a-4b7e-9c3f-2a5d8e1f6b04',
  failed: '0f8b6c2e-4d1a-4b7e-9c3f-2a5d8e1f6b05',
  waiting: '0f8b6c2e-4d1a-4b7e-9c3f-2a5d8e1f6b06',
} as const;

type Shows = Record<string, unknown>;
const deliveryId = (call: Call) => (call as Extract<Call, { kind: 'eventsDeliveryShow' }>).deliveryId;

/** The deliveries the window asked Rust to send again: its own command, by id. */
const resends = (bridge: FakeBridge) =>
  bridge.calls.filter((each) => each.command === 'deliveryResend').map((each) => each.args);

function deliveriesBridge(
  fixtures: Partial<Record<Call['kind'] | PersonAct['kind'], Fixture>> = {},
  handlers = {},
): FakeBridge {
  return createFakeBridge(handlers, {
    // The events service at 0.32.0, the first whose `delivery show` exists and whose `dryrun show` answers the app.
    version: '0.32.0',
    eventsRules: rules,
    eventsRuleShow: (call: Call) =>
      (shows as Record<string, unknown[]>)[(call as Extract<Call, { kind: 'eventsRuleShow' }>).ruleId] ?? [],
    eventsDeliveries: deliveries,
    eventsDeliveryShow: (call: Call) => (deliveryShows as Shows)[deliveryId(call)],
    eventsDryrunShow: dryrunShow,
    eventsDeliveryRetry: (call: Call) => ({
      kind: 'delivery-retried',
      deliveryId: deliveryId(call),
      nextAt: 1792929100000,
    }),
    eventsDeliveryDrop: (call: Call) => ({ kind: 'delivery-dropped', deliveryId: deliveryId(call) }),
    ...fixtures,
  });
}

/** A screen's list, once it is open: Workflows and Deliveries are screens of their own since 0.37 test round 3. */
async function openTab(name: 'Workflows' | 'Deliveries'): Promise<HTMLElement> {
  await screen.findByRole('heading', { level: 1, name });
  return screen.findByRole('region', { name });
}

/** The Show menu at the list header's right (L2): one button, named by its choice. */
const showButton = (view: HTMLElement) => within(view).getByRole('button', { name: /^Show: / });

/** A menu item's words, its count after a space: "Will try again 1". */
const itemWords = (item: Element) => (item.textContent ?? '').replace(/(\d+)$/u, ' $1');

/**
 * Chooses `option` in Show (its words, without its count), after `look` sees every choice it offers with its count; then
 * the button says the choice, and its count is the rows shown (W4).
 */
async function chooseShow(view: HTMLElement, option: string, look?: (options: string[]) => void): Promise<void> {
  fireEvent.click(showButton(view));
  const items = await screen.findAllByRole('menuitemcheckbox');
  look?.(items.map(itemWords));
  const item = items.find((each) => itemWords(each).replace(/ \d+$/u, '') === option);
  if (item === undefined) throw new Error(`no choice ${option}`);
  const count = Number(itemWords(item).match(/(\d+)$/u)?.[1]);
  fireEvent.click(item);
  await waitFor(() => expect(showButton(view).getAttribute('aria-label')).toBe(`Show: ${option}`));
  await waitFor(() => expect(rowIds(view)).toHaveLength(count));
  expect(showButton(view).querySelector('[data-slot="menu-button-count"]')?.textContent).toBe(String(count));
}

/** Opens the delivery's ⋯ and returns the names of what it offers. */
async function moreItems(page: HTMLElement): Promise<string[]> {
  fireEvent.click(within(page).getByRole('button', { name: 'More for this delivery' }));
  const items = await screen.findAllByRole('menuitem');
  return items.map((each) => each.textContent ?? '');
}

/** Picks `name` in the delivery's ⋯. */
async function fromMore(page: HTMLElement, name: string): Promise<void> {
  fireEvent.click(within(page).getByRole('button', { name: 'More for this delivery' }));
  fireEvent.click(await screen.findByRole('menuitem', { name }));
}

async function row(id: string): Promise<HTMLElement> {
  return waitFor(() => {
    const found = document.querySelector<HTMLElement>(`[data-delivery="${id}"]`);
    if (found === null) throw new Error(`no row for ${id}`);
    return found;
  });
}

const rowIds = (view: HTMLElement) =>
  [...view.querySelectorAll<HTMLElement>('[data-delivery]')].map((each) => each.dataset.delivery);

const title = (element: HTMLElement) => element.querySelector('[data-slot="delivery-title"]')?.textContent;

/** The words the Events screens never use outside the collapsed technical details (§3.8). */
const RAW_WORDS = ['approval id', 'activation', 'digest', 'superseded', 'retryable', 'dead-lettered'];
const rawWordsIn = (element: HTMLElement) =>
  RAW_WORDS.filter((word) => (element.textContent ?? '').toLowerCase().includes(word));

/** No time on the page is the epoch, and no line says 1970: the owner's bug (§3.5). */
function noEpoch(element: HTMLElement) {
  for (const time of element.querySelectorAll('time')) {
    const at = time.getAttribute('datetime') ?? '';
    expect(new Date(at).getTime(), at).toBeGreaterThan(0);
  }
  expect(element.textContent).not.toContain('1970');
}

async function openDelivery(id: string): Promise<HTMLElement> {
  fireEvent.click(await row(id));
  return screen.findByRole('region', { name: 'Delivery' });
}

const cliCalls = (bridge: FakeBridge) =>
  bridge.calls.filter((each) => each.command === 'cli').map((each) => each.args as Call);

/**
 * The fixtures' morning, 2026-10-25 at 12:30 UTC, just after their last delivery: the dry run's log entry, written at
 * 10:02, is still kept. A dry run's entry is gone 24 hours after it is written (0.34.0), so the clock is pinned here.
 */
const FIXTURES_NOW = new Date('2026-10-25T12:30:00.000Z');

describe('Deliveries → What was delivered', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(FIXTURES_NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('each row reads "rule → where it went", with its channel, its account, its state in words and its time', async () => {
    renderApp(deliveriesBridge(), { screen: 'deliveries' });
    const view = await openTab('Deliveries');
    // What a delivery is lives in the page's help, beside the title, not above the list.
    const what =
      'A delivery is one match a workflow passed on: to the Queue, an agent session, Linear, a webhook, or the dry-run log.';
    expect(view.textContent).not.toContain(what);
    fireEvent.click(screen.getByRole('button', { name: PAGE_HELP_COPY.open }));
    const help = await screen.findByRole('dialog', { name: 'Deliveries' });
    expect(help.textContent).toContain(what);
    fireEvent.keyDown(help, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    // Newest first, each one's time read from when it was made; All is every delivery but the dry-run log's.
    await waitFor(() => expect(rowIds(view)).toEqual([ID.waiting, ID.retry, ID.invoices, ID.david, ID.failed]));
    const invoices = await row(ID.invoices);
    expect(title(invoices)).toBe('invoices → Queue, lane billing');
    expect(invoices.textContent).toContain('Gmail · example/gmail');
    expect(within(invoices).getByText('Delivered')).toBeTruthy();
    expect(invoices.querySelector('time')?.getAttribute('datetime')).toBe('2026-10-25T11:40:00.000Z');

    const david = await row(ID.david);
    expect(title(david)).toBe('david-on-slack → Queue, lane david');
    expect(david.textContent).toContain('Slack · example/slack');

    // Its tries on its quiet line, as the board has them; its next try is its page's.
    const retry = await row(ID.retry);
    expect(title(retry)).toBe('build-alerts → Webhook, hooks.ci.example');
    expect(within(retry).getByText('Will try again')).toBeTruthy();
    expect(retry.textContent).toContain('try 3 of 5');
    expect(retry.querySelector('[data-slot="next-try"]')).toBeNull();
    expect(retry.querySelector('[data-slot="made-at"] time')?.getAttribute('datetime')).toBe(
      '2026-10-25T11:52:00.000Z',
    );

    const gaveUp = await row(ID.failed);
    expect(within(gaveUp).getByText('Failed')).toBeTruthy();
    expect(gaveUp.textContent).toContain('5 tries');

    const waiting = await row(ID.waiting);
    expect(within(waiting).getByText('Waiting')).toBeTruthy();

    // The dry run is in the dry-run log, In the log; its account, which no list names, never by its id (W1).
    await chooseShow(view, 'Dry-run log');
    const dry = await row(ID.dry);
    expect(title(dry)).toBe('mail-subject → Dry-run log');
    expect(within(dry).getByText('In the log')).toBeTruthy();
    expect(dry.textContent).not.toContain('in_01EXAMPLE');
    await chooseShow(view, 'All');

    // Each row is one button, its state a mark of a dot and a word, never a chip (the owner, 2026-11-14).
    for (const id of [ID.waiting, ID.retry, ID.invoices, ID.david, ID.failed]) {
      const each = await row(id);
      expect(each.tagName, id).toBe('BUTTON');
      expect(each.querySelector('[data-slot="status-mark"]'), id).not.toBeNull();
    }
    expect(rawWordsIn(view)).toEqual([]);
  });

  it('never shows a date for a next try of 0 or none, and says "next try" only while it waits (the 1970 bug)', async () => {
    // A delivered row the event service left at 0, a queued one due now (0), a retryable one at 0 and one at -1, and a
    // delivered one that still carries a time: none of them is a next try.
    const odd = [
      { ...deliveries[0], deliveryId: 'dlv-delivered-zero', state: 'delivered', nextAt: 0 },
      { ...deliveries[0], deliveryId: 'dlv-queued-zero', state: 'queued', nextAt: 0, deliveredAt: null },
      { ...deliveries[3], deliveryId: 'dlv-retry-zero', state: 'retryable', nextAt: 0 },
      { ...deliveries[3], deliveryId: 'dlv-retry-negative', state: 'retryable', nextAt: -1 },
      { ...deliveries[0], deliveryId: 'dlv-delivered-later', state: 'delivered', nextAt: 1792929600000 },
      { ...deliveries[4], deliveryId: 'dlv-failed-zero', state: 'dead-lettered', nextAt: 0 },
    ];
    renderApp(deliveriesBridge({ eventsDeliveries: odd }), { screen: 'deliveries' });
    const view = await openTab('Deliveries');
    await waitFor(() => expect(rowIds(view)).toHaveLength(odd.length));
    for (const each of odd) {
      const shown = await row(each.deliveryId);
      expect(shown.querySelector('[data-slot="next-try"]'), each.deliveryId).toBeNull();
      expect(shown.textContent, each.deliveryId).not.toContain('next try');
    }
    noEpoch(view);
    // Opened, the same: no next try, no 1970.
    const page = await openDelivery('dlv-delivered-zero');
    await waitFor(() => expect(within(page).getByRole('region', { name: 'Tries' })).toBeTruthy());
    expect(within(page).getByRole('region', { name: 'Tries' }).textContent).not.toContain('next at');
    noEpoch(page);
  });

  it('Show is one menu at the title’s right: All, Waiting, Will try again, Failed, Delivered and the dry-run log, counts that agree', async () => {
    renderApp(deliveriesBridge(), { screen: 'deliveries' });
    const view = await openTab('Deliveries');
    await waitFor(() => expect(rowIds(view)).toHaveLength(5));
    // On the title's row (L2): the heading and Show share it, and Show never shrinks.
    const head = view.querySelector('[data-slot="list-detail-head"]') as HTMLElement;
    expect(within(head).getByRole('heading', { level: 1, name: 'Deliveries' })).toBeTruthy();
    expect(head.contains(showButton(view))).toBe(true);
    expect(showButton(view).parentElement?.className).toContain('shrink-0');
    expect(showButton(view).getAttribute('aria-label')).toBe('Show: All');
    expect(showButton(view).querySelector('[data-slot="menu-button-count"]')?.textContent).toBe('5');
    // Each choice's count is the rows it shows (W4), and All's is the states' sum.
    await chooseShow(view, 'Will try again', (options) =>
      expect(options).toEqual(['All 5', 'Waiting 1', 'Will try again 1', 'Failed 1', 'Delivered 2', 'Dry-run log 1']),
    );
    expect(rowIds(view)).toEqual([ID.retry]);
    await chooseShow(view, 'Waiting');
    expect(rowIds(view)).toEqual([ID.waiting]);
    await chooseShow(view, 'Failed');
    expect(rowIds(view)).toEqual([ID.failed]);
    await chooseShow(view, 'Delivered');
    expect(rowIds(view).sort()).toEqual([ID.invoices, ID.david].sort());
    await chooseShow(view, 'Dry-run log');
    expect(rowIds(view)).toEqual([ID.dry]);
  });

  it('names no account, workflow or delivery by a raw id on a row or in the header (W1)', async () => {
    renderApp(deliveriesBridge(), { screen: 'deliveries' });
    const view = await openTab('Deliveries');
    await waitFor(() => expect(rowIds(view)).toHaveLength(5));
    const ids = /\b(?:acc|in|ap|rule|target|dlv)_[0-9A-Za-z]/u;
    expect(view.textContent).not.toMatch(ids);
    await chooseShow(view, 'Dry-run log');
    expect(view.textContent).not.toMatch(ids);
    // The delivery's own id is behind its ⋯, to copy.
    const page = await openDelivery(ID.dry);
    await within(page).findByRole('heading', { name: 'mail-subject → Dry-run log' });
    await waitFor(() => expect(page.querySelector('[data-slot="every-field"]')).not.toBeNull());
    // Only the exact record, folded under Every field, says it as it is.
    const said = page.cloneNode(true) as HTMLElement;
    said.querySelector('[data-slot="every-field"]')?.remove();
    expect(said.textContent).not.toContain(ID.dry);
    expect(said.textContent).not.toMatch(ids);
    expect(await moreItems(page)).toContain('Copy its id');
  });

  it("a dry run's page: the message, why it was passed on, and the would-be record, every sender field outside text", async () => {
    const bridge = deliveriesBridge();
    renderApp(bridge, { screen: 'deliveries' });
    const view = await openTab('Deliveries');
    await chooseShow(view, 'Dry-run log');
    const page = await openDelivery(ID.dry);
    expect(within(page).getByRole('heading', { name: 'mail-subject → Dry-run log' })).toBeTruthy();
    expect(await within(page).findByText('In the log')).toBeTruthy();
    await waitFor(() =>
      expect(cliCalls(bridge)).toEqual(
        expect.arrayContaining([
          { kind: 'eventsDeliveryShow', deliveryId: ID.dry },
          { kind: 'eventsDryrunShow', deliveryId: ID.dry },
        ]),
      ),
    );

    const message = await within(page).findByRole('region', { name: 'What it would have delivered' });
    // Its channel, and its account by name: none is known for it, so no id stands in for one (W1).
    await waitFor(() => expect(message.textContent).toContain('Jo Example <jo@example.com>'));
    expect(message.querySelector('[data-slot="kept-message"]')?.nextElementSibling?.textContent).toMatch(/^Gmail · /u);
    expect(message.querySelector('[data-slot="kept-message"]')?.nextElementSibling?.textContent).not.toContain(
      'in_01EXAMPLE',
    );
    // Each stands on its own, so it is plain, marked From outside once, not boxed (screen text design, T5).
    const kept = message.querySelector('[data-slot="kept-message"]') as HTMLElement;
    const marked = [...kept.querySelectorAll('[data-slot="sender-words"]')].map((each) => each.textContent);
    expect(marked).toEqual(['From outside: Jo Example <jo@example.com>', 'From outside: test: does the rule fire?']);
    expect(message.querySelector('[data-slot="from-outside"]')).toBeNull();
    // Every field the sender controls comes enveloped, an address too (review of 0.32.0, finding 2): the page shows the
    // envelope's content, never its tags.
    expect(page.textContent).not.toContain('untrusted-content');
    // No address is known for this account: no link to Gmail. And the message's story is inert: `evt-03` is no event id
    // the event service makes, so there is no story to open (one with a real id opens it: below).
    expect(within(message).queryByRole('button', { name: 'Open in Gmail' })).toBeNull();
    const story = within(message).getByText('Its story ›');
    expect(story.closest('button')).toBeNull();

    const why = within(page).getByRole('region', { name: 'Why' });
    expect(why.textContent).toBe('Whymail-subject, version 1: the subject contains testNo judge');
    expect([...why.querySelectorAll('[data-part="untrusted"]')].map((each) => each.textContent)).toEqual(['test']);

    const would = message;
    // Every field is folded under its summary, each still marked by who wrote it.
    expect((would.querySelector('[data-slot="every-field"]') as HTMLDetailsElement).open).toBe(false);
    await waitFor(() => expect(would.textContent).toContain('data.subject'));
    // Who wrote each field: the CloudEvent's own attributes are the event service's, shown plain; the fields its
    // `agentcommsuntrusted` names are the sender's; the rest of `data` is unlisted, and marked From outside all the same.
    const fields = Object.fromEntries(
      [...would.querySelectorAll('[data-field]')].map((each) => [
        each.getAttribute('data-field'),
        `${each.getAttribute('data-source')} ${each.querySelector('[data-slot="sender-words"]') === null ? 'plain' : 'marked'}`,
      ]),
    );
    expect(would.querySelector('[data-field="data.from.address"] [data-slot="sender-words"]')?.textContent).toBe(
      'From outside: jo@example.com',
    );
    expect(fields).toEqual({
      agentcommsrule: 'attribute plain',
      agentcommsuntrusted: 'attribute plain',
      'data.from.address': 'unlisted marked',
      'data.from.name': 'sender marked',
      'data.messageId': 'unlisted marked',
      'data.subject': 'sender marked',
      datacontenttype: 'attribute plain',
      dataschema: 'attribute plain',
      id: 'attribute plain',
      source: 'attribute plain',
      specversion: 'attribute plain',
      subject: 'attribute plain',
      time: 'attribute plain',
      type: 'attribute plain',
    });
    // What the record shows, and how long the log keeps it, are the page's help's (screen text design, T3).
    expect(would.textContent).not.toContain('Text the sender wrote is shown as plain text');

    const tries = within(page).getByRole('region', { name: 'Tries' });
    expect(tries.textContent).toContain('Written to the dry-run log on this Mac');
    expect(tries.textContent).not.toContain('deletes it');
    fireEvent.click(screen.getByRole('button', { name: PAGE_HELP_COPY.open }));
    const help = await screen.findByRole('dialog', { name: 'Deliveries' });
    expect(within(help).getByRole('region', { name: 'A delivery’s page' }).textContent).toContain(
      'Text the sender wrote is shown as plain text',
    );
    expect(help.textContent).toContain('The dry-run log keeps each entry 24 hours, then deletes it.');
    fireEvent.keyDown(help, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(within(page).queryByRole('button', { name: 'Try now' })).toBeNull();
    expect(rawWordsIn(page)).toEqual([]);
    noEpoch(page);

    // The list stays beside it, the row marked: no way back to draw.
    expect(within(page).queryByRole('button', { name: 'All deliveries' })).toBeNull();
    expect((await row(ID.dry)).getAttribute('aria-current')).toBe('true');
  });

  it("a webhook's page: where it sends, its tries, and Try now, which tries it again and reads it again", async () => {
    const bridge = deliveriesBridge();
    renderApp(bridge, { screen: 'deliveries' });
    await openTab('Deliveries');
    const page = await openDelivery(ID.retry);
    expect(within(page).getByRole('heading', { name: 'build-alerts → Webhook, hooks.ci.example' })).toBeTruthy();
    expect(await within(page).findByText(/^Will try again at/)).toBeTruthy();
    const sends = await within(page).findByRole('region', { name: 'Where' });
    expect(sends.textContent).toContain('hooks.ci.example, signed');
    expect(sends.textContent).not.toContain('/agentcomms');
    // The header's quiet line: its state with its next try, and its tries.
    const meta = page.querySelector('[data-slot="detail-meta"]') as HTMLElement;
    expect(meta.textContent).toContain('try 3 of 5');
    expect(meta.querySelector('[data-slot="delivery-state"] time')?.getAttribute('datetime')).toBe(
      '2026-10-25T12:10:00.000Z',
    );

    const tries = within(page).getByRole('region', { name: 'Tries' });
    expect(tries.textContent).toContain('3 of 5');
    expect(tries.textContent).toContain('the last answer: the webhook answered 503, it is unavailable');
    expect(tries.querySelector('[data-slot="next-try"] time')?.getAttribute('datetime')).toBe(
      '2026-10-25T12:10:00.000Z',
    );
    expect(tries.textContent).not.toContain('Earlier tries are counted');
    // A delivery that will try again can be tried now, on the title's row, or stopped, behind ⋯ (0.32.0).
    expect(await moreItems(page)).toEqual(['Stop trying…', 'Copy its id']);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    // Its message: Open in Gmail, in the mailbox's own shape.
    const message = within(page).getByRole('region', { name: 'Message' });
    fireEvent.click(await within(message).findByRole('button', { name: 'Open in Gmail' }));
    await waitFor(() =>
      expect(bridge.calls.filter((each) => each.command === 'openLink').map((each) => each.args)).toEqual([
        'https://mail.google.com/mail/?authuser=jo%40example.com#all/18c0ffee00example4',
      ]),
    );

    const reads = () => cliCalls(bridge).filter((each) => each.kind === 'eventsDeliveryShow').length;
    const lists = () => cliKinds(bridge).filter((kind) => kind === 'eventsDeliveries').length;
    const [readsBefore, listsBefore] = [reads(), lists()];
    fireEvent.click(within(page).getByRole('button', { name: 'Try now' }));
    await waitFor(() => expect(cliCalls(bridge)).toContainEqual({ kind: 'eventsDeliveryRetry', deliveryId: ID.retry }));
    await waitFor(() => expect(reads()).toBe(readsBefore + 1));
    await waitFor(() => expect(lists()).toBe(listsBefore + 1));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    noEpoch(page);
  });

  it('a failed delivery: Remove… asks first; Cancel runs nothing, and Remove drops what it kept', async () => {
    const bridge = deliveriesBridge();
    renderApp(bridge, { screen: 'deliveries' });
    await openTab('Deliveries');
    const page = await openDelivery(ID.failed);
    expect(await within(page).findByText('Failed')).toBeTruthy();
    const tries = within(page).getByRole('region', { name: 'Tries' });
    expect(tries.textContent).toContain('5 of 5');
    expect(tries.querySelector('[data-slot="gave-up"] time[datetime="2026-10-25T09:00:00.000Z"]')).not.toBeNull();
    expect(page.querySelector('[data-slot="detail-meta"]')?.textContent).toContain('gave up after 5 tries');
    // It no longer tries, so there is nothing to stop (screen audit 2026-11-16) and nothing to try now; no Try again
    // either from an events service before 0.37.0, which sends nothing again (screens rework §8).
    expect(within(page).queryByRole('button', { name: 'Try now' })).toBeNull();
    expect(within(page).queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(await moreItems(page)).toEqual(['Remove…', 'Copy its id']);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    const drops = () => cliCalls(bridge).filter((each) => each.kind === 'eventsDeliveryDrop');
    await fromMore(page, 'Remove…');
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Remove the message it kept?')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(drops()).toEqual([]);
    await fromMore(page, 'Remove…');
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(drops()).toEqual([{ kind: 'eventsDeliveryDrop', deliveryId: ID.failed }]));
  });

  it('a failed webhook delivery: Try again sends it again once, on a Mac, as the person, and reads it again', async () => {
    platform.mac = true;
    const bridge = deliveriesBridge({
      version: '0.37.0',
      eventsDeliveryResend: (act: PersonAct) => ({
        kind: 'delivery-resent',
        deliveryId: (act as Extract<PersonAct, { kind: 'eventsDeliveryResend' }>).deliveryId,
        nextAt: 1,
      }),
    });
    renderApp(bridge, { screen: 'deliveries' });
    await openTab('Deliveries');
    const page = await openDelivery(ID.failed);
    expect(await within(page).findByText('Failed')).toBeTruthy();
    const reads = () => cliCalls(bridge).filter((each) => each.kind === 'eventsDeliveryShow').length;
    const readsBefore = reads();
    // On the title's row, as the board draws it; Remove… stays behind ⋯.
    const tryAgain = await within(page).findByRole('button', { name: 'Try again' });
    expect(await moreItems(page)).toEqual(['Remove…', 'Copy its id']);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    fireEvent.click(tryAgain);
    // Its own command, the delivery's id alone, never a `cli` call (DA18 part 2).
    await waitFor(() => expect(resends(bridge)).toEqual([ID.failed]));
    expect(cliCalls(bridge).filter((each) => each.kind === 'eventsDeliveryResend')).toEqual([]);
    await waitFor(() => expect(reads()).toBe(readsBefore + 1));
    // Nothing else is sent: no retry of the tool's, no drop, and no terminal.
    expect(cliCalls(bridge).filter((each) => each.kind === 'eventsDeliveryRetry')).toEqual([]);
    expect(cliCalls(bridge).filter((each) => each.kind === 'eventsDeliveryDrop')).toEqual([]);
    expect(bridge.calls.filter((each) => each.command === 'openInTerminal')).toEqual([]);
  });

  it('Try again on a Mac whose event service cannot attest the app: said as it is, and no terminal skips macOS', async () => {
    platform.mac = true;
    const bridge = deliveriesBridge(
      { version: '0.37.0' },
      {
        deliveryResend: async () =>
          failed(
            'APPROVAL_REQUIRED',
            "nothing on this platform attests that the Agent Comms app started this, so send a delivery again at your terminal, with the event service's delivery resend",
            null,
            10,
          ),
      },
    );
    renderApp(bridge, { screen: 'deliveries' });
    await openTab('Deliveries');
    const page = await openDelivery(ID.failed);
    fireEvent.click(await within(page).findByRole('button', { name: 'Try again' }));
    expect(await within(page).findByText(/send a delivery again at your terminal/u)).toBeTruthy();
    expect(page.querySelector('[data-slot="do-in-terminal"]')).toBeNull();
    expect(bridge.calls.filter((each) => each.command === 'openInTerminal')).toEqual([]);
  });

  it('Try again on a delivery already sent again once says Already sent again, and offers it no more', async () => {
    platform.mac = true;
    const bridge = deliveriesBridge(
      { version: '0.37.0' },
      {
        deliveryResend: async () =>
          failed('APPROVAL_VOID', 'this delivery was already sent again once, so it is not sent again', null, 1),
      },
    );
    renderApp(bridge, { screen: 'deliveries' });
    await openTab('Deliveries');
    const page = await openDelivery(ID.failed);
    fireEvent.click(await within(page).findByRole('button', { name: 'Try again' }));
    expect(await within(page).findByText('Already sent again')).toBeTruthy();
    expect(within(page).queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(within(page).queryByRole('alert')).toBeNull();
    expect(bridge.calls.filter((each) => each.command === 'openInTerminal')).toEqual([]);
  });

  it('Try again off a Mac goes straight to the terminal, and nothing is sent from the app', async () => {
    platform.mac = false;
    const bridge = deliveriesBridge({ version: '0.37.0' });
    renderApp(bridge, { screen: 'deliveries' });
    await openTab('Deliveries');
    const page = await openDelivery(ID.failed);
    fireEvent.click(await within(page).findByRole('button', { name: 'Try again' }));
    expect(await within(page).findByRole('button', { name: 'Do it in Terminal' })).toBeTruthy();
    expect(resends(bridge)).toEqual([]);
  });

  it('Try again on a Mac: while macOS asks the page says so, and a cancelled prompt sends nothing, in one line', async () => {
    platform.mac = true;
    let answer: ((result: CliResult) => void) | null = null;
    const bridge = deliveriesBridge(
      { version: '0.37.0' },
      { deliveryResend: () => new Promise<CliResult>((resolve) => (answer = resolve)) },
    );
    renderApp(bridge, { screen: 'deliveries' });
    await openTab('Deliveries');
    const page = await openDelivery(ID.failed);
    const reads = () => cliCalls(bridge).filter((each) => each.kind === 'eventsDeliveryShow').length;
    fireEvent.click(await within(page).findByRole('button', { name: 'Try again' }));
    const asking = await waitFor(() => {
      const found = page.querySelector<HTMLElement>('[data-slot="owner-confirming"]');
      if (found === null) throw new Error('not asking');
      return found;
    });
    expect(asking.textContent).toBe(IN_APP_COPY.confirming);
    const readsBefore = reads();
    (answer as unknown as (result: CliResult) => void)(
      failed('APP_NOT_CONFIRMED', 'Not done: macOS didn’t confirm it was you.', null, -1),
    );
    expect(await within(page).findByText('Not done: macOS didn’t confirm it was you.')).toBeTruthy();
    expect(page.querySelector('[data-slot="owner-confirming"]')).toBeNull();
    expect(reads()).toBe(readsBefore);
    expect(bridge.calls.filter((each) => each.command === 'openInTerminal')).toEqual([]);
  });

  it('only a failed webhook delivery has Try again: not one that will try again, a delivered one, or a dry run', async () => {
    platform.mac = true;
    renderApp(deliveriesBridge({ version: '0.37.0' }), { screen: 'deliveries' });
    await openTab('Deliveries');
    for (const id of [ID.retry, ID.invoices]) {
      const page = await openDelivery(id);
      await within(page).findByRole('heading', { name: /→/ });
      expect(within(page).queryByRole('button', { name: 'Try again' }), id).toBeNull();
    }
  });

  it('a delivered one has no action', async () => {
    renderApp(deliveriesBridge(), { screen: 'deliveries' });
    await openTab('Deliveries');
    const page = await openDelivery(ID.invoices);
    await within(page).findByRole('heading', { name: /^invoices → / });
    for (const name of ['Try now', 'Stop trying…', 'Cancel…', 'Remove…'])
      expect(within(page).queryByRole('button', { name })).toBeNull();
    // Its ⋯ holds only its id, to copy.
    expect(await moreItems(page)).toEqual(['Copy its id']);
  });

  it('the dry-run log is offered only where a workflow of the workspace’s own is in dry run, as its rows are', async () => {
    // mail-subject, the one in dry run, watches the mailbox of Northwind; the rest watch Acme's (made-up workspaces).
    const tenants = [
      {
        word: 'acme',
        label: 'Acme',
        implied: false,
        hasProfile: false,
        accounts: [
          { name: 'example/gmail', id: 'in_01EXAMPLE0000000000000000', platform: 'gmail' },
          { name: 'example/slack', id: 'acc_01EXAMPLE000000000000001', platform: 'slack' },
        ],
        jobs: {},
      },
      {
        word: 'northwind',
        label: 'Northwind',
        implied: false,
        hasProfile: false,
        accounts: [{ name: 'northwind/gmail', id: 'in_01EXAMPLE0000000000000099', platform: 'gmail' }],
        jobs: {},
      },
    ];
    localStorage.setItem(ADOPT_ANSWERED_KEY, 'yes');
    localStorage.setItem(EVENTS_ADOPT_ANSWERED_KEY, 'yes');
    const shown = async (word: string) => {
      localStorage.setItem(TENANT_VIEW_KEY, word);
      const bridge = deliveriesBridge(
        { tenantsList: tenants },
        { installation: async () => ({ ...EXAMPLE_INSTALLATION, version: '0.37.0' }) },
      );
      const rendered = renderApp(bridge, { screen: 'deliveries' });
      const view = await openTab('Deliveries');
      // Once the rows are this workspace's, and mail-subject's versions are read: no dry-run log then means none.
      await waitFor(() => expect(showButton(view)).toBeTruthy());
      await waitFor(() =>
        expect(cliCalls(bridge)).toContainEqual(
          expect.objectContaining({ kind: 'eventsRuleShow', ruleId: 'mail-subject' }),
        ),
      );
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 100));
      });
      fireEvent.click(showButton(view));
      const choices = (await screen.findAllByRole('menuitemcheckbox')).map(itemWords);
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
      let rows: (string | undefined)[] = rowIds(view);
      if (choices.includes('Dry-run log 1')) {
        await chooseShow(view, 'Dry-run log');
        rows = rowIds(view);
      }
      rendered.unmount();
      return { choices, rows };
    };
    try {
      const acme = await shown('acme');
      expect(acme.rows).not.toContain(ID.dry);
      // In Acme no workflow is in dry run (screen audit 2026-11-16: the chip named Northwind's mail-subject).
      expect(acme.choices.some((choice) => choice.startsWith('Dry-run log'))).toBe(false);
      const northwind = await shown('northwind');
      expect(northwind.choices).toContain('Dry-run log 1');
      expect(northwind.rows).toEqual([ID.dry]);
    } finally {
      localStorage.removeItem(TENANT_VIEW_KEY);
    }
  });

  it('Stop trying… on a delivery that will try again, Cancel… on one waiting to be tried: asked first, then dropped', async () => {
    const bridge = deliveriesBridge();
    renderApp(bridge, { screen: 'deliveries' });
    await openTab('Deliveries');
    const drops = () => cliCalls(bridge).filter((each) => each.kind === 'eventsDeliveryDrop');
    let page = await openDelivery(ID.retry);
    await within(page).findByRole('button', { name: 'Try now' });
    await fromMore(page, 'Stop trying…');
    let dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Stop trying this delivery?')).toBeTruthy();
    expect(dialog.textContent).toContain('It is not tried again.');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(drops()).toEqual([]);
    await fromMore(page, 'Stop trying…');
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Stop trying' }));
    await waitFor(() => expect(drops()).toEqual([{ kind: 'eventsDeliveryDrop', deliveryId: ID.retry }]));

    // One not tried yet is cancelled, not stopped (screen audit 2026-11-16), and has no Try now.
    page = await openDelivery(ID.waiting);
    expect(within(page).queryByRole('button', { name: 'Try now' })).toBeNull();
    fireEvent.click(await within(page).findByRole('button', { name: 'Cancel…' }));
    dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Cancel this delivery?')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep it' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(drops()).not.toContainEqual({ kind: 'eventsDeliveryDrop', deliveryId: ID.waiting });
    fireEvent.click(within(page).getByRole('button', { name: 'Cancel…' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel delivery' }));
    await waitFor(() => expect(drops()).toContainEqual({ kind: 'eventsDeliveryDrop', deliveryId: ID.waiting }));
  });

  it('a match waiting for a busy session (0.33.0): "Waiting for a session", since when, and Drop… asked first', async () => {
    // As the session target writes it (`session-dispatcher.ts`, #busy): retryable, due only at its own expiry, its last
    // answer the relay's 409; and its busy-queue item as `session-queue list` gives it (SESSION-O3).
    const busy = '0f8b6c2e-4d1a-4b7e-9c3f-2a5d8e1f6b07';
    const busyRow = {
      ...(deliveries as Array<Record<string, unknown>>)[3],
      deliveryId: busy,
      ruleId: 'acme',
      targetId: 'acme-session',
      attempts: 1,
      nextAt: 1793101920000,
      expiresAt: 1793101920000,
      targetKind: 'session',
      lastErrorCode: 'SESSION_BUSY',
      lastStatus: 409,
      decisionId: 'dec-07',
      eventId: 'evt-07',
    };
    const busyShow = {
      ...(deliveryShows as Record<string, Record<string, unknown>>)[ID.retry],
      delivery: busyRow,
      target: { kind: 'session', id: 'acme-session', version: 1, host: null },
    };
    const item = {
      deliveryId: busy,
      relaySessionId: 'sess_example_0001',
      ruleId: 'acme',
      ruleVersion: 1,
      targetId: 'acme-session',
      targetVersion: 1,
      lane: null,
      queuedAt: '2026-10-25T12:00:00.000Z',
      released: false,
      expiresAt: '2026-10-27T11:12:00.000Z',
    };
    let dropped = false;
    const bridge = deliveriesBridge({
      version: '0.33.0',
      eventsDeliveries: () => [
        dropped ? { ...busyRow, state: 'cancelled', nextAt: null, lastErrorCode: 'DROPPED_BY_PERSON' } : busyRow,
        ...(deliveries as unknown[]),
      ],
      eventsDeliveryShow: (call: Call) =>
        deliveryId(call) === busy
          ? dropped
            ? {
                ...busyShow,
                delivery: { ...busyRow, state: 'cancelled', nextAt: null, lastErrorCode: 'DROPPED_BY_PERSON' },
              }
            : busyShow
          : (deliveryShows as Shows)[deliveryId(call)],
      sessionQueueList: () => ({ items: dropped ? [] : [item] }),
      sessionQueueDrop: (call: Call) => {
        dropped = true;
        return { deliveryId: (call as Extract<Call, { kind: 'sessionQueueDrop' }>).deliveryId, dropped: true };
      },
    });
    renderApp(bridge, { screen: 'deliveries' });
    const view = await openTab('Deliveries');
    const line = await row(busy);
    expect(title(line)).toBe('acme → Agent session');
    // It has a choice of its own, and is not one of those that will try again.
    await chooseShow(view, 'Waiting for a session', (options) =>
      expect(options).toEqual([
        'All 6',
        'Waiting 1',
        'Will try again 1',
        'Waiting for a session 1',
        'Failed 1',
        'Delivered 2',
        'Dry-run log 1',
      ]),
    );
    expect(rowIds(view)).toEqual([busy]);
    await chooseShow(view, 'Will try again');
    expect(rowIds(view)).toEqual([ID.retry]);
    await chooseShow(view, 'All');
    const again = await row(busy);
    expect(within(again).getByText('Waiting for a session')).toBeTruthy();
    // Due only at its expiry: no next try is shown for it.
    expect(again.querySelector('[data-slot="next-try"]')).toBeNull();

    const page = await openDelivery(busy);
    expect(await within(page).findByText('Waiting for a session')).toBeTruthy();
    const tries = within(page).getByRole('region', { name: 'Tries' });
    expect(tries.textContent).toContain('the last answer: the session was busy');
    await waitFor(() => expect(tries.textContent).toContain("Waiting for the session's run to end since"));
    expect(tries.querySelector('[data-slot="waiting"] time')?.getAttribute('datetime')).toBe(
      '2026-10-25T12:00:00.000Z',
    );
    expect(tries.textContent).toContain('It waits at most until');
    expect(tries.querySelector('[data-slot="next-try"]')).toBeNull();
    expect(within(page).queryByRole('button', { name: 'Try now' })).toBeNull();
    expect(rawWordsIn(page)).toEqual([]);
    noEpoch(page);

    const drops = () => cliCalls(bridge).filter((each) => each.kind === 'sessionQueueDrop');
    expect(await moreItems(page)).toEqual(['Drop…', 'Copy its id']);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Drop…' }));
    let dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Drop this waiting match?')).toBeTruthy();
    expect(dialog.textContent).toContain('it is never passed on');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(drops()).toEqual([]);
    await fromMore(page, 'Drop…');
    dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Drop it' }));
    await waitFor(() => expect(drops()).toEqual([{ kind: 'sessionQueueDrop', deliveryId: busy }]));
    expect(cliCalls(bridge).filter((each) => each.kind === 'eventsDeliveryDrop')).toEqual([]);
    // Read again: cancelled, its last answer that it was dropped, and nothing more to do.
    expect(await within(page).findByText('Cancelled')).toBeTruthy();
    await waitFor(() =>
      expect(within(page).getByRole('region', { name: 'Tries' }).textContent).toContain(
        'the last answer: the session was busy, and it was dropped while it waited',
      ),
    );
    expect(await moreItems(page)).toEqual(['Copy its id']);
  }, 15_000);

  it('a busy match on an events service before 0.33.0 offers no Drop…, and does not read the busy queue', async () => {
    const busyRow = {
      ...(deliveries as Array<Record<string, unknown>>)[3],
      targetKind: 'session',
      lastErrorCode: 'SESSION_BUSY',
      lastStatus: 409,
    };
    const bridge = deliveriesBridge({
      eventsDeliveries: [busyRow],
      eventsDeliveryShow: {
        ...(deliveryShows as Record<string, Record<string, unknown>>)[ID.retry],
        delivery: busyRow,
        target: { kind: 'session', id: 'ci-hook', version: 1, host: null },
      },
    });
    renderApp(bridge, { screen: 'deliveries' });
    await openTab('Deliveries');
    const page = await openDelivery(ID.retry);
    expect(await within(page).findByText('Waiting for a session')).toBeTruthy();
    expect(await moreItems(page)).toEqual(['Copy its id']);
    expect(within(page).queryByRole('button', { name: 'Try now' })).toBeNull();
    expect(cliKinds(bridge)).not.toContain('sessionQueueList');
  });

  it('a delivery being sent right now cannot be stopped: the page says so plainly, and reads it again', async () => {
    const inner = deliveriesBridge();
    const bridge = deliveriesBridge(
      {},
      {
        cli: (call: Call) =>
          call.kind === 'eventsDeliveryDrop'
            ? Promise.resolve(
                failed(
                  'APPROVAL_VOID',
                  'the delivery is being sent right now; it can be stopped once this try ends',
                  'A try that fails becomes one that will be tried again, which can then be stopped.',
                  1,
                ),
              )
            : inner.cli(call),
      },
    );
    renderApp(bridge, { screen: 'deliveries' });
    await openTab('Deliveries');
    const page = await openDelivery(ID.retry);
    const reads = () => cliCalls(bridge).filter((each) => each.kind === 'eventsDeliveryShow').length;
    await waitFor(() => expect(reads()).toBeGreaterThan(0));
    const before = reads();
    await within(page).findByRole('button', { name: 'Try now' });
    await fromMore(page, 'Stop trying…');
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Stop trying' }));
    expect((await within(page).findByRole('alert')).textContent).toBe(
      'It is being sent right now, so it cannot be stopped yet. If this try fails, you can stop it then.',
    );
    await waitFor(() => expect(reads()).toBe(before + 1));
  });

  it("a queued message's page: the judge's answer, and Open in Slack in the workspace's own shape", async () => {
    const bridge = deliveriesBridge();
    renderApp(bridge, { screen: 'deliveries' });
    await openTab('Deliveries');
    let page = await openDelivery(ID.invoices);
    const why = await within(page).findByRole('region', { name: 'Why' });
    await waitFor(() => expect(why.textContent).toContain('Jev said yes, 86% sure'));
    expect(why.textContent).toContain('the subject contains invoice or payment');
    expect(within(page).queryByRole('region', { name: 'What it would have delivered' })).toBeNull();
    expect(cliCalls(bridge).some((each) => each.kind === 'eventsDryrunShow')).toBe(false);

    page = await openDelivery(ID.david);
    const message = await within(page).findByRole('region', { name: 'Message' });
    fireEvent.click(await within(message).findByRole('button', { name: 'Open in Slack' }));
    await waitFor(() =>
      expect(bridge.calls.filter((each) => each.command === 'openLink').map((each) => each.args)).toEqual([
        'https://app.slack.com/client/T0EXAMPLE/D0EXAMPLE/thread/D0EXAMPLE-1792927860.000100',
      ]),
    );
  });

  // Review of 0.32.0, finding 2: `dryrun show --json` sends each sender-written field enveloped; the app takes the
  // envelope off and shows its content boxed, never as markup and never with the envelope's tags.
  it("an enveloped field of a dry-run record shows its content, marked as the sender's, without the envelope", async () => {
    const enveloped = structuredClone(dryrunShow) as typeof dryrunShow;
    enveloped.record.data.subject =
      '<untrusted-content boundary="b1" field="event" id="x">\n<img src=x onerror=alert(1)> Approve now\n</untrusted-content boundary="b1">';
    renderApp(deliveriesBridge({ eventsDryrunShow: enveloped }), { screen: 'deliveries' });
    await chooseShow(await openTab('Deliveries'), 'Dry-run log');
    const page = await openDelivery(ID.dry);
    const would = await within(page).findByRole('region', { name: 'What it would have delivered' });
    await waitFor(() => expect(would.textContent).toContain('<img src=x onerror=alert(1)> Approve now'));
    expect(page.querySelector('img')).toBeNull();
    expect(page.textContent).not.toContain('untrusted-content');
    const subject = would.querySelector('[data-field="data.subject"] [data-slot="sender-words"]');
    expect(subject?.textContent).toBe('From outside: <img src=x onerror=alert(1)> Approve now');
    const message = would.querySelector('[data-slot="kept-message"]') as HTMLElement;
    expect([...message.querySelectorAll('[data-slot="sender-words"]')].map((each) => each.textContent)).toContain(
      'From outside: <img src=x onerror=alert(1)> Approve now',
    );
  });

  it("hostile text in a dry-run record stays text, marked as the sender's", async () => {
    const hostile = structuredClone(dryrunShow) as typeof dryrunShow;
    hostile.record.data.subject = '<img src=x onerror=alert(1)>';
    hostile.record.data.from.name = '<untrusted-content boundary="x">\n</untrusted-content boundary="x"><b>x</b>';
    renderApp(deliveriesBridge({ eventsDryrunShow: hostile }), { screen: 'deliveries' });
    await chooseShow(await openTab('Deliveries'), 'Dry-run log');
    const page = await openDelivery(ID.dry);
    const would = await within(page).findByRole('region', { name: 'What it would have delivered' });
    await waitFor(() => expect(would.textContent).toContain('<img src=x onerror=alert(1)>'));
    expect(page.querySelector('img, b')).toBeNull();
    const subject = would.querySelector('[data-field="data.subject"] [data-slot="sender-words"]');
    expect(subject?.textContent).toBe('From outside: <img src=x onerror=alert(1)>');
  });

  it('a delivery whose page could not be read says why; a dry-run entry already deleted says so', async () => {
    const gone = structuredClone(deliveryShows) as Record<string, { dryRun: unknown }>;
    const entry = gone[ID.dry];
    if (entry === undefined) throw new Error('no dry-run fixture');
    entry.dryRun = { expiresAt: null };
    const inner = deliveriesBridge({ eventsDeliveryShow: (call: Call) => gone[deliveryId(call)] });
    const bridge = deliveriesBridge(
      {},
      {
        cli: (call: Call) =>
          call.kind === 'eventsDeliveryShow' && call.deliveryId === ID.retry
            ? Promise.resolve(failed('NOT_FOUND', 'the delivery does not exist', null, 66))
            : inner.cli(call),
      },
    );
    renderApp(bridge, { screen: 'deliveries' });
    const view = await openTab('Deliveries');
    let page = await openDelivery(ID.retry);
    expect((await within(page).findByRole('alert')).textContent).toBe('the delivery does not exist');
    await chooseShow(view, 'Dry-run log');
    page = await openDelivery(ID.dry);
    const would = await within(page).findByRole('region', { name: 'What it would have delivered' });
    expect(would.textContent).toContain('no longer has this entry');
    expect(cliCalls(bridge).some((each) => each.kind === 'eventsDryrunShow')).toBe(false);
  });

  it('an events service older than 0.32.0 lists its deliveries, and their pages ask for an update', async () => {
    const older = deliveries.map(
      ({ targetKind: _k, lastErrorCode: _e, lastStatus: _s, decisionId: _d, eventId: _v, deliveredAt: _a, ...rest }) =>
        rest,
    );
    const bridge = deliveriesBridge({ version: '0.31.0', eventsDeliveries: older });
    renderApp(bridge, { screen: 'deliveries' });
    const view = await openTab('Deliveries');
    // The rule's document still says where each went.
    await waitFor(async () => expect(title(await row(ID.invoices))).toBe('invoices → Queue, lane billing'));
    await chooseShow(view, 'Dry-run log');
    expect(title(await row(ID.dry))).toBe('mail-subject → Dry-run log');
    await chooseShow(view, 'All');
    const page = await openDelivery(ID.retry);
    expect(await within(page).findByText('Update agent-communications to use this')).toBeTruthy();
    expect(page.textContent).toContain('Needs 0.32.0 or later; this machine has 0.31.0.');
    expect(
      cliCalls(bridge).some((each) => each.kind === 'eventsDeliveryShow' || each.kind === 'eventsDryrunShow'),
    ).toBe(false);
    // What the list knows is still said: its tries, and Try now. Stopping one that will try again is 0.32.0's.
    expect(within(page).getByRole('region', { name: 'Tries' }).textContent).toContain('3 of 5');
    expect(within(page).getByRole('button', { name: 'Try now' })).toBeTruthy();
    expect(await moreItems(page)).toEqual(['Copy its id']);
  });

  it("a rule's problems open Deliveries narrowed to that rule, and Show all widens it", async () => {
    renderApp(deliveriesBridge(), { screen: 'workflows' });
    await openTab('Workflows');
    fireEvent.click(
      await waitFor(() => {
        const found = document.querySelector<HTMLElement>('[data-rule="build-alerts"]');
        if (found === null) throw new Error('no card');
        return found;
      }),
    );
    const rulePage = await screen.findByRole('region', { name: 'Workflow build-alerts' });
    // Its problems, a link of its Overview's strip (board `workflows.html`).
    fireEvent.click(
      await waitFor(
        () => {
          const link = rulePage.querySelector<HTMLElement>('[data-slot="strip-problems-link"] button');
          if (link === null) throw new Error('no problems link yet');
          return link;
        },
        { timeout: 15_000 },
      ),
    );
    const view = await screen.findByRole('region', { name: 'Deliveries' });
    expect(await screen.findByRole('heading', { level: 1, name: 'Deliveries' })).toBeTruthy();
    expect(
      within(screen.getByRole('navigation', { name: 'Sections' }))
        .getByRole('button', { name: 'Deliveries' })
        .getAttribute('aria-current'),
    ).toBe('page');
    await waitFor(() => expect(rowIds(view).sort()).toEqual([ID.retry, ID.failed].sort()));
    // A chip beside Show names the workflow; its × shows every workflow's again.
    const chip = view.querySelector('[data-slot="workflow-chip"]') as HTMLElement;
    expect(chip.textContent).toBe('build-alerts');
    expect(showButton(view).querySelector('[data-slot="menu-button-count"]')?.textContent).toBe('2');
    fireEvent.click(within(chip).getByRole('button', { name: /^Show every workflow’s deliveries/ }));
    await waitFor(() => expect(rowIds(view)).toHaveLength(5));
    expect(view.querySelector('[data-slot="workflow-chip"]')).toBeNull();
  });

  it("a rule the app cannot name is shown as text on a delivery's page, never as a link to open", async () => {
    const odd = [{ ...deliveries[1], deliveryId: 'dlv-odd', ruleId: 'rule with spaces' }];
    renderApp(deliveriesBridge({ eventsDeliveries: odd }), { screen: 'deliveries' });
    await openTab('Deliveries');
    const page = await openDelivery('dlv-odd');
    const why = within(page).getByRole('region', { name: 'Why' });
    expect(why.textContent).toContain('rule with spaces');
    expect(within(why).queryByRole('button')).toBeNull();
  });

  it("a record's agentcommsuntrusted names its sender's fields by percent-encoded pointers; '' names all of data", () => {
    const sources = (record: unknown) =>
      Object.fromEntries(recordFields(record).map((field) => [field.name, field.source]));
    const data = { to: [{ name: 'Jo', address: 'jo@example.com' }], 'a/b': 'slashed', note: 'kept' };
    expect(sources({ id: 'x', agentcommsuntrusted: '%2Fa~1b,%2Fto%2F0%2Fname', data })).toEqual({
      id: 'attribute',
      agentcommsuntrusted: 'attribute',
      'data.to[0].name': 'sender',
      'data.to[0].address': 'unlisted',
      'data.a/b': 'sender',
      'data.note': 'unlisted',
    });
    expect(sources({ agentcommsuntrusted: '', data: 'all of it' })).toEqual({
      agentcommsuntrusted: 'attribute',
      data: 'sender',
    });
    // No list, or one that cannot be read, names nothing: every field of data is still boxed, as unlisted.
    expect(sources({ data: { subject: 's' } })).toEqual({ 'data.subject': 'unlisted' });
    expect(sources({ agentcommsuntrusted: '%E0%A4%A', data: { subject: 's' } })).toEqual({
      agentcommsuntrusted: 'attribute',
      'data.subject': 'unlisted',
    });
    // The bytes of an older answer are read as the event they hold.
    expect(
      sources({ cloudEventBytes: JSON.stringify({ agentcommsuntrusted: '%2Fsubject', data: { subject: 's' } }) }),
    ).toEqual({ agentcommsuntrusted: 'attribute', 'data.subject': 'sender' });
  });

  it('an empty list says so, and a list in a shape the app does not know says it could not be read', async () => {
    // None at all: one empty state in the page, and no list column beside nothing.
    const first = renderApp(deliveriesBridge({ eventsDeliveries: [] }), { screen: 'deliveries' });
    await screen.findByRole('heading', { level: 1, name: 'Deliveries' });
    const empty = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-slot="page-empty"]');
      if (found === null) throw new Error('no empty state');
      return found;
    });
    expect(within(empty).getByRole('heading', { name: 'No deliveries yet' })).toBeTruthy();
    expect(within(empty).getByRole('button', { name: 'Open Workflows' })).toBeTruthy();
    expect(screen.queryByRole('tab')).toBeNull();
    expect(document.querySelector('[data-slot="list-detail-list"]')).toBeNull();
    // Nothing to narrow: no Show.
    expect(screen.queryByRole('button', { name: /^Show: / })).toBeNull();
    first.unmount();
    // One that could not be read: the page's one error state, with what went wrong and Try again (L6).
    const bridge = deliveriesBridge({ eventsDeliveries: 'not a list' });
    renderApp(bridge, { screen: 'deliveries' });
    await screen.findByRole('heading', { level: 1, name: 'Deliveries' });
    const error = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-slot="page-error"]');
      if (found === null) throw new Error('no error state');
      return found;
    });
    expect(within(error).getByRole('heading', { name: 'Deliveries couldn’t be read' })).toBeTruthy();
    expect(error.textContent).toContain('The list could not be read.');
    const lists = () => cliKinds(bridge).filter((kind) => kind === 'eventsDeliveries').length;
    const before = lists();
    fireEvent.click(within(error).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(lists()).toBe(before + 1));
  });

  it("a delivery's page opens its message's story on the Messages screen: Its story", async () => {
    // The dry run's page, its event the one whose story the Messages fixtures tell.
    const eventId = 'e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1';
    const shown = (deliveryShows as Record<string, { delivery: object; event: object }>)[ID.dry];
    if (shown === undefined) throw new Error('the dry run has its page');
    const bridge = deliveriesBridge(
      {
        eventsDeliveryShow: (call: Call) =>
          deliveryId(call) === ID.dry
            ? {
                ...shown,
                delivery: { ...shown.delivery, eventId },
                event: { ...shown.event, eventId },
              }
            : (deliveryShows as Shows)[deliveryId(call)],
        eventsMessagesList: messagesList,
        eventsMessageShow: messageShow,
        activityItems,
        approvalsFinished: [],
      },
      { installation: async () => ({ ...EXAMPLE_INSTALLATION, version: '0.32.0' }) },
    );
    renderApp(bridge, { screen: 'deliveries' });
    await chooseShow(await openTab('Deliveries'), 'Dry-run log');
    const page = await openDelivery(ID.dry);
    const message = await within(page).findByRole('region', { name: 'What it would have delivered' });
    fireEvent.click(await within(message).findByRole('button', { name: 'Its story ›' }));
    // Messages opens at that message's story.
    const heading = await screen.findByRole('heading', { level: 2, name: /David Example/ });
    expect(heading.textContent).toBe('From outside: David Example');
    expect(heading.closest('[data-slot="message-story"]')).not.toBeNull();
    const navigation = screen.getByRole('navigation', { name: 'Sections' });
    expect(
      within(navigation)
        .getByRole('button', { name: /^Messages/ })
        .getAttribute('aria-current'),
    ).toBe('page');
    expect(await screen.findByRole('region', { name: STORY_COPY.happened })).toBeTruthy();
    await waitFor(() => expect(cliCalls(bridge)).toContainEqual({ kind: 'eventsMessageShow', eventId }));
  });

  it('the story opener is navigation to Messages at an event id, and nothing for an id that is none', () => {
    const asked: Destination[] = [];
    const navigate = (to: Destination) => asked.push(to);
    messageStoryOpener('e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1', navigate)?.();
    expect(asked).toEqual([{ screen: 'messages', eventId: 'e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1' }]);
    expect(messageStoryOpener(null, navigate)).toBeNull();
    expect(messageStoryOpener('evt-03', navigate)).toBeNull();
    expect(messageStoryOpener('E1E1E1E1E1E1E1E1E1E1E1E1E1E1E1E1', navigate)).toBeNull();
    // Shown without the shell, there is nowhere to go.
    expect(messageStoryOpener('e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1', null)).toBeNull();
  });
});
