/*
 * Add an account in a workspace (screens rework design 2026-11-16, J1; board `add-account.html`): it never asks which
 * workspace; what kind, as tiles; its sign-in, which goes on by itself once the account is there; then done, with the
 * defaults it landed with. On a Mac the sign-in runs from the app (DA17): the channel's start, its page opened once,
 * then its finish; off macOS it opens in Terminal. And the account's page: About · Agents · Taking · Look, its primary
 * action and ⋯ on its head. All made up: acme is nobody's, and ana@acme.example no one's address; nothing here talks to
 * Google or Slack.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { JOURNEY_COPY } from '../components/Journey.tsx';
import type { Call, CliResult, Installation, Product } from '../ipc.ts';
import { ACCOUNTS_COPY } from '../screens/Accounts.tsx';
import { ACCOUNT_PAGE_COPY } from '../screens/accounts/AccountPage.tsx';
import { ADD_ACCOUNT_COPY } from '../screens/accounts/AddAccountJourney.tsx';
import { SIGN_IN_HERE_COPY } from '../screens/accounts/sign-in-here.tsx';
import { ADOPT_ANSWERED_KEY, EVENTS_ADOPT_ANSWERED_KEY } from '../screens/tenant/AdoptSheet.tsx';
import { SET_UP_PART_COPY } from '../screens/tenant/SetUpPart.tsx';
import { SET_UP_COPY } from '../screens/tenant/set-up.ts';
import { WORKSPACE_COPY } from '../screens/tenant/WorkspacePage.tsx';
import { TENANT_VIEW_KEY } from '../tenants.ts';
import { createFakeBridge, EXAMPLE_INSTALLATION, type FakeBridge, failed, ok } from './fake-bridge.ts';
import { renderApp } from './render.tsx';

const platform = vi.hoisted(() => ({ mac: false }));
vi.mock('../platform.ts', () => ({ isMac: () => platform.mac }));

const SLOW = { timeout: 30_000 };

/** A made-up sign-in page, of the shape Google's has, and the flow it belongs to. */
const GOOGLE_LINK =
  'https://accounts.google.com/o/oauth2/v2/auth?client_id=123-example.apps.googleusercontent.com&redirect_uri=http%3A%2F%2F127.0.0.1%3A51234%2F&state=s';
const SLACK_LINK =
  'https://slack.com/oauth/v2/authorize?client_id=123.456&redirect_uri=http%3A%2F%2Flocalhost%3A51235%2Fslack%2Fcallback&state=s';
const started = (authUrl: string, flowId: string) => ({ flowId, authUrl, expiresAt: '2099-01-01T00:00:00.000Z' });
const WAITING = failed('APPROVAL_PENDING', 'nobody has finished signing in yet', null, 10);

const inbox = (alias: string, email: string, health = 'ok') => ({
  alias,
  id: `ibx_${alias.replace(/\W/gu, '')}`,
  email,
  health,
  sendPolicy: 'chat',
  sendPolicyInherited: true,
  changePolicy: 'chat',
  changePolicyInherited: true,
});

const TENANTS = [
  {
    word: 'acme',
    label: 'Acme Studio',
    implied: false,
    hasProfile: false,
    accounts: [
      { name: 'acme/gmail', id: 'ibx_acmegmail', platform: 'gmail' },
      { name: 'acme/slack', id: 'acc_ACME', platform: 'slack' },
    ],
    jobs: {},
  },
  { word: 'northwind', label: 'Northwind', implied: false, hasProfile: false, accounts: [], jobs: {} },
];

/**
 * A bridge whose Gmail list gains acme/gmail-2 once `signedIn()` says so. `installation`, when given, answers what is on
 * this Mac in place of every product at 0.37.0.
 */
function bridgeWith(installation?: () => Promise<Installation>): { bridge: FakeBridge; signIn: () => void } {
  let signed = false;
  const bridge = createFakeBridge(
    { installation: installation ?? (async () => ({ ...EXAMPLE_INSTALLATION, version: '0.37.0' })) },
    {
      version: '0.37.0',
      tenantsList: () =>
        signed
          ? TENANTS.map((tenant) =>
              tenant.word === 'acme'
                ? {
                    ...tenant,
                    accounts: [...tenant.accounts, { name: 'acme/gmail-2', id: 'ibx_acmegmail2', platform: 'gmail' }],
                  }
                : tenant,
            )
          : TENANTS,
      tenantAdopt: { dryRun: true, records: [], stamps: [], disagreements: [], next: null },
      eventsLinearList: { connections: [] },
      behaviour: {
        rules: [],
        unreadable: [],
        accounts: [
          { account: 'acme/gmail-2', allowed: ['draft', 'reply'], conversations: [] },
          { account: 'acme/gmail', allowed: ['draft', 'reply'], conversations: [] },
        ],
      },
      taking: { accounts: [{ account: 'acme/gmail-2', channel: 'gmail', required: true }], problems: [] },
      accounts: (call: Call) => {
        if (call.kind !== 'accounts') return [];
        if (call.product === 'gmail')
          return [
            inbox('acme/gmail', 'ana@acme.example'),
            ...(signed ? [inbox('acme/gmail-2', 'billing@acme.example')] : []),
          ];
        if (call.product === 'slack')
          return [
            {
              alias: 'acme/slack',
              accountId: 'acc_ACME',
              workspaceId: 'T0ACME',
              workspaceName: 'Acme',
              userId: 'U0ACME',
              mode: 'send',
            },
          ];
        return { accounts: [] };
      },
    } as Parameters<typeof createFakeBridge>[1],
  );
  return {
    bridge,
    signIn: () => {
      signed = true;
    },
  };
}

