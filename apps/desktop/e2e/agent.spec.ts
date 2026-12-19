import { expect, type Locator, type Page, test } from '@playwright/test';
import { installMockIpc } from './support/mock-ipc.ts';
import { openSettings } from './support/sections.ts';

const FOLDERS = {
  configDir: '/example/home/.config/agent-communications',
  stateDir: '/example/home/.config/agent-communications/state',
  dataDir: '/example/home/.local/share/agent-communications',
  secretsDir: '/example/home/.config/agent-communications/secrets',
};

const ID = 'ap_0123456789ABCDEFGHJKMNPQRS';

const KINDS = (identity: 'agent' | 'me', kinds: string[]) =>
  kinds.map((kind) => ({ kind, identity, source: 'default', appearsAs: 'Jo Example (agent)' }));

/** Your agents' reads: the label with one exception, what agents may do, and a Gmail and a Slack account. */
const LABEL = {
  word: 'agent',
  words: ['agent', 'assistant', 'twin', 'minion', 'bot', 'fake', 'AI'],
  name: 'Jo Example',
  rules: [{ rule: { account: 'example/gmail', as: 'me' }, text: 'example/gmail: me', matches: true }],
  accounts: [
    {
      account: 'example/gmail',
      platform: 'gmail',
      channel: 'Gmail',
      phrase: 'Jo Example (agent)',
      kinds: KINDS('me', ['send', 'reply']),
      conversations: [],
    },
    {
      account: 'example/slack',
      platform: 'slack',
      channel: 'Slack',
      phrase: 'Jo Example (agent)',
      kinds: KINDS('agent', ['post', 'reply', 'reaction', 'edit', 'file']),
      conversations: [],
      style: 'app',
      appRoute: true,
    },
  ],
  ignored: [],
};

/** An installation with core, Gmail and Slack at `version`, Your agents' reads, and `cliResults`. */
function scenario(
  version: string,
  cliResults: Record<string, unknown> = {},
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    installation: { installed: true, version, present: ['core', 'gmail', 'slack'], folders: FOLDERS, problem: null },
    take_deep_link: null,
    cli: {
      approvalsPending: [],
      updateStatus: null,
      doctor: { core: { ok: true, checks: [] }, gmail: { ok: true, checks: [] }, slack: { healthy: true, checks: [] } },
      label: LABEL,
      behaviour: {
        rules: [],
        unreadable: [],
        accounts: [
          { account: 'example/gmail', allowed: 'all', conversations: [] },
          { account: 'example/slack', allowed: ['reply', 'reaction'], conversations: [] },
        ],
      },
      accounts: {
        gmail: [{ alias: 'example/gmail', email: 'jo@example.com', health: 'ok' }],
        slack: [{ alias: 'example/slack', workspaceName: 'Example', mode: 'send' }],
      },
      standingList: { approvals: [] },
    },
    cliResults,
    ...extra,
  };
}

type Recorded = { cmd: string; args: { call?: { kind: string }; approvalId?: string } };

async function calls(page: Page): Promise<Recorded[]> {
  return page.evaluate(() => (window as unknown as { __calls: Recorded[] }).__calls);
}

/**
 * Settings → Your agents, at How agents sign: Your agents left the sidebar for Settings' parts (screens rework design
 * 2026-11-16, §4, §6a).
 */
async function openYourAgents(page: Page): Promise<void> {
  await page.goto('/');
  await openSettings(page, /^Your agents/);
  await expect(page.getByRole('heading', { level: 2, name: 'Your agents', exact: true })).toBeVisible();
  await expect(
    page.getByRole('group', { name: 'Your agents’ parts' }).getByRole('button', { name: 'How agents sign' }),
  ).toHaveAttribute('aria-pressed', 'true');
}

/**
 * An account's Agents tab, in the workspace's settings: what agents may do there, and what goes as you, each the
 * account's own now (screens rework design §6, Workspace settings: Accounts · About · Agents; `GoesAsYou.tsx`). With no
 * workspaces (a core before them) the cog opens every account.
 */
async function openAccountAgents(page: Page, account: string): Promise<Locator> {
  await page.getByRole('button', { name: 'Workspace settings', exact: true }).click();
  await page
    .getByRole('region', { name: 'Accounts' })
    .locator(`[data-account="${account}"]`)
    .getByRole('button')
    .click();
  const opened = page.getByRole('region', { name: account });
  await opened.getByRole('tab', { name: /^Agents/ }).click();
  return opened;
}

