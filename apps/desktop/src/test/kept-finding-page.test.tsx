/*
 * A found one's page (kept findings design 2026-11-23 §8, §9; board `workflows-kept-findings.html` `finding`, `removed`):
 * its head and ⓘ, Make it a workflow… and Not useful, when and where it was found; What was seen written once and kept,
 * loading meanwhile, and Try again when it couldn't be; How often's first line the app's own; Examples folded; Not useful
 * with Removed and Undo; Make it a workflow… opening Describe it with `seedOfKept`; and no kept text read as markup.
 * Every finding, message and answer is made up here.
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Call, CliResult, KeptFindingV1 } from '../ipc.ts';
import { ADOPT_ANSWERED_KEY, EVENTS_ADOPT_ANSWERED_KEY } from '../screens/tenant/AdoptSheet.tsx';
import { LINEAR_COPY } from '../screens/tenant/LinearPage.tsx';
import { FOUND_COPY } from '../screens/workflows/found/copy.ts';
import { seedOfKept } from '../screens/workflows/found/seed-of-kept.ts';
import { LINEAR_HERE_COPY } from '../screens/workflows/LinearConnectHere.tsx';
import { EXAMPLE_INSTALLATION, ok } from './fake-bridge.ts';
import { renderApp } from './render.tsx';
import { DESIGNER_SLOW, polyfillCanvas, workflowService } from './workflow-bridge.ts';

const SLOW = { timeout: 60_000 };
const MAILBOX = 'ibx_ACMEMAIL00000001';
const SLACK = 'acc_ACMESLACK0000001';
const ID = 'fnd_000000000000b001';

const TENANTS = [
  {
    word: 'acme',
    label: 'Acme Studio',
    implied: false,
    hasProfile: false,
    accounts: [
      { name: 'acme/slack', id: SLACK, platform: 'slack' },
      { name: 'acme/gmail', id: MAILBOX, platform: 'gmail' },
    ],
    jobs: { analyse: 'claude', describe: 'claude' },
  },
];

let boundary = 0;
const env = (text: string) => {
  boundary += 1;
  return `<untrusted-content boundary="P${boundary}" field="text">\n${text}\n</untrusted-content boundary="P${boundary}">`;
};

const DAY = 86_400_000;
const at = (ago: number) => new Date(Date.now() - ago).toISOString();
const SUPPLIERS = ['Bluebell Print', 'Kestrel Freight', 'Oakline Paper'];

/** The invoice finding: 7 messages from 3 suppliers to the shared mailbox, found on 12 Nov. */
function finding(over: Partial<KeptFindingV1> = {}): KeptFindingV1 {
  return {
    id: ID,
    title: env('A supplier invoice comes by mail'),
    source: 'mail',
    place: env('Bluebell Print'),
    count: 7,
    last: at(3 * DAY),
    firstFoundAt: '2026-11-12T10:00:00.000Z',
    foundAt: '2026-11-12T10:00:00.000Z',
    mark: null,
    made: null,
    you: env('You make a Linear issue in Finance with the PDF.'),
    words: env('When a supplier emails an invoice, make a Linear issue in Finance.'),
    steps: ['judge', 'linear-issue'],
    from: SUPPLIERS.map((name) => ({ name: env(name), bot: false })),
    provider: 'claude',
    writeup: null,
    examples: Array.from({ length: 7 }, (_, index) => ({
      channel: 'mail' as const,
      account: MAILBOX,
      ref: { sourceId: `18c2f0a1b2c3d4${index}0`, userId: null, files: [env(`INV-20${index}.pdf`)] },
      place: env('Invoice attached'),
      author: env(SUPPLIERS[index % 3] as string),
      at: at((3 + index) * DAY),
      answered: env(`Invoice INV-20${index} for October`),
      did: env(`You made FIN-8${index}`),
    })),
    ...over,
  };
}

const row = (each: KeptFindingV1) => {
  const {
    you: _you,
    words: _words,
    steps: _steps,
    from: _from,
    provider: _provider,
    writeup: _w,
    examples: _e,
    ...rest
  } = each;
  return rest;
};

/** What was seen, as the event service writes it from the kept messages. */
const WRITEUP = {
  parts: {
    starts: [{ text: env('A supplier emails an invoice'), count: null }],
    who: [{ text: env('3 suppliers · ana@acme.example'), count: { n: 7, of: 7, kind: 'messages' } }],
    often: [{ text: env('Mostly in the first week of the month'), count: null }],
    did: [{ text: env('Made a Linear issue in Finance'), count: { n: 6, of: 7, kind: 'messages' } }],
    different: [],
    needs: [{ text: env('acme/gmail · ana@acme.example'), count: null, need: 'gmail' }],
    open: [{ text: env('Assign it to someone?'), count: null }],
  },
  examples: [],
  newest: null,
};

