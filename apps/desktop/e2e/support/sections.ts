import type { Page } from '@playwright/test';

/** Opens a section of the sidebar, once it is there. `name` is how its label starts: a badge or a New tag may follow it. */
export async function openSection(page: Page, name: RegExp): Promise<void> {
  const section = page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name });
  await section.waitFor({ state: 'attached' });
  await section.click();
}