test('what people see, from the label; an older core shows it read-only and changes nothing', async ({ page }) => {
  await installMockIpc(page, scenario('0.24.0'));
  await openYourAgents(page);
  await expect(page.getByText('Needs 0.34.0 or later; this machine has 0.24.0.')).toBeVisible();
  // What people see: the default tag's rows, and its preview, from core's label.
  const tagRows = page.locator('[data-slot="tag-rows"][data-scope="defaults"]');
  await expect(tagRows.locator('[data-part="name"] [data-slot="tag-value"]')).toHaveText('Jo Example');
  await expect(tagRows.locator('[data-part="word"] [data-slot="tag-value"]')).toHaveText('agent');
  await expect(page.locator('[data-slot="sign-default-preview"] [data-slot="look-from"]')).toHaveText(
    'Jo Example (agent)',
  );
  // Read-only: every switch off-limits, and no Change….
  const defaults = page.getByRole('region', { name: 'Default' });
  await expect(defaults.getByRole('switch')).toHaveCount(3);
  for (const each of await defaults.getByRole('switch').all()) await expect(each).toBeDisabled();
  await expect(defaults.getByRole('button', { name: /Change/ })).toHaveCount(0);
  await expect(page.locator('[data-slot="add-custom"]')).toHaveCount(0);

  // Per account, what agents may do is the account's own Agents tab now: Slack's says reply and react.
  const slack = await openAccountAgents(page, 'example/slack');
  const may = slack.getByRole('list', { name: 'What agents may do' });
  await expect(may.getByRole('switch', { checked: true })).toHaveCount(2);
  await expect(may.locator('[data-act="reply"]').getByRole('switch')).toBeChecked();
  await expect(may.locator('[data-act="reaction"]').getByRole('switch')).toBeChecked();
  // Nothing was changed: no label change was asked.
  expect((await calls(page)).filter((call) => /^label[A-Z]/.test(call.args.call?.kind ?? ''))).toEqual([]);
});

test('removing an exception that sends messages as you applies at once', async ({ page }) => {
  // Your agents' Exceptions are a Slack account's Goes as you now, on its Agents tab (`GoesAsYou.tsx`: "the one home of
  // what Your agents' exceptions were"): here, reactions on example/slack go as you, untagged.
  const rule = {
    rule: { account: 'example/slack', kinds: ['reaction'], as: 'me' },
    text: 'example/slack reaction: me',
  };
  const label = { ...LABEL, rules: [{ ...rule, matches: true }] };
  const base = scenario('0.34.0', {
    labelRuleRemove: { status: 'ok', exit: 0, data: { change: 'removeRule', changed: true, note: null, ...LABEL } },
  });
  await installMockIpc(page, { ...base, cli: { ...(base.cli as Record<string, unknown>), label } });
  await page.goto('/');
  const slack = await openAccountAgents(page, 'example/slack');
  const goes = slack.getByRole('list', { name: 'Goes as you' });
  const reactions = goes.getByRole('switch', { name: 'Reactions go as you' });
  await expect(reactions).toBeChecked();
  await expect(goes.getByRole('switch', { name: 'Replies go as you' })).not.toBeChecked();
  await reactions.click();
  await expect(reactions).not.toBeChecked();
  const bar = page.locator('[data-slot="draft-bar"]');
  await expect(bar.locator('[data-slot="draft-count"]')).toHaveText('1 change not applied');
  await bar.getByRole('button', { name: 'Review and approve' }).click();
  const dialog = page.getByRole('dialog', { name: 'Review and approve' });
  const change = dialog.locator('[data-slot="review-change"]');
  await expect(change.locator('[data-slot="review-title"]')).toHaveText('Reactions go as you');
  // Taking the tag back only takes away: nothing waits for a yes.
  await expect(change).not.toHaveAttribute('data-waits', /.*/);
  await dialog.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText('Applied', { exact: true })).toBeVisible();
  await expect(bar).toHaveCount(0);
  const recorded = await calls(page);
  expect(recorded.filter((call) => call.cmd === 'cli' && call.args.call?.kind === 'labelRuleRemove')).toEqual([
    { cmd: 'cli', args: { call: { kind: 'labelRuleRemove', account: 'example/slack', as: 'me', kinds: 'reaction' } } },
  ]);
  // Applied at once: no approval to answer, nothing opened in Terminal.
  expect(recorded.filter((call) => call.cmd === 'cli' && call.args.call?.kind === 'approvalSetAnswer')).toEqual([]);
  expect(recorded.map((call) => call.cmd)).not.toContain('open_in_terminal');
});

