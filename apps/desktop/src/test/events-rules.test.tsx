/*
 * Workflows' list (owner feedback 0.32.0, §3.4; a screen of its own since 0.37 test round 3): one card per rule, in plain words, and a rule's page — its sentence,
 * six panels, its last 7 days, its versions and, collapsed, the ids. Every answer is a fixture written to the spec's
 * shapes (`rules list`, `rule show`), until the event service's own output replaces them.
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PAGE_HELP_COPY } from '../components/PageHelp.tsx';
import { SLOW_TO_ANSWER } from '../components/ScreenState.tsx';
import { SLOW_AGAIN_MS } from '../hooks/use-call.ts';
import type { Call } from '../ipc.ts';
import { WORKFLOW_MENU_COPY } from '../screens/workflows/WorkflowMenu.tsx';
import { cliKinds, createFakeBridge, type FakeBridge, type Fixture, failed } from './fake-bridge.ts';
import deliveries from './fixtures/events-deliveries.v032.json';
import approval from './fixtures/events-rule-approval.v033.json';
import shows from './fixtures/events-rule-show.v032.json';
import rules from './fixtures/events-rules.v032.json';
import { renderApp } from './render.tsx';

type Shows = Record<string, unknown[]>;

/** `rule show <rule>` from the fixtures: each rule's versions, and NOT_FOUND for any other. */
function ruleShow(answers: Shows = shows as Shows) {
  return (call: Call) => answers[(call as Extract<Call, { kind: 'eventsRuleShow' }>).ruleId] ?? [];
}

function rulesBridge(fixtures: Partial<Record<Call['kind'], Fixture>> = {}, handlers = {}): FakeBridge {
  return createFakeBridge(handlers, {
    eventsRules: rules,
    eventsRuleShow: ruleShow(),
    eventsDeliveries: deliveries,
    eventsRuleDisable: (call: Call) => ({
      ruleId: (call as Extract<Call, { kind: 'eventsRuleDisable' }>).ruleId,
      disabled: true,
    }),
    eventsRuleRemove: (call: Call) => ({
      ruleId: (call as Extract<Call, { kind: 'eventsRuleRemove' }>).ruleId,
      disabled: true,
    }),
    ...fixtures,
  });
}

/** Workflows' list: a screen of its own since 0.37 test round 3 (spec §5.2), open at its list, with no tab to press. */
async function openRulesTab(): Promise<HTMLElement> {
  await screen.findByRole('heading', { level: 1, name: 'Workflows' });
  return screen.findByRole('region', { name: 'Workflows' });
}

/** A rule's card, once its versions are read. */
async function card(id: string): Promise<HTMLElement> {
  return waitFor(() => {
    const found = document.querySelector<HTMLElement>(`[data-rule="${id}"]`);
    if (found === null) throw new Error(`no card for ${id}`);
    return found;
  });
}

/**
 * One of the gate's boxes on a workflow's Overview canvas, once `rule show` has answered (screens rework, board
 * `workflows.html`): what starts it, which messages, its judge, what it keeps — each in plain words, drawn.
 */
async function gateBox(page: HTMLElement, part: string): Promise<HTMLElement> {
  return waitFor(
    () => {
      const found = page.querySelector<HTMLElement>(`[data-gate="${part}"]`);
      if (found === null) throw new Error(`no ${part} box yet`);
      return found;
    },
    { timeout: 15_000 },
  );
}

/** What a row's mark says. */
const markOf = async (id: string) =>
  (await card(id)).querySelector('[data-slot="rule-status"] [data-slot="status-mark"]')?.textContent;

const cards = (view: HTMLElement) =>
  [...view.querySelectorAll<HTMLElement>('[data-rule]')].map((each) => each.dataset.rule);

/** The words the Events screens never use outside the collapsed technical details (§3.8). */
const RAW_WORDS = ['approval id', 'activation', 'digest', 'superseded', 'retryable', 'dead-lettered'];

function rawWordsIn(element: HTMLElement): string[] {
  const said = (element.textContent ?? '').toLowerCase();
  return RAW_WORDS.filter((word) => said.includes(word));
}

/** A read the app stopped at its time limit, as the runner says it. */
const late = () =>
  failed('APP_TIMEOUT', 'the events-daemon launcher did not answer within 30 seconds, so it was stopped');

async function openRule(id: string): Promise<HTMLElement> {
  fireEvent.click(await card(id));
  return screen.findByRole('region', { name: `Workflow ${id}` });
}

/** A workflow's strip over its canvas: who decides, its limit, its week. */
async function strip(page: HTMLElement): Promise<HTMLElement> {
  return within(page).findByRole('list', { name: 'About this workflow' });
}

