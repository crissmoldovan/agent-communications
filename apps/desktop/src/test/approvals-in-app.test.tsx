import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IN_APP_COPY } from '../components/ApproveInApp.tsx';
import { COPY } from '../copy.ts';
import type { Bridge, Call, CliResult } from '../ipc.ts';
import { cliKinds, createFakeBridge, EXAMPLE_INSTALLATION, failed } from './fake-bridge.ts';
import { renderApp } from './render.tsx';

const platform = vi.hoisted(() => ({ mac: true }));
vi.mock('../platform.ts', () => ({ isMac: () => platform.mac }));

/*
 * An approval an agent prepared, approved in the app on a Mac (0.37.0, screens rework §8, DA18): Approve reads it back
 * (`approvalShow`) and shows its preview, open; Approve again sends only its id — and a download's place — to Rust,
 * which asks macOS for the device's owner before it answers with the code it kept (the security review of phase 7a,
 * MED-1). The window never has the code, and has no field for one. Off a Mac and with an older CLI, Approve in Terminal
 * stays (DA8). Made-up names only.
 */

const GMAIL = 'ap_7M2K9Q4R8T1V5W3X6Y0Z2A4B6C';
const CHANGE = 'ap_0123456789ABCDEFGHJKMNPQRS';
const SLACK_DOWNLOAD = 'ap_ZZZZZZZZZZZZZZZZZZZZZZZZZZ';

/** A 0.37 install's workspaces: one, Acme Studio, with the fixture's mailbox; All of them is shown. */
const WORKSPACES = {
  version: '0.37.0',
  tenantsList: [
    {
      word: 'acme',
      label: 'Acme Studio',
      implied: false,
      hasProfile: true,
      accounts: [
        { name: 'acme/gmail', id: 'in_01EXAMPLE0000000000000000', platform: 'gmail' },
        { name: 'acme/slack', id: 'acc_01EXAMPLE000000000000001', platform: 'slack' },
      ],
      jobs: {},
    },
  ],
  tenantAdopt: { dryRun: true, records: [], stamps: [], disagreements: [], next: null },
  orgCheck: { organisation: 'acme', state: 'up-to-date', before: [], after: [], drift: [], kept: { sha256: 'a' } },
};

/** The app at `version` on this Mac, with Acme Studio's workspace. */
const at = (version: string, overrides: Partial<Bridge> = {}) =>
  createFakeBridge({ installation: async () => ({ ...EXAMPLE_INSTALLATION, version }), ...overrides }, WORKSPACES);

afterEach(() => {
  platform.mac = true;
});

const main = (): HTMLElement => screen.getByRole('main');

const SLOW = { timeout: 10_000 };

async function pageOf(approvalId: string): Promise<HTMLElement> {
  const row = await waitFor(() => {
    const found = main().querySelector<HTMLElement>(`li[data-approval="${approvalId}"]`);
    if (found === null) throw new Error(`no row for ${approvalId}`);
    return found;
  }, SLOW);
  fireEvent.click(within(row).getByRole('button'));
  return waitFor(() => {
    const found = main().querySelector<HTMLElement>(`[data-slot="approval-page"][data-approval="${approvalId}"]`);
    if (found === null) throw new Error(`no page for ${approvalId}`);
    return found;
  }, SLOW);
}

const cardOn = (page: HTMLElement): HTMLElement => within(page).getByRole('region', { name: /^Approve:/ });

const calls = (bridge: ReturnType<typeof createFakeBridge>, kind: Call['kind']) =>
  bridge.calls.filter((call) => call.command === 'cli' && (call.args as Call).kind === kind).map((call) => call.args);

