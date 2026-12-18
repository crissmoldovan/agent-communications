/*
 * Test cases' From Discover group (hand-over design 2026-11-22 §7, plan X4; board `workflows-discover-handover.html`,
 * states `cases`, `cases-info`, `case`, `ran`): first in the Test pane, its line and ⓘ, its rows newest first with what
 * each should do "from what you did" while proposed, then the flagged ones; That's right and Change clear `proposed`,
 * Set… keeps a flagged one, and Open in Slack or Gmail goes where the message is. The panel on its own, on a fake event
 * service; every person, message and id is made up, and nothing runs, opens or reaches Slack or Gmail. Last, a saved
 * workflow made from a kept finding (kept findings design 2026-11-23 §9), opened again in the editor: its finding's
 * examples not yet cases are kept, then the finding is removed.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { envelope } from '../envelope.ts';
import type { Call, KeptFindingRowV1, KeptFindingV1 } from '../ipc.ts';
import type { AccountsInfo } from '../messages/accounts.ts';
import { sourceLink } from '../screens/MessageStory.tsx';
import { DISCOVER_CASES_COPY as COPY, FORM_COPY, TEST_COPY } from '../screens/workflows/test/copy.ts';
import type { DiscoverExamples, DiscoverKeep } from '../screens/workflows/test/discover-examples.ts';
import type { WorkflowCaseInputV1 } from '../workflows/conversation-types.ts';
import type { DiscoverSeedV1 } from '../workflows/discover-writeup-types.ts';
import { casesService, ran, step, written } from './cases-bridge.ts';
import { BUGS, bugsService, SENTINEL, seedOf, slackExample, ts, WORDS } from './discover-cases.ts';
import { EXAMPLE_INSTALLATION } from './fake-bridge.ts';
import { renderApp } from './render.tsx';
import { renderTestPanel } from './test-panel-harness.tsx';
import { DESIGNER_SLOW, openDesigner, polyfillCanvas } from './workflow-bridge.ts';

beforeAll(polyfillCanvas);

/** A case kept from Discover's message at `at`: proposed to end at the reply, unless `fields` say otherwise. */
function discoverCase(at: number, fields: Partial<WorkflowCaseInputV1> = {}): WorkflowCaseInputV1 {
  const example = slackExample(at);
  const words = WORDS[ts(at)] ?? 'Hello';
  return {
    name: `Mira Okafor · ${words}`.slice(0, 80),
    message: {
      type: 'slack.message.posted',
      from: 'Mira Okafor <U0MIRA001>',
      where: '#support <C0SUPPORT>',
      subject: null,
      text: words,
      attachments: [],
      account: 'acc_slack_acme',
    },
    answers: {},
    realJudges: false,
    expect: { kind: 'ends-at', step: 'reply', through: ['bug', 'shot', 'issue'], proposed: true },
    source: {
      kind: 'real',
      channel: 'slack',
      account: 'acc_slack_acme',
      sourceId: example.sourceId,
      at: example.at,
      from: 'discover',
    },
    ...fields,
  };
}

const KEPT: DiscoverKeep = { kind: 'kept', kept: 0, unread: [], flagged: [], over: 0 };

/** The editor's keeping, as the pane is given it: `state`, and Try again. */
const keepOf = (state: DiscoverKeep, retry: () => void = () => undefined): DiscoverExamples => ({
  state,
  retry,
  offer: [],
});

/** The panel on BUGS with `cases` kept, and Discover's keeping at `state` from `seed`. */
function panel(
  cases: readonly WorkflowCaseInputV1[],
  options: {
    state?: DiscoverKeep;
    retry?: () => void;
    seed?: DiscoverSeedV1 | null;
    run?: NonNullable<Parameters<typeof casesService>[1]>['run'];
  } = {},
) {
  const service = casesService(cases, options.run === undefined ? {} : { run: options.run });
  const rendered = renderTestPanel(service.bridge, BUGS, {
    extra: () => ({
      discover: { examples: keepOf(options.state ?? KEPT, options.retry), seed: options.seed ?? null },
    }),
  });
  return { service, ...rendered };
}

/** The group, once it shows. */
async function group(): Promise<HTMLElement> {
  return waitFor(() => {
    const found = document.querySelector<HTMLElement>('[data-slot="from-discover"]');
    if (found === null) throw new Error('no From Discover group');
    return found;
  });
}

const line = (found: HTMLElement) => found.querySelector('[data-slot="from-discover-line"]')?.textContent ?? '';
const groupRows = (found: HTMLElement) => [...found.querySelectorAll<HTMLElement>('[data-case]')];
const sourceOf = (input: WorkflowCaseInputV1) => (input.source.kind === 'real' ? input.source.sourceId : '');

