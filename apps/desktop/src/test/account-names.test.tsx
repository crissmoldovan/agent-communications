/*
 * Accounts named by who they are (design 2026-11-10-account-names; board `AccountIdentity`): each kind's row named by its
 * identity, the details sheet with Rename… and the way back, Claude's and Codex's native sign-ins, the checks after Sign
 * in…, and an older release that sends none of it. All made up: Mira Lane, Northwind and Larkspur are nobody's, and each
 * identity is invented.
 */
import { act, cleanup, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Call, CliResult } from '../ipc.ts';
import { ACCOUNTS_COPY } from '../screens/Accounts.tsx';
import { DETAILS_COPY } from '../screens/accounts/AccountDetails.tsx';
import { SHOWN_NAME_COPY } from '../screens/accounts/shown-name.ts';
import { ADOPT_ANSWERED_KEY, EVENTS_ADOPT_ANSWERED_KEY } from '../screens/tenant/AdoptSheet.tsx';
import { AI_ACCOUNTS_COPY } from '../screens/tenant/AiAccounts.tsx';
import { LINEAR_COPY } from '../screens/tenant/LinearPage.tsx';
import {
  SIGN_IN_CHECK_EVERY_MS,
  SIGN_IN_CHECK_FOR_MS,
  useCheckUntilSignedIn,
} from '../screens/tenant/use-ai-accounts.ts';
import { TENANT_VIEW_KEY } from '../tenants.ts';
import { createFakeBridge, EXAMPLE_INSTALLATION, type FakeBridge, FIXTURES, failed } from './fake-bridge.ts';
import { renderApp } from './render.tsx';

const platform = vi.hoisted(() => ({ mac: true }));
vi.mock('../platform.ts', () => ({ isMac: () => platform.mac }));

const SLOW = { timeout: 30_000 };
const AT_037 = { ...EXAMPLE_INSTALLATION, version: '0.37.0' };

const TENANTS = [
  {
    word: 'cue',
    label: 'cue',
    implied: false,
    hasProfile: false,
    accounts: [
      { name: 'cue/gmail', id: 'ibx_CUE', platform: 'gmail' },
      { name: 'cue/slack', id: 'acc_CUE_SLACK', platform: 'slack' },
      { name: 'cue/resend', id: 'acc_CUE_RESEND', platform: 'resend' },
      { name: 'cue/whatsapp', id: 'acc_CUE_WHATSAPP', platform: 'whatsapp' },
    ],
    jobs: {},
  },
  {
    word: 'rgc',
    label: 'rgc',
    implied: false,
    hasProfile: false,
    accounts: [
      { name: 'rgc/gmail', id: 'ibx_RGC', platform: 'gmail' },
      { name: 'rgc/resend', id: 'acc_RGC_RESEND', platform: 'resend' },
    ],
    jobs: {},
  },
  { word: 'personal', label: 'Personal', implied: true, hasProfile: false, accounts: [], jobs: {} },
];

const inbox = (alias: string, email: string) => ({
  alias,
  email,
  health: 'ok',
  sendPolicy: 'chat',
  sendPolicyInherited: true,
  changePolicy: 'chat',
  changePolicyInherited: true,
});

const resend = (name: string, more: Record<string, unknown>) => ({
  name,
  mode: 'send',
  sendPolicy: 'chat',
  sendPolicyFrom: 'default',
  changePolicy: 'chat',
  changePolicyFrom: 'default',
  guarantee: 'none',
  ...more,
});

/** Each channel's list as this release gives it, with who each account is; `older` leaves every new field out. */
function accountsOf(older: boolean) {
  return (call: Call) => {
    if (call.kind !== 'accounts') return [];
    if (call.product === 'gmail')
      return [inbox('cue/gmail', 'mira@northwind.example'), inbox('rgc/gmail', 'billing@larkspur.example')];
    if (call.product === 'slack')
      return [
        {
          alias: 'cue/slack',
          workspaceName: 'Northwind',
          mode: 'send',
          ...(older ? {} : { you: 'Mira Lane' }),
        },
      ];
    return {
      accounts: [
        resend('cue/resend', older ? {} : { domains: ['mail.northwind.example'], keyAccess: 'full' }),
        resend('rgc/resend', older ? {} : { keyAccess: 'sending' }),
      ],
    };
  };
}