test('a new word shows core’s preview as text, and a yes macOS never gave revokes it', async ({ page }) => {
  // A new word goes into How agents sign's draft (sign/Draft.tsx, the owner's of 2026-11-18): the review shows core's
  // own words for it, from a dry run that writes nothing, so Cancel there has nothing to revoke. What is prepared and
  // then not confirmed by macOS is revoked: nothing waits on.
  const exact = 'Change the word\n  agent → twin\n<img src=x onerror=alert(1)>';
  const effects = ['every account: "Jo Example (agent)" → "Jo Example (twin)"'];
  // A core that reports the tag's switches (label design L9), so the rows take changes.
  const label = { ...LABEL, icon: null, show: { name: true, word: true, icon: true } };
  const base = scenario(
    '0.34.0',
    {
      labelApplyPreview: {
        status: 'ok',
        exit: 0,
        data: { steps: [{ index: 0, summary: exact, waits: true }], effects, approvalRequired: true },
      },
      labelApply: {
        status: 'approvalPending',
        approvalId: ID,
        preview: exact,
        expiresAt: '2026-10-26T23:10:00.000Z',
        label: { waits: [exact], effects },
      },
      approvalSetAnswer: {
        status: 'failed',
        exit: -1,
        code: 'APP_NOT_CONFIRMED',
        message: 'Not approved: macOS didn’t confirm it was you.',
        hint: null,
      },
    },
    { revoke_preview: { status: 'ok', exit: 0, data: { approvalId: ID, state: 'revoked' } } },
  );
  await installMockIpc(page, { ...base, cli: { ...(base.cli as Record<string, unknown>), label } });
  await openYourAgents(page);
  const word = page.locator('[data-slot="tag-rows"][data-scope="defaults"] [data-part="word"]');
  await word.getByRole('button', { name: /^Change…/ }).click();
  await word.getByRole('radiogroup', { name: 'Word' }).getByRole('radio', { name: 'twin' }).click();
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-slot="sign-default-preview"] [data-slot="look-from"]')).toHaveText(
    'Jo Example (twin)',
  );
  const bar = page.locator('[data-slot="draft-bar"]');
  await expect(bar.locator('[data-slot="draft-count"]')).toHaveText('1 change not applied');

  // The review: Now → After, marked as needing approval, and core's words under Exact change, as text.
  await bar.getByRole('button', { name: 'Review and approve' }).click();
  const dialog = page.getByRole('dialog', { name: 'Review and approve' });
  const change = dialog.locator('[data-slot="review-change"]');
  await expect(change.locator('[data-slot="review-title"]')).toHaveText('Word: twin');
  await expect(change.locator('[data-slot="review-now"]')).toHaveText('Jo Example (agent)');
  await expect(change.locator('[data-slot="review-after"]')).toHaveText('Jo Example (twin)');
  await expect(change).toHaveAttribute('data-waits', /.*/);
  await dialog.getByText('Exact change').click();
  await expect(dialog.getByText('<img src=x onerror=alert(1)>', { exact: false })).toBeVisible();
  await expect(dialog.locator('img')).toHaveCount(0);
  // Cancel: the draft stays, and only the dry run was asked.
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(bar.locator('[data-slot="draft-count"]')).toHaveText('1 change not applied');
  expect((await calls(page)).filter((call) => call.cmd === 'cli' && call.args.call?.kind === 'labelApply')).toEqual([]);
  expect((await calls(page)).filter((call) => call.cmd === 'revoke_preview')).toEqual([]);

  // Approve: core prepares it; macOS doesn't confirm, so the review says so, the approval is revoked, the draft stays.
  await bar.getByRole('button', { name: 'Review and approve' }).click();
  await dialog.getByRole('button', { name: 'Approve' }).click();
  await expect(dialog.getByRole('alert')).toContainText('macOS didn’t confirm it was you');
  await expect
    .poll(async () => (await calls(page)).filter((call) => call.cmd === 'revoke_preview'))
    .toEqual([{ cmd: 'revoke_preview', args: { approvalId: ID } }]);
  await expect(bar.locator('[data-slot="draft-count"]')).toHaveText('1 change not applied');
  const recorded = await calls(page);
  const batch = [{ change: 'word', word: 'twin' }];
  expect(recorded.filter((call) => call.cmd === 'cli' && call.args.call?.kind === 'labelApply')).toEqual([
    { cmd: 'cli', args: { call: { kind: 'labelApply', changes: batch } } },
  ]);
  expect(recorded.map((call) => call.cmd)).not.toContain('open_in_terminal');
});
