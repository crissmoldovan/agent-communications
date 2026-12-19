/*
 * Found by Discover in Workflows' list (kept findings design 2026-11-23 §7, §11; board `workflows-kept-findings.html`
 * `list`, `show`, `find`, `find-words`, `refound`, `only-found`): the group under the workflows with its marks, Show and
 * Sort, find by meaning with its words-only line, typing fast, only found ones, and a list that stands when what Discover
 * kept can't be read. Every finding and answer is made up here; nothing reads a message and no model is asked.
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Call, CliResult, FindNoteV1 } from '../ipc.ts';
import { RULES_COPY } from '../screens/events/RulesTab.tsx';
import { ADOPT_ANSWERED_KEY, EVENTS_ADOPT_ANSWERED_KEY } from '../screens/tenant/AdoptSheet.tsx';
import { FOUND_COPY } from '../screens/workflows/found/copy.ts';
import { FIND_DEBOUNCE_MS } from '../screens/workflows/found/use-find.ts';
import { EXAMPLE_INSTALLATION, failed, ok } from './fake-bridge.ts';
import { renderApp } from './render.tsx';
import { newWorkflow, polyfillCanvas, workflowService } from './workflow-bridge.ts';

const SLOW = { timeout: 60_000 };
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const at = (ago: number) => new Date(Date.now() - ago).toISOString();

const TENANTS = [
  {
    word: 'acme',
    label: 'Acme Studio',
    implied: false,
    hasProfile: false,
    accounts: [
      { name: 'acme/slack', id: 'acc_ACMESLACK0000001', platform: 'slack' },
      { name: 'acme/gmail', id: 'ibx_ACMEMAIL00000001', platform: 'gmail' },
    ],
    jobs: { analyse: 'claude', describe: 'claude' },
  },
];

let boundary = 0;
const env = (text: string) => {
  boundary += 1;
  return `<untrusted-content boundary="K${boundary}" field="text">\n${text}\n</untrusted-content boundary="K${boundary}">`;
};

const ID = {
  inv: 'fnd_000000000000a001',
  rcpt: 'fnd_000000000000a002',
  bug: 'fnd_000000000000a003',
  stg: 'fnd_000000000000a004',
};

/** What Discover kept in Acme: four found ones, one found again and one new since the last look. */
function rows() {
  return [
    {
      id: ID.inv,
      title: env('A supplier invoice comes by mail'),
      source: 'mail',
      place: env('Bluebell Print'),
      count: 7,
      last: at(3 * DAY),
      firstFoundAt: at(11 * DAY),
      foundAt: at(11 * DAY),
      mark: null,
      made: null,
    },
    {
      id: ID.rcpt,
      title: env('A client asks for a receipt in #billing'),
      source: 'slack',
      place: env('#billing'),
      count: 5,
      last: at(2 * DAY),
      firstFoundAt: at(3 * DAY),
      foundAt: at(3 * DAY),
      mark: null,
      made: null,
    },
    {
      id: ID.bug,
      title: env('Mira reports a bug in #support'),
      source: 'slack',
      place: env('#support'),
      count: 14,
      last: at(2 * HOUR),
      firstFoundAt: at(11 * DAY),
      foundAt: at(HOUR),
      mark: 'again',
      made: null,
    },
    {
      id: ID.stg,
      title: env('“Is staging up to date?” in #dev'),
      source: 'slack',
      place: env('#dev'),
      count: 9,
      last: at(4 * DAY),
      firstFoundAt: at(HOUR),
      foundAt: at(HOUR),
      mark: 'new',
      made: null,
    },
  ];
}

/** `workflow finding show` for a row: the row, opened, with no write-up and no examples. */
function shown(id: string) {
  const row = rows().find((each) => each.id === id);
  if (row === undefined) return { kind: 'missing' };
  return {
    kind: 'finding',
    finding: {
      ...row,
      you: env('You did it'),
      words: env('When it comes, do it'),
      steps: ['judge'],
      from: [],
      provider: 'claude',
      writeup: null,
      examples: [],
    },
  };
}

