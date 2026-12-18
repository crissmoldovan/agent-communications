import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Call, CliResult } from '../ipc.ts';
import { DISCONNECT_COPY } from '../screens/accounts/disconnect.tsx';
import { MOVE_ACCOUNT_COPY, nameAfterMove } from '../screens/accounts/MoveAccountSheet.tsx';
import { TAKE_OUT_COPY } from '../screens/tenant/TakeOutSheet.tsx';
import { TENANT_VIEW_KEY } from '../tenants.ts';
import { createFakeBridge, EXAMPLE_INSTALLATION, type FakeBridge } from './fake-bridge.ts';
import { renderApp } from './render.tsx';

/*
 * Move to… for an account already in a workspace (workspaces design WS3 as the owner changed it on 2026-11-28, WS23;
 * screens rework §4a; board `move-account.html`): the account page's ⋯, the sheet, the approve card answered in the app, and
 * the account opened in its new workspace. All made up: Acme and Northwind are nobody's.
 */

const ACME_GMAIL = 'ibx_ACME';
const ACME_SLACK = 'acc_ACME';
const NORTHWIND_GMAIL = 'ibx_NORTHWIND';
const APPROVAL = 'ap_0123456789ABCDEFGHJKMNPQRS';
const SLOW = { timeout: 30_000 };
const AT_037 = { ...EXAMPLE_INSTALLATION, version: '0.37.0' };

const RULES = [
  { rule_id: 'invoices', version: 2, state: 'active', accountIds: [ACME_SLACK] },
  { rule_id: 'receipts', version: 1, state: 'active', accountIds: [ACME_SLACK, ACME_GMAIL] },
  // A version that no longer runs, and a workflow on another account, stop nothing.
  { rule_id: 'invoices', version: 1, state: 'superseded', accountIds: [ACME_SLACK] },
  { rule_id: 'mail-only', version: 1, state: 'active', accountIds: [ACME_GMAIL] },
];

const inbox = (alias: string, id: string) => ({
  alias,
  id,
  email: `${alias.split('/')[0]}@example.com`,
  health: 'ok',
  sendPolicy: 'chat',
  sendPolicyInherited: true,
  changePolicy: 'chat',
  changePolicyInherited: true,
});

interface Answers {
  /** Whether core has moved acme/slack to northwind, as northwind/slack. */
  moved: boolean;
  /** What `tenantMove` without an approval answers. */
  prepare: CliResult;
  rules: unknown;
  organisation?: string;
}

function machine(over: Partial<Answers> = {}): { bridge: FakeBridge; answers: Answers } {
  const answers: Answers = {
    moved: false,
    prepare: {
      status: 'approvalPending',
      approvalId: APPROVAL,
      preview: 'Move acme/slack to the workspace northwind',
      expiresAt: null,
    },
    rules: RULES,
    ...over,
  };
  const slackName = () => (answers.moved ? 'northwind/slack' : 'acme/slack');
  const tenants = () => [
    {
      word: 'acme',
      label: 'Acme',
      implied: false,
      hasProfile: true,
      accounts: [
        { name: 'acme/gmail', id: ACME_GMAIL, platform: 'gmail' },
        ...(answers.moved ? [] : [{ name: 'acme/slack', id: ACME_SLACK, platform: 'slack' }]),
      ],
      jobs: {},
    },
    {
      word: 'northwind',
      label: 'Northwind',
      implied: false,
      hasProfile: false,
      accounts: [
        { name: 'northwind/gmail', id: NORTHWIND_GMAIL, platform: 'gmail' },
        ...(answers.moved ? [{ name: 'northwind/slack', id: ACME_SLACK, platform: 'slack' }] : []),
      ],
      jobs: {},
    },
    { word: 'personal', label: 'Personal', implied: true, hasProfile: false, accounts: [], jobs: {} },
  ];
  const base = createFakeBridge({ installation: async () => AT_037 }, {
    version: '0.37.0',
    tenantsList: () => tenants(),
    tenantAdopt: { dryRun: true, records: [], stamps: [], disagreements: [], next: null },
    orgCheck: { organisation: 'acme', state: 'up-to-date', before: [], after: [], drift: [], kept: { sha256: 'a' } },
    orgShow: null,
    accounts: (call: Call) => {
      if (call.kind !== 'accounts') return [];
      if (call.product === 'gmail') return [inbox('acme/gmail', ACME_GMAIL), inbox('northwind/gmail', NORTHWIND_GMAIL)];
      if (call.product === 'slack')
        return [
          {
            alias: slackName(),
            accountId: ACME_SLACK,
            workspaceId: 'T0ACME',
            workspaceName: 'Acme Team',
            mode: 'read',
            ...(answers.organisation === undefined ? {} : { organisation: answers.organisation }),
          },
        ];
      return { accounts: [] };
    },
  } as Parameters<typeof createFakeBridge>[1]);
  const bridge = createFakeBridge({
    installation: async () => AT_037,
    cli: async (call: Call): Promise<CliResult> => {
      if (call.kind === 'version') return { status: 'version', version: '0.37.0' };
      if (call.kind === 'eventsRules')
        return answers.rules === 'refused'
          ? { status: 'failed', exit: 1, code: 'TRANSIENT', message: 'the event service is off', hint: null }
          : { status: 'ok', exit: 0, data: answers.rules };
      if (call.kind !== 'tenantMove') return base.cli(call);
      if (call.appApproval === undefined) return answers.prepare;
      answers.moved = true;
      return {
        status: 'ok',
        exit: 0,
        data: {
          account: 'acme/slack',
          word: 'northwind',
          label: 'Northwind',
          name: 'northwind/slack',
          from: 'acme',
          stopped: ['invoices', 'receipts'],
        },
      };
    },
    revokePreview: async () => ({ status: 'ok', exit: 0, data: {} }),
  });
  return { bridge, answers };
}