function whatsappOf(older: boolean) {
  const shared = FIXTURES.doctor as (call: Call) => unknown;
  return (call: Call) =>
    call.kind === 'doctor' && call.product === 'whatsapp'
      ? { accounts: [{ account: 'cue/whatsapp', access: { state: 'readable' }, ...(older ? {} : { app: 'mac' }) }] }
      : shared(call);
}

type Entry = { kind: string; id: string; label: string; identity?: string };

/** Core's names, kept as core keeps them: set and reset change what the next read says. */
function namesKeptIn(store: Entry[]) {
  return {
    accountNames: () => ({ names: store.map((entry) => ({ ...entry })) }),
    accountName: (call: Call) => {
      const { accountKind, id, label, identity } = call as Extract<Call, { kind: 'accountName' }>;
      const at = store.findIndex((entry) => entry.kind === accountKind && entry.id === id);
      const entry: Entry = { kind: accountKind, id, label, ...(identity === undefined ? {} : { identity }) };
      if (at >= 0) store.splice(at, 1, entry);
      else store.push(entry);
      return entry;
    },
    accountNameReset: (call: Call) => {
      const { accountKind, id } = call as Extract<Call, { kind: 'accountNameReset' }>;
      const at = store.findIndex((entry) => entry.kind === accountKind && entry.id === id);
      if (at >= 0) store.splice(at, 1);
      return { kind: accountKind, id, label: null };
    },
  };
}

type Ai = {
  id: string;
  kind: string;
  hasCredential: boolean | null;
  in: 'all' | string[];
  identity?: unknown;
};

const AI: readonly Ai[] = [
  {
    id: 'claude',
    kind: 'subscription',
    hasCredential: true,
    in: ['cue', 'personal'],
    identity: { email: 'mira@northwind.example', organisation: 'Northwind', plan: 'Max' },
  },
  { id: 'codex', kind: 'subscription', hasCredential: true, in: [], identity: { via: 'chatgpt' } },
  { id: 'openrouter', kind: 'key', hasCredential: true, in: ['cue', 'rgc'] },
  { id: 'anthropic', kind: 'key', hasCredential: true, in: ['rgc'] },
  { id: 'ollama', kind: 'local', hasCredential: null, in: ['personal'] },
];

/** `ai list`: the plain read knows no sign-in and says no identity; `--check` asks each program, which says both. */
function aiList(accounts: () => readonly Ai[]) {
  return (call: Call) => {
    const checked = call.kind === 'eventsAiList' && call.check === true;
    return {
      accounts: accounts().map(({ identity, ...account }) =>
        account.kind === 'subscription' && !checked
          ? { ...account, hasCredential: null }
          : { ...account, ...(checked && identity !== undefined ? { identity } : {}) },
      ),
    };
  };
}

function bridgeWith(
  options: {
    older?: boolean;
    names?: Entry[];
    ai?: () => readonly Ai[];
    overrides?: Partial<Record<Call['kind'], unknown>>;
  } = {},
): FakeBridge {
  const older = options.older === true;
  const store = options.names ?? [];
  return createFakeBridge({ installation: async () => AT_037 }, {
    version: '0.37.0',
    tenantsList: TENANTS,
    tenantAdopt: { dryRun: true, records: [], stamps: [], disagreements: [], next: null },
    eventsTenantAdopt: { dryRun: true, aiAccounts: [], offers: [], jobs: [], linear: null },
    accounts: accountsOf(older),
    doctor: whatsappOf(older),
    eventsLinearList: {
      connections: [
        {
          id: 'lnc_AAAAAAAAAAAAAAAA',
          name: 'Northwind Linear',
          tenant: 'cue',
          organization: 'Northwind',
          organizationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          organizationUrlKey: 'northwind',
          teams: [],
          ...(older ? {} : { viewer: { email: 'mira.lane@northwind.example', name: 'Mira Lane' } }),
        },
      ],
    },
    eventsLinearUses: { workflows: [] },
    eventsAiList: aiList(options.ai ?? (() => AI)),
    eventsAiUses: { workflows: [] },
    judgesList: [],
    judgeRoutes: { routes: [] },
    judgeLocalStatus: {
      state: 'ready',
      address: 'http://127.0.0.1:11434',
      model: 'nimble',
      version: '0.40.0',
      minimumVersion: '0.35.0',
    },
    ...(older
      ? { accountNames: undefined }
      : (namesKeptIn(store) as unknown as Partial<Record<Call['kind'], unknown>>)),
    ...options.overrides,
  } as Parameters<typeof createFakeBridge>[1]);
}