describe('Approvals in the app on a Mac', () => {
  it('a send is read back and shown, and Approve then asks macOS: the window sends only the id, and never has a code', async () => {
    const bridge = at('0.37.0');
    renderApp(bridge, { screen: 'approvals' });
    const page = await pageOf(GMAIL);
    expect(within(cardOn(page)).queryByRole('button', { name: COPY.approveInTerminal })).toBeNull();
    fireEvent.click(within(cardOn(page)).getByRole('button', { name: 'Approve' }));
    // The preview read back, open; no field for a code, and no code on the page.
    await waitFor(
      () => expect(cardOn(page).querySelector('[data-slot="approve-exact"]')?.textContent).toContain('SEND PREVIEW'),
      SLOW,
    );
    const card = cardOn(page);
    expect(card.querySelector<HTMLDetailsElement>('[data-slot="approve-exact"]')?.open).toBe(true);
    expect(within(card).queryByRole('textbox')).toBeNull();
    expect(page.querySelector('[data-slot="approval-challenge"]')).toBeNull();
    expect(calls(bridge, 'approvalShow')).toEqual([{ kind: 'approvalShow', approver: 'gmail', approvalId: GMAIL }]);
    const before = cliKinds(bridge).filter((kind) => kind === 'approvalsPending').length;
    fireEvent.click(within(card).getByRole('button', { name: 'Approve' }));
    expect(await within(page).findByText(IN_APP_COPY.approved, {}, SLOW)).toBeTruthy();
    expect(calls(bridge, 'approvalAnswer')).toEqual([{ kind: 'approvalAnswer', approvalId: GMAIL }]);
    await waitFor(
      () => expect(cliKinds(bridge).filter((kind) => kind === 'approvalsPending').length).toBeGreaterThan(before),
      SLOW,
    );
    expect(bridge.calls.some((call) => call.command === 'openInTerminal')).toBe(false);
  }, 60_000);

  it('while macOS asks, the card waits and says so; a cancelled prompt says it in one line and Approve stays', async () => {
    let answerNow: (result: CliResult) => void = () => {};
    const answers = at('0.37.0');
    const bridge = at('0.37.0', {
      cli: (call: Call): Promise<CliResult> =>
        call.kind === 'approvalAnswer'
          ? new Promise((resolve) => {
              answerNow = resolve;
            })
          : answers.cli(call),
    });
    renderApp(bridge, { screen: 'approvals' });
    const page = await pageOf(GMAIL);
    fireEvent.click(within(cardOn(page)).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(cardOn(page).querySelector('[data-slot="approve-exact"]')).not.toBeNull(), SLOW);
    fireEvent.click(within(cardOn(page)).getByRole('button', { name: 'Approve' }));
    expect(await within(page).findByText(IN_APP_COPY.confirming, {}, SLOW)).toBeTruthy();
    answerNow(failed('APP_NOT_CONFIRMED', 'Not approved: macOS didn’t confirm it was you.', null, -1));
    expect(await within(page).findByText('Not approved: macOS didn’t confirm it was you.', {}, SLOW)).toBeTruthy();
    expect(within(page).queryByText(IN_APP_COPY.confirming)).toBeNull();
    expect(within(page).queryByText(IN_APP_COPY.approved)).toBeNull();
    // Still the approval's, still waiting: Approve asks again.
    expect((within(cardOn(page)).getByRole('button', { name: 'Approve' }) as HTMLButtonElement).disabled).toBe(false);
  }, 60_000);

  it("a download's question is answered with the place picked, read back from the question", async () => {
    const bridge = at('0.37.0');
    renderApp(bridge, { screen: 'approvals' });
    const page = await pageOf(SLACK_DOWNLOAD);
    fireEvent.click(within(cardOn(page)).getByRole('button', { name: 'Approve' }));
    const place = await within(page).findByRole('radio', { name: new RegExp(IN_APP_COPY.current) }, SLOW);
    expect(calls(bridge, 'approvalShow')).toEqual([
      { kind: 'approvalShow', approver: 'core', approvalId: SLACK_DOWNLOAD },
    ]);
    const card = cardOn(page);
    expect(card.textContent).toContain('/example/home/work/acme-site');
    const approve = within(card).getByRole('button', { name: 'Approve' }) as HTMLButtonElement;
    expect(approve.disabled).toBe(true);
    fireEvent.click(place);
    await waitFor(() => expect(approve.disabled).toBe(false), SLOW);
    fireEvent.click(approve);
    expect(await within(page).findByText(IN_APP_COPY.approved, {}, SLOW)).toBeTruthy();
    expect(calls(bridge, 'approvalAnswer')).toEqual([
      { kind: 'approvalAnswer', approvalId: SLACK_DOWNLOAD, place: { choice: 'current' } },
    ]);
  }, 60_000);

  it('an approval core says can no longer be approved is said, and the list read again', async () => {
    const answers = at('0.37.0');
    const bridge = at('0.37.0', {
      cli: async (call: Call): Promise<CliResult> =>
        call.kind === 'approvalAnswer'
          ? failed('APPROVAL_VOID', 'nothing was sent: the draft changed after the preview was prepared', null, 10)
          : answers.cli(call),
    });
    renderApp(bridge, { screen: 'approvals' });
    const page = await pageOf(GMAIL);
    fireEvent.click(within(cardOn(page)).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(cardOn(page).querySelector('[data-slot="approve-exact"]')).not.toBeNull(), SLOW);
    const before = cliKinds(bridge).filter((kind) => kind === 'approvalsPending').length;
    fireEvent.click(within(cardOn(page)).getByRole('button', { name: 'Approve' }));
    expect(await within(page).findByText(/the draft changed after the preview was prepared/, {}, SLOW)).toBeTruthy();
    await waitFor(
      () => expect(cliKinds(bridge).filter((kind) => kind === 'approvalsPending').length).toBeGreaterThan(before),
      SLOW,
    );
  }, 60_000);

  it('a change and a standing approval an agent prepared are approved through core, by id alone', async () => {
    const STANDING = 'ap_5TANDNG00000000000000000AB';
    const bridge = createFakeBridge(
      { installation: async () => ({ ...EXAMPLE_INSTALLATION, version: '0.37.0' }) },
      {
        ...WORKSPACES,
        approvalsPending: [
          ...(await import('./fixtures/approvals-pending.populated.json')).default,
          {
            approvalId: STANDING,
            kind: 'standing',
            channel: 'slack',
            state: 'pending',
            createdAt: '2026-11-16T09:15:00.000Z',
            expiresAt: '2026-11-16T09:45:00.000Z',
            inboxId: 'acc_01EXAMPLE000000000000001',
          },
        ],
      },
    );
    renderApp(bridge, { screen: 'approvals' });
    for (const id of [CHANGE, STANDING]) {
      const page = await pageOf(id);
      fireEvent.click(within(cardOn(page)).getByRole('button', { name: 'Approve' }));
      await waitFor(() => expect(cardOn(page).querySelector('[data-slot="approve-exact"]')).not.toBeNull(), SLOW);
      fireEvent.click(within(cardOn(page)).getByRole('button', { name: 'Approve' }));
      expect(await within(page).findByText(IN_APP_COPY.approved, {}, SLOW)).toBeTruthy();
    }
    expect(calls(bridge, 'approvalShow')).toEqual([
      { kind: 'approvalShow', approver: 'core', approvalId: CHANGE },
      { kind: 'approvalShow', approver: 'core', approvalId: STANDING },
    ]);
    expect(calls(bridge, 'approvalAnswer')).toEqual([
      { kind: 'approvalAnswer', approvalId: CHANGE },
      { kind: 'approvalAnswer', approvalId: STANDING },
    ]);
  }, 60_000);

  for (const [mac, version] of [
    [false, '0.37.0'],
    [true, '0.36.0'],
  ] as const) {
    it(`${mac ? 'on a Mac' : 'off a Mac'} with core ${version}, Approve in Terminal stays (DA8)`, async () => {
      platform.mac = mac;
      const bridge = at(version);
      renderApp(bridge, { screen: 'approvals' });
      for (const id of [GMAIL, SLACK_DOWNLOAD]) {
        const card = cardOn(await pageOf(id));
        expect(within(card).getByRole('button', { name: COPY.approveInTerminal })).toBeTruthy();
      }
      expect(cliKinds(bridge)).not.toContain('approvalShow');
    }, 60_000);
  }

  it('a title keeps the address and the conversation, names a person only by the name you gave them, and boxes what an outsider named (LOW-3)', async () => {
    const envelope = (text: string, field: string) =>
      `<untrusted-content boundary="N4mes001" field="${field}">\n${text}\n</untrusted-content boundary="N4mes001">`;
    const send = (approvalId: string, to: string) => ({
      approvalId,
      kind: 'send',
      channel: 'gmail',
      state: 'pending',
      createdAt: '2026-11-16T09:12:00.000Z',
      expiresAt: '2026-11-16T09:42:00.000Z',
      inboxId: 'in_01EXAMPLE0000000000000000',
      expect: { to: [envelope(to, 'to')], cc: [], bcc: [], subject: envelope('The figures', 'subject') },
    });
    const LABELLED = 'ap_1111111111111111111111111A';
    const UNLABELLED = 'ap_2222222222222222222222222B';
    const bridge = createFakeBridge(
      { installation: async () => ({ ...EXAMPLE_INSTALLATION, version: '0.37.0' }) },
      {
        ...WORKSPACES,
        approvalsPending: [
          send(LABELLED, 'jo@example.com'),
          send(UNLABELLED, 'sam@example.com'),
          {
            approvalId: CHANGE,
            kind: 'send',
            channel: 'slack',
            state: 'pending',
            createdAt: '2026-11-16T09:15:00.000Z',
            expiresAt: '2026-11-16T09:45:00.000Z',
            inboxId: 'acc_01EXAMPLE000000000000001',
            expect: { to: [envelope('C0GENERAL1', 'to')], cc: [], bcc: [], subject: envelope('reaches 12', 'subject') },
          },
        ],
        searchPeople: {
          people: [
            {
              id: 'p_jo',
              linked: false,
              label: 'Jo Example',
              name: 'Jo Example',
              handles: [{ handle: 'email:jo@example.com', name: 'Jo Example' }],
              count: 3,
              lastAt: 1_763_000_000_000,
              accounts: ['acme/gmail'],
            },
            {
              // No name the person gave: the sender's own display name never stands for the address.
              id: 'p_sam',
              linked: false,
              label: null,
              name: 'Your Bank Security Team',
              handles: [{ handle: 'email:sam@example.com', name: 'Your Bank Security Team' }],
              count: 1,
              lastAt: 1_763_000_000_000,
              accounts: ['acme/gmail'],
            },
          ],
        },
        slackChannels: {
          channels: [{ id: 'C0GENERAL1', name: envelope('general', 'channel'), isIm: false }],
          complete: true,
        },
      },
    );
    renderApp(bridge, { screen: 'approvals' });
    const titleOf = (id: string) =>
      main().querySelector<HTMLElement>(`li[data-approval="${id}"] [data-slot="row-title"]`);
    await waitFor(() => expect(titleOf(LABELLED)?.textContent).toContain('Jo Example'), SLOW);
    expect(titleOf(LABELLED)?.textContent).toContain('jo@example.com');
    expect(titleOf(LABELLED)?.querySelector('[data-slot="from-outside"]')?.textContent).toContain('jo@example.com');
    expect(titleOf(UNLABELLED)?.textContent).toContain('sam@example.com');
    expect(titleOf(UNLABELLED)?.textContent).not.toContain('Your Bank Security Team');
    await waitFor(() => expect(titleOf(CHANGE)?.textContent).toContain('general'), SLOW);
    expect(titleOf(CHANGE)?.textContent).toMatch(/^Post in #/);
    // Slack's name for the conversation stands boxed, as from outside.
    expect(titleOf(CHANGE)?.querySelector('[data-slot="from-outside"]')?.textContent).toContain('general');
    expect(main().textContent).not.toContain('C0GENERAL1');
    expect(calls(bridge, 'slackChannels')).toEqual([
      { kind: 'slackChannels', workspace: 'acme/slack', ids: ['C0GENERAL1'] },
    ]);
  }, 60_000);
});