interface Options {
  rules?: readonly Record<string, unknown>[] | null;
  kept?: (() => CliResult) | null;
  find?: (call: Extract<Call, { kind: 'workflowFind' }>) => CliResult | Promise<CliResult>;
}

function service({ rules, kept, find }: Options = {}) {
  const fake = workflowService(rules === null ? [] : undefined, {
    version: '0.37.0',
    tenantsList: TENANTS,
    tenantAdopt: { dryRun: true, records: [], stamps: [], disagreements: [], next: null },
    eventsTenantAdopt: { dryRun: true, aiAccounts: [], offers: [], jobs: [], linear: null },
    ...(rules === null ? { eventsRules: [] } : {}),
  });
  fake.bridge.installation = async () => ({ ...EXAMPLE_INSTALLATION, version: '0.37.0' });
  const base = fake.bridge.cli.bind(fake.bridge);
  fake.bridge.cli = async (call: Call) => {
    switch (call.kind) {
      case 'workflowFindingsList':
        fake.bridge.calls.push({ command: 'cli', args: call });
        return kept === undefined
          ? ok({ kind: 'findings', findings: rows() })
          : kept === null
            ? failed('CLI_FAILED', 'the event service is not running')
            : kept();
      case 'workflowFindingShow':
        fake.bridge.calls.push({ command: 'cli', args: call });
        return ok(shown(call.id));
      case 'workflowFindingWriteup':
        fake.bridge.calls.push({ command: 'cli', args: call });
        return ok({ kind: 'failed', code: 'TIMEOUT' });
      case 'workflowFind':
        fake.bridge.calls.push({ command: 'cli', args: call });
        return find === undefined ? failed('CLI_FAILED', 'no find here') : find(call);
      default:
        return base(call);
    }
  };
  return fake;
}

type Fake = ReturnType<typeof service>;
const callsOf = <K extends Call['kind']>(fake: Fake, kind: K): Extract<Call, { kind: K }>[] =>
  fake.bridge.calls
    .filter((each) => each.command === 'cli' && (each.args as Call).kind === kind)
    .map((each) => each.args as Extract<Call, { kind: K }>);

async function openList(): Promise<HTMLElement> {
  await screen.findByRole('heading', { level: 1, name: 'Workflows' }, SLOW);
  return screen.findByRole('region', { name: 'Workflows' }, SLOW);
}

async function group(): Promise<HTMLElement> {
  return waitFor(() => {
    const found = document.querySelector<HTMLElement>('[data-slot="found-group"]');
    if (found === null) throw new Error('no Found by Discover yet');
    return found;
  }, SLOW);
}

const titles = (root: ParentNode) =>
  [...root.querySelectorAll<HTMLElement>('[data-finding]')].map((each) => {
    const copy = each.querySelector('[data-slot="row-title"]')?.cloneNode(true) as Element | undefined;
    for (const hidden of copy?.querySelectorAll('.sr-only') ?? []) hidden.remove();
    return copy?.textContent ?? '';
  });
const ruleIds = (root: ParentNode) =>
  [...root.querySelectorAll<HTMLElement>('[data-rule]')].map((each) => each.dataset.rule);
const row = (id: string) => document.querySelector<HTMLElement>(`[data-finding="${id}"]`) as HTMLElement;
const showButton = (view: HTMLElement) => within(view).getByRole('button', { name: /^Show: / });

/** The find answer for `words`: by meaning, a workflow, then the invoice and the receipt ones, closest first. */
function meaning(_call: Extract<Call, { kind: 'workflowFind' }>, note: FindNoteV1 | null = null): CliResult {
  return ok({
    kind: 'found',
    mode: note === null ? 'meaning' : 'words',
    note,
    workflows: [{ id: 'invoices', near: note === null ? 0.71 : null }],
    findings:
      note === null
        ? [
            { id: ID.inv, near: 0.82 },
            { id: ID.rcpt, near: 0.51 },
          ]
        : [{ id: ID.inv, near: null }],
  });
}

beforeAll(polyfillCanvas);
beforeEach(() => {
  // Midday, so "2 hours ago" and "today" stay on today whenever the suite runs (a run just after midnight read
  // "yesterday"). Only Date: the app's own timers and waitFor still run.
  const noon = new Date();
  noon.setHours(12, 0, 0, 0);
  vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
  vi.setSystemTime(noon);
  localStorage.setItem(ADOPT_ANSWERED_KEY, 'yes');
  localStorage.setItem(EVENTS_ADOPT_ANSWERED_KEY, 'yes');
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
});

