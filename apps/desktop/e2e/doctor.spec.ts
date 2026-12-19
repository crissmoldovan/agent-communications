import { expect, test } from '@playwright/test';
import doctorCore from '../src/test/fixtures/doctor-core.json' with { type: 'json' };
import doctorEvents from '../src/test/fixtures/doctor-events-daemon.json' with { type: 'json' };
import doctorResend from '../src/test/fixtures/doctor-resend.json' with { type: 'json' };
import doctorSlack from '../src/test/fixtures/doctor-slack.json' with { type: 'json' };
import doctorWhatsapp from '../src/test/fixtures/doctor-whatsapp.json' with { type: 'json' };
import { installMockIpc } from './support/mock-ipc.ts';
import { openSettings } from './support/sections.ts';

const FOLDERS = {
  configDir: '/example/home/.config/agent-communications',
  stateDir: '/example/home/.config/agent-communications/state',
  dataDir: '/example/home/.local/share/agent-communications',
  secretsDir: '/example/home/.config/agent-communications/secrets',
};

test('Health (was Doctor) puts what to look at first, with its fix to copy, then each part with how it stands, opened in place', async ({
  page,
}) => {
  await installMockIpc(page, {
    installation: {
      installed: true,
      version: '0.24.0',
      present: ['core', 'gmail', 'slack', 'resend', 'whatsapp', 'events-daemon'],
      folders: FOLDERS,
      problem: null,
    },
    take_deep_link: null,
    copy_text: null,
    cli: {
      approvalsPending: [],
      eventsStatus: { owner: 'running', enabled: true, paused: false },
      // Gmail's is left out: it runs only when the person asks.
      doctor: {
        core: doctorCore,
        slack: { ...doctorSlack, healthy: false, checks: [{ ...doctorSlack.checks[0], status: 'fail' }] },
        resend: doctorResend,
        whatsapp: doctorWhatsapp,
        'events-daemon': doctorEvents,
      },
    },
  });
  await page.goto('/');
  // Doctor is Settings' Health part now (screens rework design 2026-11-16, §4), one page with no rail of its own
  // (board `settings.html`, states `health` and `health-open`).
  await openSettings(page, /^Health/);
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Health', exact: true })).toBeVisible();

  // How many are to look at is the count on Settings' rail beside Health.
  const settingsRail = page.getByRole('navigation', { name: 'Settings sections' });
  await expect(settingsRail.locator('[data-part]').filter({ hasText: /^Health/ })).toHaveText(/^Health\s*2$/);
  // One line under the title says how it came out: what passes, how many to look at, and when they were checked.
  await expect(page.locator('[data-slot="doctor-summary"]')).toHaveText(
    /^9 checks pass · 2 to look at · checked \S.*$/,
  );

  // Slack's failure, then core's warning, at the top.
  const lookAt = page.getByRole('region', { name: 'To look at' });
  await expect(lookAt.locator('li')).toHaveCount(2);
  await expect(lookAt.locator('li').nth(0)).toHaveAttribute('data-product', 'slack');
  await expect(lookAt.locator('li').nth(1)).toHaveAttribute('data-product', 'core');
  const core = lookAt.locator('li[data-product="core"]');
  await expect(core).toContainText('Gmail has accounts that no client starts');
  await expect(core).toContainText('connect one with the mcp install command');

  // Then each part, a row each, with a word saying how it stands.
  const each = page.getByRole('region', { name: 'Each part' });
  await expect(each.locator('li[data-product-part]')).toHaveText([
    /^Agent Comms\s*1 to look at$/,
    /^Gmail\s*Not checked\s*Check \(asks Google\)$/,
    /^Slack\s*1 to look at$/,
    /^Resend\s*All good$/,
    /^WhatsApp\s*All good$/,
    /^Event service\s*All good$/,
  ]);

  // Copy puts the fix on the clipboard through the app.
  await core.getByRole('button', { name: 'Copy' }).click();
  await expect(core.getByRole('button', { name: 'Copied' })).toBeVisible();
  const copied = await page.evaluate(() =>
    ((window as unknown as { __calls: { cmd: string; args: { text?: string } }[] }).__calls ?? [])
      .filter((call) => call.cmd === 'copy_text')
      .map((call) => call.args.text),
  );
  expect(copied).toEqual(['connect one with the mcp install command']);

  // Core's part, opened from its row: every check it ran, its warning first.
  const coreRow = each.locator('li[data-product-part="core"]').getByRole('button', { name: /^Agent Comms/ });
  await expect(coreRow).toHaveAttribute('aria-expanded', 'false');
  await coreRow.click();
  await expect(coreRow).toHaveAttribute('aria-expanded', 'true');
  const coreList = each.getByRole('region', { name: 'Agent Comms' });
  await expect(coreList).toContainText('the login keychain answers');
  await expect(coreList.locator('[data-status]').first()).toHaveAttribute('data-status', 'warn');

  // Gmail's waits to be asked; why is in a hint the pointer reaches.
  await each
    .locator('li[data-product-part="gmail"]')
    .getByRole('button', { name: /^Gmail/ })
    .click();
  const gmail = each.getByRole('region', { name: 'Gmail' });
  await expect(gmail).toContainText('Not checked');
  await gmail.getByRole('button', { name: 'Why Gmail is not checked' }).hover();
  await expect(page.getByRole('tooltip')).toHaveText("Gmail's doctor calls Google, so it runs only when you ask.");

  // Only reads and the copy were asked for, and Gmail's doctor never: Settings' own reads among them (its folders and
  // the app's updater, for General), and a listener let go as the part changed.
  const calls = await page.evaluate(() =>
    (
      (window as unknown as { __calls: { cmd: string; args: { call?: { kind: string; product?: string } } }[] })
        .__calls ?? []
    ).map((call) =>
      call.cmd === 'cli'
        ? `cli:${call.args.call?.kind}${call.args.call?.product ? `:${call.args.call.product}` : ''}`
        : call.cmd,
    ),
  );
  expect(calls).not.toContain('cli:doctor:gmail');
  for (const call of calls) {
    expect(call).toMatch(
      /^(installation|take_deep_link|event_service_state|app_build|copy_text|get_settings|updater_state|plugin:event\|(un)?listen|cli:(approvalsPending|updateStatus|eventsStatus|standingList|doctor:[a-z-]+|version:events-daemon|taking|takesList|eventsMessagesList|accounts:[a-z]+|searchIndex))$/,
    );
  }
});
