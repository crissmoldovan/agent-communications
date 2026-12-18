/*
 * Emails from a Slack workspace (discover people design §4; board `people-discover.html`, `#signin`, `#signin-org`,
 * `#signin-wait`, `#slack-account`): the sheet's steps for the person's own app and an organisation's, Waiting for Slack,
 * what a finish with and without emails does, and the Slack account's Emails row. Nothing reaches Slack: the sign-in's
 * start, finish and the manifest are made-up answers.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BridgeProvider } from '../bridge-context.tsx';
import type { Call, CliResult, Installation } from '../ipc.ts';
import { ACCOUNTS_COPY } from '../screens/Accounts.tsx';
import {
  EMAILS_COPY,
  type EmailsWorkspace,
  isManifestPage,
  SlackEmailsSheet,
} from '../screens/accounts/SlackEmailsSheet.tsx';
import { createFakeBridge, EXAMPLE_INSTALLATION, type FakeBridge, failed, ok } from './fake-bridge.ts';
import { renderApp } from './render.tsx';

const SLOW = { timeout: 60_000 };
const OWN: EmailsWorkspace = { alias: 'acme/slack', name: 'Acme', organisation: false, mode: 'read' };
const ORG: EmailsWorkspace = { ...OWN, organisation: true };
const PAGE = 'https://api.slack.com/apps/A0ACMEAPP/app-manifest';
const MANIFEST = {
  display_information: { name: 'Agent Comms' },
  oauth_config: { scopes: { user: ['users:read', 'users:read.email'] } },
};

function held(): { promise: Promise<void>; release: () => void } {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

/** Slack's sign-in, answered: its start's link, and a finish that gives `emails`, once `finishHeld` settles. */
function sheetBridge({
  emails,
  emailsReason,
  finishHeld,
  manifestUrl = PAGE,
  version = '0.37.0',
}: {
  emails: boolean;
  emailsReason?: 'APP_NOT_UPDATED' | 'ORGANISATION_APP';
  finishHeld?: Promise<void>;
  manifestUrl?: string | null;
  version?: string;
}): FakeBridge {
  const installation: Installation = { ...EXAMPLE_INSTALLATION, version };
  const answers: Partial<Record<Call['kind'], (call: Call) => Promise<CliResult> | CliResult>> = {
    slackManifest: () =>
      ok({ mode: 'read', manifest: MANIFEST, workspace: 'acme/slack', appId: 'A0ACMEAPP', manifestUrl }),
    signInStart: () =>
      ok({
        flowId: 'flow_acme',
        authUrl: 'https://slack.com/oauth/v2/authorize?client_id=1',
        expiresAt: '2099-01-01T00:00:00.000Z',
      }),
    signInFinish: async () => {
      if (finishHeld !== undefined) await finishHeld;
      return ok({ alias: 'acme/slack', mode: 'read', emails, ...(emailsReason === undefined ? {} : { emailsReason }) });
    },
  };
  const base = createFakeBridge({ installation: async () => installation });
  return createFakeBridge({
    installation: async () => installation,
    cli: async (call) => (await answers[call.kind]?.(call)) ?? base.cli(call),
  });
}

const kinds = (bridge: FakeBridge) =>
  bridge.calls.filter((call) => call.command === 'cli').map((call) => (call.args as Call).kind);

function renderSheet(bridge: FakeBridge, workspace: EmailsWorkspace) {
  const onEmails = vi.fn();
  const onClose = vi.fn();
  render(
    <BridgeProvider bridge={bridge}>
      <SlackEmailsSheet workspace={workspace} onClose={onClose} onEmails={onEmails} />
    </BridgeProvider>,
  );
  return { onEmails, onClose, dialog: screen.getByRole('dialog') };
}

afterEach(() => cleanup());

