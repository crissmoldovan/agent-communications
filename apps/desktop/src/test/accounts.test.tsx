import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { InboxView } from '../cli-types.ts';
import type { Call, TerminalOutcome } from '../ipc.ts';
import { ACCOUNTS_COPY, PROFILE_HINT } from '../screens/Accounts.tsx';
import { ACCOUNT_PAGE_COPY } from '../screens/accounts/AccountPage.tsx';
import { cliKinds, createFakeBridge, EXAMPLE_FOLDERS, EXAMPLE_INSTALLATION, failed } from './fake-bridge.ts';
import accountsGmail from './fixtures/accounts-gmail.populated.json';
import doctorWhatsapp from './fixtures/doctor-whatsapp.json';
import { renderApp } from './render.tsx';

/*
 * Accounts as Workspace's own part (sub-navigation design N14), on a core with no workspaces yet: every account by
 * channel, each opening its page beside the list, so nothing Accounts showed is out of reach. Made-up names only.
 */

/** The list of accounts: its own column beside the page. */
function list(): Promise<HTMLElement> {
  return screen.findByRole('region', { name: ACCOUNTS_COPY.list });
}

/** A channel's group in the list, by its name, once it is there. */
async function group(name: string): Promise<HTMLElement> {
  return within(await list()).findByRole('region', { name });
}

/** An account's row in the list, by its name for agents. */
async function row(account: string): Promise<HTMLElement> {
  const found = await list();
  return waitFor(() => {
    const item = found.querySelector<HTMLElement>(`[data-account="${account}"]`);
    if (item === null) throw new Error(`no row for ${account}`);
    return item;
  });
}

/** Opens an account's page from its row; it shows beside the list. */
async function open(account: string): Promise<HTMLElement> {
  fireEvent.click(within(await row(account)).getByRole('button'));
  return screen.findByRole('region', { name: account });
}

/** Presses one of the account page's ⋯ items (L3: the primary on its name's row, the rest in ⋯). */
async function pressMenu(page: HTMLElement, item: string): Promise<void> {
  fireEvent.click(within(page).getByRole('button', { name: /^More for / }));
  fireEvent.click(await screen.findByRole('menuitem', { name: item }));
}

/** Whether one of the ⋯ items is offered, the menu opened and closed again. */
async function offered(page: HTMLElement, item: string): Promise<boolean> {
  fireEvent.click(within(page).getByRole('button', { name: /^More for / }));
  await screen.findAllByRole('menuitem');
  const found = screen.queryByRole('menuitem', { name: item }) !== null;
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('menuitem')).toBeNull());
  return found;
}

/** An account page's About. */
function about(page: HTMLElement): HTMLElement {
  return within(page).getByRole('region', { name: ACCOUNT_PAGE_COPY.about });
}

/** A Gmail mailbox like the fixture's, under another name, and in the health given. */
function mailbox(alias: string, health: InboxView['health']): InboxView {
  return { ...(accountsGmail[0] as InboxView), alias, email: `${alias.replace('/', '.')}@example.com`, health };
}

/** WhatsApp's status, with one account in each access state given. */
function whatsappIn(...states: string[]): unknown {
  return {
    ...doctorWhatsapp,
    accounts: states.map((state, index) => ({
      ...doctorWhatsapp.accounts[0],
      account: `example/whatsapp-${index}`,
      access: { state },
    })),
  };
}

/** The `accounts` products asked for, in order. */
function accountsAsked(calls: { command: string; args: unknown }[]): string[] {
  return calls
    .filter((call) => call.command === 'cli' && (call.args as Call).kind === 'accounts')
    .map((call) => (call.args as Extract<Call, { kind: 'accounts' }>).product);
}

