/*
 * The preflight in Approvals, and what a take gives (design 2026-11-06-workspaces WS36; board `SendPreflight`; screens
 * rework design J2): a send raised because the session is working on another workspace's message asks core's line as its
 * approve card's question first, and its way on is Approve in Terminal, once ticked. Any other card asks nothing. All made up: acme and northwind are nobody's.
 */
import { readFileSync } from 'node:fs';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { APPROVAL_COPY, PREFLIGHT_COPY } from '../components/ApprovalCard.tsx';
import { TAKING_COPY, TAKING_ROW_COPY } from '../components/TakingSettings.tsx';
import { COPY } from '../copy.ts';
import type { Call } from '../ipc.ts';
import { ACCOUNT_PAGE_COPY } from '../screens/accounts/AccountPage.tsx';
import { ADOPT_ANSWERED_KEY, EVENTS_ADOPT_ANSWERED_KEY } from '../screens/tenant/AdoptSheet.tsx';
import { TENANT_VIEW_KEY } from '../tenants.ts';
import { createFakeBridge, EXAMPLE_INSTALLATION, type FakeBridge } from './fake-bridge.ts';
import takingFixture from './fixtures/taking.json';
import { renderApp } from './render.tsx';

const SLOW = { timeout: 30_000 };
const ID = 'ap_7M2K9Q4R8T1V5W3X6Y0Z2A4B6C';
const LINE = 'This session is working on a message in acme. This would send from northwind/gmail, in northwind.';
/** The board's tick, word for word. */
const TICK = 'Yes, send this from northwind/gmail, even though the session is working on acme.';
/** The folder of the session that prepared it, as core gives it to the app: the home as `~`. */
const FOLDER = '~/work/acme/site';

const envelope = (field: string, value: string) =>
  `<untrusted-content boundary="Q1w2E3r4" field="${field}">\n${value}\n</untrusted-content boundary="Q1w2E3r4">`;

const APPROVAL = {
  id: ID,
  approvalId: ID,
  kind: 'send',
  channel: 'gmail',
  state: 'pending',
  claimable: false,
  createdAt: '2026-11-06T09:12:00.000Z',
  expiresAt: '2026-11-06T09:42:00.000Z',
  inboxId: 'ibx_NORTHWIND',
  expect: {
    to: [envelope('to', 'client@example.com')],
    cc: [],
    bcc: [],
    subject: envelope('subject', 'March invoice'),
  },
};

const TENANTS = [
  { word: 'acme', label: 'Acme', implied: false, hasProfile: false, accounts: [], jobs: {} },
  {
    word: 'northwind',
    label: 'northwind',
    implied: true,
    hasProfile: false,
    accounts: [{ name: 'northwind/gmail', id: 'ibx_NORTHWIND', platform: 'gmail' }],
    jobs: {},
  },
];

function bridgeWith(approval: Record<string, unknown>): FakeBridge {
  return createFakeBridge({ installation: async () => ({ ...EXAMPLE_INSTALLATION, version: '0.37.0' }) }, {
    tenantsList: TENANTS,
    tenantAdopt: { dryRun: true, records: [], stamps: [], disagreements: [], next: null },
    approvalsPending: [approval],
    accounts: [],
  } as Parameters<typeof createFakeBridge>[1]);
}

/** The approval's page, opened from its row, and its approve card (J2). */
async function pageOf(): Promise<{ page: HTMLElement; card: HTMLElement }> {
  const row = await waitFor(() => {
    const found = document.querySelector<HTMLElement>(`li[data-approval="${ID}"]`);
    if (found === null) throw new Error('no row');
    return found;
  }, SLOW);
  fireEvent.click(within(row).getByRole('button'));
  const page = await waitFor(() => {
    const found = document.querySelector<HTMLElement>(`[data-slot="approval-page"][data-approval="${ID}"]`);
    if (found === null) throw new Error('no page');
    return found;
  });
  return { page, card: within(page).getByRole('region', { name: /^Approve:/ }) };
}

/** The approval's quiet line under its title. */
const metaOf = (page: HTMLElement): string => page.querySelector('[data-slot="detail-meta"]')?.textContent ?? '';

beforeEach(() => {
  localStorage.removeItem(TENANT_VIEW_KEY);
  localStorage.setItem(ADOPT_ANSWERED_KEY, 'yes');
  localStorage.setItem(EVENTS_ADOPT_ANSWERED_KEY, 'yes');
});