const cliCalls = (bridge: FakeBridge): Call[] =>
  bridge.calls.filter((call) => call.command === 'cli').map((call) => call.args as Call);
const callsOf = (bridge: FakeBridge, kind: Call['kind']) => cliCalls(bridge).filter((call) => call.kind === kind);

/**
 * An AI account's page (board `ai-accounts.html`: a list beside the account), by its id: opened from its row in the list
 * first, back to the list from another account's page where one shows at a time.
 */
async function aiRowOf(id: string): Promise<HTMLElement> {
  const open = document.querySelector<HTMLElement>(`[data-tenant-row="${id}"]`);
  if (open !== null) return open;
  if (document.querySelector('[data-tenant-row]') !== null) {
    const back = screen.queryByRole('button', { name: 'Back' });
    if (back !== null) fireEvent.click(back);
  }
  const item = await waitFor(() => {
    const found = document.querySelector<HTMLElement>(`[data-ai-row="${id}"] button`);
    if (found === null) throw new Error(`no row ${id}`);
    return found;
  }, SLOW);
  fireEvent.click(item);
  return waitFor(() => {
    const found = document.querySelector<HTMLElement>(`[data-tenant-row="${id}"]`);
    if (found === null) throw new Error(`no page ${id}`);
    return found;
  }, SLOW);
}

async function rowOf(key: string): Promise<HTMLElement> {
  const ai = ['claude', 'codex', 'openrouter', 'openai', 'vercel', 'typesafe', 'anthropic', 'ollama'];
  if (ai.includes(key)) return aiRowOf(key);
  return waitFor(() => {
    const found = document.querySelector<HTMLElement>(`[data-tenant-row="${key}"]`);
    if (found === null) throw new Error(`no row ${key}`);
    return found;
  }, SLOW);
}

/** A row's shown name and the line under it. */
async function nameOf(key: string): Promise<{ name: string; sub: string }> {
  const row = await rowOf(key);
  const button = row.querySelector<HTMLElement>('[data-shown-name]');
  // An AI account's page names it at its head, what it is first on the quiet line under it (L3).
  const meta = row.querySelector<HTMLElement>('[data-slot="detail-meta"] > span:first-child');
  return {
    name: button?.textContent ?? '',
    sub: meta?.textContent ?? button?.parentElement?.nextElementSibling?.textContent ?? '',
  };
}

async function openDetails(name: string): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole('button', { name: DETAILS_COPY.detailsFor(name) }, SLOW));
  return screen.findByRole('dialog', { name: DETAILS_COPY.title }, SLOW);
}

beforeEach(() => {
  platform.mac = true;
  localStorage.removeItem(TENANT_VIEW_KEY);
  localStorage.setItem(ADOPT_ANSWERED_KEY, 'yes');
  localStorage.setItem(EVENTS_ADOPT_ANSWERED_KEY, 'yes');
});

/** A workspace's Accounts (cue's, unless another is named): its row its shown name and the line under it. */
async function openAccounts(bridge: FakeBridge, word = 'cue'): Promise<void> {
  localStorage.setItem(TENANT_VIEW_KEY, word);
  renderApp(bridge, { screen: 'workspace' });
  const rail = await screen.findByRole('navigation', { name: /^(Parts of |Workspace settings)/ }, SLOW);
  fireEvent.click(within(rail).getByRole('button', { name: /^Accounts/ }));
}

/** An account's row in the list, by its name for agents: under its details' sheet too, while that is open. */
async function listRow(account: string): Promise<HTMLElement> {
  const list = await screen.findByRole('region', { name: ACCOUNTS_COPY.list, hidden: true }, SLOW);
  return waitFor(() => {
    const found = list.querySelector<HTMLElement>(`[data-account="${account}"] button`);
    if (found === null) throw new Error(`no row for ${account}`);
    return found;
  }, SLOW);
}

/** A list row's shown name and the line under it. */
async function listName(account: string): Promise<{ name: string; sub: string }> {
  const row = await listRow(account);
  return {
    name: row.querySelector('[data-slot="account-name"]')?.textContent ?? '',
    sub: row.querySelector('[data-slot="account-sub"]')?.textContent ?? '',
  };
}

/** Opens an account's page from its row: About says who it is, and Rename… opens its details to rename it. */
async function openPage(account: string): Promise<HTMLElement> {
  fireEvent.click(await listRow(account));
  return screen.findByRole('region', { name: account }, SLOW);
}

