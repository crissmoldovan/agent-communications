import { expect, test } from '@playwright/test';
import approvalsPending from '../src/test/fixtures/approvals-pending.populated.json' with { type: 'json' };
import doctorCore from '../src/test/fixtures/doctor-core.json' with { type: 'json' };
import doctorEvents from '../src/test/fixtures/doctor-events-daemon.json' with { type: 'json' };
import doctorResend from '../src/test/fixtures/doctor-resend.json' with { type: 'json' };
import doctorSlack from '../src/test/fixtures/doctor-slack.json' with { type: 'json' };
import doctorWhatsapp from '../src/test/fixtures/doctor-whatsapp.json' with { type: 'json' };
import eventsStatus from '../src/test/fixtures/events-status.running.json' with { type: 'json' };
import standingList from '../src/test/fixtures/standing-list.json' with { type: 'json' };
import updateStatus from '../src/test/fixtures/update-status.json' with { type: 'json' };
import { installMockIpc } from './support/mock-ipc.ts';

const FOLDERS = {
  configDir: '/example/home/.config/agent-communications',
  stateDir: '/example/home/.config/agent-communications/state',
  dataDir: '/example/home/.local/share/agent-communications',
  secretsDir: '/example/home/.config/agent-communications/secrets',
};

test('Overview shows approvals waiting and what needs a look, each opening where it is fixed', async ({ page }) => {
  // Overview of the screens rework (design 2026-11-16, §6; board `overview.html`): tiles that open their lists, and
  // "Needs a look" only when something is wrong. The version, the per-doctor rows, the update level, standing approvals
  // and the event service left it: they are Settings' Updates, Health and Event service.
  await installMockIpc(page, {
    installation: {
      installed: true,
      version: '0.24.0',
      present: ['core', 'gmail', 'slack', 'resend', 'whatsapp', 'events-daemon'],
      folders: FOLDERS,
      problem: null,
    },
    take_deep_link: null,
    cli: {
      approvalsPending,
      updateStatus,
      standingList,
      eventsStatus,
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
  await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible();

  // The readings a person looks for first are tiles: each its label, then its reading.
  const tile = (label: string) => page.locator(`[data-slot="overview-tile"][data-tile="${label}"]`);
  await expect(tile('Approvals waiting').locator('[data-slot="tile-reading"]')).toHaveText('3');
  await expect(tile('Approvals waiting')).toHaveAccessibleName('Approvals waiting: 3');
  // The queue's tile, beside Approvals waiting, says what an older events service needs.
  await expect(tile('Waiting for you').getByRole('alert')).toHaveText(
    'Needs 0.30.0 or later; this machine has 0.24.0.',
  );

  // Needs a look: core's warning, Slack's failure and the release to install, each with where it is fixed; the parts
  // whose checks pass say nothing, and Gmail's, never run, nothing.
  const look = page.getByRole('region', { name: 'Needs a look' });
  const rows = look.locator('li[data-look]');
  await expect(rows).toHaveText([
    /^agent-communications has 1 warning\s*Health$/,
    /^Slack has 1 failing check\s*Health$/,
    /^0\.24\.1 is ready to install\s*Updates$/,
  ]);
  const tone = (key: string) => look.locator(`li[data-look="${key}"] [data-slot="status-mark"]`);
  await expect(tone('core')).toHaveAttribute('data-tone', 'warn');
  await expect(tone('slack')).toHaveAttribute('data-tone', 'danger');
  await expect(tone('update')).toHaveAttribute('data-tone', 'accent');

  // Slack's row opens Settings → Health, at Slack's part.
  await look.locator('li[data-look="slack"]').getByRole('button').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Health', exact: true })).toBeVisible();
  await expect(
    page
      .getByRole('region', { name: 'Each part' })
      .locator('li[data-product-part="slack"]')
      .getByRole('button')
      .first(),
  ).toHaveAttribute('aria-expanded', 'true');

  // Back on Overview, the approvals waiting open Approvals.
  await page
    .getByRole('navigation', { name: 'Sections' })
    .getByRole('button', { name: /^Overview/ })
    .click();
  await tile('Approvals waiting').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Approvals' })).toBeVisible();

  // Only reads were asked for, and Gmail's doctor never: Settings' own reads among them (its folders and the app's
  // updater), and a listener let go on the way.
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
      /^(installation|take_deep_link|event_service_state|app_build|get_settings|updater_state|plugin:event\|(un)?listen|cli:(approvalsPending|updateStatus|eventsStatus|standingList|doctor:[a-z-]+|version:events-daemon|taking|takesList|eventsMessagesList|accounts:[a-z]+|searchIndex))$/,
    );
  }
});

test("a page's help, in a sheet outside the shell, says it in the app's text size, not the browser's", async ({
  page,
}) => {
  await installMockIpc(page, {
    installation: {
      installed: true,
      version: '0.24.0',
      present: ['core'],
      folders: FOLDERS,
      problem: null,
    },
    take_deep_link: null,
    cli: { approvalsPending, updateStatus, standingList, doctor: { core: doctorCore } },
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible();
  const shell = await page.locator('[data-slot="app-shell"]').evaluate((element) => getComputedStyle(element).fontSize);
  await page.getByRole('button', { name: 'About this page' }).click();
  const sheet = page.getByRole('dialog', { name: 'Overview' });
  await expect(sheet).toBeVisible();
  // Cue-ui puts every sheet, dialog and menu in a portal on <body>, outside the shell that sets the text size.
  expect(await sheet.evaluate((element) => element.closest('[data-slot="app-shell"]') === null)).toBe(true);
  const body = await sheet
    .getByText('What this page is for')
    .locator('xpath=following-sibling::p[1]')
    .evaluate((element) => getComputedStyle(element).fontSize);
  expect(shell).not.toBe('16px');
  expect(body).toBe(shell);
});
