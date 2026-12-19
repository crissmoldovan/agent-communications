import { expect, type Page, test } from '@playwright/test';
import accountsGmail from '../src/test/fixtures/accounts-gmail.populated.json' with { type: 'json' };
import accountsResend from '../src/test/fixtures/accounts-resend.populated.json' with { type: 'json' };
import accountsSlack from '../src/test/fixtures/accounts-slack.populated.json' with { type: 'json' };
import behaviour from '../src/test/fixtures/behaviour.json' with { type: 'json' };
import doctorWhatsapp from '../src/test/fixtures/doctor-whatsapp.json' with { type: 'json' };
import label from '../src/test/fixtures/label.populated.json' with { type: 'json' };
import { installMockIpc } from './support/mock-ipc.ts';
import { openWorkspaceSettings } from './support/sections.ts';

const FOLDERS = {
  configDir: '/example/home/.config/agent-communications',
  stateDir: '/example/home/.config/agent-communications/state',
  dataDir: '/example/home/.local/share/agent-communications',
  secretsDir: '/example/home/.config/agent-communications/secrets',
};

type Recorded = { cmd: string; args: { call?: { kind: string } } };

/**
 * Everything installed, with a second mailbox that needs attention and a WhatsApp account whose chats this Mac may not
 * read: Gmail and WhatsApp each have one account that needs a look.
 */
function scenario(): Record<string, unknown> {
  return {
    installation: {
      installed: true,
      version: '0.24.0',
      present: ['core', 'gmail', 'slack', 'resend', 'whatsapp', 'events-daemon'],
      folders: FOLDERS,
      problem: null,
    },
    take_deep_link: null,
    open_in_terminal: { outcome: 'opened', via: 'Terminal', revoked: null },
    cli: {
      approvalsPending: [],
      updateStatus: null,
      standingList: { approvals: [] },
      eventsStatus: { owner: 'not-running' },
      label,
      behaviour,
      accounts: {
        gmail: [
          ...accountsGmail,
          { ...accountsGmail[0], alias: 'example/gmail-work', email: 'jo@work.example', health: 'needs-attention' },
        ],
        slack: accountsSlack,
        resend: accountsResend,
      },
      doctor: {
        core: { ok: true, checks: [] },
        whatsapp: {
          ...doctorWhatsapp,
          accounts: [
            { ...doctorWhatsapp.accounts[0], access: { state: 'denied', hint: 'Allow it in System Settings.' } },
          ],
        },
      },
    },
  };
}

/**
 * The workspace's settings at Accounts: Accounts left the sidebar for the cog (screens rework design 2026-11-16, §4; N14).
 * A core with no workspaces yet (0.24.0) lists every account there, by channel.
 */
async function openAccounts(page: Page): Promise<void> {
  await page.goto('/');
  await openWorkspaceSettings(page, /^Accounts/);
  await expect(page.getByRole('heading', { level: 1, name: 'Workspace' })).toBeVisible();
}

const recorded = (page: Page): Promise<Recorded[]> =>
  page.evaluate(() => (window as unknown as { __calls: Recorded[] }).__calls ?? []);

test('one group per channel, each row saying what needs a look, and each account opened beside the list', async ({
  page,
}) => {
  // The tabs became one list grouped by channel, each account opened beside it (sub-navigation design N14;
  // `Accounts.tsx`: "an older core with no workspaces lists every account by channel"), with one Add an account….
  await installMockIpc(page, scenario());
  await openAccounts(page);
  const list = page.getByRole('region', { name: 'Accounts' });
  await expect(list.getByRole('region')).toHaveCount(4);
  const groups = await list
    .getByRole('region')
    .evaluateAll((each) => each.map((one) => one.getAttribute('aria-label')));
  expect(groups).toEqual(['Gmail mailboxes', 'Slack workspaces', 'Resend accounts', 'WhatsApp accounts']);

  const mailboxes = list.getByRole('list', { name: 'Gmail mailboxes' });
  await expect(mailboxes.getByRole('listitem')).toHaveCount(2);
  // The mailbox that needs attention says so in its row; the other is working.
  await expect(mailboxes.locator('[data-account="example/gmail-work"]')).toContainText('Sign in again');
  await expect(mailboxes.locator('[data-account="example/gmail"]')).toContainText('Working');
  await expect(
    list.getByRole('list', { name: 'Slack workspaces' }).locator('[data-account="example/slack"]'),
  ).toContainText('Working');
  await expect(page.getByRole('button', { name: 'Add an account…' })).toBeVisible();

  // WhatsApp's account needs a look; opened beside the list, it says why and what fixes it.
  const whatsapp = list.getByRole('list', { name: 'WhatsApp accounts' }).getByRole('listitem');
  await expect(whatsapp).toHaveCount(1);
  await expect(whatsapp).toContainText('Needs a look');
  await whatsapp.getByRole('button').click();
  const about = page.getByRole('region', { name: 'About' });
  await expect(about).toContainText('denied');
  await expect(about).toContainText('Allow it in System Settings.');

  // Showing the list read each channel once and changed nothing.
  const cli = (await recorded(page)).filter((call) => call.cmd === 'cli').map((call) => call.args.call?.kind);
  for (const kind of cli) {
    expect([
      'approvalsPending',
      'updateStatus',
      'standingList',
      'eventsStatus',
      'doctor',
      'accounts',
      'label',
      'behaviour',
      // The events service's own version, which says whether it has the queue (0.30.0).
      'version',
      // Once core takes messages (0.35.0): the taking settings, here and in the shared read of Not taken.
      'taking',
      'takesList',
      'eventsMessagesList',
    ]).toContain(kind);
  }
  expect((await recorded(page)).map((call) => call.cmd)).not.toContain('open_in_terminal');
});

test('the writing profile hint shows on hover', async ({ page }) => {
  await installMockIpc(page, scenario());
  await openAccounts(page);
  await page.getByRole('button', { name: 'About writing profiles' }).hover();
  await expect(page.getByRole('tooltip')).toHaveText(
    "Your own profile applies to every message an agent writes for you; each account's adds to it.",
  );
});