const opened = (bridge: FakeBridge) =>
  bridge.calls.filter((call) => call.command === 'openInTerminal').map((call) => call.args);
const links = (bridge: FakeBridge) =>
  bridge.calls.filter((call) => call.command === 'openLink').map((call) => call.args);
/** The sign-in calls `signsIn` answered, in order. */
const signInCalls = (bridge: FakeBridge): Call[] => (bridge as FakeBridge & { signIns?: Call[] }).signIns ?? [];

/**
 * The channel's two-step sign-in, as the fake answers it: each start says what `start` gives; each finish says nobody
 * has finished until `finish()`, then it is in (and `then` runs, as the channel keeping the account).
 */
function signsIn(
  bridge: FakeBridge,
  start: (call: Extract<Call, { kind: 'signInStart' }>) => CliResult,
  then: () => void,
) {
  let finished = false;
  const asked: Call[] = [];
  (bridge as FakeBridge & { signIns?: Call[] }).signIns = asked;
  const { cli } = bridge;
  bridge.cli = async (call) => {
    if (call.kind === 'signInStart' || call.kind === 'signInFinish') asked.push(call);
    if (call.kind === 'signInStart') return start(call);
    if (call.kind === 'signInFinish') {
      // The real finish waits a minute for the browser; this one a moment, so the loop that asks again never spins.
      if (!finished) return new Promise<CliResult>((resolve) => setTimeout(() => resolve(WAITING), 25));
      then();
      return ok({ alias: call.account });
    }
    return cli(call);
  };
  return {
    finish: () => {
      finished = true;
    },
  };
}

async function openAccounts(bridge: FakeBridge): Promise<void> {
  localStorage.setItem(TENANT_VIEW_KEY, 'acme');
  renderApp(bridge, { screen: 'workspace' });
  const rail = await screen.findByRole('navigation', { name: WORKSPACE_COPY.rail }, SLOW);
  fireEvent.click(within(rail).getByRole('button', { name: /^Accounts/u }));
  await screen.findByRole('region', { name: ACCOUNTS_COPY.list }, SLOW);
}

beforeEach(() => {
  platform.mac = false;
  localStorage.removeItem(TENANT_VIEW_KEY);
  localStorage.setItem(ADOPT_ANSWERED_KEY, 'yes');
  localStorage.setItem(EVENTS_ADOPT_ANSWERED_KEY, 'yes');
});

