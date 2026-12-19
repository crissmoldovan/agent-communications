import type { Page } from '@playwright/test';

/** Opens a section of the sidebar, once it is there. `name` is how its label starts: a badge or a New tag may follow it. */
export async function openSection(page: Page, name: RegExp): Promise<void> {
  const section = page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name });
  await section.waitFor({ state: 'attached' });
  await section.click();
}

/**
 * Opens Settings, at one of its parts when `part` names it: General, Appearance, Your agents, Updates or Health.
 * Your agents, Updates and Doctor (now Health) left the sidebar for these parts (screens rework design 2026-11-16, §4).
 */
export async function openSettings(page: Page, part?: RegExp): Promise<void> {
  await openSection(page, /^Settings/);
  if (part === undefined) return;
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: part }).click();
}

/**
 * Opens the workspace's settings, behind the cog beside the switcher, at one of its parts when `part` names it.
 * Accounts and the judges (its AI part) moved here from the sidebar (screens rework design 2026-11-16, §4).
 */
export async function openWorkspaceSettings(page: Page, part?: RegExp): Promise<void> {
  // By its slot: its name follows the workspaces (`Workspace settings`, `<name> settings`, `Workspaces`, a count after).
  await page.locator('[data-slot="workspace-cog"]').click();
  if (part === undefined) return;
  await page
    .getByRole('navigation', { name: /^(Parts of |Workspace settings)/ })
    .getByRole('button', { name: part })
    .first()
    .click();
}