/** Rename… on an account's page: its details, ready for a new name. */
async function renameFrom(page: HTMLElement): Promise<HTMLElement> {
  fireEvent.click(within(page).getByRole('button', { name: DETAILS_COPY.rename }));
  return screen.findByRole('dialog', { name: DETAILS_COPY.title }, SLOW);
}

/** A workspace's Linear part, with its connections. */
async function openLinear(bridge: FakeBridge, word: string): Promise<void> {
  localStorage.setItem(TENANT_VIEW_KEY, word);
  renderApp(bridge, { screen: 'workspace' });
  const rail = await screen.findByRole('navigation', { name: /^(Parts of |Workspace settings)/ }, SLOW);
  fireEvent.click(await within(rail).findByRole('button', { name: /^Linear/ }, SLOW));
}

describe('Workspace → Accounts names each kind by who it is', () => {
  it(
    'Gmail by its email, Slack by its workspace and your Slack name, Resend by its domain, WhatsApp by which',
    SLOW,
    async () => {
      const names: { names: Entry[] } = {
        names: [{ kind: 'gmail', id: 'rgc/gmail', label: 'Larkspur billing', identity: 'billing@larkspur.example' }],
      };
      await openAccounts(bridgeWith(names));
      await waitFor(
        async () => expect(await listName('cue/gmail')).toEqual({ name: 'mira@northwind.example', sub: 'Gmail' }),
        SLOW,
      );
      expect(await listName('cue/slack')).toEqual({ name: 'Northwind · as Mira Lane', sub: 'Slack' });
      expect(await listName('cue/resend')).toEqual({ name: 'mail.northwind.example', sub: 'Resend' });
      expect(await listName('cue/whatsapp')).toEqual({ name: 'WhatsApp for Mac', sub: 'WhatsApp' });
      // rgc's, in its own settings.
      cleanup();
      await openAccounts(bridgeWith(names), 'rgc');
      await waitFor(
        async () => expect(await listName('rgc/resend')).toEqual({ name: SHOWN_NAME_COPY.sendingOnly, sub: 'Resend' }),
        SLOW,
      );
      // Renamed: the person's name, with who it is under it.
      await waitFor(
        async () =>
          expect(await listName('rgc/gmail')).toEqual({ name: 'Larkspur billing', sub: 'billing@larkspur.example' }),
        SLOW,
      );
    },
  );

  it(
    'Linear by the email its key belongs to, its Linear workspace under it, in its workspace’s Linear',
    SLOW,
    async () => {
      await openLinear(bridgeWith(), 'cue');
      await waitFor(
        async () =>
          expect(await nameOf('lnc_AAAAAAAAAAAAAAAA')).toEqual({
            name: 'mira.lane@northwind.example',
            // How it connects is the subtitle's last fact (Linear app connect D8): this one, with a key.
            sub: `Linear workspace Northwind · ${LINEAR_COPY.withKey}`,
          }),
        SLOW,
      );
    },
  );

  it('a name kept for another identity isn’t used: the account shows who it is now', SLOW, async () => {
    await openAccounts(
      bridgeWith({ names: [{ kind: 'gmail', id: 'cue/gmail', label: 'Old inbox', identity: 'someone@else.example' }] }),
    );
    await waitFor(async () => expect((await listName('cue/gmail')).name).toBe('mira@northwind.example'), SLOW);
    await waitFor(() => expect(screen.queryByText('Old inbox')).toBeNull());
  });
});

