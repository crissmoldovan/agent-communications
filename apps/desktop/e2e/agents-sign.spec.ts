import { expect, type Page, test } from '@playwright/test';
import { installMockIpc } from './support/mock-ipc.ts';
import { openSettings } from './support/sections.ts';
import { APPROVAL, signScenario, waiting } from './support/sign-scenario.ts';

/*
 * How agents sign (boards `settings.html` #inline…, `workspace-settings.html` #acc-agents…; label design L9; the owner's
 * default-and-custom of 18 Nov) against the built UI with Tauri's IPC mocked: Default's rows and Custom's accounts edited
 * in place, Add custom's menu, a loosening approved in the page's draft review (sign/Draft.tsx, the owner's of 18 Nov),
 * and a custom account's rows at the top of its Agents part. Made-up names; nothing reaches Rust, a CLI or the network.
 */

type Recorded = { cmd: string; args: { call?: { kind: string } & Record<string, unknown> } };

const labelCalls = async (page: Page) =>
  (await page.evaluate(() => (window as unknown as { __calls: Recorded[] }).__calls))
    .filter((each) => each.cmd === 'cli' && /^label[A-Z]/.test(each.args.call?.kind ?? ''))
    .map((each) => each.args.call);

async function openSigning(page: Page): Promise<void> {
  await page.goto('/');
  await openSettings(page, /^Your agents/);
  await expect(page.getByRole('region', { name: 'Default' })).toBeVisible();
}

const rowOf = (page: Page, scope: string, part: string) =>
  page.locator(`[data-slot="tag-rows"][data-scope="${scope}"] [data-part="${part}"]`);

test('the tag’s rows and an account’s, edited in place: one row at a time, the row never taller', async ({ page }) => {
  await installMockIpc(page, signScenario());
  await openSigning(page);
  const word = rowOf(page, 'defaults', 'word');
  const before = await word.boundingBox();
  await word.getByRole('button', { name: /^Change…/ }).click();
  const strip = word.getByRole('radiogroup', { name: 'Word' });
  await expect(strip.getByRole('radio', { name: 'agent' })).toHaveAttribute('aria-checked', 'true');
  // Editing, the row keeps its height: the strip scrolls sideways.
  expect((await word.boundingBox())?.height).toBe(before?.height);
  await strip.getByRole('radio', { name: 'minion' }).click();
  // Another row's Change… closes this one.
  await page.locator('li[data-account="northwind/gmail-orders"] button').click();
  await rowOf(page, 'northwind/gmail-orders', 'icon')
    .getByRole('button', { name: /^Change…/ })
    .click();
  await expect(word.getByRole('radiogroup')).toHaveCount(0);
  await expect(rowOf(page, 'northwind/gmail-orders', 'icon').getByRole('radio')).toHaveCount(16);
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-slot="tag-strip"]')).toHaveCount(0);
  // Custom lists the five with a tag of their own; Add custom offers the other five, and leaving it adds none.
  await expect(page.locator('[data-slot="sign-list"] li[data-account]')).toHaveCount(5);
  await page.getByRole('button', { name: 'Add custom' }).click();
  const menu = page.getByRole('menu', { name: 'Add custom' });
  await expect(menu.getByRole('menuitem')).toHaveCount(5);
  await expect(menu.locator('[data-account="northwind/gmail-orders"]')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  expect(await labelCalls(page)).toEqual([]);
});

/** What core binds the set's approval to: its dry run's line, and the same line in what it prepared. */
const ORDERS_WORD =
  'northwind/gmail-orders: From "🤖 <your name in Gmail> (assistant)" → From "🤖 <your name in Gmail> (bot)"';

/** Core's dry run of a set of label changes: each change's words, which wait, and the lines the approval binds. */
function dryRun(waits: readonly boolean[], effects: readonly string[]): Record<string, unknown> {
  return {
    status: 'ok',
    exit: 0,
    data: {
      steps: waits.map((each, index) => ({ index, summary: `core’s words for change ${index + 1}`, waits: each })),
      effects,
      approvalRequired: waits.some(Boolean),
    },
  };
}

/** Core's answer to the set's prepare: one approval, binding `effects`. */
function prepared(preview: string, effects: readonly string[]): Record<string, unknown> {
  return { ...waiting(preview), label: { waits: [preview], effects } };
}

/** Review and approve, from the banner that counts what is not applied. */
async function review(page: Page) {
  await page.locator('[data-slot="draft-bar"]').getByRole('button', { name: 'Review and approve' }).click();
  return page.getByRole('dialog', { name: 'Review and approve' });
}