describe('Add an account, in a workspace (J1)', () => {
  it(
    'never asks which workspace: what kind, its sign-in (in Terminal off macOS), then done with its defaults',
    SLOW,
    async () => {
      const { bridge, signIn } = bridgeWith();
      await openAccounts(bridge);
      const list = screen.getByRole('region', { name: ACCOUNTS_COPY.list });
      fireEvent.click(within(list).getByRole('button', { name: ACCOUNTS_COPY.add }));
      const dialog = await screen.findByRole('dialog', { name: ADD_ACCOUNT_COPY.title('Acme Studio') }, SLOW);
      // It is this workspace's: nothing asks which, and no workspace is offered.
      expect(dialog.textContent).not.toMatch(/Which workspace/u);
      expect(within(dialog).queryByText('Northwind')).toBeNull();
      expect(dialog.querySelector('[data-slot="journey-step"]')?.textContent).toBe(JOURNEY_COPY.step(1, 3));
      expect(within(dialog).getByText(ADD_ACCOUNT_COPY.what)).toBeTruthy();
      fireEvent.click(dialog.querySelector('[data-choice="gmail"]') as HTMLElement);
      fireEvent.click(within(dialog).getByRole('button', { name: ADD_ACCOUNT_COPY.next }));
      // Its kind is ticked above, with Change; its sign-in opens for the name past what this Mac holds.
      await within(dialog).findByText(ADD_ACCOUNT_COPY.signInGoogle);
      expect(dialog.querySelector('[data-done="kind"]')?.textContent).toContain('Gmail');
      expect(opened(bridge)).toEqual([]);
      fireEvent.click(within(dialog).getByRole('button', { name: ADD_ACCOUNT_COPY.signIn }));
      await waitFor(() =>
        expect(opened(bridge)).toEqual([{ kind: 'signIn', product: 'gmail', account: 'acme/gmail-2', again: false }]),
      );
      expect(await within(dialog).findByText(ADD_ACCOUNT_COPY.waiting)).toBeTruthy();
      // Signed in elsewhere: the journey notices as the window has the focus again, and lands with its defaults.
      signIn();
      act(() => {
        window.dispatchEvent(new Event('focus'));
      });
      expect(
        await within(dialog).findByText(ADD_ACCOUNT_COPY.isIn('billing@acme.example', 'Acme Studio'), {}, SLOW),
      ).toBeTruthy();
      expect(dialog.querySelector('[data-slot="journey-step"]')?.textContent).toBe(JOURNEY_COPY.step(3, 3));
      await waitFor(() => expect(dialog.querySelector('[data-default="may"]')?.textContent).toContain('Reply'));
      expect(dialog.querySelector('[data-default="sends"]')?.textContent).toContain(ADD_ACCOUNT_COPY.sendWords.chat);
      await waitFor(() =>
        expect(dialog.querySelector('[data-default="taking"]')?.textContent).toContain(ADD_ACCOUNT_COPY.mustTake),
      );
      // Change on Taking opens the account there.
      fireEvent.click(
        within(dialog.querySelector('[data-default="taking"]') as HTMLElement).getByRole('button', {
          name: ADD_ACCOUNT_COPY.change,
        }),
      );
      const page = await screen.findByRole('region', { name: 'acme/gmail-2' }, SLOW);
      await waitFor(() =>
        expect(within(page).getByRole('tab', { name: ACCOUNT_PAGE_COPY.takingTab }).getAttribute('aria-selected')).toBe(
          'true',
        ),
      );
    },
  );

  it(
    'on a Mac, a Resend key is typed here once: Check key, the add approved here with no key, then done',
    SLOW,
    async () => {
      platform.mac = true;
      const KEY = 're_sentinel-not-a-key-0123';
      const { bridge } = bridgeWith();
      let added = false;
      const given: { call: unknown; secret: string | null }[] = [];
      bridge.channelSecretCall = async (call, secret) => {
        given.push({ call, secret });
        if (!('appApproval' in call))
          return {
            status: 'approvalPending',
            approvalId: 'ap_0123456789ABCDEFGHJKMNPQRS',
            preview: 'ADD acme/resend: sends from acme.example',
            expiresAt: null,
          };
        added = true;
        return ok({ name: 'acme/resend' });
      };
      const { cli } = bridge;
      bridge.cli = async (call) =>
        call.kind === 'accounts' && call.product === 'resend'
          ? ok({ accounts: added ? [{ name: 'acme/resend', domains: ['acme.example'] }] : [] })
          : cli(call);
      await openAccounts(bridge);
      fireEvent.click(
        within(screen.getByRole('region', { name: ACCOUNTS_COPY.list })).getByRole('button', {
          name: ACCOUNTS_COPY.add,
        }),
      );
      const dialog = await screen.findByRole('dialog', { name: ADD_ACCOUNT_COPY.title('Acme Studio') }, SLOW);
      fireEvent.click(dialog.querySelector('[data-choice="resend"]') as HTMLElement);
      fireEvent.click(within(dialog).getByRole('button', { name: ADD_ACCOUNT_COPY.next }));
      await within(dialog).findByText(ADD_ACCOUNT_COPY.resendKey);
      // 7a's bare secret field, not a terminal.
      expect(within(dialog).queryByRole('button', { name: ADD_ACCOUNT_COPY.addKey })).toBeNull();
      const field = within(dialog).getByLabelText(ADD_ACCOUNT_COPY.resendKeyLabel) as HTMLInputElement;
      expect(field.type).toBe('password');
      expect(field.closest('[data-slot="secret-field"]')).not.toBeNull();
      fireEvent.change(field, { target: { value: KEY } });
      fireEvent.click(within(dialog).getByRole('button', { name: ADD_ACCOUNT_COPY.checkKey }));
      expect(field.value).toBe('');
      // The add comes back waiting: its approve card, the exact change open, and Approve with no key to type — Rust holds
      // the one typed for this approval.
      const card = await within(dialog).findByRole('region', {
        name: `Approve: ${ADD_ACCOUNT_COPY.addResend('acme/resend')}`,
      });
      expect(card.textContent).toContain('ADD acme/resend: sends from acme.example');
      expect(within(card).queryByLabelText(ADD_ACCOUNT_COPY.keyAgain)).toBeNull();
      fireEvent.click(within(card).getByRole('button', { name: ADD_ACCOUNT_COPY.approve }));
      expect(
        await within(dialog).findByText(ADD_ACCOUNT_COPY.isIn('acme.example', 'Acme Studio'), {}, SLOW),
      ).toBeTruthy();
      expect(given).toEqual([
        { call: { kind: 'resendAccountAdd', account: 'acme/resend' }, secret: KEY },
        {
          call: { kind: 'resendAccountAdd', account: 'acme/resend', appApproval: 'ap_0123456789ABCDEFGHJKMNPQRS' },
          secret: null,
        },
      ]);
      // The key went to Rust alone: never a `cli` call, the page, or a terminal.
      expect(JSON.stringify(bridge.calls.filter((call) => call.command !== 'channelSecretCall'))).not.toContain(
        'sentinel',
      );
      expect(document.body.textContent).not.toContain('sentinel');
      expect(opened(bridge)).toEqual([]);
    },
  );

  it(
    'on a Mac, when Rust no longer holds the key for the approval, the card asks for it again, and Approve sends it',
    SLOW,
    async () => {
      platform.mac = true;
      const KEY = 're_sentinel-not-a-key-0123';
      const { bridge } = bridgeWith();
      let added = false;
      const given: { call: unknown; secret: string | null }[] = [];
      bridge.channelSecretCall = async (call, secret) => {
        given.push({ call, secret });
        if (!('appApproval' in call))
          return {
            status: 'approvalPending',
            approvalId: 'ap_0123456789ABCDEFGHJKMNPQRS',
            preview: 'ADD acme/resend: sends from acme.example',
            expiresAt: null,
          };
        // Ten minutes passed, or it was answered: Rust refuses an approve with no key.
        if (secret === null)
          throw { code: 'APP_REFUSED', message: 'the key is no longer held for this approval: type it again' };
        added = true;
        return ok({ name: 'acme/resend' });
      };
      const { cli } = bridge;
      bridge.cli = async (call) =>
        call.kind === 'accounts' && call.product === 'resend'
          ? ok({ accounts: added ? [{ name: 'acme/resend', domains: ['acme.example'] }] : [] })
          : cli(call);
      await openAccounts(bridge);
      fireEvent.click(
        within(screen.getByRole('region', { name: ACCOUNTS_COPY.list })).getByRole('button', {
          name: ACCOUNTS_COPY.add,
        }),
      );
      const dialog = await screen.findByRole('dialog', { name: ADD_ACCOUNT_COPY.title('Acme Studio') }, SLOW);
      fireEvent.click(dialog.querySelector('[data-choice="resend"]') as HTMLElement);
      fireEvent.click(within(dialog).getByRole('button', { name: ADD_ACCOUNT_COPY.next }));
      const field = (await within(dialog).findByLabelText(ADD_ACCOUNT_COPY.resendKeyLabel)) as HTMLInputElement;
      fireEvent.change(field, { target: { value: KEY } });
      fireEvent.click(within(dialog).getByRole('button', { name: ADD_ACCOUNT_COPY.checkKey }));
      const card = await within(dialog).findByRole('region', {
        name: `Approve: ${ADD_ACCOUNT_COPY.addResend('acme/resend')}`,
      });
      fireEvent.click(within(card).getByRole('button', { name: ADD_ACCOUNT_COPY.approve }));
      const again = (await within(card).findByLabelText(ADD_ACCOUNT_COPY.keyAgain)) as HTMLInputElement;
      expect(again.type).toBe('password');
      fireEvent.change(again, { target: { value: KEY } });
      fireEvent.click(within(card).getByRole('button', { name: ADD_ACCOUNT_COPY.approve }));
      expect(
        await within(dialog).findByText(ADD_ACCOUNT_COPY.isIn('acme.example', 'Acme Studio'), {}, SLOW),
      ).toBeTruthy();
      expect(given.map((each) => each.secret)).toEqual([KEY, null, KEY]);
      expect(document.body.textContent).not.toContain('sentinel');
    },
  );

  it('off a Mac, a Resend key is still added in Terminal', SLOW, async () => {
    const { bridge } = bridgeWith();
    await openAccounts(bridge);
    fireEvent.click(
      within(screen.getByRole('region', { name: ACCOUNTS_COPY.list })).getByRole('button', {
        name: ACCOUNTS_COPY.add,
      }),
    );
    const dialog = await screen.findByRole('dialog', { name: ADD_ACCOUNT_COPY.title('Acme Studio') }, SLOW);
    fireEvent.click(dialog.querySelector('[data-choice="resend"]') as HTMLElement);
    fireEvent.click(within(dialog).getByRole('button', { name: ADD_ACCOUNT_COPY.next }));
    expect(within(dialog).queryByLabelText(ADD_ACCOUNT_COPY.resendKeyLabel)).toBeNull();
    fireEvent.click(await within(dialog).findByRole('button', { name: ADD_ACCOUNT_COPY.addKey }));
    await waitFor(() =>
      expect(opened(bridge)).toEqual([{ kind: 'signIn', product: 'resend', account: 'acme/resend', again: false }]),
    );
    expect(bridge.calls.filter((call) => call.command === 'channelSecretCall')).toEqual([]);
  });

  it(
    'on a Mac, Gmail signs in from the app: its start, its page opened once, its finish, then done',
    SLOW,
    async () => {
      platform.mac = true;
      const { bridge, signIn } = bridgeWith();
      const flow = signsIn(bridge, () => ok(started(GOOGLE_LINK, 'fl_AAAAAAAAAAAAAAAAAAAAAA')), signIn);
      await openAccounts(bridge);
      fireEvent.click(
        within(screen.getByRole('region', { name: ACCOUNTS_COPY.list })).getByRole('button', {
          name: ACCOUNTS_COPY.add,
        }),
      );
      const dialog = await screen.findByRole('dialog', { name: ADD_ACCOUNT_COPY.title('Acme Studio') }, SLOW);
      fireEvent.click(dialog.querySelector('[data-choice="gmail"]') as HTMLElement);
      fireEvent.click(within(dialog).getByRole('button', { name: ADD_ACCOUNT_COPY.next }));
      fireEvent.click(await within(dialog).findByRole('button', { name: ADD_ACCOUNT_COPY.signIn }));
      expect(await within(dialog).findByText(SIGN_IN_HERE_COPY.browser, {}, SLOW)).toBeTruthy();
      // The page the start printed, opened once; nothing in Terminal.
      expect(links(bridge)).toEqual([GOOGLE_LINK]);
      expect(opened(bridge)).toEqual([]);
      expect(signInCalls(bridge)[0]).toEqual({
        kind: 'signInStart',
        channel: 'gmail',
        account: 'acme/gmail-2',
        again: false,
      });
      flow.finish();
      expect(
        await within(dialog).findByText(ADD_ACCOUNT_COPY.isIn('billing@acme.example', 'Acme Studio'), {}, SLOW),
      ).toBeTruthy();
      expect(dialog.querySelector('[data-slot="journey-step"]')?.textContent).toBe(JOURNEY_COPY.step(3, 3));
      expect(links(bridge)).toEqual([GOOGLE_LINK]);
      expect(signInCalls(bridge).at(-1)).toEqual({
        kind: 'signInFinish',
        channel: 'gmail',
        account: 'acme/gmail-2',
        again: false,
        flowId: 'fl_AAAAAAAAAAAAAAAAAAAAAA',
      });
    },
  );

  it(
    'on a Mac, a Slack start that widens is the approve card; Approve starts it again with that approval',
    SLOW,
    async () => {
      platform.mac = true;
      const { bridge } = bridgeWith();
      signsIn(
        bridge,
        (call) =>
          call.appApproval === undefined
            ? {
                status: 'approvalPending',
                approvalId: 'ap_EXAMPLE',
                preview: 'acme/slack-2 could post as you in Acme.',
                expiresAt: null,
              }
            : ok(started(SLACK_LINK, 'sfl_AAAAAAAAAAAAAAAAAAAAAA')),
        () => {},
      );
      await openAccounts(bridge);
      fireEvent.click(
        within(screen.getByRole('region', { name: ACCOUNTS_COPY.list })).getByRole('button', {
          name: ACCOUNTS_COPY.add,
        }),
      );
      const dialog = await screen.findByRole('dialog', { name: ADD_ACCOUNT_COPY.title('Acme Studio') }, SLOW);
      fireEvent.click(dialog.querySelector('[data-choice="slack"]') as HTMLElement);
      fireEvent.click(within(dialog).getByRole('button', { name: ADD_ACCOUNT_COPY.next }));
      fireEvent.click(await within(dialog).findByRole('button', { name: ADD_ACCOUNT_COPY.signIn }));
      const card = await waitFor(() => {
        const found = dialog.querySelector<HTMLElement>('[data-slot="approve-card"]');
        if (found === null) throw new Error('no card');
        return found;
      }, SLOW);
      expect(card.textContent).toContain(SIGN_IN_HERE_COPY.widens.slack('acme/slack-2'));
      // Nothing opened before the person approves.
      expect(links(bridge)).toEqual([]);
      fireEvent.click(within(card).getByRole('button', { name: SIGN_IN_HERE_COPY.approve }));
      expect(await within(dialog).findByText(SIGN_IN_HERE_COPY.browser, {}, SLOW)).toBeTruthy();
      expect(links(bridge)).toEqual([SLACK_LINK]);
      expect(signInCalls(bridge).filter((call) => call.kind === 'signInStart')).toEqual([
        { kind: 'signInStart', channel: 'slack', account: 'acme/slack-2', again: false },
        { kind: 'signInStart', channel: 'slack', account: 'acme/slack-2', again: false, appApproval: 'ap_EXAMPLE' },
      ]);
      // Stop stops the waiting: the step offers Sign in… again.
      fireEvent.click(within(dialog).getByRole('button', { name: SIGN_IN_HERE_COPY.stop }));
      expect(await within(dialog).findByRole('button', { name: ADD_ACCOUNT_COPY.signIn })).toBeTruthy();
      expect(opened(bridge)).toEqual([]);
    },
  );

  it('Set up’s Add an account… opens the same journey, for that workspace', SLOW, async () => {
    const { bridge } = bridgeWith();
    localStorage.setItem(TENANT_VIEW_KEY, 'northwind');
    renderApp(bridge, { screen: 'workspace' });
    const steps = await screen.findByRole('list', { name: 'Still to do' }, SLOW);
    fireEvent.click(within(steps).getByRole('button', { name: SET_UP_COPY.addAccountAct }));
    const dialog = await screen.findByRole('dialog', { name: ADD_ACCOUNT_COPY.title('Northwind') }, SLOW);
    expect(dialog.textContent).not.toMatch(/Which workspace/u);
  });
});