describe('an account’s page, and renaming it', () => {
  it('About says who it is signed in as, its name for agents and when it was checked', SLOW, async () => {
    await openAccounts(bridgeWith());
    const page = await openPage('cue/slack');
    const about = within(page).getByRole('region', { name: 'About' });
    expect(within(about).getByText('Signed in as')).toBeTruthy();
    expect(within(about).getByText('Mira Lane, in the Northwind Slack')).toBeTruthy();
    expect(within(about).getByText(DETAILS_COPY.nameForAgents)).toBeTruthy();
    expect(within(about).getByText('cue/slack').closest('.font-mono')).not.toBeNull();
    // When it was checked is the head's quiet line, said once (T4).
    expect(page.querySelector('[data-slot="detail-meta"]')?.textContent).toMatch(/checked today at /u);
    // Not renamed: no way back to offer.
    expect(within(page).queryByRole('button', { name: SHOWN_NAME_COPY.resetEmail })).toBeNull();
  });

  it('Rename… keeps the name for who it is now, and the email comes back with its reset', SLOW, async () => {
    const store: Entry[] = [];
    const bridge = bridgeWith({ names: store });
    await openAccounts(bridge);
    const sheet = await renameFrom(await openPage('cue/gmail'));
    const field = within(sheet).getByRole('textbox', { name: DETAILS_COPY.nameLabel });
    fireEvent.change(field, { target: { value: 'Northwind ops' } });
    fireEvent.click(within(sheet).getByRole('button', { name: DETAILS_COPY.save }));
    await waitFor(() =>
      expect(callsOf(bridge, 'accountName')).toEqual([
        {
          kind: 'accountName',
          accountKind: 'gmail',
          id: 'cue/gmail',
          label: 'Northwind ops',
          identity: 'mira@northwind.example',
        },
      ]),
    );
    expect(await within(sheet).findByText(DETAILS_COPY.renamed('Northwind ops', 'cue/gmail'), {}, SLOW)).toBeTruthy();
    // The row, and the page's head, show it, with the email under it in the row.
    await waitFor(async () =>
      expect(await listName('cue/gmail')).toEqual({ name: 'Northwind ops', sub: 'mira@northwind.example' }),
    );
    expect(screen.getByRole('heading', { level: 2, name: 'Northwind ops', hidden: true })).toBeTruthy();
    fireEvent.click(await within(sheet).findByRole('button', { name: SHOWN_NAME_COPY.resetEmail }));
    await waitFor(() =>
      expect(callsOf(bridge, 'accountNameReset')).toEqual([
        { kind: 'accountNameReset', accountKind: 'gmail', id: 'cue/gmail' },
      ]),
    );
    await waitFor(async () =>
      expect(await listName('cue/gmail')).toEqual({ name: 'mira@northwind.example', sub: 'Gmail' }),
    );
    expect(store).toEqual([]);
  });

  it('a name core would refuse is said at once, and nothing is asked', SLOW, async () => {
    const bridge = bridgeWith();
    await openAccounts(bridge);
    const sheet = await renameFrom(await openPage('cue/resend'));
    const field = within(sheet).getByRole('textbox', { name: DETAILS_COPY.nameLabel });
    for (const [value, says] of [
      ['   ', SHOWN_NAME_COPY.giveName],
      ['é'.repeat(61), SHOWN_NAME_COPY.tooLong],
      ['-mail', SHOWN_NAME_COPY.noDash],
      ['mail‮ops', SHOWN_NAME_COPY.noHidden],
    ] as const) {
      fireEvent.change(field, { target: { value } });
      fireEvent.click(within(sheet).getByRole('button', { name: DETAILS_COPY.save }));
      expect(await within(sheet).findByText(says)).toBeTruthy();
    }
    expect(callsOf(bridge, 'accountName')).toEqual([]);
    // Cancel leaves it as it was.
    fireEvent.click(within(sheet).getByRole('button', { name: DETAILS_COPY.cancel }));
    expect(within(sheet).queryByRole('textbox')).toBeNull();
    expect(within(sheet).getAllByText('mail.northwind.example').length).toBeGreaterThan(0);
  });

  it('what core says when it refuses is shown as its text, and the name stays', SLOW, async () => {
    const bridge = bridgeWith({
      overrides: { accountName: undefined },
    });
    const { cli } = bridge;
    bridge.cli = async (call: Call): Promise<CliResult> =>
      call.kind === 'accountName' ? failed('USAGE', 'that name is <b>refused</b>') : cli(call);
    await openAccounts(bridge);
    const sheet = await renameFrom(await openPage('cue/whatsapp'));
    fireEvent.change(within(sheet).getByRole('textbox', { name: DETAILS_COPY.nameLabel }), {
      target: { value: 'Shop phone' },
    });
    fireEvent.click(within(sheet).getByRole('button', { name: DETAILS_COPY.save }));
    const alert = await within(sheet).findByRole('alert', {}, SLOW);
    expect(alert.textContent).toContain('that name is <b>refused</b>');
    expect(alert.querySelector('b')).toBeNull();
    expect((await listName('cue/whatsapp')).name).toBe('WhatsApp for Mac');
  });

  it('a Linear connection is renamed by its id, from its row’s menu in its workspace’s Linear', SLOW, async () => {
    const bridge = bridgeWith();
    await openLinear(bridge, 'cue');
    const row = await rowOf('lnc_AAAAAAAAAAAAAAAA');
    await waitFor(async () => expect((await nameOf('lnc_AAAAAAAAAAAAAAAA')).name).toBe('mira.lane@northwind.example'));
    fireEvent.click(within(row).getByRole('button', { name: /^More for / }));
    fireEvent.click(await screen.findByRole('menuitem', { name: DETAILS_COPY.rename }));
    const sheet = await screen.findByRole('dialog', { name: DETAILS_COPY.title });
    fireEvent.change(within(sheet).getByRole('textbox', { name: DETAILS_COPY.nameLabel }), {
      target: { value: 'Northwind issues' },
    });
    fireEvent.click(within(sheet).getByRole('button', { name: DETAILS_COPY.save }));
    await waitFor(() =>
      expect(callsOf(bridge, 'accountName')).toEqual([
        {
          kind: 'accountName',
          accountKind: 'linear',
          id: 'lnc_AAAAAAAAAAAAAAAA',
          label: 'Northwind issues',
          identity: 'mira.lane@northwind.example',
        },
      ]),
    );
    await waitFor(async () =>
      expect(await nameOf('lnc_AAAAAAAAAAAAAAAA')).toEqual({
        name: 'Northwind issues',
        sub: `mira.lane@northwind.example · Linear workspace Northwind · ${LINEAR_COPY.withKey}`,
      }),
    );
  });
});