function callsOf(bridge: FakeBridge, kind: Call['kind']): Call[] {
  return bridge.calls
    .filter(({ command }) => command === 'cli')
    .map(({ args }) => args as Call)
    .filter((call) => call.kind === kind);
}

async function accountRow(account: string): Promise<HTMLElement> {
  return waitFor(() => {
    const found = document.querySelector<HTMLElement>(`[data-account="${account}"] button`);
    if (found === null) throw new Error(`no item for ${account}`);
    return found;
  }, SLOW);
}

/** Opens acme's Accounts, then `account`'s page, then its ⋯. */
async function openMenu(bridge: FakeBridge, account = 'acme/slack'): Promise<HTMLElement[]> {
  localStorage.setItem(TENANT_VIEW_KEY, 'acme');
  renderApp(bridge, { screen: 'workspace' });
  fireEvent.click(await accountRow(account));
  const page = await screen.findByRole('region', { name: account }, SLOW);
  fireEvent.click(within(page).getByRole('button', { name: /^More for / }));
  return screen.findAllByRole('menuitem', {}, SLOW);
}

async function openSheet(bridge: FakeBridge): Promise<HTMLElement> {
  await openMenu(bridge);
  fireEvent.click(screen.getByRole('menuitem', { name: MOVE_ACCOUNT_COPY.action }));
  return screen.findByRole('dialog', { name: MOVE_ACCOUNT_COPY.title('Acme Team') }, SLOW);
}

beforeEach(() => {
  localStorage.clear();
});