/** The group's row of the case kept from the message at `at`. */
async function rowAt(found: HTMLElement, service: ReturnType<typeof casesService>, at: number): Promise<HTMLElement> {
  return waitFor(() => {
    const id = service.kept.find((each) => sourceOf(each) === slackExample(at).sourceId)?.id;
    const row = id === undefined ? null : found.querySelector<HTMLElement>(`[data-case="${id}"]`);
    if (row === null) throw new Error(`no row for ${at}`);
    return row;
  });
}

const updates = (service: ReturnType<typeof casesService>) =>
  service.calls('eventsWorkflowCaseUpdate') as Extract<Call, { kind: 'eventsWorkflowCaseUpdate' }>[];

describe('Test cases’ From Discover group', () => {
  it('comes first: its line, its rows newest first, “from what you did” while proposed; the other cases after it', async () => {
    const confirmedOne = discoverCase(2, { expect: { kind: 'ends-at', step: 'reply', through: ['bug'] } });
    const { service, container } = panel([
      written('Written by hand', 'reply'),
      discoverCase(1),
      confirmedOne,
      discoverCase(3),
    ]);
    const found = await group();
    await waitFor(() => expect(groupRows(found)).toHaveLength(3));
    expect(line(found)).toBe(COPY.confirmed(1, 3));
    const order = groupRows(found).map((row) => service.kept.find((each) => each.id === row.dataset.case));
    expect(order.map((each) => (each === undefined ? '' : sourceOf(each)))).toEqual(
      [3, 2, 1].map((at) => slackExample(at).sourceId),
    );
    expect((await rowAt(found, service, 1)).querySelector('[data-slot="case-proposed"]')).not.toBeNull();
    expect((await rowAt(found, service, 2)).querySelector('[data-slot="case-proposed"]')).toBeNull();
    // The written one is outside the group, after it.
    const written1 = [...container.querySelectorAll<HTMLElement>('[data-case]')].find((row) => !found.contains(row));
    expect(written1?.querySelector('[data-slot="case-name"]')?.textContent).toBe('Written by hand');
    expect(found.compareDocumentPosition(written1 as Node) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container.querySelector('[data-slot="case-count"]')?.textContent).toBe('4');
  });

  it('its ⓘ says what these are, and nothing on the page explains them', async () => {
    panel([discoverCase(1)]);
    const found = await group();
    expect(found.textContent).not.toContain(COPY.info[0]);
    fireEvent.click(within(found).getByRole('button', { name: COPY.infoLabel }));
    expect(await screen.findByText(COPY.info[0])).toBeTruthy();
    expect(screen.getByText(COPY.info[2])).toBeTruthy();
  });

  it('while it keeps, it spins and counts; while the draft doesn’t read, it waits; no empty state for either', async () => {
    const keeping = panel([], { state: { kind: 'keeping', done: 2, of: 5 } });
    let found = await group();
    expect(line(found)).toBe(COPY.keeping(2, 5));
    expect(
      found.querySelector('[data-slot="from-discover-line"] [role="status"], [data-slot="from-discover-line"] svg'),
    ).not.toBeNull();
    expect(keeping.container.querySelector('[data-slot="cases-empty"]')).toBeNull();
    keeping.unmount();

    const waiting = panel([], { state: { kind: 'waiting' } });
    found = await group();
    expect(line(found)).toBe(COPY.waiting);
    expect(waiting.container.querySelector('[data-slot="cases-empty"]')).toBeNull();
  });

  it('the ones that couldn’t be read, with Try again, and the ones over 200, each in a line', async () => {
    const retry = vi.fn();
    panel([discoverCase(1)], {
      state: {
        ...KEPT,
        unread: [
          { id: 'i2', why: 'gone' },
          { id: 'i3', why: 'busy' },
        ],
        over: 3,
      },
      retry,
    });
    const found = await group();
    const unread = found.querySelector<HTMLElement>('[data-slot="from-discover-unread"]');
    expect(unread?.textContent).toContain(COPY.unread(2));
    fireEvent.click(within(unread as HTMLElement).getByRole('button', { name: COPY.tryAgain }));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(found.querySelector('[data-slot="from-discover-over"]')?.textContent).toBe(COPY.over(3));
  });

  it('after Run all, its line says how many pass and fail', async () => {
    const { container } = panel([discoverCase(1), discoverCase(2), discoverCase(3)], {
      run: (input) =>
        ran(input.name, [step('reply', 'notify', 'sent')], { passed: !input.message.text.startsWith('Prices') }),
    });
    const found = await group();
    await waitFor(() => expect(groupRows(found)).toHaveLength(3));
    fireEvent.click(within(container).getByRole('button', { name: TEST_COPY.runAll }));
    await waitFor(() => expect(line(found)).toBe(`${COPY.pass(2)} · ${COPY.fail(1)}`));
  });

  it('That’s right keeps what it should do and clears proposed; the row no longer says “from what you did”', async () => {
    const { service } = panel([discoverCase(1)]);
    const found = await group();
    fireEvent.click(await rowAt(found, service, 1));
    const detail = await screen.findByRole('region', { name: COPY.detail });
    expect(detail.querySelector('[data-slot="case-not-confirmed"]')?.textContent).toBe(COPY.notConfirmed);
    fireEvent.click(within(detail).getByRole('button', { name: COPY.thatsRight }));
    await waitFor(() => expect(updates(service)).toHaveLength(1));
    const { input } = updates(service)[0] as Extract<Call, { kind: 'eventsWorkflowCaseUpdate' }>;
    expect(input.expect).toEqual({ kind: 'ends-at', step: 'reply', through: ['bug', 'shot', 'issue'] });
    expect(input.source).toMatchObject({ from: 'discover' });
    // The page was drawn again for the case opened: the group as it is now.
    const now = await group();
    await waitFor(async () =>
      expect((await rowAt(now, service, 1)).querySelector('[data-slot="case-proposed"]')).toBeNull(),
    );
    expect(line(now)).toBe(COPY.confirmed(1, 1));
    expect(
      within(await screen.findByRole('region', { name: COPY.detail })).queryByRole('button', { name: COPY.thatsRight }),
    ).toBeNull();
  });

  it('Change opens the case form, and saving it clears proposed and keeps where it came from', async () => {
    const { service } = panel([discoverCase(3)]);
    const found = await group();
    fireEvent.click(await rowAt(found, service, 3));
    const detail = await screen.findByRole('region', { name: COPY.detail });
    fireEvent.click(within(detail).getByRole('button', { name: COPY.change }));
    const form = await screen.findByRole('region', { name: FORM_COPY.editTitle });
    fireEvent.click(within(form).getByRole('button', { name: FORM_COPY.saveShort }));
    await waitFor(() => expect(updates(service)).toHaveLength(1));
    const { input } = updates(service)[0] as Extract<Call, { kind: 'eventsWorkflowCaseUpdate' }>;
    expect(input.expect).not.toHaveProperty('proposed');
    expect(input.source).toMatchObject({ kind: 'real', from: 'discover', sourceId: slackExample(3).sourceId });
    expect(input.message.text).toBe(WORDS[ts(3)]);
  });

  it('a flagged one says why, isn’t a case, and Set… keeps it once the form is saved', async () => {
    const sam = slackExample(5, { who: 'Sam Lee', userId: 'U0SAM0001' });
    const input = discoverCase(5, {
      name: 'Sam Lee · Posting for Mira: the cart total is off by the shipping',
      message: { ...discoverCase(5).message, from: 'Sam Lee <U0SAM0001>' },
      expect: { kind: 'ends-at', step: 'reply', through: [] },
    });
    const { service } = panel([discoverCase(1)], {
      state: { ...KEPT, kept: 1, flagged: [{ example: sam, input, flag: 'doesnt-start' }] },
    });
    const found = await group();
    expect(line(found)).toBe(`${COPY.confirmed(0, 1)} · ${COPY.flaggedCount['doesnt-start'](1)}`);
    const flaggedRow = await waitFor(() => {
      const row = found.querySelector<HTMLElement>('[data-flagged="doesnt-start"]');
      if (row === null) throw new Error('no flagged row');
      return row;
    });
    expect(flaggedRow.querySelector('[data-slot="case-mark"]')?.textContent).toBe(COPY.flag['doesnt-start']);
    expect(flaggedRow.querySelector('[data-slot="case-expect"]')?.textContent).toBe(COPY.notKept);
    // After the kept ones.
    expect(
      groupRows(found).every((row) => row.compareDocumentPosition(flaggedRow) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);
    fireEvent.click(flaggedRow);
    const detail = await screen.findByRole('region', { name: COPY.detail });
    expect(detail.querySelector('[data-slot="case-should"]')?.textContent).toBe(COPY.notSet);
    expect(detail.querySelector('[data-slot="case-flag-why"]')?.textContent).toBe(COPY.why['doesnt-start']);
    fireEvent.click(within(detail).getByRole('button', { name: COPY.set }));
    const form = await screen.findByRole('region', { name: FORM_COPY.newTitle });
    fireEvent.click(within(form).getByRole('button', { name: FORM_COPY.saveShort }));
    await waitFor(() => expect(service.calls('eventsWorkflowCaseAdd')).toHaveLength(1));
    const added = (service.calls('eventsWorkflowCaseAdd')[0] as Extract<Call, { kind: 'eventsWorkflowCaseAdd' }>).input;
    expect(added.source).toMatchObject({ from: 'discover', sourceId: sam.sourceId });
    expect(added.message.text).toBe(WORDS[ts(5)]);
    const again = await group();
    await waitFor(() => expect(again.querySelector('[data-flagged]')).toBeNull());
    await waitFor(() => expect(groupRows(again)).toHaveLength(2));
  });

  it('the detail: the message and what you did as outside text, where it came from, and Open in Slack', async () => {
    const at = 1;
    const linked = discoverCase(at, {
      source: {
        ...(discoverCase(at).source as Extract<WorkflowCaseInputV1['source'], { kind: 'real' }>),
        sourceId: 'C0123/1792486000.000100',
      },
    });
    const seed = seedOf([
      slackExample(at, {
        sourceId: 'C0123/1792486000.000100',
        did: envelope('Asked for a screenshot first', 'writeup-did'),
      }),
    ]);
    const { service } = panel([linked], { seed });
    const found = await group();
    fireEvent.click(await waitFor(() => groupRows(found)[0] as HTMLElement));
    const detail = await screen.findByRole('region', { name: COPY.detail });
    expect(detail.querySelector('[data-slot="case-text"]')?.textContent).toContain(WORDS[ts(at)]);
    const did = detail.querySelector('[data-slot="case-did"]');
    expect(did?.textContent).toContain('Asked for a screenshot first');
    expect(did?.textContent).not.toContain('untrusted-content');
    const from = detail.querySelector('[data-slot="case-from"]')?.textContent ?? '';
    expect(from).toContain('#support');
    expect(from).toContain('acme/slack');
    expect(from).not.toContain('C0SUPPORT');
    fireEvent.click(within(detail).getByRole('button', { name: /Open in Slack/u }));
    await waitFor(() =>
      expect(service.bridge.calls.filter((call) => call.command === 'openLink').map((call) => call.args)).toEqual([
        'https://app.slack.com/client/T0EXAMPLE/C0123/thread/C0123-1792486000.000100',
      ]),
    );
  });

  it('markup a sender wrote, in a message or a name, is shown as text', async () => {
    const hostile = '<img src=x onerror=alert(1)> the cart is broken';
    const { service, container } = panel([
      discoverCase(1, {
        name: `Mira <b>Okafor</b> · ${hostile}`,
        message: { ...discoverCase(1).message, text: hostile },
      }),
    ]);
    const found = await group();
    fireEvent.click(await rowAt(found, service, 1));
    const detail = await screen.findByRole('region', { name: COPY.detail });
    expect(detail.querySelector('[data-slot="case-text"]')?.textContent).toContain(hostile);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('b')).toBeNull();
  });
});