describe('the Slack emails sheet', () => {
  it('opens only the app’s own manifest page on api.slack.com', () => {
    expect(isManifestPage(PAGE)).toBe(true);
    for (const bad of [
      'https://api.slack.com/apps',
      'https://api.slack.com/apps/A0ACMEAPP/oauth',
      'https://evil.example/apps/A0ACMEAPP/app-manifest',
      'http://api.slack.com/apps/A0ACMEAPP/app-manifest',
      'https://api.slack.com/apps/a0acme/app-manifest',
      null,
    ])
      expect(isManifestPage(bad)).toBe(false);
  });

  it(
    'your own app (`#signin`): two steps — Update the app, then Sign in again — and emails close it',
    SLOW,
    async () => {
      const finish = held();
      const bridge = sheetBridge({ emails: true, finishHeld: finish.promise });
      const { onEmails, onClose, dialog } = renderSheet(bridge, OWN);
      expect(within(dialog).getByText(EMAILS_COPY.title('Acme'))).toBeTruthy();
      const steps = [...dialog.querySelectorAll<HTMLElement>('li[data-step]')];
      expect(steps.map((step) => step.textContent)).toEqual([
        `1${EMAILS_COPY.updateApp}${EMAILS_COPY.openPage}${EMAILS_COPY.done}`,
        `2${EMAILS_COPY.signInAgain}${EMAILS_COPY.signIn}`,
      ]);
      // Sign in waits for the app to be updated.
      const signIn = within(dialog).getByRole('button', { name: EMAILS_COPY.signIn });
      expect(signIn.hasAttribute('disabled')).toBe(true);
      // Open its page: the app's new manifest copied, and its own manifest page opened.
      fireEvent.click(within(dialog).getByRole('button', { name: EMAILS_COPY.openPage }));
      await waitFor(() => expect(within(dialog).getByRole('status').textContent).toBe(EMAILS_COPY.copied));
      expect(bridge.calls.filter((call) => call.command === 'cli').map((call) => call.args)).toContainEqual({
        kind: 'slackManifest',
        workspace: 'acme/slack',
        mode: 'read',
      });
      expect(bridge.calls.find((call) => call.command === 'copyText')?.args).toBe(JSON.stringify(MANIFEST, null, 2));
      expect(bridge.calls.filter((call) => call.command === 'openLink').map((call) => call.args)).toEqual([PAGE]);
      fireEvent.click(within(dialog).getByRole('button', { name: EMAILS_COPY.done }));
      expect(dialog.querySelector('li[data-step="1"]')?.hasAttribute('data-done')).toBe(true);
      fireEvent.click(within(dialog).getByRole('button', { name: EMAILS_COPY.signIn }));
      // Waiting for Slack (`#signin-wait`): the button stays, busy with its spinner, until the finish.
      const waiting = await within(dialog).findByRole('button', { name: EMAILS_COPY.waiting });
      expect(waiting.getAttribute('aria-busy')).toBe('true');
      expect(waiting.querySelector('[data-slot="button-spinner"]')).not.toBeNull();
      // Signing in again in the same mode starts at once, with no approval.
      expect(bridge.calls.filter((call) => call.command === 'cli').map((call) => call.args)).toContainEqual({
        kind: 'signInStart',
        channel: 'slack',
        account: 'acme/slack',
        again: true,
        mode: 'read',
      });
      // Escape doesn't close it while it waits.
      fireEvent.keyDown(dialog, { key: 'Escape' });
      expect(onClose).not.toHaveBeenCalled();
      finish.release();
      await waitFor(() => expect(onEmails).toHaveBeenCalledTimes(1));
    },
  );

  it('a finish without emails goes back to step 1', SLOW, async () => {
    const bridge = sheetBridge({ emails: false, emailsReason: 'APP_NOT_UPDATED' });
    const { onEmails, dialog } = renderSheet(bridge, OWN);
    fireEvent.click(within(dialog).getByRole('button', { name: EMAILS_COPY.done }));
    fireEvent.click(within(dialog).getByRole('button', { name: EMAILS_COPY.signIn }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe(EMAILS_COPY.noEmailsYet);
    expect(dialog.querySelector('li[data-step="1"]')?.hasAttribute('data-done')).toBe(false);
    expect(within(dialog).getByRole('button', { name: EMAILS_COPY.signIn }).hasAttribute('disabled')).toBe(true);
    expect(onEmails).not.toHaveBeenCalled();
  });

  it(
    'an organisation’s app (`#signin-org`): one step; without emails it says the app doesn’t ask yet',
    SLOW,
    async () => {
      const bridge = sheetBridge({ emails: false, emailsReason: 'ORGANISATION_APP' });
      const { onEmails, dialog } = renderSheet(bridge, ORG);
      expect([...dialog.querySelectorAll('li[data-step]')].map((step) => step.textContent)).toEqual([
        `1${EMAILS_COPY.signInAgain}${EMAILS_COPY.signIn}`,
      ]);
      expect(within(dialog).queryByRole('button', { name: EMAILS_COPY.openPage })).toBeNull();
      fireEvent.click(within(dialog).getByRole('button', { name: EMAILS_COPY.signIn }));
      expect((await within(dialog).findByRole('alert')).textContent).toBe(EMAILS_COPY.orgNotYet('Acme'));
      expect(onEmails).not.toHaveBeenCalled();
      expect(kinds(bridge)).not.toContain('slackManifest');
    },
  );

  it(
    'Open its page asks Slack’s CLI for the manifest each time, and copies it as given — never one of its own',
    SLOW,
    async () => {
      let asked = 0;
      const later = { ...MANIFEST, oauth_config: { ...MANIFEST.oauth_config, pkce_enabled: false } };
      const installation: Installation = { ...EXAMPLE_INSTALLATION, version: '0.37.0' };
      const base = createFakeBridge({ installation: async () => installation });
      const bridge = createFakeBridge({
        installation: async () => installation,
        cli: async (call) => {
          if (call.kind !== 'slackManifest') return base.cli(call);
          asked += 1;
          return ok({ mode: 'read', manifest: asked === 1 ? MANIFEST : later, appId: 'A0ACMEAPP', manifestUrl: PAGE });
        },
      });
      const { dialog } = renderSheet(bridge, OWN);
      const open = within(dialog).getByRole('button', { name: EMAILS_COPY.openPage });
      fireEvent.click(open);
      await waitFor(() => expect(bridge.calls.filter((call) => call.command === 'copyText')).toHaveLength(1));
      await waitFor(() => expect(open.getAttribute('aria-busy')).not.toBe('true'));
      fireEvent.click(open);
      await waitFor(() => expect(bridge.calls.filter((call) => call.command === 'copyText')).toHaveLength(2));
      expect(asked).toBe(2);
      expect(bridge.calls.filter((call) => call.command === 'copyText').map((call) => call.args)).toEqual([
        JSON.stringify(MANIFEST, null, 2),
        JSON.stringify(later, null, 2),
      ]);
    },
  );

  it('a page that isn’t the app’s own is never opened', SLOW, async () => {
    const bridge = sheetBridge({ emails: true, manifestUrl: 'https://evil.example/apps/A0ACMEAPP/app-manifest' });
    const { dialog } = renderSheet(bridge, OWN);
    fireEvent.click(within(dialog).getByRole('button', { name: EMAILS_COPY.openPage }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe(EMAILS_COPY.noPage);
    expect(bridge.calls.filter((call) => call.command === 'openLink')).toEqual([]);
  });

  it('Cancel stops the waiting', SLOW, async () => {
    const finish = held();
    const bridge = sheetBridge({ emails: true, finishHeld: finish.promise });
    const { onEmails, onClose, dialog } = renderSheet(bridge, ORG);
    fireEvent.click(within(dialog).getByRole('button', { name: EMAILS_COPY.signIn }));
    await within(dialog).findByRole('button', { name: EMAILS_COPY.waiting });
    fireEvent.click(within(dialog).getByRole('button', { name: EMAILS_COPY.cancel }));
    expect(onClose).toHaveBeenCalledTimes(1);
    finish.release();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(onEmails).not.toHaveBeenCalled();
  });
});

describe('the Slack account’s Emails row (`#slack-account`)', () => {
  it('reads Off with Sign in again…, and On once Slack gives emails', SLOW, async () => {
    const workspace = {
      alias: 'example/slack',
      accountId: 'acc_01EXAMPLE000000000000001',
      workspaceId: 'T0EXAMPLE',
      workspaceName: 'Example',
      userId: 'U0EXAMPLE',
      mode: 'read',
      grantedScopes: ['channels:history'],
      emails: false,
      createdAt: '2026-10-02T09:00:00.000Z',
    };
    // Workspace → Accounts as before workspaces: the row is read from Slack's own answer, whatever core says.
    const installation: Installation = { ...EXAMPLE_INSTALLATION, version: '0.36.0' };
    const base = createFakeBridge({ installation: async () => installation });
    const bridge = createFakeBridge({
      installation: async () => installation,
      cli: async (call) => {
        if (call.kind === 'accounts' && call.product === 'slack') return ok([workspace]);
        if (call.kind === 'signInStart')
          return ok({
            flowId: 'flow_x',
            authUrl: 'https://slack.com/oauth/v2/authorize?client_id=1',
            expiresAt: '2099-01-01T00:00:00.000Z',
          });
        if (call.kind === 'signInFinish') return ok({ ...workspace, emails: true });
        if (call.kind === 'slackManifest') return failed('USAGE', 'not asked in this test');
        return base.cli(call);
      },
    });
    renderApp(bridge, { screen: 'workspace' });
    const list = await screen.findByRole('region', { name: ACCOUNTS_COPY.list });
    const row = await waitFor(() => {
      const found = list.querySelector<HTMLElement>('[data-account="example/slack"] button');
      if (found === null) throw new Error('no row');
      return found;
    });
    fireEvent.click(row);
    const page = await screen.findByRole('region', { name: 'example/slack' });
    const fact = await waitFor(() => {
      const found = page.querySelector<HTMLElement>('[data-slot="emails-fact"]');
      if (found === null) throw new Error('no Emails row');
      return found;
    });
    expect(fact.textContent).toContain(EMAILS_COPY.off);
    fireEvent.click(within(fact).getByRole('button', { name: EMAILS_COPY.signInAgainOpen }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: EMAILS_COPY.done }));
    fireEvent.click(within(dialog).getByRole('button', { name: EMAILS_COPY.signIn }));
    await waitFor(() => expect(page.querySelector('[data-slot="emails-fact"]')?.textContent).toBe(EMAILS_COPY.on));
    expect(await screen.findByText(EMAILS_COPY.emailsOn('Example'))).toBeTruthy();
  });
});