describe('Set up’s sign-ins', () => {
  it('on a Mac, Sign in… for an account that needs it again runs from the app, under its step', SLOW, async () => {
    platform.mac = true;
    const { bridge } = bridgeWith();
    let healthy = false;
    const { cli } = bridge;
    bridge.cli = async (call) =>
      call.kind === 'accounts' && call.product === 'gmail' && !healthy
        ? ok([inbox('acme/gmail', 'ana@acme.example', 'needs-attention')])
        : cli(call);
    const flow = signsIn(
      bridge,
      () => ok(started(GOOGLE_LINK, 'fl_BBBBBBBBBBBBBBBBBBBBBB')),
      () => {
        healthy = true;
      },
    );
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    renderApp(bridge, { screen: 'workspace' });
    const rail = await screen.findByRole('navigation', { name: WORKSPACE_COPY.rail }, SLOW);
    // Set up is a part while something is left: once the lists have answered.
    fireEvent.click(await within(rail).findByRole('button', { name: /^Set up/u }, SLOW));
    const steps = await screen.findByRole('list', { name: SET_UP_PART_COPY.steps }, SLOW);
    const again = await waitFor(() => {
      const found = steps.querySelector<HTMLElement>('[data-connect="again-acme/gmail"]');
      if (found === null) throw new Error('no sign-in step');
      return found;
    }, SLOW);
    fireEvent.click(within(again).getByRole('button', { name: SET_UP_COPY.signInAct }));
    expect(await within(again).findByText(SIGN_IN_HERE_COPY.browser, {}, SLOW)).toBeTruthy();
    expect(signInCalls(bridge)[0]).toEqual({
      kind: 'signInStart',
      channel: 'gmail',
      account: 'acme/gmail',
      again: true,
    });
    expect(links(bridge)).toEqual([GOOGLE_LINK]);
    expect(opened(bridge)).toEqual([]);
    flow.finish();
    expect(await within(again).findByText(SET_UP_PART_COPY.signedIn, {}, SLOW)).toBeTruthy();
  });
});