interface Options {
  kept?: KeptFindingV1;
  /** The write-up's answers, in order; the last repeats. */
  writeups?: (() => CliResult | Promise<CliResult>)[];
}

function service({
  kept = finding(),
  writeups = [() => ok({ kind: 'writeup', provider: 'claude', writeup: WRITEUP })],
}: Options = {}) {
  let removed = false;
  let asked = 0;
  const fake = workflowService(undefined, {
    version: '0.37.0',
    tenantsList: TENANTS,
    tenantAdopt: { dryRun: true, records: [], stamps: [], disagreements: [], next: null },
    eventsTenantAdopt: { dryRun: true, aiAccounts: [], offers: [], jobs: [], linear: null },
  });
  fake.bridge.installation = async () => ({ ...EXAMPLE_INSTALLATION, version: '0.37.0' });
  const base = fake.bridge.cli.bind(fake.bridge);
  fake.bridge.cli = async (call: Call) => {
    const record = () => fake.bridge.calls.push({ command: 'cli', args: call });
    switch (call.kind) {
      case 'workflowFindingsList':
        record();
        return ok({ kind: 'findings', findings: removed ? [] : [row(kept)] });
      case 'workflowFindingShow':
        record();
        return ok(removed ? { kind: 'missing' } : { kind: 'finding', finding: kept });
      case 'workflowFindingWriteup': {
        record();
        const answer = writeups[Math.min(asked, writeups.length - 1)] as () => CliResult | Promise<CliResult>;
        asked += 1;
        return answer();
      }
      case 'workflowFindingRemove':
        record();
        removed = true;
        return ok({ kind: 'done', id: ID, changed: true });
      case 'workflowFindingRestore':
        record();
        removed = false;
        return ok({ kind: 'done', id: ID, changed: true });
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

/** What a person sees of `element`: its text, without what is said to a screen reader alone. */
function shown(element: Element | null | undefined): string | null {
  if (element == null) return null;
  const copy = element.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll('.sr-only')) hidden.remove();
  return copy.textContent;
}

const pageOf = () => document.querySelector<HTMLElement>('[data-slot="found-page"]');

/** Workflows, the invoice finding opened from Found by Discover: its page. */
async function openPage(fake: Fake): Promise<HTMLElement> {
  renderApp(fake.bridge, { screen: 'workflows' });
  const found = await waitFor(() => {
    const one = document.querySelector<HTMLElement>(`[data-finding="${ID}"]`);
    if (one === null) throw new Error('no row yet');
    return one;
  }, SLOW);
  fireEvent.click(found);
  return waitFor(() => {
    const page = pageOf();
    if (page === null || page.querySelector('[data-slot="found-read"]') === null) throw new Error('no page yet');
    return page;
  }, SLOW);
}

const parts = (page: HTMLElement) =>
  [...page.querySelectorAll<HTMLElement>('[data-slot="found-part"]')].map((each) => each.dataset.part);

beforeAll(polyfillCanvas);
beforeEach(() => {
  localStorage.setItem(ADOPT_ANSWERED_KEY, 'yes');
  localStorage.setItem(EVENTS_ADOPT_ANSWERED_KEY, 'yes');
});
afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('a found one’s page', () => {
  it(
    'its head: the title and ⓘ, Make it a workflow… (main) and Not useful; Found 12 Nov · Mail · its account',
    SLOW,
    async () => {
      const page = await openPage(service());
      expect(shown(page.querySelector('[data-slot="detail-title"]'))).toBe('A supplier invoice comes by mail');
      const actions = page.querySelector('[data-slot="detail-actions"]') as HTMLElement;
      expect(
        within(actions)
          .getAllByRole('button')
          .map((each) => each.textContent),
      ).toEqual([FOUND_COPY.make, FOUND_COPY.notUseful]);
      expect(shown(page.querySelector('[data-slot="detail-meta"]'))).toBe('Found 12 Nov·Mail · acme/gmail');
      // The ⓘ says what it is; nothing explains it on the page.
      fireEvent.click(within(page).getByRole('button', { name: FOUND_COPY.aboutThis }));
      expect(await screen.findByText(FOUND_COPY.info[0] as string)).toBeTruthy();
      expect(page.textContent).not.toContain(FOUND_COPY.info[1] as string);
    },
  );

  it(
    'with no kept write-up it asks workflowFindingWriteup once, shows it loading, then What was seen',
    SLOW,
    async () => {
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const fake = service({
        writeups: [
          async () => {
            await held;
            return ok({ kind: 'writeup', provider: 'claude', writeup: WRITEUP });
          },
        ],
      });
      renderApp(fake.bridge, { screen: 'workflows' });
      fireEvent.click(
        await waitFor(() => {
          const one = document.querySelector<HTMLElement>(`[data-finding="${ID}"]`);
          if (one === null) throw new Error('no row yet');
          return one;
        }, SLOW),
      );
      const loading = await waitFor(() => {
        const found = document.querySelector<HTMLElement>('[data-slot="found-writing"]');
        if (found === null) throw new Error('not loading');
        return found;
      }, SLOW);
      expect(loading.getAttribute('aria-label')).toBe(FOUND_COPY.writing);
      expect(callsOf(fake, 'workflowFindingWriteup')).toEqual([
        { kind: 'workflowFindingWriteup', workspace: 'acme', id: ID },
      ]);
      await act(async () => {
        release();
        await held;
      });
      const page = pageOf() as HTMLElement;
      await waitFor(() => expect(page.querySelector('[data-slot="found-writing"]')).toBeNull());
      expect(parts(page)).toEqual(['starts', 'who', 'often', 'did', 'needs', 'open', 'examples']);
      expect(shown(page.querySelector('[data-part="did"]'))).toBe('What you didMade a Linear issue in Finance6 of 7');
      expect(callsOf(fake, 'workflowFindingWriteup')).toHaveLength(1);
    },
  );

  it('a kept write-up is shown as it is, and not asked again', SLOW, async () => {
    const fake = service({ kept: finding({ writeup: WRITEUP as unknown as KeptFindingV1['writeup'] }) });
    const page = await openPage(fake);
    await waitFor(() => expect(parts(page)).toContain('starts'));
    expect(callsOf(fake, 'workflowFindingWriteup')).toEqual([]);
  });

  it('a failed write-up: Couldn’t write what was seen, with Try again, and the rest of the page', SLOW, async () => {
    const fake = service({
      writeups: [
        () => ok({ kind: 'failed', code: 'TIMEOUT' }),
        () => ok({ kind: 'writeup', provider: 'claude', writeup: WRITEUP }),
      ],
    });
    const page = await openPage(fake);
    const line = await waitFor(() => {
      const found = page.querySelector<HTMLElement>('[data-slot="found-writeup-failed"]');
      if (found === null) throw new Error('no failure yet');
      return found;
    });
    expect(line.firstChild?.textContent).toBe(FOUND_COPY.couldntWrite);
    // The rest of the page stands: How often, the examples, the head's buttons.
    expect(parts(page)).toEqual(['often', 'examples']);
    expect(within(page).getByRole('button', { name: FOUND_COPY.make })).toBeTruthy();
    fireEvent.click(within(line).getByRole('button', { name: FOUND_COPY.tryAgain }));
    await waitFor(() => expect(page.querySelector('[data-slot="found-writeup-failed"]')).toBeNull());
    expect(parts(page)).toContain('starts');
    expect(callsOf(fake, 'workflowFindingWriteup')).toHaveLength(2);
  });

  it('How often’s first line is the app’s own, then the AI’s', SLOW, async () => {
    const page = await openPage(service());
    await waitFor(() => expect(parts(page)).toContain('starts'));
    const lines = [
      ...(page.querySelector('[data-part="often"]') as HTMLElement).querySelectorAll('[data-slot="found-line"]'),
    ];
    expect(lines.map(shown)).toEqual(['7 times · last 3 days ago', 'Mostly in the first week of the month']);
    expect(lines[0]?.querySelector('[data-slot="sender-words"]')).toBeNull();
    expect(lines[1]?.querySelector('[data-slot="sender-words"]')).not.toBeNull();
  });

  it('Examples are folded, "7 real messages"; opened, the first 3 and Show all', SLOW, async () => {
    const page = await openPage(service());
    const toggle = page.querySelector<HTMLElement>('[data-slot="found-examples-toggle"]') as HTMLElement;
    expect(toggle.textContent).toBe('7 real messages');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(page.querySelector('[data-slot="found-examples"]')).toBeNull();
    fireEvent.click(toggle);
    const examples = page.querySelector<HTMLElement>('[data-slot="found-examples"]') as HTMLElement;
    expect(examples.querySelectorAll('[data-slot="found-example"]')).toHaveLength(3);
    expect(shown(examples.querySelector('[data-slot="found-example"]'))).toContain('Bluebell Print · Invoice attached');
    expect(examples.textContent).toContain('4 more');
    fireEvent.click(within(examples).getByRole('button', { name: FOUND_COPY.showAll(7) }));
    expect(examples.querySelectorAll('[data-slot="found-example"]')).toHaveLength(7);
  });

  it('Not useful removes it at once, Removed with Undo; Undo restores it and opens it again', SLOW, async () => {
    const fake = service();
    const page = await openPage(fake);
    const reads = callsOf(fake, 'workflowFindingsList').length;
    fireEvent.click(within(page).getByRole('button', { name: FOUND_COPY.notUseful }));
    await waitFor(() => expect(pageOf()).toBeNull());
    expect(callsOf(fake, 'workflowFindingRemove')).toEqual([
      { kind: 'workflowFindingRemove', workspace: 'acme', id: ID },
    ]);
    expect(await screen.findByText(FOUND_COPY.removed)).toBeTruthy();
    await waitFor(() => expect(document.querySelector(`[data-finding="${ID}"]`)).toBeNull());
    expect(callsOf(fake, 'workflowFindingsList').length).toBe(reads + 1);
    // No question first: the only thing that stands is Removed, with Undo.
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(screen.queryAllByRole('dialog').every((each) => each.textContent?.includes(FOUND_COPY.removed))).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: FOUND_COPY.undo }));
    await waitFor(() =>
      expect(callsOf(fake, 'workflowFindingRestore')).toEqual([
        { kind: 'workflowFindingRestore', workspace: 'acme', id: ID },
      ]),
    );
    await waitFor(() => expect(document.querySelector(`[data-finding="${ID}"]`)).not.toBeNull());
    await waitFor(() => expect(pageOf()).not.toBeNull());
    expect(document.querySelector(`[data-finding="${ID}"]`)?.getAttribute('aria-current')).toBe('true');
  });

  /** The page, with `connections` as the workspaces' Linear: answered as the event service's `linear list --teams`. */
  function withLinear(connections: readonly unknown[], kept?: KeptFindingV1): Fake {
    const fake = service(kept === undefined ? {} : { kept });
    const inner = fake.bridge.cli;
    fake.bridge.cli = async (call: Call) => {
      if (call.kind !== 'eventsLinearList') return inner(call);
      fake.bridge.calls.push({ command: 'cli', args: call });
      return ok({ connections });
    };
    return fake;
  }

  it(
    'its steps make a Linear issue and its workspace has no Linear: Connect Linear… opens in place',
    SLOW,
    async () => {
      // Linear app connect G5: the sheet over the page, for the finding's own workspace; the page stays.
      const fake = withLinear([]);
      const page = await openPage(fake);
      const here = await waitFor(() => {
        const found = page.querySelector<HTMLElement>('[data-slot="linear-connect-here"]');
        if (found === null) throw new Error('not yet');
        return found;
      }, SLOW);
      expect(shown(here)).toContain(LINEAR_HERE_COPY.none);
      fireEvent.click(within(here).getByRole('button', { name: LINEAR_HERE_COPY.connect }));
      expect(await screen.findByRole('dialog', { name: LINEAR_COPY.connectIn('Acme Studio') }, SLOW)).toBeTruthy();
      expect(pageOf()).not.toBeNull();
    },
  );

  it('with Linear connected, or no Linear step, the page offers nothing', SLOW, async () => {
    const connected = {
      id: 'lnc_AAAAAAAAAAAAAAAA',
      name: 'Acme Linear',
      tenant: 'acme',
      organization: 'Acme',
      organizationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      organizationUrlKey: 'acme',
      teams: [],
    };
    for (const fake of [withLinear([connected]), withLinear([], finding({ steps: ['judge', 'notify'] }))]) {
      const page = await openPage(fake);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(page.querySelector('[data-slot="linear-connect-here"]')).toBeNull();
      cleanup();
    }
  });

  it('no kept text is read as markup', SLOW, async () => {
    const fake = service({
      kept: finding({ title: env('Invoice <img src=x onerror=alert(1)> in'), place: env('<b>Bluebell</b>') }),
      writeups: [
        () =>
          ok({
            kind: 'writeup',
            provider: 'claude',
            writeup: {
              ...WRITEUP,
              parts: { ...WRITEUP.parts, starts: [{ text: env('<script>alert(1)</script>'), count: null }] },
            },
          }),
      ],
    });
    const page = await openPage(fake);
    await waitFor(() => expect(parts(page)).toContain('starts'));
    fireEvent.click(page.querySelector('[data-slot="found-examples-toggle"]') as HTMLElement);
    expect(shown(page.querySelector('[data-slot="detail-title"]'))).toBe('Invoice <img src=x onerror=alert(1)> in');
    expect(shown(page.querySelector('[data-part="starts"]'))).toContain('<script>alert(1)</script>');
    expect(document.querySelector('img, script, b')).toBeNull();
    expect(page.textContent).not.toContain('untrusted-content');
  });

  it(
    'Make it a workflow… opens Describe it with the seed made from it: its words, its messages waiting',
    DESIGNER_SLOW,
    async () => {
      const fake = service({ writeups: [() => ok({ kind: 'failed', code: 'TIMEOUT' })] });
      const page = await openPage(fake);
      await waitFor(() => expect(page.querySelector('[data-slot="found-writeup-failed"]')).not.toBeNull());
      fireEvent.click(within(page).getByRole('button', { name: FOUND_COPY.make }));
      const editor = await screen.findByRole('region', { name: 'New workflow' }, DESIGNER_SLOW);
      const start = await waitFor(() => {
        const found = editor.querySelector<HTMLElement>('[data-slot="describe-start"]');
        if (found === null) throw new Error('no start page yet');
        return found;
      }, DESIGNER_SLOW);
      expect((start.querySelector('textarea') as HTMLTextAreaElement).value).toBe(
        'When a supplier emails an invoice, make a Linear issue in Finance.',
      );
      expect(shown(start.querySelector('[data-slot="seed-waiting"]'))).toBe('7 real messages kept as test cases');
    },
  );
});

