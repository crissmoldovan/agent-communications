/**
 * One workflow's page (screens rework design 2026-11-16, board `workflows.html`): three tabs, never more (L3) — Overview,
 * Runs and Versions — with Technical details behind ⋯ and its deliveries a link of the Overview's strip; the tab the person
 * left a workflow on, or the one a link asks for; Show narrowing the runs from the tab row's end; a version opening in
 * the editor's frame (L7); and the info sheet listing the parts. Names are made up.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PAGE_HELP_COPY } from '../components/PageHelp.tsx';
import type { Call } from '../ipc.ts';
import { askFor, takeDestination } from '../navigation.tsx';
import deliveries from './fixtures/events-deliveries.v032.json';
import messages from './fixtures/messages-list.json';
import { renderApp } from './render.tsx';
import { workflowService } from './workflow-bridge.ts';

const SLOW = { timeout: 30_000 };
const T = 1_792_915_200_000;

const run = (n: number, state: string) => ({
  runId: `wfr_0123456789abcdefghjkmnp${String(n).padStart(3, '0')}`,
  ruleId: 'invoices',
  ruleVersion: 2,
  state,
  startedAt: T - n * 60_000,
  updatedAt: T - n * 60_000 + 1_000,
  endCode: state === 'failed' ? 'TARGET_FAILED' : null,
  eventId: '0123456789abcdef0123456789abcdef',
  parentRunId: null,
  depth: 0,
  shadow: false,
  waiting: null,
});

const RUNS = [run(1, 'done'), run(2, 'failed'), run(3, 'done')];

function service(runs = RUNS) {
  return workflowService(undefined, { eventsRunsList: { runs }, eventsDeliveries: deliveries });
}

async function openWorkflow(id: string): Promise<HTMLElement> {
  fireEvent.click(
    await waitFor(() => {
      const found = document.querySelector<HTMLElement>(`[data-rule="${id}"]`);
      if (found === null) throw new Error(`no card for ${id}`);
      return found;
    }),
  );
  return screen.findByRole('region', { name: `Workflow ${id}` });
}

async function tabs(page: HTMLElement): Promise<HTMLElement> {
  return within(page).findByRole('tablist', { name: 'Parts of this workflow' });
}

async function openTab(page: HTMLElement, name: string): Promise<void> {
  fireEvent.click(within(await tabs(page)).getByRole('tab', { name: new RegExp(`^${name}`) }));
}

describe("a workflow's page", () => {
  it('has three tabs, Runs dotted while a run failed; Technical details is in ⋯', SLOW, async () => {
    renderApp(service().bridge, { screen: 'workflows' });
    const page = await openWorkflow('invoices');
    const list = await tabs(page);
    expect(
      within(list)
        .getAllByRole('tab')
        .map((each) => each.getAttribute('data-tab')),
    ).toEqual(['overview', 'runs', 'versions']);
    await waitFor(() => expect(within(list).getByRole('tab', { name: /^Runs/ }).querySelector('span')).not.toBeNull());
    expect(within(page).queryByRole('tab', { name: /Technical details|Deliveries/ })).toBeNull();
    fireEvent.click(within(page).getByRole('button', { name: 'More for invoices' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Technical details…' }));
    const sheet = await screen.findByRole('dialog', { name: 'Technical details' });
    expect(within(sheet).getByText('Workflow id')).toBeTruthy();
  });

  it('the Overview says who decides, its limit and its week, and its problems open Deliveries', SLOW, async () => {
    renderApp(service().bridge, { screen: 'workflows' });
    const page = await openWorkflow('invoices');
    const strip = await within(page).findByRole('list', { name: 'About this workflow' });
    expect(strip.querySelector('[data-strip="judge"]')?.textContent).toMatch(/decides$|^No judge$/);
    expect(strip.querySelector('[data-strip="week"]')).not.toBeNull();
    const problems = strip.querySelector<HTMLElement>('[data-slot="strip-problems-link"] button');
    if (problems !== null) {
      fireEvent.click(problems);
      expect(await screen.findByRole('heading', { level: 1, name: 'Deliveries' })).toBeTruthy();
    }
  });

  it('Show at the tab row narrows the runs to the failed ones, each count agreeing (W4)', SLOW, async () => {
    renderApp(service().bridge, { screen: 'workflows' });
    const page = await openWorkflow('invoices');
    await openTab(page, 'Runs');
    const runs = await within(page).findByRole('region', { name: 'Runs' });
    await waitFor(() => expect(runs.querySelectorAll('[data-run]')).toHaveLength(3));
    const show = within(page).getByRole('button', { name: 'Show: All' });
    expect(show.textContent).toContain('3');
    fireEvent.click(show);
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: /^Failed/ }));
    await waitFor(() =>
      expect([...runs.querySelectorAll('[data-run]')].map((each) => each.getAttribute('data-run'))).toEqual([
        RUNS[1]?.runId,
      ]),
    );
    expect(within(page).getByRole('button', { name: 'Show: Failed' }).textContent).toContain('1');
  });

  it('a run is a calm row: no id, its state a dot and a word', SLOW, async () => {
    renderApp(service().bridge, { screen: 'workflows' });
    const page = await openWorkflow('invoices');
    await openTab(page, 'Runs');
    const runs = await within(page).findByRole('region', { name: 'Runs' });
    await waitFor(() => expect(runs.querySelectorAll('[data-run]')).toHaveLength(3));
    expect(runs.textContent).not.toContain('wfr_');
    expect(runs.querySelector('[data-state="failed"] [data-slot="status-mark"]')?.textContent).toBe('Failed');
  });

  it(
    'a run says who sent its message and how it starts, where the messages list kept them; else when it ran',
    SLOW,
    async () => {
      const said =
        '<untrusted-content boundary="m5gT2kQa" field="subject">\nCan you send the <b>March</b> invoice?\n</untrusted-content boundary="m5gT2kQa">';
      const message = {
        ...messages.messages[0],
        eventId: 'e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1',
        kept: { ...messages.messages[0]?.kept, subject: said },
      };
      const fake = workflowService(undefined, {
        eventsRunsList: { runs: [{ ...run(1, 'done'), eventId: 'e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1' }, run(2, 'done')] },
        eventsDeliveries: deliveries,
        eventsMessagesList: { messages: [message], next: null },
      });
      renderApp(fake.bridge, { screen: 'workflows' });
      const page = await openWorkflow('invoices');
      await openTab(page, 'Runs');
      const runs = await within(page).findByRole('region', { name: 'Runs' });
      const titles = () =>
        [...runs.querySelectorAll<HTMLElement>('[data-run] [data-slot="row-title"]')].map((each) => each.textContent);
      // The sender's words as they are, never markup; the run with no kept message says when it ran.
      await waitFor(() =>
        expect(titles()[0]).toBe('From outside: David Example · Can you send the <b>March</b> invoice?'),
      );
      expect(runs.querySelector('b')).toBeNull();
      expect(titles()[1]).toMatch(/^Run of /);
      // Read from the window Messages reads: the messages list, and nothing per run.
      const reads = fake.bridge.calls.filter((call) => call.command === 'cli').map((call) => (call.args as Call).kind);
      expect(reads).toContain('eventsMessagesList');
      expect(reads).not.toContain('eventsMessageShow');
    },
  );

  it('opens on the tab the person left a workflow on', SLOW, async () => {
    const first = renderApp(service().bridge, { screen: 'workflows' });
    await openTab(await openWorkflow('invoices'), 'Versions');
    first.unmount();
    renderApp(service().bridge, { screen: 'workflows' });
    const page = await openWorkflow('invoices');
    expect(await within(page).findByRole('region', { name: 'Versions' })).toBeTruthy();
    expect(within(page).queryByRole('region', { name: 'Overview' })).toBeNull();
  });

  it('a link that asks for a tab opens it, while the page is already open', SLOW, async () => {
    renderApp(service().bridge, { screen: 'workflows' });
    const page = await openWorkflow('invoices');
    expect(await within(page).findByRole('region', { name: 'Overview' })).toBeTruthy();
    act(() => askFor({ screen: 'workflows', rule: 'invoices', part: 'versions' }));
    expect(await within(page).findByRole('region', { name: 'Versions' })).toBeTruthy();
    // A link for another workflow's part is not this page's to take.
    act(() => askFor({ screen: 'workflows', rule: 'another', part: 'runs' }));
    expect(within(page).getByRole('region', { name: 'Versions' })).toBeTruthy();
    expect(takeDestination('workflows')).toEqual({ screen: 'workflows', rule: 'another', part: 'runs' });
  });

  it('a version opens in the editor’s frame, the versions down its left, and Back returns', SLOW, async () => {
    renderApp(service().bridge, { screen: 'workflows' });
    const page = await openWorkflow('invoices');
    await openTab(page, 'Versions');
    const versions = await within(page).findByRole('region', { name: 'Versions' });
    const rows = [...versions.querySelectorAll<HTMLElement>('[data-version]')];
    expect(rows.map((each) => each.dataset.version)).toEqual(['2', '1']);
    fireEvent.click(rows[1] as HTMLElement);
    const frame = await screen.findByRole('region', { name: 'invoices · version 1' });
    expect(within(frame).getByRole('complementary', { name: 'Versions' })).toBeTruthy();
    expect(within(frame).getByRole('complementary', { name: 'What differs' })).toBeTruthy();
    fireEvent.click(within(frame).getByRole('button', { name: 'Back to invoices' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'invoices · version 1' })).toBeNull());
  });

  it('its info sheet lists the parts, what a dry run is and how it changes', SLOW, async () => {
    renderApp(service().bridge, { screen: 'workflows' });
    await openWorkflow('invoices');
    fireEvent.click(screen.getByRole('button', { name: PAGE_HELP_COPY.open }));
    const sheet = await screen.findByRole('dialog');
    expect(within(sheet).getByRole('heading', { name: 'A workflow' })).toBeTruthy();
    const parts = within(sheet).getByRole('region', { name: 'The parts' });
    expect([...parts.querySelectorAll('li')].map((each) => each.textContent?.split(':')[0])).toEqual([
      'Overview',
      'Runs',
      'Versions',
      'Technical details, in its ⋯ menu',
    ]);
    expect(within(sheet).getByRole('region', { name: 'Dry run' }).textContent).toContain('Nothing leaves this Mac.');
    expect(within(sheet).getByRole('region', { name: 'Changing it' }).textContent).toContain(
      'Edit… makes a new version.',
    );
  });
});