describe('sourceLink', () => {
  const accounts: AccountsInfo = {
    aliases: new Map(),
    gmailAddresses: new Map([['acc_gmail_acme', 'ana@acme.example']]),
    slackTeams: new Map([['acc_slack_acme', 'T0EXAMPLE']]),
    slackWorkspaces: new Map(),
  };

  it('opens Slack at the message’s thread, and Gmail at the message, in its account', () => {
    expect(sourceLink('slack', 'acc_slack_acme', 'C0123/1792486000.000100', accounts)?.url).toBe(
      'https://app.slack.com/client/T0EXAMPLE/C0123/thread/C0123-1792486000.000100',
    );
    expect(sourceLink('slack', 'acc_slack_acme', 'C0123/1792486000.000100', accounts)?.label).toMatch(/Slack/u);
    expect(sourceLink('gmail', 'acc_gmail_acme', '18c0ffee', accounts)?.url).toBe(
      'https://mail.google.com/mail/?authuser=ana%40acme.example#all/18c0ffee',
    );
    expect(sourceLink('gmail', 'acc_gmail_acme', '18c0ffee', accounts)?.label).toMatch(/Gmail/u);
  });

  it('opens nothing for an account it doesn’t know, or an id not in Slack’s shape', () => {
    expect(sourceLink('slack', 'acc_other', 'C0123/1792486000.000100', accounts)).toBeNull();
    expect(sourceLink('gmail', 'acc_other', '18c0ffee', accounts)).toBeNull();
    expect(sourceLink('slack', 'acc_slack_acme', 'not-a-slack-id', accounts)).toBeNull();
  });
});