describe('a send from another workspace, in Approvals', () => {
  it('the card asks its question first, and Approve in Terminal waits for the tick', SLOW, async () => {
    const bridge = bridgeWith({ ...APPROVAL, otherWorkspaceLine: LINE });
    renderApp(bridge, { screen: 'approvals' });
    const { page, card } = await pageOf();
    // The row and the page say it is from another workspace, as a dot and a word.
    expect(document.querySelector(`li[data-approval="${ID}"] [data-slot="status-mark"]`)?.textContent).toBe(
      APPROVAL_COPY.otherWorkspace,
    );
    expect(metaOf(page)).toContain(APPROVAL_COPY.otherWorkspace);
    const question = card.querySelector<HTMLElement>('[data-slot="approve-question"]');
    expect(question?.textContent).toContain(LINE);
    // It comes first: before every line of what it sends.
    const lines = card.querySelector<HTMLElement>('[data-slot="approve-lines"]') as HTMLElement;
    expect(question?.compareDocumentPosition(lines)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    // From names the account it sends from, by its name in the workspaces.
    await waitFor(() => expect(lines.textContent).toContain('northwind/gmail'));
    expect(within(lines).getByText(APPROVAL_COPY.from)).toBeTruthy();
    // No session folder from core: nothing said of it.
    expect(metaOf(page)).not.toContain('asked by');
    const approve = within(card).getByRole('button', { name: COPY.approveInTerminal }) as HTMLButtonElement;
    expect(approve.disabled).toBe(true);
    // The tick says what it agrees to, as the board words it.
    expect(PREFLIGHT_COPY.agree('northwind/gmail', 'acme')).toBe(TICK);
    fireEvent.click(within(card).getByRole('checkbox', { name: TICK }));
    await waitFor(() => expect(approve.disabled).toBe(false));
    fireEvent.click(approve);
    await waitFor(() =>
      expect(bridge.calls.filter((call) => call.command === 'openInTerminal').map((call) => call.args)).toEqual([
        { kind: 'approve', product: 'gmail', approvalId: ID },
      ]),
    );
    // The app approves nothing itself.
    expect(bridge.calls.some((call) => call.command === 'cli' && (call.args as Call).kind === 'approvalRevoke')).toBe(
      false,
    );
  });

  it('what it says comes after the lines, as a sender may have written it: as text', SLOW, async () => {
    const says = 'Hello, here is the March invoice you asked for. <b>Let me know</b> if anything looks wrong.';
    renderApp(bridgeWith({ ...APPROVAL, otherWorkspaceLine: LINE, bodyExcerpt: envelope('body', says) }), {
      screen: 'approvals',
    });
    const { card } = await pageOf();
    const block = card.querySelector<HTMLElement>('[data-slot="approve-body"]');
    expect(block).not.toBeNull();
    expect(block?.querySelector('[data-slot="sender-words"]')?.textContent).toContain(says);
    expect(block?.querySelector('b')).toBeNull();
    expect(block?.textContent).not.toContain('untrusted-content');
    // Below what it is sent from and to.
    const subject = within(card).getByText('March invoice');
    expect(subject.compareDocumentPosition(block as HTMLElement)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('the session core names is on the quiet line under the title', SLOW, async () => {
    renderApp(bridgeWith({ ...APPROVAL, otherWorkspaceLine: LINE, sessionFolder: FOLDER }), { screen: 'approvals' });
    const { page } = await pageOf();
    expect(metaOf(page)).toContain(APPROVAL_COPY.askedBy(FOLDER));
    // The words are the session's, never the window's.
    expect(page.textContent?.toLowerCase()).not.toContain('window');
  });

  it('a session core can’t name, or a folder in a shape it never sends, is not said', SLOW, async () => {
    for (const sessionFolder of [null, '', { folder: FOLDER }]) {
      const { unmount } = renderApp(bridgeWith({ ...APPROVAL, otherWorkspaceLine: LINE, sessionFolder }), {
        screen: 'approvals',
      });
      const { page } = await pageOf();
      expect(page.textContent).not.toContain(FOLDER);
      expect(metaOf(page)).not.toContain('asked by');
      unmount();
    }
  });

  it('with messages in two workspaces, the tick names both, as core lists them', SLOW, async () => {
    const two =
      'This session is working on messages in acme and zeta. This would send from northwind/gmail, in northwind.';
    renderApp(bridgeWith({ ...APPROVAL, otherWorkspaceLine: two }), { screen: 'approvals' });
    const { card } = await pageOf();
    expect(
      within(card).getByRole('checkbox', {
        name: 'Yes, send this from northwind/gmail, even though the session is working on acme and zeta.',
      }),
    ).toBeTruthy();
  });

  it('a line that names no workspace keeps the plain tick', SLOW, async () => {
    const cannotTell =
      "Agent Comms can't tell which session this is, and a message of another workspace was handed to a session on this computer, so this send needs your yes.";
    renderApp(bridgeWith({ ...APPROVAL, otherWorkspaceLine: cannotTell }), { screen: 'approvals' });
    const { card } = await pageOf();
    const approve = within(card).getByRole('button', { name: COPY.approveInTerminal }) as HTMLButtonElement;
    expect(approve.disabled).toBe(true);
    fireEvent.click(within(card).getByRole('checkbox', { name: PREFLIGHT_COPY.agreeAnyway }));
    await waitFor(() => expect(approve.disabled).toBe(false));
  });

  it('Turn down needs no tick', SLOW, async () => {
    renderApp(bridgeWith({ ...APPROVAL, otherWorkspaceLine: LINE }), { screen: 'approvals' });
    const { card } = await pageOf();
    expect((within(card).getByRole('button', { name: APPROVAL_COPY.turnDown }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it('a matching send asks no question', SLOW, async () => {
    renderApp(bridgeWith({ ...APPROVAL, sessionFolder: FOLDER }), { screen: 'approvals' });
    const { card } = await pageOf();
    expect(card.querySelector('[data-slot="approve-question"]')).toBeNull();
    expect(within(card).queryByRole('checkbox')).toBeNull();
    expect(card.querySelector('[data-slot="approve-body"]')).toBeNull();
    expect((within(card).getByRole('button', { name: COPY.approveInTerminal }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it('the board says what core says', () => {
    // Vitest runs from the app's folder.
    const repo = `${process.cwd()}/../../`;
    const board = readFileSync(`${repo}docs/prototypes/2026-11-06-workspaces/SendPreflight.dc.html`, 'utf8');
    const core = readFileSync(`${repo}packages/core/src/take-flow.ts`, 'utf8');
    expect(board).toContain(LINE);
    expect(board).toContain(TICK);
    expect(board).toContain(`<dt>${PREFLIGHT_COPY.session}</dt><dd>${FOLDER}</dd>`);
    expect(core).toContain(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: core's own template, read as words.
      "`This session is working on ${held.length === 1 ? 'a message' : 'messages'} in ${named}. This would send from ${account.name}, in ${sendsIn}.`",
    );
  });
});

describe('what a take gives', () => {
  function takingBridge(): FakeBridge {
    return createFakeBridge({ installation: async () => ({ ...EXAMPLE_INSTALLATION, version: '0.35.0' }) }, {
      version: '0.35.0',
      taking: takingFixture,
    } as Parameters<typeof createFakeBridge>[1]);
  }

  it('the account’s page says in plain words what requiring a take gives, in its part’s help', SLOW, async () => {
    renderApp(takingBridge(), { screen: 'workspace' });
    const list = await screen.findByRole('region', { name: 'Accounts' }, SLOW);
    fireEvent.click(
      await waitFor(() => {
        const row = list.querySelector<HTMLElement>('[data-account="example/resend"] button');
        if (row === null) throw new Error('no row');
        return row;
      }, SLOW),
    );
    const page = await screen.findByRole('region', { name: 'example/resend' }, SLOW);
    // A part of its own among the page's tabs (sub-navigation design, board `Account`; N14).
    const rail = within(page).getByRole('tablist', { name: ACCOUNT_PAGE_COPY.rail });
    fireEvent.click(within(rail).getByRole('tab', { name: /^Taking/ }));
    const section = await within(page).findByRole('region', { name: TAKING_COPY.title }, SLOW);
    await within(section).findByRole('switch', { name: TAKING_COPY.must }, SLOW);
    // Not a line under the switch (screen text design T1): How it works, beside the part's name, says it.
    expect(page.querySelector('[data-slot="take-gives"]')).toBeNull();
    expect(section.textContent).not.toContain(TAKING_COPY.gives);
    fireEvent.click(within(section).getByRole('button', { name: TAKING_ROW_COPY.help }));
    const help = await screen.findByRole('dialog', { name: TAKING_COPY.howItWorks }, SLOW);
    expect(within(help).getByText(TAKING_COPY.gives)).toBeTruthy();
    expect(TAKING_COPY.gives).toContain('Off unless you turn it on');
    expect(TAKING_COPY.gives).toContain('another workspace');
    fireEvent.keyDown(help, { key: 'Escape' });
    // It stays off: `required` here is the account's own, and nothing turned it on.
    expect(within(page).getByRole('switch', { name: TAKING_COPY.must }).getAttribute('aria-checked')).toBe('false');
  });
});