describe('an older release', () => {
  it('still draws every row, by what it can, and offers no renaming until it is updated', SLOW, async () => {
    const bridge = bridgeWith({ older: true });
    const { cli } = bridge;
    // Core before names: `account` is no command it knows.
    bridge.cli = async (call: Call): Promise<CliResult> =>
      call.kind === 'accountNames' ? failed('USAGE', 'unknown command "account"') : cli(call);
    await openAccounts(bridge);
    await waitFor(async () => expect((await listName('cue/gmail')).name).toBe('mira@northwind.example'), SLOW);
    expect((await listName('cue/slack')).name).toBe('Northwind');
    expect((await listName('cue/resend')).name).toBe('cue/resend');
    expect((await listName('cue/whatsapp')).name).toBe('cue/whatsapp');
    const page = await openPage('cue/slack');
    expect(within(page).getByText('The Northwind Slack')).toBeTruthy();
    expect(within(page).queryByRole('button', { name: DETAILS_COPY.rename })).toBeNull();
    expect(callsOf(bridge, 'accountName')).toEqual([]);
  });
});

describe('AI accounts', () => {
  it(
    'Claude and Codex are signed in on this Mac, named by who they are, and say whose sign-in it is',
    SLOW,
    async () => {
      renderApp(bridgeWith(), { screen: 'ai-accounts' });
      await waitFor(
        async () => expect((await rowOf('claude')).textContent).toContain(AI_ACCOUNTS_COPY.signedInHere),
        SLOW,
      );
      await waitFor(async () =>
        expect(await nameOf('claude')).toEqual({ name: 'mira@northwind.example', sub: 'Claude Code' }),
      );
      const claude = await rowOf('claude');
      // No footnote about the program's own sign-in under the row (screen text T1): the help says it, once.
      expect(claude.querySelector('[data-slot="native-sign-in"]')).toBeNull();
      expect(within(claude).queryByRole('button', { name: AI_ACCOUNTS_COPY.checkOne })).toBeNull();
      const codex = await rowOf('codex');
      expect(await nameOf('codex')).toEqual({ name: 'Codex · ChatGPT account', sub: 'Codex' });
      expect(codex.textContent).toContain(AI_ACCOUNTS_COPY.signedInHere);
      expect(codex.textContent).toContain(AI_ACCOUNTS_COPY.codexWhich);
      expect(codex.querySelector('[data-slot="native-sign-in"]')).toBeNull();
      // What its chip means is the chip's own hover, which a screen reader hears with it.
      expect(codex.querySelector('[data-slot="row-say"]')?.textContent).toContain(AI_ACCOUNTS_COPY.codexWhich);
      // A key is named after its provider, and has no native sign-in.
      expect(await nameOf('openrouter')).toEqual({ name: 'OpenRouter', sub: AI_ACCOUNTS_COPY.keyKind });
      expect((await rowOf('openrouter')).querySelector('[data-slot="native-sign-in"]')).toBeNull();
      expect((await rowOf('openrouter')).textContent).not.toContain(AI_ACCOUNTS_COPY.signedInHere);
      // Ollama stays as it is: no details to open.
      expect((await rowOf('ollama')).querySelector('[data-shown-name]')).toBeNull();
    },
  );

  it('Claude’s details say its organisation, its plan and whose sign-in it is', SLOW, async () => {
    renderApp(bridgeWith(), { screen: 'ai-accounts' });
    await waitFor(async () => expect((await nameOf('claude')).name).toBe('mira@northwind.example'), SLOW);
    fireEvent.click(within(await rowOf('claude')).getByRole('button', { name: AI_ACCOUNTS_COPY.details }));
    const sheet = await screen.findByRole('dialog', { name: DETAILS_COPY.title });
    for (const words of [
      'Organisation',
      'Northwind',
      'Plan',
      'Max',
      'Sign-in',
      SHOWN_NAME_COPY.claudeSignIn,
      'claude',
    ]) {
      expect(within(sheet).getByText(words)).toBeTruthy();
    }
  });

  it('Codex’s Rename… keeps a name for how it is signed in; a key’s is kept by its id alone', SLOW, async () => {
    const bridge = bridgeWith();
    renderApp(bridge, { screen: 'ai-accounts' });
    await waitFor(async () => expect((await nameOf('codex')).name).toBe('Codex · ChatGPT account'), SLOW);
    fireEvent.click(within(await rowOf('codex')).getByRole('button', { name: AI_ACCOUNTS_COPY.rename }));
    let sheet = await screen.findByRole('dialog', { name: DETAILS_COPY.title });
    fireEvent.change(within(sheet).getByRole('textbox', { name: DETAILS_COPY.nameLabel }), {
      target: { value: 'Mira’s ChatGPT' },
    });
    fireEvent.click(within(sheet).getByRole('button', { name: DETAILS_COPY.save }));
    await waitFor(() =>
      expect(callsOf(bridge, 'accountName')).toEqual([
        {
          kind: 'accountName',
          accountKind: 'ai',
          id: 'codex',
          label: 'Mira’s ChatGPT',
          identity: 'Codex · ChatGPT account',
        },
      ]),
    );
    await waitFor(async () => expect((await nameOf('codex')).name).toBe('Mira’s ChatGPT'));
    fireEvent.click(within(sheet).getByRole('button', { name: DETAILS_COPY.close }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: DETAILS_COPY.title })).toBeNull());
    await rowOf('openrouter');
    sheet = await openDetails('OpenRouter');
    fireEvent.click(within(sheet).getByRole('button', { name: DETAILS_COPY.rename }));
    fireEvent.change(within(sheet).getByRole('textbox', { name: DETAILS_COPY.nameLabel }), {
      target: { value: 'OpenRouter — team key' },
    });
    fireEvent.click(within(sheet).getByRole('button', { name: DETAILS_COPY.save }));
    await waitFor(() =>
      expect(callsOf(bridge, 'accountName')[1]).toEqual({
        kind: 'accountName',
        accountKind: 'ai',
        id: 'openrouter',
        label: 'OpenRouter — team key',
      }),
    );
    await waitFor(async () =>
      expect(await nameOf('openrouter')).toEqual({ name: 'OpenRouter — team key', sub: AI_ACCOUNTS_COPY.keyKind }),
    );
    expect(await within(sheet).findByRole('button', { name: SHOWN_NAME_COPY.resetDefault })).toBeTruthy();
  });

  it(
    'off macOS, after Sign in… in Terminal, it checks by itself when the app comes back, and is named once signed in',
    SLOW,
    async () => {
      // On a Mac the sign-in runs in the app (DA17): `ai-accounts-screen.test.tsx` has that path.
      platform.mac = false;
      let signedIn = false;
      const bridge = bridgeWith({
        ai: () =>
          AI.map((account) =>
            account.id === 'codex'
              ? { ...account, hasCredential: signedIn, identity: signedIn ? { via: 'chatgpt' } : undefined }
              : account,
          ),
      });
      renderApp(bridge, { screen: 'ai-accounts' });
      const codex = await rowOf('codex');
      await waitFor(() => expect(codex.textContent).toContain(AI_ACCOUNTS_COPY.notSignedIn), SLOW);
      expect(codex.querySelector('[data-slot="native-sign-in"]')).toBeNull();
      fireEvent.click(within(codex).getByRole('button', { name: AI_ACCOUNTS_COPY.signIn }));
      await waitFor(() => expect(codex.textContent).toContain(AI_ACCOUNTS_COPY.waitingSignIn), SLOW);
      expect((within(codex).getByRole('button', { name: AI_ACCOUNTS_COPY.signIn }) as HTMLButtonElement).disabled).toBe(
        true,
      );
      expect(within(codex).queryByRole('button', { name: AI_ACCOUNTS_COPY.checkOne })).toBeNull();
      // The person signs in at Terminal, and comes back to the app: while that check runs, the row is finding out.
      signedIn = true;
      const { cli } = bridge;
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      bridge.cli = async (call: Call): Promise<CliResult> => {
        if (call.kind === 'eventsAiList' && call.check === true) await held;
        return cli(call);
      };
      const checks = callsOf(bridge, 'eventsAiList').filter(
        (call) => call.kind === 'eventsAiList' && call.check,
      ).length;
      fireEvent.focus(window);
      await waitFor(() => expect(codex.textContent).toContain(AI_ACCOUNTS_COPY.findingOut), SLOW);
      expect(codex.textContent).toContain(AI_ACCOUNTS_COPY.checking);
      release();
      await waitFor(
        () =>
          expect(
            callsOf(bridge, 'eventsAiList').filter((call) => call.kind === 'eventsAiList' && call.check).length,
          ).toBeGreaterThan(checks),
        SLOW,
      );
      await waitFor(
        async () => expect((await rowOf('codex')).textContent).toContain(AI_ACCOUNTS_COPY.signedInHere),
        SLOW,
      );
      expect((await nameOf('codex')).name).toBe('Codex · ChatGPT account');
      // Signed in, its chip says so; what that means is the chip's hover, with no footnote under the row (screen text T1).
      expect((await rowOf('codex')).querySelector('[data-slot="row-say"]')).not.toBeNull();
      expect((await rowOf('codex')).querySelector('[data-slot="native-sign-in"]')).toBeNull();
    },
  );
});

