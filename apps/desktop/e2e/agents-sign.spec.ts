import { expect, type Page, test } from '@playwright/test';
import { installMockIpc } from './support/mock-ipc.ts';
import { APPROVAL, signScenario, waiting } from './support/sign-scenario.ts';

/*
 * How agents sign (boards `settings.html` #inline…, `workspace-settings.html` #acc-agents…; label design L9; the owner's
 * default-and-custom of 18 Nov) against the built UI with Tauri's IPC mocked: Default's rows and Custom's accounts edited
 * in place, Add custom's menu, a loosening approved under its row, and a custom account's rows at the top of its Agents
 * part. Made-up names; nothing reaches Rust, a CLI or the network.
 */

type Recorded = { cmd: string; args: { call?: { kind: string } & Record<string, unknown> } };

const labelCalls = async (page: Page) =>
  (await page.evaluate(() => (window as unknown as { __calls: Recorded[] }).__calls))
    .filter((each) => each.cmd === 'cli' && /^label[A-Z]/.test(each.args.call?.kind ?? ''))
    .map((each) => each.args.call);

async function openSigning(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Settings' }).click();
  await page
    .getByRole('navigation', { name: 'Settings sections' })
    .getByRole('button', { name: /^Your agents/ })
    .click();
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

test('a new word on an account waits under its row, and Approve answers it in the app', async ({ page }) => {
  await installMockIpc(
    page,
    signScenario({
      labelAccountWord: waiting(
        'Change the agent label\n  northwind/gmail-orders: From "🤖 <your name in Gmail> (assistant)" → From "🤖 <your name in Gmail> (bot)"',
      ),
    }),
  );
  await openSigning(page);
  await page.locator('li[data-account="northwind/gmail-orders"] button').click();
  const word = rowOf(page, 'northwind/gmail-orders', 'word');
  await word.getByRole('button', { name: /^Change…/ }).click();
  await word.getByRole('radio', { name: 'bot' }).click();
  await page.keyboard.press('Enter');
  const step = word.locator('[data-slot="tag-step"]');
  await expect(step.getByRole('heading', { name: 'Word: bot' })).toBeVisible();
  await expect(step.locator('[data-slot="tag-step-after"]')).toHaveText('🤖 Ana Example (bot)');
  await step.getByText('Exact change').click();
  await expect(step).toContainText('<your name in Gmail> (bot)');
  await step.getByRole('button', { name: 'Approve' }).click();
  await expect
    .poll(() => labelCalls(page))
    .toEqual([
      { kind: 'labelAccountWord', account: 'northwind/gmail-orders', word: 'bot' },
      { kind: 'labelAccountWord', account: 'northwind/gmail-orders', word: 'bot', appApproval: APPROVAL },
    ]);
});

test('a custom account’s Agents part has the same rows at its top', async ({ page }) => {
  await installMockIpc(page, signScenario({ labelShow: waiting('Change what the agent label shows in acme/gmail') }));
  await page.goto('/');
  await page.getByRole('button', { name: /^Workspaces/ }).click();
  await page.getByRole('button', { name: 'Acme Studio settings' }).click();
  await page.getByText('ana@acme.example').first().click();
  await page.getByRole('tab', { name: /^Agents/ }).click();
  const tag = page.locator('[data-slot="account-tag"]');
  await expect(tag.locator('[data-slot="tag-chip"]')).toHaveText('🤖 Ana Example (agent)');
  await expect(tag.locator('[data-slot="tag-row"]')).toHaveCount(3);
  await tag.getByRole('switch', { name: 'Icon · ana@acme.example' }).click();
  await expect(tag.locator('[data-slot="tag-step"]')).toBeVisible();
  await tag.locator('[data-slot="tag-step"]').getByRole('button', { name: 'Cancel' }).click();
  await expect(tag.locator('[data-slot="tag-step"]')).toHaveCount(0);
  expect(await labelCalls(page)).toEqual([{ kind: 'labelShow', part: 'icon', to: 'off', account: 'acme/gmail' }]);
  // Cancel revoked the approval: nothing applied.
  const revoked = (await page.evaluate(() => (window as unknown as { __calls: Recorded[] }).__calls)).filter(
    (each) => each.cmd === 'revoke_preview',
  );
  expect(revoked).toHaveLength(1);
});