describe('an account’s page (L3)', () => {
  it('has About · Agents · Taking · Look, Rename first and the rest in ⋯', SLOW, async () => {
    const { bridge } = bridgeWith();
    await openAccounts(bridge);
    fireEvent.click(
      await waitFor(() => {
        const found = document.querySelector<HTMLElement>('[data-account="acme/slack"] button');
        if (found === null) throw new Error('no Slack row');
        return found;
      }, SLOW),
    );
    const page = await screen.findByRole('region', { name: 'acme/slack' }, SLOW);
    const tabs = within(page)
      .getAllByRole('tab')
      .map((tab) => tab.textContent);
    expect(tabs).toEqual([ACCOUNT_PAGE_COPY.about, ACCOUNT_PAGE_COPY.agents, ACCOUNT_PAGE_COPY.lookTab]);
    fireEvent.click(within(page).getByRole('button', { name: ACCOUNT_PAGE_COPY.more('Acme') }));
    expect(await screen.findByRole('menuitem', { name: ACCOUNTS_COPY.copyName }, SLOW)).toBeTruthy();
  });

  it('a mail account that needs signing in again has Sign in again first', SLOW, async () => {
    const { bridge } = bridgeWith();
    const { cli } = bridge;
    bridge.cli = async (call) =>
      call.kind === 'accounts' && call.product === 'gmail'
        ? { status: 'ok', exit: 0, data: [inbox('acme/gmail', 'ana@acme.example', 'needs-attention')] }
        : cli(call);
    await openAccounts(bridge);
    const page = await screen.findByRole('region', { name: 'acme/gmail' }, SLOW);
    const actions = page.querySelector('[data-slot="account-actions"]') as HTMLElement;
    expect(within(actions).getByRole('button', { name: ACCOUNTS_COPY.signInAgain })).toBeTruthy();
  });

  it('on a Mac, its Sign in again runs from the app and says when it is in', SLOW, async () => {
    platform.mac = true;
    const { bridge } = bridgeWith();
    const { cli } = bridge;
    bridge.cli = async (call) =>
      call.kind === 'accounts' && call.product === 'gmail'
        ? { status: 'ok', exit: 0, data: [inbox('acme/gmail', 'ana@acme.example', 'needs-attention')] }
        : cli(call);
    const flow = signsIn(
      bridge,
      () => ok(started(GOOGLE_LINK, 'fl_CCCCCCCCCCCCCCCCCCCCCC')),
      () => {},
    );
    await openAccounts(bridge);
    const page = await screen.findByRole('region', { name: 'acme/gmail' }, SLOW);
    const actions = page.querySelector('[data-slot="account-actions"]') as HTMLElement;
    fireEvent.click(within(actions).getByRole('button', { name: ACCOUNTS_COPY.signInAgain }));
    expect(await within(page).findByText(SIGN_IN_HERE_COPY.browser, {}, SLOW)).toBeTruthy();
    expect(signInCalls(bridge)[0]).toEqual({
      kind: 'signInStart',
      channel: 'gmail',
      account: 'acme/gmail',
      again: true,
    });
    flow.finish();
    expect(await within(page).findByText(ACCOUNTS_COPY.signedInAgain, {}, SLOW)).toBeTruthy();
    expect(opened(bridge)).toEqual([]);
    expect(links(bridge)).toEqual([GOOGLE_LINK]);
  });
});