describe('Found by Discover, in Workflows’ list', () => {
  it(
    'the group sits under the workflows with its count, rows as the board (title; facts; Found, Found again, New pills, no dots)',
    SLOW,
    async () => {
      const fake = service();
      renderApp(fake.bridge, { screen: 'workflows' });
      const view = await openList();
      const found = await group();
      expect(callsOf(fake, 'workflowFindingsList')).toEqual([{ kind: 'workflowFindingsList', workspace: 'acme' }]);
      // Under the workflows, set apart by a line.
      await waitFor(() => expect(ruleIds(view).length).toBeGreaterThan(0));
      const lastRule = [...view.querySelectorAll('[data-rule]')].at(-1) as Element;
      expect(lastRule.compareDocumentPosition(found) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(found.className).toContain('border-t');
      expect(found.querySelector('[data-slot="found-group-head"]')?.textContent).toBe(`${FOUND_COPY.group}4`);
      // Title alone on line one; channel · times · last on line two; the mark where a workflow's status sits.
      const invoice = row(ID.inv);
      expect(invoice.querySelector('[data-slot="found-facts"]')?.textContent).toBe('Mail · 7 times · last 3 days ago');
      expect(row(ID.bug).querySelector('[data-slot="found-facts"]')?.textContent).toBe(
        'Slack · 14 times · last 2 hours ago',
      );
      const marks = Object.fromEntries(
        Object.entries(ID).map(([name, id]) => [name, row(id).querySelector('[data-slot="found-mark"]')?.textContent]),
      );
      expect(marks).toEqual({ inv: 'Found', rcpt: 'Found', bug: 'Found again', stg: 'New' });
      expect(row(ID.stg).querySelector('[data-slot="found-mark"]')?.getAttribute('data-mark')).toBe('new');
      expect(found.querySelector('[data-slot="status-mark"]')).toBeNull();
      // Someone else's words: shown as text, never as markup, and no envelope's tag.
      expect(found.textContent).not.toContain('untrusted-content');
      // Latest first: the one found last first; ties by the newest message.
      expect(titles(found)).toEqual([
        'Mira reports a bug in #support',
        '“Is staging up to date?” in #dev',
        'A client asks for a receipt in #billing',
        'A supplier invoice comes by mail',
      ]);
      // Nothing open: "Choose a workflow".
      expect(document.querySelector('[data-slot="nothing-open"]')?.textContent).toBe(RULES_COPY.nothingOpen);
      expect(showButton(view)).toBeTruthy();
    },
  );

  it('Show lists Found by Discover last under a line; a choice with nothing is left out', SLOW, async () => {
    const fake = service();
    renderApp(fake.bridge, { screen: 'workflows' });
    const view = await openList();
    await group();
    await waitFor(() => expect(ruleIds(view).length).toBeGreaterThan(0));
    const before = ruleIds(view);
    fireEvent.click(showButton(view));
    const items = await screen.findAllByRole('menuitemcheckbox');
    const words = items.map((each) => (each.textContent ?? '').replace(/\d+$/u, ''));
    expect(words[0]).toBe('All');
    expect(words.at(-1)).toBe(FOUND_COPY.group);
    // A choice with nothing in it is left out (only-found below shows it): each one listed holds some.
    expect(items.every((each) => Number((each.textContent ?? '').match(/(\d+)$/u)?.[1] ?? 0) > 0)).toBe(true);
    // A line sets Found by Discover apart.
    const menu = items[0]?.closest('[role="menu"]') as HTMLElement;
    const separator = menu.querySelector('[role="separator"]');
    expect(separator).not.toBeNull();
    expect(
      (separator as Element).compareDocumentPosition(items.at(-1) as Element) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(items.at(-1)?.textContent).toBe(`${FOUND_COPY.group}4`);
    // All counts the workflows and the found ones.
    expect(items[0]?.textContent).toBe(`All${before.length + 4}`);
    fireEvent.click(items.at(-1) as HTMLElement);
    await waitFor(() => expect(showButton(view).getAttribute('aria-label')).toBe(`Show: ${FOUND_COPY.group}`));
    await waitFor(() => expect(ruleIds(view)).toEqual([]));
    expect(titles(view)).toHaveLength(4);
    // A workflow's choice shows no found one.
    fireEvent.click(showButton(view));
    fireEvent.click(
      (await screen.findAllByRole('menuitemcheckbox')).find((each) =>
        each.textContent?.startsWith('On'),
      ) as HTMLElement,
    );
    await waitFor(() => expect(titles(view)).toEqual([]));
  });

  it(
    'Sort is Latest first and Name, A to Z, inside each group; Found by Discover stays under the workflows',
    SLOW,
    async () => {
      const fake = service();
      renderApp(fake.bridge, { screen: 'workflows' });
      const view = await openList();
      const found = await group();
      await waitFor(() => expect(ruleIds(view).length).toBeGreaterThan(0));
      fireEvent.click(within(view).getByRole('button', { name: RULES_COPY.sort }));
      const choices = await screen.findAllByRole('menuitemcheckbox');
      expect(choices.map((each) => each.textContent)).toEqual(['Latest first', 'Name, A to Z']);
      expect(choices[0]?.getAttribute('aria-checked')).toBe('true');
      fireEvent.click(choices[1] as HTMLElement);
      await waitFor(() =>
        expect(titles(found)).toEqual([
          'A client asks for a receipt in #billing',
          'A supplier invoice comes by mail',
          '“Is staging up to date?” in #dev',
          'Mira reports a bug in #support',
        ]),
      );
      const names = ruleIds(view);
      expect(names).toEqual([...names].sort((a, b) => (a ?? '').localeCompare(b ?? '')));
      const lastRule = [...view.querySelectorAll('[data-rule]')].at(-1) as Element;
      expect(lastRule.compareDocumentPosition(found) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    },
  );

  it('find asks workflowFind 250 ms after typing and shows both groups, each closest first', SLOW, async () => {
    const fake = service({ find: (call) => meaning(call) });
    renderApp(fake.bridge, { screen: 'workflows' });
    const view = await openList();
    await group();
    fireEvent.click(within(view).getByRole('button', { name: FOUND_COPY.findLabel }));
    const field = within(view).getByRole('searchbox', { name: FOUND_COPY.findLabel });
    fireEvent.change(field, { target: { value: 'invoice' } });
    // Not at once: after the person stops typing.
    expect(callsOf(fake, 'workflowFind')).toEqual([]);
    expect(FIND_DEBOUNCE_MS).toBe(250);
    await waitFor(() =>
      expect(callsOf(fake, 'workflowFind')).toEqual([{ kind: 'workflowFind', workspace: 'acme', words: 'invoice' }]),
    );
    await waitFor(() => expect(ruleIds(view)).toEqual(['invoices']));
    const found = await group();
    expect(titles(found)).toEqual(['A supplier invoice comes by mail', 'A client asks for a receipt in #billing']);
    expect(view.querySelector('[data-slot="workflows-group-head"]')?.textContent).toBe('Workflows1');
    // By meaning: no words-only line.
    expect(view.querySelector('[data-slot="find-words-only"]')).toBeNull();
  });

  it('words mode shows its one quiet line for each reason, with no button', SLOW, async () => {
    for (const note of ['not-running', 'no-model', 'not-local'] as const) {
      const fake = service({ find: (call) => meaning(call, note) });
      const shownApp = renderApp(fake.bridge, { screen: 'workflows' });
      const view = await openList();
      await group();
      fireEvent.click(within(view).getByRole('button', { name: FOUND_COPY.findLabel }));
      fireEvent.change(within(view).getByRole('searchbox', { name: FOUND_COPY.findLabel }), {
        target: { value: 'invoice' },
      });
      const line = await waitFor(() => {
        const found = view.querySelector<HTMLElement>('[data-slot="find-words-only"]');
        if (found === null) throw new Error('no line yet');
        return found;
      }, SLOW);
      expect(line.textContent).toBe(FOUND_COPY.wordsOnly[note]);
      expect(line.querySelector('button')).toBeNull();
      expect(titles(view)).toEqual(['A supplier invoice comes by mail']);
      shownApp.unmount();
      cleanup();
    }
    expect(FOUND_COPY.wordsOnly['not-running']).toBe('Matched words only · the local model isn’t running');
  });

  it('a stale find answer is dropped: an older answer arriving after a newer one never replaces it', SLOW, async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fake = service({
      find: async (call) => {
        if (call.words === 'inv') {
          await held;
          return ok({
            kind: 'found',
            mode: 'meaning',
            note: null,
            workflows: [],
            findings: [{ id: ID.bug, near: 0.9 }],
          });
        }
        return meaning(call);
      },
    });
    renderApp(fake.bridge, { screen: 'workflows' });
    const view = await openList();
    await group();
    fireEvent.click(within(view).getByRole('button', { name: FOUND_COPY.findLabel }));
    const field = within(view).getByRole('searchbox', { name: FOUND_COPY.findLabel });
    fireEvent.change(field, { target: { value: 'inv' } });
    await waitFor(() => expect(callsOf(fake, 'workflowFind').map((each) => each.words)).toEqual(['inv']));
    fireEvent.change(field, { target: { value: 'invoice' } });
    await waitFor(() => expect(callsOf(fake, 'workflowFind').map((each) => each.words)).toEqual(['inv', 'invoice']));
    await waitFor(() =>
      expect(titles(view)).toEqual(['A supplier invoice comes by mail', 'A client asks for a receipt in #billing']),
    );
    await act(async () => {
      release();
      await held;
    });
    await act(async () => undefined);
    expect(titles(view)).toEqual(['A supplier invoice comes by mail', 'A client asks for a receipt in #billing']);
  });

  it('only found ones: the group, not the empty page; nothing open reads Choose one', SLOW, async () => {
    const fake = service({ rules: null });
    renderApp(fake.bridge, { screen: 'workflows' });
    const found = await group();
    expect(document.querySelector('[data-slot="page-empty"]')).toBeNull();
    expect(titles(found)).toHaveLength(4);
    expect(found.className).not.toContain('border-t');
    await waitFor(() =>
      expect(document.querySelector('[data-slot="nothing-open"]')?.textContent).toBe(FOUND_COPY.chooseOne),
    );
    // Show offers All and Found by Discover only.
    const view = await openList();
    fireEvent.click(showButton(view));
    const items = await screen.findAllByRole('menuitemcheckbox');
    expect(items.map((each) => (each.textContent ?? '').replace(/\d+$/u, ''))).toEqual(['All', FOUND_COPY.group]);
    // The title's row offers Discover and New, as with workflows.
    expect(screen.getByRole('button', { name: 'New workflow…' })).toBeTruthy();
  });

  it('a made row is not in the group, its count or Show, nor among find’s found ones', SLOW, async () => {
    const made = {
      ...rows()[0],
      id: 'fnd_000000000000a0ff',
      title: env('Made into a workflow already'),
      made: 'supplier-invoices',
    };
    const fake = service({
      kept: () => ok({ kind: 'findings', findings: [...rows(), made] }),
      find: () =>
        ok({
          kind: 'found',
          mode: 'meaning',
          note: null,
          workflows: [],
          findings: [
            { id: made.id, near: 0.9 },
            { id: ID.inv, near: 0.8 },
          ],
        }),
    });
    renderApp(fake.bridge, { screen: 'workflows' });
    const view = await openList();
    const found = await group();
    expect(found.querySelector('[data-slot="found-group-head"]')?.textContent).toBe(`${FOUND_COPY.group}4`);
    expect(row(made.id)).toBeNull();
    expect(titles(found)).not.toContain('Made into a workflow already');
    fireEvent.click(showButton(view));
    const items = await screen.findAllByRole('menuitemcheckbox');
    expect(items.at(-1)?.textContent).toBe(`${FOUND_COPY.group}4`);
    fireEvent.click(items.at(-1) as HTMLElement);
    await waitFor(() => expect(showButton(view).getAttribute('aria-label')).toBe(`Show: ${FOUND_COPY.group}`));
    fireEvent.click(within(view).getByRole('button', { name: FOUND_COPY.findLabel }));
    fireEvent.change(within(view).getByRole('searchbox', { name: FOUND_COPY.findLabel }), {
      target: { value: 'invoice' },
    });
    await waitFor(() => expect(titles(view)).toEqual(['A supplier invoice comes by mail']));
  });

  it('back from the designer, what Discover kept is read again: a finding made meanwhile leaves the group', {
    timeout: 150_000,
  }, async () => {
    // The designer takes the whole tab, while the list's reading is held by the screen around it.
    let madeNow = false;
    const fake = service({
      kept: () =>
        ok({
          kind: 'findings',
          findings: rows().map((each) =>
            madeNow && each.id === ID.inv ? { ...each, made: 'supplier-invoices' } : each,
          ),
        }),
    });
    renderApp(fake.bridge, { screen: 'workflows' });
    await openList();
    await group();
    expect(row(ID.inv)).not.toBeNull();
    const before = callsOf(fake, 'workflowFindingsList').length;
    await newWorkflow('scratch');
    madeNow = true;
    fireEvent.click(await screen.findByRole('button', { name: 'All workflows' }, SLOW));
    await openList();
    const SOON = { timeout: 15_000 };
    await waitFor(() => expect(callsOf(fake, 'workflowFindingsList').length).toBeGreaterThan(before), SOON);
    await waitFor(() => expect(row(ID.inv)).toBeNull(), SOON);
    expect(row(ID.rcpt)).not.toBeNull();
  });

  it('back from the designer, the workflows are read again: one saved there shows without leaving the screen', {
    timeout: 150_000,
  }, async () => {
    // The owner, 2026-12-04: a new workflow showed only after going to another page and back.
    const fake = service();
    renderApp(fake.bridge, { screen: 'workflows' });
    await openList();
    const before = callsOf(fake, 'eventsRules').length;
    await newWorkflow('scratch');
    fireEvent.click(await screen.findByRole('button', { name: 'All workflows' }, SLOW));
    await openList();
    await waitFor(() => expect(callsOf(fake, 'eventsRules').length).toBeGreaterThan(before), { timeout: 15_000 });
  });

  it('the list stands when the findings can’t be read: workflows, no group, no error page', SLOW, async () => {
    const fake = service({ kept: null });
    renderApp(fake.bridge, { screen: 'workflows' });
    const view = await openList();
    await waitFor(() => expect(ruleIds(view).length).toBeGreaterThan(0));
    await waitFor(() => expect(callsOf(fake, 'workflowFindingsList').length).toBeGreaterThan(0));
    await act(async () => undefined);
    expect(document.querySelector('[data-slot="found-group"]')).toBeNull();
    expect(document.querySelector('[data-slot="page-error"]')).toBeNull();
    expect(document.querySelector('[data-slot="page-empty"]')).toBeNull();
  });

  it('opening a New or Found again row clears its mark once it is read', SLOW, async () => {
    const fake = service();
    renderApp(fake.bridge, { screen: 'workflows' });
    await openList();
    await group();
    fireEvent.click(row(ID.stg));
    await waitFor(() =>
      expect(callsOf(fake, 'workflowFindingShow')).toEqual([
        { kind: 'workflowFindingShow', workspace: 'acme', id: ID.stg },
      ]),
    );
    await waitFor(() => expect(row(ID.stg).querySelector('[data-slot="found-mark"]')?.textContent).toBe('Found'));
    expect(
      row(ID.stg).querySelector('button, [aria-current]')?.getAttribute('aria-current') ??
        row(ID.stg).getAttribute('aria-current'),
    ).toBe('true');
    fireEvent.click(row(ID.bug));
    await waitFor(() => expect(row(ID.bug).querySelector('[data-slot="found-mark"]')?.textContent).toBe('Found'));
    // Its page names it, when it was found and where.
    const page = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-slot="found-page"]');
      if (found === null) throw new Error('no page yet');
      return found;
    });
    await waitFor(() =>
      expect(page.querySelector('[data-slot="detail-meta"]')?.textContent).toContain('Found again today'),
    );
  });
});