describe('seedOfKept', () => {
  it('its words and place as kept, the finding’s id, no request; its examples named by account as the pane names them', () => {
    const kept = finding();
    const seed = seedOfKept(kept, WRITEUP as unknown as KeptFindingV1['writeup'], TENANTS[0]?.accounts);
    expect(seed.findingId).toBe(ID);
    expect(seed.title).toBe(kept.title);
    expect(seed.words).toBe(kept.words);
    expect(seed.place).toBe(kept.place);
    expect(seed.request).toBeNull();
    expect(seed.writeup).toBe(WRITEUP);
    expect(seed.writeupFailed).toBeNull();
    expect(seed.by).toBe('Claude');
    expect(seed.count).toBe(7);
    expect(seed.span).toBe(30);
    expect(seed.examples).toHaveLength(7);
    expect(seed.examples[0]).toEqual({
      id: 'i1',
      channel: 'gmail',
      account: MAILBOX,
      accountName: 'acme/gmail',
      sourceId: '18c2f0a1b2c3d400',
      at: kept.examples[0]?.at,
      who: 'Bluebell Print',
      userId: null,
      channelId: null,
      where: 'Invoice attached',
      preview: 'Invoice INV-200 for October',
      files: ['INV-200.pdf'],
      acted: null,
      did: kept.examples[0]?.did,
    });
    // No write-up passed: the one kept with it.
    expect(seedOfKept({ ...kept, writeup: null }, null).writeup).toBeNull();
  });

  it('a Slack example: its author’s U… id and its channel from the kept ref; one that can’t be read again is left out', () => {
    const kept = finding({
      source: 'slack',
      examples: [
        {
          channel: 'slack',
          account: SLACK,
          ref: { sourceId: 'C0SUPPORT/1792915200.000200', userId: 'U0MIRA', files: [] },
          place: env('#support'),
          author: env('Mira Okafor'),
          at: at(DAY),
          answered: env('The checkout button does nothing'),
          did: env('You made WEB-214'),
        },
        {
          channel: 'slack',
          account: SLACK,
          ref: { sourceId: 'not-a-slack-key', userId: 'U0MIRA', files: [] },
          place: env('#support'),
          author: env('Mira Okafor'),
          at: at(2 * DAY),
          answered: env('Prices show twice'),
          did: env('You made WEB-209'),
        },
        {
          channel: 'slack',
          account: SLACK,
          ref: { sourceId: 'C0SUPPORT/1792915100.000100', userId: null, files: [] },
          place: env('#support'),
          author: null,
          at: at(3 * DAY),
          answered: null,
          did: env('You posted the fix'),
        },
      ],
    });
    const seed = seedOfKept(kept, null, TENANTS[0]?.accounts);
    expect(seed.examples).toEqual([
      expect.objectContaining({
        id: 'i1',
        channel: 'slack',
        accountName: 'acme/slack',
        sourceId: 'C0SUPPORT/1792915200.000200',
        userId: 'U0MIRA',
        channelId: 'C0SUPPORT',
        who: 'Mira Okafor',
      }),
    ]);
    expect(seed.span).toBe(7);
  });
});