/** Opens one of a workflow's tabs (L3); gives the tab's part. */
async function openTab(page: HTMLElement, name: string): Promise<HTMLElement> {
  const tabs = await within(page).findByRole('tablist', { name: 'Parts of this workflow' });
  fireEvent.click(within(tabs).getByRole('tab', { name: new RegExp(`^${name}`) }));
  return within(page).findByRole('region', { name });
}

/** Show, in the row under the title, between find and sort (People's head, the owner 2026-11-23): one menu, named by its choice. */
const showButton = (view: HTMLElement) => within(view).getByRole('button', { name: /^Show: / });

/** How many Show says its choice shows, once it says it. */
async function shownCount(view: HTMLElement): Promise<string | null | undefined> {
  return waitFor(() => {
    const count = showButton(view).querySelector('[data-slot="menu-button-count"]')?.textContent;
    if (count === undefined) throw new Error('no count yet');
    return count;
  });
}

/** A menu item's words, its count after a space: "Not switched on 1". */
const itemWords = (item: Element) => (item.textContent ?? '').replace(/(\d+)$/u, ' $1');

/** A workflow's More menu, opened from `within`, and one of its items chosen. */
async function chooseFromMenu(within_: HTMLElement, id: string, item: string): Promise<void> {
  fireEvent.click(within(within_).getByRole('button', { name: WORKFLOW_MENU_COPY.more(id) }));
  fireEvent.click(await screen.findByRole('menuitem', { name: item }));
}