test('a new word on an account waits in the draft, and Approve answers it in the app', async ({ page }) => {
  // The row's own approve step became the page's draft (sign/Draft.tsx, the owner's of 2026-11-18): the change waits,
  // marked, under a banner; Review and approve shows it, Now → After, with core's own words; Approve prepares the set
  // once and answers it once, in the app.
  await installMockIpc(
    page,
    signScenario({
      labelApplyPreview: dryRun([true], [ORDERS_WORD]),
      labelApply: prepared(`Change the agent label\n  ${ORDERS_WORD}`, [ORDERS_WORD]),
      approvalSetAnswer: { status: 'ok', exit: 0, data: { answered: 1, fits: 1, failed: null } },
    }),
  );
  await openSigning(page);
  await page.locator('li[data-account="northwind/gmail-orders"] button').click();
  const word = rowOf(page, 'northwind/gmail-orders', 'word');
  await word.getByRole('button', { name: /^Change…/ }).click();
  await word.getByRole('radio', { name: 'bot' }).click();
  await page.keyboard.press('Enter');
  // In the draft only: the row says Changed, the preview shows it, the banner counts it, and core was asked nothing.
  await expect(word.locator('[data-slot="tag-changed"]')).toHaveCount(1);
  await expect(page.locator('[data-slot="sign-panel"] [data-slot="look-from"]')).toHaveText('🤖 Ana Example (bot)');
  await expect(page.locator('[data-slot="draft-bar"] [data-slot="draft-count"]')).toHaveText('1 change not applied');
  expect(await labelCalls(page)).toEqual([]);

  const dialog = await review(page);
  const change = dialog.locator('[data-slot="review-change"]');
  await expect(change).toHaveCount(1);
  await expect(change.locator('[data-slot="review-title"]')).toHaveText('Word: bot');
  await expect(change.locator('[data-slot="review-now"]')).toHaveText('🤖 Ana Example (assistant)');
  await expect(change.locator('[data-slot="review-after"]')).toHaveText('🤖 Ana Example (bot)');
  await expect(change).toHaveAttribute('data-waits', /.*/);
  await dialog.getByText('Exact change').click();
  await expect(dialog.locator('[data-slot="approve-exact"]')).toContainText('<your name in Gmail> (bot)');
  await dialog.getByRole('button', { name: 'Approve' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('[data-slot="draft-bar"]')).toHaveCount(0);
  const batch = [{ change: 'accountWord', account: 'northwind/gmail-orders', word: 'bot' }];
  expect(await labelCalls(page)).toEqual([
    { kind: 'labelApplyPreview', changes: batch },
    { kind: 'labelApply', changes: batch },
  ]);
  // Answered once, in the app, with the approval core prepared; never in Terminal.
  const all = await page.evaluate(() => (window as unknown as { __calls: Recorded[] }).__calls);
  expect(
    all
      .filter((each) => each.cmd === 'cli' && each.args.call?.kind === 'approvalSetAnswer')
      .map((each) => each.args.call),
  ).toEqual([{ kind: 'approvalSetAnswer', answers: [{ kind: 'labelApply', changes: batch, appApproval: APPROVAL }] }]);
  expect(all.map((each) => each.cmd)).not.toContain('open_in_terminal');
  expect(all.map((each) => each.cmd)).not.toContain('revoke_preview');
});

test('a custom account’s Agents part has the same rows at its top', async ({ page }) => {
  // A row's switch changes the account page's draft (sign/Draft.tsx): nothing reaches core but its dry run until
  // Approve, so Cancel and Discard leave nothing prepared to revoke.
  await installMockIpc(page, signScenario({ labelApplyPreview: dryRun([true], []) }));
  await page.goto('/');
  // In All workspaces the cog is Workspaces, each workspace's settings a button there (screens rework design §4).
  await page.getByRole('button', { name: /^Workspaces/ }).click();
  await page.getByRole('button', { name: 'Acme Studio settings' }).click();
  await page.getByText('ana@acme.example').first().click();
  await page.getByRole('tab', { name: /^Agents/ }).click();
  const tag = page.locator('[data-slot="account-tag"]');
  await expect(tag.locator('[data-slot="tag-chip"]')).toHaveText('🤖 Ana Example (agent)');
  await expect(tag.locator('[data-slot="tag-row"]')).toHaveCount(3);
  const icon = tag.getByRole('switch', { name: 'Icon · ana@acme.example' });
  await icon.click();
  await expect(icon).toHaveAttribute('aria-checked', 'false');
  await expect(tag.locator('[data-part="icon"] [data-slot="tag-changed"]')).toHaveCount(1);
  await expect(tag.locator('[data-slot="tag-chip"]')).toHaveText('Ana Example (agent)');
  const bar = page.locator('[data-slot="draft-bar"]');
  await expect(bar.locator('[data-slot="draft-count"]')).toHaveText('1 change not applied');
  // The review names it, for this account, as one that waits; Cancel leaves it in the draft.
  await bar.getByRole('button', { name: 'Review and approve' }).click();
  const dialog = page.getByRole('dialog', { name: 'Review and approve' });
  const change = dialog.locator('[data-slot="review-change"]');
  await expect(change).toHaveCount(1);
  await expect(change.locator('[data-slot="review-title"]')).toHaveText('No icon on ana@acme.example');
  await expect(change).toHaveAttribute('data-waits', /.*/);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(bar.locator('[data-slot="draft-count"]')).toHaveText('1 change not applied');
  // Discard puts the row back as it was.
  await bar.getByRole('button', { name: 'Discard' }).click();
  await expect(bar).toHaveCount(0);
  await expect(icon).toHaveAttribute('aria-checked', 'true');
  await expect(tag.locator('[data-slot="tag-chip"]')).toHaveText('🤖 Ana Example (agent)');
  // Only the dry run was asked, for this account's icon: nothing was prepared, so nothing waits to be revoked.
  expect(await labelCalls(page)).toEqual([
    { kind: 'labelApplyPreview', changes: [{ change: 'show', part: 'icon', to: 'off', account: 'acme/gmail' }] },
  ]);
  const all = await page.evaluate(() => (window as unknown as { __calls: Recorded[] }).__calls);
  expect(all.filter((each) => each.cmd === 'revoke_preview')).toEqual([]);
  expect(all.filter((each) => each.cmd === 'cli' && each.args.call?.kind === 'approvalSetAnswer')).toEqual([]);
});