describe('Move to… for an account in a workspace', () => {
  it('names it as Add an account would: the new word, and the next free number', () => {
    expect(nameAfterMove('acme/slack-2', 'globex', new Set())).toBe('globex/slack');
    expect(nameAfterMove('acme/slack-2', 'globex', new Set(['globex/slack', 'globex/slack-2']))).toBe('globex/slack-3');
    expect(nameAfterMove('acme/gmail', 'acme', new Set())).toBe('acme/gmail');
    expect(nameAfterMove('work', 'globex', new Set())).toBe('work');
  });

  it('is in ⋯ above Disconnect…', SLOW, async () => {
    const { bridge } = machine();
    const items = await openMenu(bridge);
    const words = items.map((item) => item.textContent);
    expect(words.indexOf(MOVE_ACCOUNT_COPY.action)).toBeGreaterThan(-1);
    expect(words.indexOf(MOVE_ACCOUNT_COPY.action)).toBe(words.indexOf(DISCONNECT_COPY.action) - 1);
  });

  it(
    'the sheet says where, the new name, what goes and every workflow that stops, and prepares nothing',
    SLOW,
    async () => {
      const { bridge } = machine();
      const sheet = await openSheet(bridge);
      const radios = within(sheet).getAllByRole('radio');
      expect(radios.map((radio) => radio.textContent)).toEqual(['Northwind', 'Personal']);
      expect(radios[0]?.getAttribute('aria-checked')).toBe('true');
      const name = sheet.querySelector('[data-slot="move-name"]');
      expect(name?.textContent).toContain('acme/slack');
      expect(name?.textContent).toContain('northwind/slack');
      expect(within(sheet).getByRole('list', { name: MOVE_ACCOUNT_COPY.goes }).textContent).toContain(
        MOVE_ACCOUNT_COPY.signInSub,
      );
      await waitFor(() => expect(sheet.querySelector('[data-stopping="invoices"]')).not.toBeNull());
      expect(sheet.querySelector('[data-stopping="receipts"]')).not.toBeNull();
      expect(sheet.querySelector('[data-stopping="mail-only"]')).toBeNull();
      expect(within(sheet).getAllByText(MOVE_ACCOUNT_COPY.line)).toHaveLength(2);
      // Personal picked: its name takes Personal's word.
      fireEvent.click(within(sheet).getByRole('radio', { name: 'Personal' }));
      expect(sheet.querySelector('[data-slot="move-name"]')?.textContent).toContain('personal/slack');
      expect(within(sheet).getByRole('button', { name: MOVE_ACCOUNT_COPY.moveStop(2) })).toBeTruthy();
      expect(callsOf(bridge, 'tenantMove')).toEqual([]);
      // Keep it in Acme closes it, and nothing was prepared.
      fireEvent.click(within(sheet).getByRole('button', { name: MOVE_ACCOUNT_COPY.keep('Acme') }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(callsOf(bridge, 'tenantMove')).toEqual([]);
    },
  );

  it(
    'Move it prepares core’s move; Approve answers it in the app, and its new workspace opens it with what stopped',
    SLOW,
    async () => {
      const { bridge } = machine();
      const sheet = await openSheet(bridge);
      const go = await within(sheet).findByRole('button', { name: MOVE_ACCOUNT_COPY.moveStop(2) }, SLOW);
      fireEvent.click(go);
      // The approve card (J2): what moves, Now → After, the stops, and core's own preview folded.
      expect(
        await within(sheet).findByText(`Approve: ${MOVE_ACCOUNT_COPY.approveWhat('Acme Team', 'Northwind')}`),
      ).toBeTruthy();
      expect(within(sheet).getByText('Move acme/slack to the workspace northwind')).toBeTruthy();
      expect(within(sheet).getByText(MOVE_ACCOUNT_COPY.stopsCount(2))).toBeTruthy();
      expect(callsOf(bridge, 'tenantMove')).toEqual([{ kind: 'tenantMove', account: 'acme/slack', word: 'northwind' }]);
      fireEvent.click(within(sheet).getByRole('button', { name: MOVE_ACCOUNT_COPY.approve }));
      await waitFor(() =>
        expect(callsOf(bridge, 'tenantMove')).toEqual([
          { kind: 'tenantMove', account: 'acme/slack', word: 'northwind' },
          { kind: 'tenantMove', account: 'acme/slack', word: 'northwind', appApproval: APPROVAL },
        ]),
      );
      // The switcher moves to Northwind, its page opens there under its new name, and one line says what stopped.
      expect(await screen.findByRole('heading', { level: 1, name: 'Northwind' }, SLOW)).toBeTruthy();
      const page = await screen.findByRole('region', { name: 'northwind/slack' }, SLOW);
      expect(within(page).getByRole('status').textContent).toBe(
        MOVE_ACCOUNT_COPY.movedStopped('Acme Team', 'Northwind', ['invoices', 'receipts']),
      );
      expect(document.querySelector('[data-account="acme/slack"]')).toBeNull();
    },
  );

  it('what would stop could not be read: it says so, and Move it is off', SLOW, async () => {
    const { bridge } = machine({ rules: 'refused' });
    const sheet = await openSheet(bridge);
    expect(await within(sheet).findByText(TAKE_OUT_COPY.couldNotList, {}, SLOW)).toBeTruthy();
    expect((within(sheet).getByRole('button', { name: MOVE_ACCOUNT_COPY.move }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(callsOf(bridge, 'tenantMove')).toEqual([]);
  });

  it('no workflow watches it: nothing stops, and the button is Move it', SLOW, async () => {
    const { bridge } = machine({ rules: [] });
    const sheet = await openSheet(bridge);
    expect(await within(sheet).findByText(TAKE_OUT_COPY.nothingStops, {}, SLOW)).toBeTruthy();
    expect((within(sheet).getByRole('button', { name: MOVE_ACCOUNT_COPY.move }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it('an account on an organisation’s app stays, with one line, and nothing to press but Close', SLOW, async () => {
    const { bridge } = machine({ organisation: 'acme' });
    await openMenu(bridge);
    fireEvent.click(screen.getByRole('menuitem', { name: MOVE_ACCOUNT_COPY.action }));
    const sheet = await screen.findByRole('dialog', { name: MOVE_ACCOUNT_COPY.titleStays('Acme Team') }, SLOW);
    expect(sheet.querySelector('[data-slot="move-refused"]')?.textContent).toContain(
      MOVE_ACCOUNT_COPY.orgApp(MOVE_ACCOUNT_COPY.slackApp('Acme'), 'Acme'),
    );
    expect(within(sheet).queryByRole('radio')).toBeNull();
    expect(within(sheet).queryByRole('button', { name: MOVE_ACCOUNT_COPY.move })).toBeNull();
    fireEvent.click(within(sheet).getByRole('button', { name: MOVE_ACCOUNT_COPY.close }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(callsOf(bridge, 'eventsRules')).toEqual([]);
    expect(callsOf(bridge, 'tenantMove')).toEqual([]);
  });

  it('refused by core as it is prepared: the sheet says nothing was moved, in core’s words', SLOW, async () => {
    const { bridge } = machine({
      prepare: {
        status: 'failed',
        exit: 64,
        code: 'USAGE',
        message: 'a mailbox or account stays in its workspace',
        hint: null,
      },
    });
    const sheet = await openSheet(bridge);
    fireEvent.click(await within(sheet).findByRole('button', { name: MOVE_ACCOUNT_COPY.moveStop(2) }, SLOW));
    expect(
      await within(sheet).findByText(
        MOVE_ACCOUNT_COPY.notMoved('a mailbox or account stays in its workspace'),
        {},
        SLOW,
      ),
    ).toBeTruthy();
  });
});