describe('a workflow made from a kept finding, opened again (kept findings design 2026-11-23 §9)', () => {
  afterEach(cleanup);

  const FINDING = 'fnd_00000000000000a1';
  const ROW: KeptFindingRowV1 = {
    id: FINDING,
    title: envelope('Mira reports a bug in #support', 'finding-title'),
    source: 'slack',
    place: envelope('#support', 'place'),
    count: 3,
    last: slackExample(3).at,
    firstFoundAt: '2026-10-20T12:00:00.000Z',
    foundAt: '2026-10-20T12:00:00.000Z',
    mark: null,
    made: 'mira-bugs',
  };
  const FOUND: KeptFindingV1 = {
    ...ROW,
    you: envelope('You made a Linear issue in WEB', 'finding-you'),
    words: envelope('When Mira reports a bug in #support, make a Linear issue in WEB.', 'finding-words'),
    steps: ['linear-issue'],
    from: [{ name: envelope('Mira Okafor', 'author'), bot: false }],
    provider: 'claude',
    writeup: null,
    examples: [1, 2, 3].map((at) => ({
      channel: 'slack' as const,
      // The account's id, as the Discover request carried it; the seed names it from the workspace's accounts.
      account: 'acc_slack_acme',
      ref: { sourceId: slackExample(at).sourceId, userId: 'U0MIRA001', files: [] },
      place: envelope('#support', 'place'),
      author: envelope('Mira Okafor', 'author'),
      at: slackExample(at).at,
      answered: envelope(`${SENTINEL} ${at}`, 'answered'),
      did: '',
    })),
  };

  it(
    'opening a workflow whose made finding still exists keeps the examples not yet cases; then none waits, and it goes',
    DESIGNER_SLOW,
    async () => {
      const service = bugsService({
        workflows: [BUGS],
        // The first was kept as a case when the workflow was first saved.
        cases: [{ ...discoverCase(1), ruleId: 'mira-bugs' }],
        fixtures: {
          version: (call: Call) => (call.kind === 'version' && call.product === 'events-daemon' ? '0.37.0' : '0.33.0'),
          tenantsList: [
            {
              word: 'acme',
              label: 'Acme',
              implied: false,
              hasProfile: false,
              accounts: [{ name: 'acme/slack', id: 'acc_slack_acme', platform: 'slack' }],
              jobs: {},
            },
          ],
          workflowFindingsList: { kind: 'findings', findings: [ROW] },
          workflowFindingShow: { kind: 'finding', finding: FOUND },
          workflowFindingRemove: { kind: 'done', id: FINDING, changed: true },
        },
      });
      service.bridge.installation = async () => ({ ...EXAMPLE_INSTALLATION, version: '0.37.0' });
      renderApp(service.bridge, { screen: 'workflows' });
      await openDesigner('mira-bugs');
      const asked = (kind: Call['kind']) => service.asked.filter((call) => call.kind === kind);
      await waitFor(() => expect(asked('workflowFindingRemove')).toHaveLength(1), { timeout: 30_000 });
      // Read here, and by the Workflows list beside it (Found by Discover): each time this workspace's.
      expect(asked('workflowFindingsList').length).toBeGreaterThan(0);
      expect(new Set(asked('workflowFindingsList').map((call) => JSON.stringify(call)))).toEqual(
        new Set([JSON.stringify({ kind: 'workflowFindingsList', workspace: 'acme' })]),
      );
      expect(asked('workflowFindingShow')).toEqual([{ kind: 'workflowFindingShow', workspace: 'acme', id: FINDING }]);
      // Only the two not yet cases were read again, fresh, and kept; the first was not kept twice.
      expect(
        asked('slackThread')
          .map((call) => (call as Extract<Call, { kind: 'slackThread' }>).message)
          .sort(),
      ).toEqual([slackExample(2).sourceId, slackExample(3).sourceId].sort());
      const sources = service.kept
        .filter((each) => each.ruleId === 'mira-bugs')
        .map(sourceOf)
        .sort();
      expect(sources).toEqual([1, 2, 3].map((at) => slackExample(at).sourceId).sort());
      expect(JSON.stringify(service.kept)).not.toContain(SENTINEL);
      expect(asked('workflowFindingRemove')).toEqual([
        { kind: 'workflowFindingRemove', workspace: 'acme', id: FINDING },
      ]);
      // Made already: nothing asks to make it again.
      expect(asked('workflowFindingMade')).toEqual([]);
    },
  );
});