describe('Workflows', () => {
  it('shows one card per rule, not per version: its name, its state, its sentence and its facts', async () => {
    const bridge = rulesBridge();
    renderApp(bridge, { screen: 'workflows' });
    const view = await openRulesTab();
    // The list counts rules: invoices has two versions and is one rule.
    await waitFor(async () => expect(await shownCount(view)).toBe('6'));
    expect(showButton(view).getAttribute('aria-label')).toBe('Show: All');
    // What a workflow is lives in the page's help now, not above the list.
    expect(
      within(view).queryByText(/A workflow watches one account, picks out the messages it cares about/),
    ).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: PAGE_HELP_COPY.open }));
    const help = await screen.findByRole('dialog', { name: 'Workflows' });
    expect(
      within(help).getByText(/A workflow watches one account, picks out the messages it cares about/),
    ).toBeTruthy();
    fireEvent.keyDown(help, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await card('newsletters');
    // Latest first (kept findings design 2026-11-23 §11): those that did something, the latest first, then those that
    // never did, by name.
    expect(cards(view)).toEqual([
      'invoices',
      'build-alerts',
      'david-on-slack',
      'mail-subject',
      'deploy-alerts',
      'newsletters',
    ]);
    // Each rule's versions are read once, with its id.
    await waitFor(() =>
      expect(
        bridge.calls
          .filter((each) => each.command === 'cli' && (each.args as Call).kind === 'eventsRuleShow')
          .map((each) => (each.args as Extract<Call, { kind: 'eventsRuleShow' }>).ruleId)
          .sort(),
      ).toEqual(['build-alerts', 'david-on-slack', 'deploy-alerts', 'invoices', 'mail-subject', 'newsletters']),
    );

    // A row is its name, what it watches and how it stands, a mark of a dot and a word (the owner, 2026-11-14).
    const invoices = await card('invoices');
    expect(within(invoices).getByText('invoices')).toBeTruthy();
    await waitFor(async () => expect(await markOf('invoices')).toBe('On'));
    expect(invoices.querySelector('[data-slot="rule-facts"]')?.textContent).toBe('Gmail · example/gmail');
    expect(await markOf('build-alerts')).toBe('1 problem');
    expect(await markOf('mail-subject')).toBe('Dry run');
    expect(await markOf('deploy-alerts')).toBe('Not switched on');
    expect(await markOf('newsletters')).toBe('Off');
    // Where a waiting one's approval is, is the mark's hover, not a fact under it (screen text design, T2). The row is
    // a button, which holds nothing focusable: a screen reader hears it with the row.
    const waiting = (await card('deploy-alerts')).querySelector('[data-slot="tip"]');
    expect(waiting?.hasAttribute('tabindex')).toBe(false);
    expect(waiting?.textContent).toContain('Its approval is in Approvals');
    // An account no list names is left out of the line, never said by its id (W1).
    expect((await card('mail-subject')).querySelector('[data-slot="rule-facts"]')?.textContent).toBe('Gmail');
    expect(view.textContent).not.toMatch(/\b(?:acc|in|ap)_[0-9A-Z]/u);

    // Every card opens: it is a button; its More menu sits beside it, not inside it (owner feedback 2026-10-30).
    for (const id of cards(view)) {
      const each = await card(id ?? '');
      expect(each.tagName, id).toBe('BUTTON');
      const more = within(view).getByRole('button', { name: WORKFLOW_MENU_COPY.more(id ?? '') });
      expect(each.contains(more), id).toBe(false);
    }
    expect(rawWordsIn(view)).toEqual([]);

    // What it does is on its page, drawn: each of the gate's boxes in plain words, the author's words boxed as theirs.
    const page = await openRule('invoices');
    const which = await gateBox(page, 'condition');
    expect([...which.querySelectorAll('[data-part="untrusted"]')].map((each) => each.textContent)).toEqual([
      'invoice',
      'payment',
    ]);
    expect((await gateBox(page, 'trigger')).textContent).toContain('example/gmail');
  });

  // Three menus opened in turn: longer than one screen's read on a loaded machine.
  it("a card's More menu: what can be done to it, by where it stands", { timeout: 30_000 }, async () => {
    renderApp(rulesBridge(), { screen: 'workflows' });
    const view = await openRulesTab();
    const items = async (id: string) => {
      await card(id);
      fireEvent.click(within(view).getByRole('button', { name: WORKFLOW_MENU_COPY.more(id) }));
      const menu = await screen.findByRole('menu');
      const names = within(menu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent);
      fireEvent.keyDown(menu, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
      return names;
    };
    const C = WORKFLOW_MENU_COPY;
    // This event service has no editor: no Edit… and no Duplicate… (the designer's are in workflow-views.test.tsx).
    expect(await items('invoices')).toEqual([C.turnOff, C.remove]);
    expect(await items('newsletters')).toEqual([C.turnOn, C.remove]);
    expect(await items('deploy-alerts')).toEqual([C.remove]);
    // Copy a workflow… is gone from the page: a workflow is duplicated from its own menu.
    expect(screen.queryByRole('button', { name: /Copy a workflow/ })).toBeNull();
  });

  it('a workflow not switched on is switched on from its page: Review and switch on… opens the review an edit has', {
    timeout: 30_000,
  }, async () => {
    // The board's label (`workflows.html`, Not switched on).
    const switchOn = 'Review and switch on…';
    const deploy = (shows as Shows)['deploy-alerts']?.[0] as { document: Record<string, unknown> };
    const bridge = rulesBridge({
      eventsRuleEnable: (call: Call) => {
        const { ruleId, version } = call as Extract<Call, { kind: 'eventsRuleEnable' }>;
        return {
          ...approval.ruleEnable,
          binding: { ...approval.ruleEnable.binding, versions: [{ kind: 'rule', id: ruleId, version }] },
        };
      },
      eventsApprovalView: () => ({
        kind: 'READY',
        approvalId: approval.ruleEnable.approvalId,
        digest: approval.ruleEnable.binding.digest,
        preview: { documentVersion: 1, kind: 'rule', rule: deploy.document },
        pendingTargetSelectors: [],
        challenge: {
          approvalId: approval.ruleEnable.approvalId,
          digest: approval.ruleEnable.binding.digest,
          expiresAt: 1793001434137,
        },
      }),
      // It has no test cases yet.
      eventsWorkflowCasesRun: () => ({ results: [], passed: 0, failed: 0, realJudgeCalls: 0 }),
    });
    renderApp(bridge, { screen: 'workflows' });
    await openRulesTab();
    // One that is on has nothing to switch on.
    const on = await openRule('invoices');
    await within(on).findByText('On');
    expect(within(on).queryByRole('button', { name: switchOn })).toBeNull();
    const page = await openRule('deploy-alerts');
    // The page's primary action (screen audit 2026-11-16: only Versions' Open Approvals led anywhere, off the page).
    fireEvent.click(await within(page).findByRole('button', { name: switchOn }));
    // The review is a page in the editor's frame (L7); a first version is approved by its name alone.
    const review = await screen.findByRole('region', { name: 'Approve deploy-alerts' }, { timeout: 15_000 });
    expect(
      bridge.calls
        .filter((each) => each.command === 'cli' && (each.args as Call).kind === 'eventsRuleEnable')
        .map((each) => each.args),
    ).toEqual([{ kind: 'eventsRuleEnable', ruleId: 'deploy-alerts', version: 1 }]);
    // It says what its test cases come to, as an edit's review does: none, and a way to add one (board
    // `workflow-review.html`, A first version).
    const line = await waitFor(() => {
      const found = review.querySelector<HTMLElement>('[data-slot="review-cases"]');
      if (found === null) throw new Error('no line yet');
      return found;
    });
    expect(line.firstChild?.textContent).toBe('No test cases');
    expect(within(line).getByRole('button', { name: 'Add one ›' })).toBeTruthy();
  });

  it('Show is one menu in the row under the title: All, On, Not switched on and Off, counts that agree with the rows', async () => {
    renderApp(rulesBridge(), { screen: 'workflows' });
    const view = await openRulesTab();
    await card('invoices');
    await waitFor(async () => expect(await shownCount(view)).toBe('6'));
    // As People's head (the owner, 2026-11-23): not on the title's row, which keeps Discover and New alone, but in the row
    // under it — find, Show filling the row, sort.
    const head = view.querySelector('[data-slot="list-detail-head"]') as HTMLElement;
    expect(head.contains(showButton(view))).toBe(false);
    // Discover and New never wrap under the title: the title gives way.
    expect(head.className).toContain('[&>[data-slot=screen-actions]]:flex-nowrap');
    expect(head.querySelector('[data-slot="screen-actions"]')).not.toBeNull();
    const row = view.querySelector('[data-slot="list-controls"]') as HTMLElement;
    expect(row.contains(showButton(view))).toBe(true);
    expect(showButton(view).closest('[data-slot="workflows-show"]')?.className).toContain('flex-1');
    expect(
      within(row)
        .getAllByRole('button')
        .map((each) => each.getAttribute('aria-label')),
    ).toEqual(['Find a workflow', 'Show: All', 'Sort']);
    const choose = async (name: string, look?: (options: string[]) => void) => {
      fireEvent.click(showButton(view));
      const items = await screen.findAllByRole('menuitemcheckbox');
      look?.(items.map(itemWords));
      const item = items.find((each) => itemWords(each).replace(/ \d+$/u, '') === name);
      if (item === undefined) throw new Error(`no choice ${name}`);
      const count = Number(itemWords(item).match(/(\d+)$/u)?.[1]);
      fireEvent.click(item);
      await waitFor(() => expect(showButton(view).getAttribute('aria-label')).toBe(`Show: ${name}`));
      // Each choice's count is the rows it shows (W4), and the button says the same.
      await waitFor(() => expect(cards(view)).toHaveLength(count));
      expect(await shownCount(view)).toBe(String(count));
    };
    await choose('Not switched on', (options) =>
      expect(options).toEqual(['All 6', 'On 4', 'Not switched on 1', 'Off 1']),
    );
    expect(cards(view)).toEqual(['deploy-alerts']);
    await choose('Off');
    expect(cards(view)).toEqual(['newsletters']);
    await choose('On');
    expect(cards(view)).toEqual(['invoices', 'build-alerts', 'david-on-slack', 'mail-subject']);
    await choose('All');
    expect(cards(view)).toHaveLength(6);
  });

  it("a rule's page: three tabs — the Overview's strip and canvas, its versions; its ids behind ⋯", async () => {
    renderApp(rulesBridge(), { screen: 'workflows' });
    await openRulesTab();
    const page = await openRule('invoices');
    expect(within(page).getByRole('heading', { name: 'invoices' })).toBeTruthy();
    expect(within(page).getByText('On')).toBeTruthy();
    // It opens on Overview; no Runs on an event service before workflows, and never more than four tabs (L3).
    const tabs = await within(page).findByRole('tablist', { name: 'Parts of this workflow' });
    expect(
      within(tabs)
        .getAllByRole('tab')
        .map((each) => each.getAttribute('data-tab')),
    ).toEqual(['overview', 'versions']);
    expect(within(tabs).getByRole('tab', { name: 'Overview' }).getAttribute('aria-selected')).toBe('true');
    // The strip: who decides, its limit, its last 7 days.
    const said = await strip(page);
    expect([...said.querySelectorAll('li')].map((each) => each.textContent)).toEqual([
      'Jev decides',
      'At most 60 an hour',
      'Last 7 days: 15 matched · 10 delivered',
    ]);
    // The canvas draws it; each of the gate's boxes in plain words.
    expect((await gateBox(page, 'condition')).textContent).toContain('invoice');
    expect(within(page).queryByRole('region', { name: 'Versions' })).toBeNull();

    const versions = await openTab(page, 'Versions');
    const rows = await waitFor(() => {
      const found = [...versions.querySelectorAll<HTMLElement>('[data-version]')];
      if (found.length === 0) throw new Error('no versions yet');
      return found;
    });
    expect(rows.map((each) => each.dataset.version)).toEqual(['2', '1']);
    expect(rows[0]?.querySelector('[data-slot="status-mark"]')?.textContent).toBe('On');
    expect(rows[1]?.querySelector('[data-slot="status-mark"]')?.textContent).toBe('Replaced');
    expect(rows[0]?.textContent).toContain('Changed: Which messages');

    // The ids are only in Technical details, behind ⋯: none of them is on the page until it is opened.
    expect(page.textContent).not.toContain('ap_1A2B3C4D5E6F7G8H9J0K1M2N3P');
    expect(rawWordsIn(page)).toEqual([]);
    await chooseFromMenu(page, 'invoices', 'Technical details…');
    const details = await screen.findByRole('dialog', { name: 'Technical details' });
    // The newest version's first; another version's at a choice.
    expect(details.textContent).toContain('ap_1A2B3C4D5E6F7G8H9J0K1M2N3P');
    expect(details.textContent).toContain('act_example_invoices_2');
    expect(details.textContent).toContain('0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f0');
    expect(details.textContent).not.toContain('act_example_invoices_1');
    fireEvent.click(within(details).getByRole('button', { name: 'Version 1' }));
    expect(details.textContent).toContain('act_example_invoices_1');
    expect(details.textContent).toContain('superseded');
    // What each id is for is the page's help's, not a line under each (screen text design, T3).
    expect(details.textContent).not.toContain('the record of your yes');
    fireEvent.keyDown(details, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: PAGE_HELP_COPY.open }));
    const sheet = await screen.findByRole('dialog', { name: 'A workflow' });
    expect(within(sheet).getByText('Approval: the record of your yes to this exact version.')).toBeTruthy();
    fireEvent.keyDown(sheet, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    // No Edit…, no Try it: those come later.
    expect(within(page).queryByRole('button', { name: /Edit/ })).toBeNull();
    expect(within(page).queryByRole('button', { name: /Try it/ })).toBeNull();

    // The list stays beside it, as it was, the card marked (2026-11-13: a list and its detail): no way back to draw.
    expect(within(page).queryByRole('button', { name: 'All workflows' })).toBeNull();
    expect((await card('invoices')).getAttribute('aria-current')).toBe('true');
    expect((await card('invoices')).closest('[data-slot="screen-list"]')).not.toBeNull();
  });

  it('a rule without a judge, a webhook, a dry run and one never switched on each say so in plain words', async () => {
    renderApp(rulesBridge(), { screen: 'workflows' });
    await openRulesTab();
    let page = await openRule('build-alerts');
    expect((await strip(page)).querySelector('[data-strip="judge"]')?.textContent).toBe('No judge');
    expect((await gateBox(page, 'condition')).textContent).toContain('ci.example');

    page = await openRule('mail-subject');
    expect(within(page).getByText('Dry run')).toBeTruthy();

    page = await openRule('deploy-alerts');
    expect(within(page).getByText('Not switched on')).toBeTruthy();
    // It never ran: no week to count.
    expect((await strip(page)).querySelector('[data-strip="week"]')?.textContent).toBe('No runs yet');
    const versions = await openTab(page, 'Versions');
    await waitFor(() =>
      expect(versions.querySelector('[data-version="1"] [data-slot="status-mark"]')?.textContent).toBe(
        'Not switched on',
      ),
    );
    expect(page.textContent).not.toContain('keeps running');
    // Nothing to turn off: it never ran. It is switched on from here, the page's primary.
    expect(within(page).queryByRole('button', { name: 'Turn off' })).toBeNull();
    expect(within(page).queryByRole('button', { name: 'Remove…' })).toBeNull();
    expect(within(page).getByRole('button', { name: 'Review and switch on…' })).toBeTruthy();
  });

  it('one never switched on says its version and when it was saved, on its page and in Versions', async () => {
    const saved = Date.now() - 3 * 86_400_000;
    const day = new Date(saved).toLocaleDateString(undefined, { weekday: 'short' });
    const show = (call: Call) => {
      const id = (call as Extract<Call, { kind: 'eventsRuleShow' }>).ruleId;
      const answer = ((shows as Shows)[id] ?? []) as object[];
      return id === 'deploy-alerts' ? answer.map((entry) => ({ ...entry, savedAt: saved })) : answer;
    };
    renderApp(rulesBridge({ eventsRuleShow: show }), { screen: 'workflows' });
    await openRulesTab();
    const page = await openRule('deploy-alerts');
    const header = page.querySelector('[data-slot="workflow-header"]') as HTMLElement;
    await waitFor(() => expect(header.textContent).toContain(`version 1, saved ${day}`));
    const versions = await openTab(page, 'Versions');
    await waitFor(() => expect(versions.querySelector('[data-version="1"]')?.textContent).toContain(`saved ${day}`));

    // One the event service kept no time for says its version alone.
    cleanup();
    renderApp(rulesBridge(), { screen: 'workflows' });
    await openRulesTab();
    const before = await openRule('deploy-alerts');
    const plain = before.querySelector('[data-slot="workflow-header"]') as HTMLElement;
    await waitFor(() => expect(plain.textContent).toContain('version 1'));
    expect(plain.textContent).not.toContain('saved');
  });

  it('Turn off… asks first; its Turn off runs it, and the rules are read again', async () => {
    let state: 'active' | 'revoked' = 'active';
    const live = () =>
      (rules as { rule_id: string; state: string | null }[]).map((row) =>
        row.rule_id === 'build-alerts' ? { ...row, state } : row,
      );
    const showLive = (call: Call) => {
      const id = (call as Extract<Call, { kind: 'eventsRuleShow' }>).ruleId;
      const answer = (shows as Shows)[id] ?? [];
      return id === 'build-alerts'
        ? answer.map((entry) => ({
            ...(entry as object),
            state,
            revokedAt: state === 'revoked' ? 1792930000000 : null,
          }))
        : answer;
    };
    const bridge = rulesBridge({
      eventsRules: () => live(),
      eventsRuleShow: showLive,
      eventsRuleDisable: (call: Call) => {
        state = 'revoked';
        return { ruleId: (call as Extract<Call, { kind: 'eventsRuleDisable' }>).ruleId, disabled: true };
      },
    });
    renderApp(bridge, { screen: 'workflows' });
    await openRulesTab();
    const page = await openRule('build-alerts');
    const before = cliKinds(bridge).filter((kind) => kind === 'eventsRules').length;
    const disables = () =>
      bridge.calls.filter((each) => each.command === 'cli' && (each.args as Call).kind === 'eventsRuleDisable');
    await chooseFromMenu(page, 'build-alerts', WORKFLOW_MENU_COPY.turnOff);
    // It asks first (owner feedback 2026-10-30: nothing confirmed it); Cancel runs nothing.
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Turn off build-alerts?')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(disables()).toEqual([]);
    await chooseFromMenu(page, 'build-alerts', WORKFLOW_MENU_COPY.turnOff);
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Turn off' }));
    await waitFor(() =>
      expect(disables().map((each) => each.args)).toEqual([{ kind: 'eventsRuleDisable', ruleId: 'build-alerts' }]),
    );
    // The list is read again, and the rule says Off; its menu offers Turn on… now.
    await waitFor(() => expect(cliKinds(bridge).filter((kind) => kind === 'eventsRules').length).toBe(before + 1));
    const after = await screen.findByRole('region', { name: 'Workflow build-alerts' });
    await waitFor(() => expect(within(after).getByText('Off')).toBeTruthy());
    fireEvent.click(within(after).getByRole('button', { name: WORKFLOW_MENU_COPY.more('build-alerts') }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).queryByRole('menuitem', { name: WORKFLOW_MENU_COPY.turnOff })).toBeNull();
    expect(within(menu).getByRole('menuitem', { name: WORKFLOW_MENU_COPY.turnOn })).toBeTruthy();
  });

  it('Remove… asks first: Cancel runs nothing; Remove runs rule remove for that rule, and goes back to the list', async () => {
    const bridge = rulesBridge();
    renderApp(bridge, { screen: 'workflows' });
    await openRulesTab();
    const page = await openRule('invoices');
    const removes = () =>
      bridge.calls.filter((each) => each.command === 'cli' && (each.args as Call).kind === 'eventsRuleRemove');
    await chooseFromMenu(page, 'invoices', WORKFLOW_MENU_COPY.remove);
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Remove invoices?')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(removes()).toEqual([]);
    await chooseFromMenu(page, 'invoices', WORKFLOW_MENU_COPY.remove);
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Remove' }));
    await waitFor(() =>
      expect(removes().map((each) => each.args)).toEqual([{ kind: 'eventsRuleRemove', ruleId: 'invoices' }]),
    );
    // A removed workflow's page closes: the list is shown again.
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Workflow invoices' })).toBeNull());
    await openRulesTab();
  });

  it("a turn-off the event service refused says why, as text, and the rule's page stays", async () => {
    const inner = rulesBridge();
    const bridge = rulesBridge(
      {},
      {
        cli: (call: Call) =>
          call.kind === 'eventsRuleDisable'
            ? Promise.resolve(failed('NOT_FOUND', 'the rule has no active version to disable', null, 66))
            : inner.cli(call),
      },
    );
    renderApp(bridge, { screen: 'workflows' });
    await openRulesTab();
    const page = await openRule('invoices');
    await chooseFromMenu(page, 'invoices', WORKFLOW_MENU_COPY.turnOff);
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Turn off' }));
    expect((await within(page).findByRole('alert')).textContent).toBe('the rule has no active version to disable');
    expect(screen.getByRole('region', { name: 'Workflow invoices' })).toBeTruthy();
  });

  it("hostile author text stays text: a condition's operand, the judge's question", async () => {
    const hostile = '<img src=x onerror=alert(1)>';
    const answers = structuredClone(shows) as Shows;
    const [entry] = answers['deploy-alerts'] as Record<string, unknown>[];
    if (entry === undefined) throw new Error('no deploy-alerts fixture');
    const document = entry.document as Record<string, unknown>;
    document.condition = { path: '/subject', op: 'contains', value: `${hostile}<b>bold</b>`, caseSensitive: false };
    document.agentic = {
      judge: { kind: 'laya', provider: 'laya' },
      question: '<script>alert(1)</script>',
      threshold: 0.5,
    };
    renderApp(rulesBridge({ eventsRuleShow: ruleShow(answers) }), { screen: 'workflows' });
    await openRulesTab();
    const page = await openRule('deploy-alerts');
    const which = await gateBox(page, 'condition');
    expect(which.textContent).toContain(`${hostile}<b>bold</b>`);
    await gateBox(page, 'judge');
    expect(page.querySelector('img, script, b')).toBeNull();
  });

  it('a card whose details were slow to read says so quietly, keeps asking, and fills in once they answer', {
    timeout: 30_000,
  }, async () => {
    // The owner, 2026-11-03: on a Mac short of memory the card said in red that the launcher "did not answer within 30
    // seconds", and stayed so.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    try {
      let slow = true;
      const inner = rulesBridge();
      const bridge = rulesBridge(
        {},
        {
          cli: (call: Call) =>
            slow && call.kind === 'eventsRuleShow' && call.ruleId === 'newsletters'
              ? Promise.resolve(late())
              : inner.cli(call),
        },
      );
      renderApp(bridge, { screen: 'workflows' });
      await openRulesTab();
      await waitFor(async () => expect((await card('newsletters')).textContent).toContain(SLOW_TO_ANSWER));
      expect((await card('newsletters')).textContent).not.toContain('did not answer');
      slow = false;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(SLOW_AGAIN_MS);
      });
      await waitFor(async () =>
        expect((await card('newsletters')).querySelector('[data-slot="rule-facts"]')).not.toBeNull(),
      );
      expect((await card('newsletters')).textContent).not.toContain(SLOW_TO_ANSWER);
      await strip(await openRule('newsletters'));
    } finally {
      vi.useRealTimers();
    }
  });

  it('a list slow to answer says so quietly, and so does a workflow’s page', async () => {
    const inner = rulesBridge();
    const list = rulesBridge(
      {},
      { cli: (call: Call) => (call.kind === 'eventsRules' ? Promise.resolve(late()) : inner.cli(call)) },
    );
    const { unmount } = renderApp(list, { screen: 'workflows' });
    const view = await openRulesTab();
    expect(await within(view).findByText(SLOW_TO_ANSWER)).toBeTruthy();
    expect(within(view).queryByRole('alert')).toBeNull();
    unmount();

    const page = rulesBridge(
      {},
      {
        cli: (call: Call) =>
          call.kind === 'eventsRuleShow' && call.ruleId === 'newsletters' ? Promise.resolve(late()) : inner.cli(call),
      },
    );
    renderApp(page, { screen: 'workflows' });
    await openRulesTab();
    await waitFor(async () => expect((await card('newsletters')).textContent).toContain(SLOW_TO_ANSWER));
    const opened = await openRule('newsletters');
    expect(within(opened).getByText(SLOW_TO_ANSWER)).toBeTruthy();
    expect(within(opened).queryByRole('alert')).toBeNull();
  });

  it('a rule whose details could not be read says so on its card; an id outside the grammar is shown and not opened', async () => {
    const odd = [...rules, { rule_id: 'rule with spaces', version: 1, state: 'active' }, 'not a row'];
    const inner = rulesBridge({ eventsRules: odd });
    const bridge = rulesBridge(
      { eventsRules: odd },
      {
        cli: (call: Call) =>
          call.kind === 'eventsRuleShow' && call.ruleId === 'newsletters'
            ? Promise.resolve(failed('CLI_FAILED', 'the event service did not answer'))
            : inner.cli(call),
      },
    );
    renderApp(bridge, { screen: 'workflows' });
    const view = await openRulesTab();
    await waitFor(async () => expect(await shownCount(view)).toBe('7'));
    await waitFor(async () =>
      expect((await card('newsletters')).textContent).toContain('the event service did not answer'),
    );
    const unnamed = await card('rule with spaces');
    expect(unnamed.tagName).not.toBe('BUTTON');
    expect(unnamed.querySelector('[data-slot="opens"]')).toBeNull();
    expect(
      bridge.calls.some(
        (each) =>
          each.command === 'cli' &&
          (each.args as Call).kind === 'eventsRuleShow' &&
          (each.args as Extract<Call, { kind: 'eventsRuleShow' }>).ruleId === 'rule with spaces',
      ),
    ).toBe(false);
  });

  it('an events service older than 0.32.0 gives no counts: the card says what it can, and the page its canvas', async () => {
    const older = Object.fromEntries(
      Object.entries(shows as Shows).map(([id, entries]) => [
        id,
        entries.map((entry) => {
          const {
            summary: _summary,
            counts7d: _counts,
            activatedAt: _a,
            supersededAt: _s,
            revokedAt: _r,
            ...rest
          } = entry as Record<string, unknown>;
          return rest;
        }),
      ]),
    );
    renderApp(rulesBridge({ eventsRuleShow: ruleShow(older) }), { screen: 'workflows' });
    await openRulesTab();
    const invoices = await card('invoices');
    await waitFor(() => expect(invoices.textContent).toContain('Gmail · example/gmail'));
    const page = await openRule('invoices');
    expect((await gateBox(page, 'condition')).textContent).toContain('The subject contains invoice or payment');
    // No counts: no week in the strip.
    expect((await strip(page)).querySelector('[data-strip="week"]')).toBeNull();
  });

  it('find narrows the list by name and Show counts what it leaves; sort orders it by name', async () => {
    renderApp(rulesBridge(), { screen: 'workflows' });
    const view = await openRulesTab();
    await card('invoices');
    await waitFor(async () => expect(await shownCount(view)).toBe('6'));
    const before = cards(view);
    // Find: the icon opens the field over the row; a dash in a name reads as a space.
    fireEvent.click(within(view).getByRole('button', { name: 'Find a workflow' }));
    const field = within(view).getByRole('searchbox', { name: 'Find a workflow' });
    fireEvent.change(field, { target: { value: 'build alerts' } });
    await waitFor(() => expect(cards(view)).toEqual(['build-alerts']));
    fireEvent.change(field, { target: { value: 'nothing-by-this-name' } });
    await waitFor(() => expect(cards(view)).toEqual([]));
    expect(within(view).getByText('No workflows match “nothing-by-this-name”.')).toBeTruthy();
    // Its × clears it, closes it, and the row's Show and sort are back, Show counting all again.
    fireEvent.click(within(view).getByRole('button', { name: 'Clear the search' }));
    await waitFor(() => expect(cards(view)).toEqual(before));
    expect(await shownCount(view)).toBe('6');
    // Sort (kept findings design 2026-11-23 §11): Latest first or Name, A to Z, nothing else; by name, then back to
    // Latest first, the order the list opened in.
    fireEvent.click(within(view).getByRole('button', { name: 'Sort' }));
    expect((await screen.findAllByRole('menuitemcheckbox')).map((each) => each.textContent)).toEqual([
      'Latest first',
      'Name, A to Z',
    ]);
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: 'Name, A to Z' }));
    await waitFor(() => expect(cards(view)).toEqual([...before].sort((a, b) => (a ?? '').localeCompare(b ?? ''))));
    fireEvent.click(within(view).getByRole('button', { name: 'Sort' }));
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: 'Latest first' }));
    await waitFor(() => expect(cards(view)).toEqual(before));
  });

  it('an empty list says so, and a list in a shape the app does not know says it could not be read', async () => {
    // None at all: one empty state in the page, and no list column beside nothing.
    const first = renderApp(rulesBridge({ eventsRules: [] }), { screen: 'workflows' });
    await screen.findByRole('heading', { level: 1, name: 'Workflows' });
    const empty = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-slot="page-empty"]');
      if (found === null) throw new Error('no empty state');
      return found;
    });
    expect(within(empty).getByRole('heading', { name: 'No workflows yet' })).toBeTruthy();
    expect(document.querySelector('[data-slot="list-detail-list"]')).toBeNull();
    // Nothing to narrow: no Show.
    expect(screen.queryByRole('button', { name: /^Show: / })).toBeNull();
    first.unmount();
    // One that could not be read: the page's one error state, what went wrong, Try again and where to fix it (L6).
    const bridge = rulesBridge({ eventsRules: { rules: 'not a list' } });
    renderApp(bridge, { screen: 'workflows' });
    await screen.findByRole('heading', { level: 1, name: 'Workflows' });
    const error = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-slot="page-error"]');
      if (found === null) throw new Error('no error state');
      return found;
    });
    expect(within(error).getByRole('heading', { name: 'Workflows couldn’t be read' })).toBeTruthy();
    expect(error.textContent).toContain('The list could not be read.');
    expect(within(error).getByRole('button', { name: 'Event service settings' })).toBeTruthy();
    const reads = () => cliKinds(bridge).filter((kind) => kind === 'eventsRules').length;
    const before = reads();
    fireEvent.click(within(error).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(reads()).toBe(before + 1));
    await act(async () => undefined);
  });
});