describe('Workspace → Accounts, with no workspaces yet', () => {
  it('lists every account by channel; each opens beside the list with its facts', async () => {
    const bridge = createFakeBridge();
    renderApp(bridge, { screen: 'workspace' });
    // By channel, in the app's order, each named by who it is.
    const groups = within(await list())
      .getAllByRole('region')
      .map((each) => each.getAttribute('aria-label'));
    expect(groups).toEqual(['Gmail mailboxes', 'Slack workspaces', 'Resend accounts', 'WhatsApp accounts']);
    expect(within(await group('Gmail mailboxes')).getByText('jo@example.com')).toBeTruthy();
    // Nothing is read for an account's page until one is opened.
    expect(cliKinds(bridge)).not.toContain('label');

    const gmail = about(await open('example/gmail'));
    expect(within(gmail).getByText('jo@example.com')).toBeTruthy();
    // Send policy set on the mailbox; change policy inherited from the defaults; the label a rule sends as the person.
    expect(within(gmail).getByText('confirm')).toBeTruthy();
    expect(within(gmail).getByText('chat (default)')).toBeTruthy();
    expect(await within(gmail).findByText('as you, with no label')).toBeTruthy();

    const slack = about(await open('example/slack'));
    expect(within(slack).getByText('send')).toBeTruthy();
    expect(await within(slack).findByText('app')).toBeTruthy();

    const resend = about(await open('example/resend'));
    expect(within(resend).getByText('read')).toBeTruthy();
    expect(within(resend).getByText('never (default)')).toBeTruthy();
    expect(within(resend).getByText('confirm')).toBeTruthy();

    const whatsapp = about(await open('example/whatsapp'));
    expect(within(whatsapp).getByText('readable')).toBeTruthy();

    // Each list from its own launcher, and WhatsApp from its status.
    expect(accountsAsked(bridge.calls).sort()).toEqual(['gmail', 'resend', 'slack']);
    expect(bridge.calls).toContainEqual({ command: 'cli', args: { kind: 'doctor', product: 'whatsapp' } });
    // Showing asks for nothing to change.
    expect(cliKinds(bridge)).not.toContain('profileInit');
    expect(bridge.calls.map((call) => call.command)).not.toContain('openProfile');
  });

  it('a channel whose launcher is missing has no group, and nothing is asked of it', async () => {
    const bridge = createFakeBridge({
      installation: async () => ({ ...EXAMPLE_INSTALLATION, present: ['core', 'slack'] }),
    });
    renderApp(bridge, { screen: 'workspace' });
    await group('Slack workspaces');
    expect(
      within(await list())
        .getAllByRole('region')
        .map((each) => each.getAttribute('aria-label')),
    ).toEqual(['Slack workspaces']);
    expect(accountsAsked(bridge.calls)).toEqual(['slack']);
    expect(bridge.calls).not.toContainEqual({ command: 'cli', args: { kind: 'doctor', product: 'whatsapp' } });
  });

  it('a channel with no accounts says so, and one that failed says what went wrong', async () => {
    const bridge = createFakeBridge(
      {},
      {
        accounts: (call: Call) =>
          (call as Extract<Call, { kind: 'accounts' }>).product === 'resend' ? { accounts: [] } : [],
        // WhatsApp's status in a shape this app does not know: said, not a broken screen.
        doctor: (call: Call) =>
          (call as Extract<Call, { kind: 'doctor' }>).product === 'whatsapp'
            ? { accounts: 'not a list' }
            : { ok: true, checks: [] },
      },
    );
    const failing = createFakeBridge({
      cli: async (call) =>
        call.kind === 'accounts' && call.product === 'slack'
          ? failed('CONFIG', 'the configuration cannot be read')
          : bridge.cli(call),
    });
    renderApp(failing, { screen: 'workspace' });
    expect(await within(await group('Gmail mailboxes')).findByText('No mailboxes yet.')).toBeTruthy();
    expect(await within(await group('Resend accounts')).findByText('No Resend accounts yet.')).toBeTruthy();
    expect(await within(await group('Slack workspaces')).findByText('the configuration cannot be read')).toBeTruthy();
    expect(
      await within(await group('WhatsApp accounts')).findByText('WhatsApp answered in a shape this app cannot read.'),
    ).toBeTruthy();
  });

  it('Open writing profile, on an account’s page, calls openProfile with the account', async () => {
    const bridge = createFakeBridge();
    renderApp(bridge, { screen: 'workspace' });
    const page = await open('example/gmail');
    await pressMenu(page, ACCOUNTS_COPY.openProfile);
    // The path is a literal value, set in mono after the word.
    const said = await within(page).findByRole('status');
    expect(said.textContent).toBe(`Created ${EXAMPLE_FOLDERS.configDir}/compose/example/gmail.md`);
    expect(said.querySelector('.font-mono')?.textContent).toBe(`${EXAMPLE_FOLDERS.configDir}/compose/example/gmail.md`);
    expect(bridge.calls.filter((call) => call.command === 'openProfile')).toEqual([
      { command: 'openProfile', args: { account: 'example/gmail' } },
    ]);
  });

  it('your own writing profile is at the list’s top: one already there is opened, and says so', async () => {
    const bridge = createFakeBridge({
      openProfile: async () => ({ path: `${EXAMPLE_FOLDERS.configDir}/compose/user.md`, created: false }),
    });
    renderApp(bridge, { screen: 'workspace' });
    const accounts = await list();
    fireEvent.click(await within(accounts).findByRole('button', { name: ACCOUNTS_COPY.ownProfile }));
    const said = await within(accounts).findByRole('status');
    expect(said.textContent).toBe(`Opened ${EXAMPLE_FOLDERS.configDir}/compose/user.md`);
    // Your own profile, which every account reads: no account named.
    expect(bridge.calls.filter((call) => call.command === 'openProfile')).toEqual([
      { command: 'openProfile', args: {} },
    ]);
  });

  it('what a writing profile is stays one hover or focus away, beside its button', async () => {
    renderApp(createFakeBridge(), { screen: 'workspace' });
    const accounts = await list();
    // The line no longer stands on the page; its words are the hint's.
    expect(within(accounts).queryByText(PROFILE_HINT)).toBeNull();
    const hint = await within(accounts).findByRole('button', { name: ACCOUNTS_COPY.aboutProfiles });
    fireEvent.mouseEnter(hint);
    fireEvent.pointerEnter(hint);
    fireEvent.focus(hint);
    expect((await screen.findByRole('tooltip')).textContent).toBe(PROFILE_HINT);
  });

  it('Add an account asks what kind and a name; an invalid name never reaches the bridge', async () => {
    const bridge = createFakeBridge();
    renderApp(bridge, { screen: 'workspace' });
    fireEvent.click(await screen.findByRole('button', { name: ACCOUNTS_COPY.add }));
    const dialog = await screen.findByRole('dialog', { name: ACCOUNTS_COPY.addTitle });
    // One Add for every channel; no workspace to ask about.
    expect(within(dialog).queryByText(ACCOUNTS_COPY.which)).toBeNull();
    const name = within(dialog).getByRole('textbox', { name: ACCOUNTS_COPY.name });
    const run = within(dialog).getByRole('button', { name: 'Connect Gmail…' });

    for (const typed of ['', 'Example Gmail', '-x', 'con/gmail', 'example/gmail‮', 'example/gmail; rm -rf ~']) {
      fireEvent.change(name, { target: { value: typed } });
      fireEvent.click(run);
      expect(
        await within(dialog).findByText('Names look like organisation/platform, such as example/gmail.'),
      ).toBeTruthy();
    }
    // A name the grammar takes, but for another channel: a mailbox's ends in /gmail.
    fireEvent.change(name, { target: { value: 'example/slack' } });
    fireEvent.click(run);
    expect(await within(dialog).findByText("A mailbox's name ends in /gmail, such as example/gmail.")).toBeTruthy();

    expect(bridge.calls.map((call) => call.command)).not.toContain('openInTerminal');
  });

  it('Add an account opens the terminal with the sign-in of the kind chosen', async () => {
    const bridge = createFakeBridge();
    renderApp(bridge, { screen: 'workspace' });
    for (const [kind, product, account] of [
      ['Gmail', 'gmail', 'example/gmail-work'],
      ['Slack', 'slack', 'example/slack-ops'],
      ['Resend', 'resend', 'example/resend'],
    ] as const) {
      fireEvent.click(await screen.findByRole('button', { name: ACCOUNTS_COPY.add }));
      const dialog = await screen.findByRole('dialog', { name: ACCOUNTS_COPY.addTitle });
      fireEvent.click(within(dialog).getByRole('button', { name: kind }));
      fireEvent.change(within(dialog).getByRole('textbox', { name: ACCOUNTS_COPY.name }), {
        target: { value: account },
      });
      fireEvent.click(within(dialog).getByRole('button', { name: `Connect ${kind}…` }));
      expect(await within(dialog).findByText('Opened in Terminal.')).toBeTruthy();
      expect(bridge.calls.at(-1)).toEqual({
        command: 'openInTerminal',
        args: { kind: 'signIn', product, account, again: false },
      });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    }
  });

  it('Sign in again, at an account page’s head, sends again: true, for Gmail and Slack only', async () => {
    const bridge = createFakeBridge();
    renderApp(bridge, { screen: 'workspace' });
    const slack = await open('example/slack');
    // Working, so in ⋯: the head's own button is Rename.
    await pressMenu(slack, ACCOUNTS_COPY.signInAgain);
    expect(await within(slack).findByText('Opened in Terminal.')).toBeTruthy();
    expect(bridge.calls.filter((call) => call.command === 'openInTerminal')).toEqual([
      { command: 'openInTerminal', args: { kind: 'signIn', product: 'slack', account: 'example/slack', again: true } },
    ]);
    expect(await offered(await open('example/gmail'), ACCOUNTS_COPY.signInAgain)).toBe(true);
    // Resend's key is added again, not signed in again; WhatsApp has nothing to sign in to.
    expect(await offered(await open('example/resend'), ACCOUNTS_COPY.signInAgain)).toBe(false);
    expect(await offered(await open('example/whatsapp'), ACCOUNTS_COPY.signInAgain)).toBe(false);
  });

  it('a page’s sign-in and profile keep what they came to, and a sign-in stays busy, across its parts', async () => {
    let finish = (_outcome: TerminalOutcome) => {};
    const bridge = createFakeBridge({
      openInTerminal: () =>
        new Promise<TerminalOutcome>((resolve) => {
          finish = resolve;
        }),
    });
    renderApp(bridge, { screen: 'workspace' });
    const page = await open('example/gmail');
    const signInItem = async () => {
      fireEvent.click(within(page).getByRole('button', { name: /^More for / }));
      return screen.findByRole('menuitem', { name: ACCOUNTS_COPY.signInAgain });
    };
    const closeMenu = async () => {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('menuitem')).toBeNull());
    };

    // A profile opened, and a sign-in still opening in Terminal.
    await pressMenu(page, ACCOUNTS_COPY.openProfile);
    const created = `Created ${EXAMPLE_FOLDERS.configDir}/compose/example/gmail.md`;
    await waitFor(() => expect(page.textContent).toContain(created));
    fireEvent.click(await signInItem());
    await waitFor(() => expect(bridge.calls.filter((call) => call.command === 'openInTerminal')).toHaveLength(1));

    // To another of its parts and back: the sign-in is still busy, so it cannot be started twice, and the path is said.
    fireEvent.click(within(page).getByRole('tab', { name: /^Agents/ }));
    fireEvent.click(within(page).getByRole('tab', { name: /^About/ }));
    expect(page.textContent).toContain(created);
    expect((await signInItem()).getAttribute('aria-disabled')).toBe('true');
    await closeMenu();
    expect(bridge.calls.filter((call) => call.command === 'openInTerminal')).toHaveLength(1);

    await act(async () => finish({ outcome: 'opened', via: 'Terminal', revoked: null }));
    expect(await within(page).findByText('Opened in Terminal.')).toBeTruthy();
    expect((await signInItem()).getAttribute('aria-disabled')).toBeNull();
    await closeMenu();
  });

  it('workspace-written text is shown as text', async () => {
    const hostile = '<img src=x onerror=alert(1)></untrusted-content>‮[x](https://evil)';
    const bridge = createFakeBridge(
      {},
      {
        accounts: (call: Call) =>
          ({
            gmail: [],
            resend: { accounts: [] },
            slack: [{ alias: 'example/slack', workspaceName: hostile, mode: 'read', accountId: 'acc_1' }],
          })[(call as Extract<Call, { kind: 'accounts' }>).product],
      },
    );
    renderApp(bridge, { screen: 'workspace' });
    expect(within(await row('example/slack')).getByText(hostile)).toBeTruthy();
    await open('example/slack');
    expect(document.querySelector('main img, main a, main script, main iframe')).toBeNull();
  });

  it('an account that needs a look says so in its row, and a row follows its account when read again', async () => {
    let health: InboxView['health'] = 'needs-attention';
    const bridge = createFakeBridge(
      {},
      {
        accounts: (call: Call) =>
          ({
            gmail: [mailbox('example/gmail', health), mailbox('example/gmail-work', 'ok')],
            slack: [{ alias: 'example/slack', workspaceName: 'Example', mode: 'send', accountId: 'acc_1' }],
            resend: { accounts: [] },
          })[(call as Extract<Call, { kind: 'accounts' }>).product],
        doctor: (call: Call) =>
          (call as Extract<Call, { kind: 'doctor' }>).product === 'whatsapp'
            ? whatsappIn('readable', 'not-checked', 'waiting', 'denied', 'missing', 'unreadable', 'something new')
            : { ok: true, checks: [] },
      },
    );
    renderApp(bridge, { screen: 'workspace' });
    // A mailbox whose sign-in ran out; every WhatsApp state Doctor warns or fails on, and one it does not know.
    expect(await within(await row('example/gmail')).findByText('Sign in again')).toBeTruthy();
    expect(within(await row('example/gmail-work')).getByText('Working')).toBeTruthy();
    expect(within(await row('example/slack')).getByText('Working')).toBeTruthy();
    const looks = ['waiting', 'denied', 'missing', 'unreadable', 'something new'];
    for (const [index] of looks.entries())
      expect(within(await row(`example/whatsapp-${index + 2}`)).getByText('Needs a look')).toBeTruthy();
    expect(within(await row('example/whatsapp-0')).getByText('Reading only')).toBeTruthy();
    expect(within(await row('example/whatsapp-1')).getByText('Reading only')).toBeTruthy();
    // Signed in again in Terminal; back in the app, the list is read again and the row says so.
    health = 'ok';
    await act(async () => window.dispatchEvent(new Event('focus')));
    await waitFor(async () => expect(within(await row('example/gmail')).getByText('Working')).toBeTruthy());
  });

  it('WhatsApp’s access: denied shows what fixes it in view; access that stops nothing keeps it as the hover', async () => {
    const denied = { state: 'denied', message: 'Agent Comms can’t read the chats.', hint: 'Allow Full Disk Access.' };
    const unchecked = { state: 'not-checked', message: 'Not checked on this run.' };
    const bridge = createFakeBridge(
      {},
      {
        doctor: (call: Call) =>
          (call as Extract<Call, { kind: 'doctor' }>).product === 'whatsapp'
            ? {
                ...doctorWhatsapp,
                accounts: [
                  { ...doctorWhatsapp.accounts[0], account: 'example/whatsapp-0', access: denied },
                  { ...doctorWhatsapp.accounts[0], account: 'example/whatsapp-1', access: unchecked },
                ],
              }
            : { ok: true, checks: [] },
      },
    );
    renderApp(bridge, { screen: 'workspace' });
    // Denied stops the person until they act: the state, in the warning's ink, and what fixes it, in view under it
    // (screen text design T6), not hidden in a hover or a screen reader's text.
    const blocked = about(await open('example/whatsapp-0'));
    expect(within(blocked).getByText('denied').className).toContain('text-warn');
    const fix = blocked.querySelector<HTMLElement>('[data-slot="access-fix"]');
    expect(fix?.textContent).toContain(denied.message);
    expect(fix?.textContent).toContain(denied.hint);
    expect(fix?.closest('.sr-only')).toBeNull();
    expect(blocked.querySelector('[data-slot="access-say"]')).toBeNull();
    // A state that stops nothing: its words are the state's hover, a keyboard stop a screen reader hears (T1, T2).
    const fine = about(await open('example/whatsapp-1'));
    expect(within(fine).getByText('not-checked').className).not.toContain('text-warn');
    expect(fine.querySelector('[data-slot="access-fix"]')).toBeNull();
    const hover = fine.querySelector<HTMLElement>('[data-slot="access-say"]');
    expect(hover?.getAttribute('tabindex')).toBe('0');
    expect(hover?.textContent).toContain(unchecked.message);
    expect(fine.textContent?.split(unchecked.message)).toHaveLength(2);
  });
});