/*
 * Add an account offers a channel that isn't on this Mac (board add-account.html, #kind-missing, #resend-install,
 * #resend-installing, #resend-after): on a Mac with a 0.37.0 core every account channel is a tile, one not here says Not
 * on this Mac, and choosing it adds a step — core's `channel install`, approved on the card in the app, Installing…, then
 * the channel's usual steps with the install ticked. Nothing here installs anything: the fake answers each call.
 */
describe('Add an account, a channel not on this Mac', () => {
  const APPROVAL = 'ap_0123456789ABCDEFGHJKMNPQRS';
  const PREVIEW = 'Install Resend on this machine\n  installs @agentcomms/resend@0.37.0 from npm';

  /** Every product but `missing`, until `install()` puts it here; and the `channelInstall` calls made, in order. */
  function withoutResend() {
    let installedNow = false;
    const present = (): Product[] =>
      installedNow
        ? [...EXAMPLE_INSTALLATION.present]
        : EXAMPLE_INSTALLATION.present.filter((each) => each !== 'resend');
    const { bridge } = bridgeWith(async () => ({ ...EXAMPLE_INSTALLATION, version: '0.37.0', present: present() }));
    const installs: Call[] = [];
    let applied: (() => void) | null = null;
    const { cli } = bridge;
    bridge.cli = async (call) => {
      if (call.kind === 'channelInstall') {
        installs.push(call);
        if (call.appApproval === undefined)
          return { status: 'approvalPending', approvalId: APPROVAL, preview: PREVIEW, expiresAt: null };
        // Held until the test lets it finish, so Installing… can be seen.
        await new Promise<void>((resolve) => {
          applied = resolve;
        });
        installedNow = true;
        return ok({ channel: call.channel, version: '0.37.0' });
      }
      if (call.kind === 'accounts' && call.product === 'resend') return ok({ accounts: [] });
      return cli(call);
    };
    return {
      bridge,
      installs,
      finish: () => applied?.(),
      revoked: () => bridge.calls.filter((each) => each.command === 'revokePreview').map((each) => each.args),
    };
  }

  async function openJourney(bridge: FakeBridge): Promise<HTMLElement> {
    await openAccounts(bridge);
    fireEvent.click(
      within(screen.getByRole('region', { name: ACCOUNTS_COPY.list })).getByRole('button', {
        name: ACCOUNTS_COPY.add,
      }),
    );
    return screen.findByRole('dialog', { name: ADD_ACCOUNT_COPY.title('Acme Studio') }, SLOW);
  }

  const step = (dialog: HTMLElement) => dialog.querySelector('[data-slot="journey-step"]')?.textContent;

  it(
    'on a Mac, the tile says Not on this Mac; choosing it shows the install card, then Installing…, then its key with Installed on this Mac',
    SLOW,
    async () => {
      platform.mac = true;
      const { bridge, installs, finish } = withoutResend();
      const dialog = await openJourney(bridge);
      // #kind-missing: every channel is a tile, and only Resend's says it isn't here.
      const tile = dialog.querySelector('[data-choice="resend"]') as HTMLElement;
      expect(tile.textContent).toContain(ADD_ACCOUNT_COPY.notHere);
      expect(dialog.querySelectorAll('[data-slot="not-here"]')).toHaveLength(1);
      for (const here of ['gmail', 'slack'])
        expect(dialog.querySelector(`[data-choice="${here}"]`)?.textContent).not.toContain(ADD_ACCOUNT_COPY.notHere);
      expect(step(dialog)).toBe(JOURNEY_COPY.step(1, 3));
      fireEvent.click(tile);
      fireEvent.click(within(dialog).getByRole('button', { name: ADD_ACCOUNT_COPY.next }));

      // #resend-install: the approve card, Now → After, core's preview folded, Cancel and Approve and install.
      const card = await within(dialog).findByRole(
        'region',
        { name: `Approve: ${ADD_ACCOUNT_COPY.installWhat('Resend')}` },
        SLOW,
      );
      expect(step(dialog)).toBe(JOURNEY_COPY.step(2, 4));
      expect(card.textContent).toContain(ADD_ACCOUNT_COPY.notHere);
      expect(card.textContent).toContain(ADD_ACCOUNT_COPY.installAfter('Resend', '0.37.0'));
      expect(card.textContent).toContain('installs @agentcomms/resend@0.37.0 from npm');
      expect(within(card).getByRole('button', { name: ADD_ACCOUNT_COPY.cancel })).toBeTruthy();
      expect(installs).toEqual([{ kind: 'channelInstall', channel: 'resend' }]);
      // Nothing is read of a channel that is not here yet.
      expect(
        bridge.calls.some(
          (each) =>
            each.command === 'cli' &&
            (each.args as Call).kind === 'accounts' &&
            (each.args as { product?: string }).product === 'resend',
        ),
      ).toBe(false);

      // #resend-installing: Approve and install answers it in the app, and the step waits while it runs.
      fireEvent.click(within(card).getByRole('button', { name: ADD_ACCOUNT_COPY.approveInstall }));
      expect(await within(dialog).findByText(ADD_ACCOUNT_COPY.installing('Resend'))).toBeTruthy();
      expect(within(dialog).getByText('0.37.0')).toBeTruthy();
      expect(installs).toEqual([
        { kind: 'channelInstall', channel: 'resend' },
        { kind: 'channelInstall', channel: 'resend', appApproval: APPROVAL },
      ]);
      await act(async () => finish());

      // #resend-after: the installation read again, the install ticked, and Resend's key.
      expect(await within(dialog).findByText(ADD_ACCOUNT_COPY.resendKey, {}, SLOW)).toBeTruthy();
      expect(dialog.querySelector('[data-done="installed"]')?.textContent).toContain(
        ADD_ACCOUNT_COPY.installed('0.37.0'),
      );
      expect(step(dialog)).toBe(JOURNEY_COPY.step(3, 4));
      expect(within(dialog).getByLabelText(ADD_ACCOUNT_COPY.resendKeyLabel)).toBeTruthy();
      expect(opened(bridge)).toEqual([]);
      expect(installs).toHaveLength(2);
    },
  );

  it('a channel that is here has no install step, and nothing says Not on this Mac', SLOW, async () => {
    platform.mac = true;
    const { bridge } = bridgeWith();
    const dialog = await openJourney(bridge);
    expect(dialog.querySelector('[data-slot="not-here"]')).toBeNull();
    expect(dialog.textContent).not.toContain(ADD_ACCOUNT_COPY.notHere);
    fireEvent.click(dialog.querySelector('[data-choice="resend"]') as HTMLElement);
    fireEvent.click(within(dialog).getByRole('button', { name: ADD_ACCOUNT_COPY.next }));
    expect(await within(dialog).findByText(ADD_ACCOUNT_COPY.resendKey, {}, SLOW)).toBeTruthy();
    expect(step(dialog)).toBe(JOURNEY_COPY.step(2, 3));
    expect(dialog.querySelector('[data-done="installed"]')).toBeNull();
    expect(callsOfKind(bridge, 'channelInstall')).toEqual([]);
  });

  it('Cancel on the install card revokes its approval and installs nothing', SLOW, async () => {
    platform.mac = true;
    const { bridge, installs, revoked } = withoutResend();
    const dialog = await openJourney(bridge);
    fireEvent.click(dialog.querySelector('[data-choice="resend"]') as HTMLElement);
    fireEvent.click(within(dialog).getByRole('button', { name: ADD_ACCOUNT_COPY.next }));
    const card = await within(dialog).findByRole(
      'region',
      { name: `Approve: ${ADD_ACCOUNT_COPY.installWhat('Resend')}` },
      SLOW,
    );
    fireEvent.click(within(card).getByRole('button', { name: ADD_ACCOUNT_COPY.cancel }));
    await waitFor(() => expect(revoked()).toEqual([APPROVAL]));
    expect(installs).toEqual([{ kind: 'channelInstall', channel: 'resend' }]);
  });

  it('off a Mac, a channel that is not here is not offered', SLOW, async () => {
    platform.mac = false;
    const { bridge, installs } = withoutResend();
    const dialog = await openJourney(bridge);
    expect(dialog.querySelector('[data-choice="resend"]')).toBeNull();
    expect(dialog.querySelector('[data-choice="gmail"]')).not.toBeNull();
    expect(dialog.textContent).not.toContain(ADD_ACCOUNT_COPY.notHere);
    expect(installs).toEqual([]);
  });
});

/** The `cli` calls of one kind, as the bridge recorded them. */
function callsOfKind(bridge: FakeBridge, kind: Call['kind']): Call[] {
  return bridge.calls
    .filter(({ command }) => command === 'cli')
    .map(({ args }) => args as Call)
    .filter((call) => call.kind === kind);
}
