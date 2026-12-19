import { expect, test } from '@playwright/test';
import { installMockIpc } from './support/mock-ipc.ts';
import { openSettings } from './support/sections.ts';

/*
 * Settings (0.28.0, desktop design D3; one part at a time since the sub-navigation design, 2026-11-11) against the built
 * UI with Tauri's IPC mocked: it opens on General, the app's updater and Start at login; Folders, under Advanced, has
 * the four folders in use as literal paths, with the folder fields behind "Change folders…".
 */

const FOLDERS = {
  configDir: '/example/home/.config/agent-communications',
  stateDir: '/example/home/.config/agent-communications/state',
  dataDir: '/example/home/.local/share/agent-communications',
  secretsDir: '/example/home/.config/agent-communications/secrets',
};

function scenario(more: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    installation: {
      installed: true,
      version: '0.27.1',
      present: ['core', 'gmail', 'slack', 'resend', 'whatsapp', 'events-daemon'],
      folders: FOLDERS,
      problem: null,
    },
    take_deep_link: null,
    get_settings: {
      folders: {},
      resolved: FOLDERS,
      launcher: `${FOLDERS.dataDir}/launch/core`,
      launcherProblem: null,
      loginItem: false,
      loginItemAvailable: true,
    },
    updater_state: { on: true, status: 'available', version: '0.28.0', message: null },
    cli: {
      approvalsPending: [],
      updateStatus: null,
      eventsStatus: { owner: 'not-running' },
      doctor: { core: { ok: true, checks: [] } },
    },
    ...more,
  };
}

test('Settings: General first, with the updater and Start at login; Folders, its fields behind Change folders…', async ({
  page,
}) => {
  await installMockIpc(page, scenario());
  await page.goto('/');
  await openSettings(page);
  const app = page.getByRole('region', { name: 'General' });
  const updater = app.getByRole('region', { name: 'Updates for this app' });
  await expect(updater.getByText('Agent Comms 0.28.0 is available.')).toBeVisible();
  await expect(updater.getByRole('button', { name: 'Install and restart' })).toBeVisible();
  await expect(updater.getByRole('button', { name: 'Check for Updates' })).toBeEnabled();
  await expect(app.getByRole('switch', { name: 'Start at login' })).toBeVisible();

  // The rail lists the parts in the board's order (screens rework design 2026-11-16, §4): Your agents, Updates and Health
  // joined it; Taking messages left it for each account; Folders is last, under Advanced.
  const rail = page.getByRole('navigation', { name: 'Settings sections' });
  await expect(rail.locator('[data-part]')).toHaveText([
    'General',
    /^Appearance/,
    /^Your agents/,
    /^Updates/,
    /^Health/,
    /^Event service/,
    /^Search on this Mac/,
    /^Integrations/,
    'Folders',
  ]);
  await rail.getByRole('button', { name: 'Folders' }).click();
  await expect(app).toHaveCount(0);
  const folders = page.getByRole('region', { name: 'Folders', exact: true });
  const inUse = folders.getByRole('region', { name: 'Folders in use' });
  for (const folder of Object.values(FOLDERS)) await expect(inUse.getByText(folder, { exact: true })).toBeVisible();
  await expect(inUse.getByText(`${FOLDERS.dataDir}/launch/core`)).toBeVisible();
  // The paths are literal values, in the mono face.
  const face = await inUse
    .getByText(FOLDERS.configDir, { exact: true })
    .evaluate((element) => getComputedStyle(element).fontFamily);
  expect(face).toMatch(/mono|Menlo|Consolas|Courier/i);

  await expect(folders.getByRole('textbox')).toHaveCount(0);
  const change = folders.getByRole('button', { name: 'Change folders…' });
  await expect(change).toHaveAttribute('aria-expanded', 'false');
  await change.click();
  await expect(change).toHaveAttribute('aria-expanded', 'true');
  await expect(folders.getByLabel('Config folder')).toBeVisible();
  await expect(folders.getByLabel('State folder')).toBeVisible();
  await expect(folders.getByLabel('Data folder')).toBeVisible();
  // The fields stand alone, the next stop from the keyboard: who they are for is in the page's help (screen text
  // design 2026-11-13, T3).
  await page.keyboard.press('Tab');
  await expect(folders.getByLabel('Config folder')).toBeFocused();
  await expect(folders.getByRole('button', { name: 'Why name them here' })).toHaveCount(0);
});

test('Settings: when macOS does not answer about the login item, the switch is off and disabled, and the line says so', async ({
  page,
}) => {
  const base = scenario();
  await installMockIpc(page, {
    ...base,
    get_settings: { ...(base.get_settings as Record<string, unknown>), loginItem: null },
  });
  await page.goto('/');
  await openSettings(page);
  const login = page.getByRole('switch', { name: 'Start at login' });
  await expect(login).toBeDisabled();
  await expect(login).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByText("macOS isn't answering. Restarting the Mac usually brings it back.")).toBeVisible();
});