describe('the checks after Sign in…', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('ask every 3 seconds and on each return to the app, until signed in', async () => {
    vi.useFakeTimers();
    const check = vi.fn(async () => true);
    const { result, rerender } = renderHook(
      ({ startedAt, signedIn }: { startedAt: number | null; signedIn: boolean }) =>
        useCheckUntilSignedIn(startedAt, signedIn, check),
      { initialProps: { startedAt: null as number | null, signedIn: false } },
    );
    // Nothing is asked before Sign in….
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SIGN_IN_CHECK_EVERY_MS * 2);
    });
    expect(check).not.toHaveBeenCalled();
    const startedAt = Date.now();
    rerender({ startedAt, signedIn: false });
    expect(result.current).toEqual({ watching: true, timedOut: false, checking: false });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SIGN_IN_CHECK_EVERY_MS);
    });
    expect(check).toHaveBeenCalledTimes(1);
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(check).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SIGN_IN_CHECK_EVERY_MS * 2);
    });
    expect(check).toHaveBeenCalledTimes(4);
    // Signed in: it stops.
    rerender({ startedAt, signedIn: true });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SIGN_IN_CHECK_EVERY_MS * 5);
    });
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(check).toHaveBeenCalledTimes(4);
    expect(result.current.watching).toBe(false);
  });

  it('say they are finding out while the check started on coming back runs, and only then', async () => {
    vi.useFakeTimers();
    let finish: () => void = () => undefined;
    const check = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const startedAt = Date.now();
    const { result } = renderHook(() => useCheckUntilSignedIn(startedAt, false, check));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SIGN_IN_CHECK_EVERY_MS);
    });
    // The quiet ask in between says nothing.
    expect(check).toHaveBeenCalledTimes(1);
    expect(result.current.checking).toBe(false);
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(result.current.checking).toBe(true);
    await act(async () => {
      finish();
    });
    expect(result.current.checking).toBe(false);
  });

  it('stop after 5 minutes, and then the row offers Check again', async () => {
    vi.useFakeTimers();
    const check = vi.fn(async () => false);
    const startedAt = Date.now();
    const { result } = renderHook(() => useCheckUntilSignedIn(startedAt, false, check));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SIGN_IN_CHECK_FOR_MS);
    });
    expect(result.current).toEqual({ watching: false, timedOut: true, checking: false });
    const asked = check.mock.calls.length;
    // One every 3 seconds for 5 minutes, and no more.
    expect(asked).toBeGreaterThanOrEqual(SIGN_IN_CHECK_FOR_MS / SIGN_IN_CHECK_EVERY_MS - 1);
    expect(asked).toBeLessThanOrEqual(SIGN_IN_CHECK_FOR_MS / SIGN_IN_CHECK_EVERY_MS);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SIGN_IN_CHECK_EVERY_MS * 3);
    });
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(check).toHaveBeenCalledTimes(asked);
  });
});
