import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

/*
 * The event service tells a person where to go in the app, in its refusals and hints, and those words go stale when a screen
 * moves. The Events section has gone, and AI providers and Linear moved out of Settings (design 2026-11-06-workspaces §12), so
 * these say nothing of them, and each screen they do name is in the sidebar the app draws. Only what runs is read: a comment
 * may say where a design put something at the time.
 */

const SOURCE = join(import.meta.dirname, '../src');
const ROOT = join(import.meta.dirname, '../../..');

const notComment = (line: string): boolean => !/^\s*(?:\*|\/\/|\/\*)/u.test(line);

async function runningWords(): Promise<readonly { readonly path: string; readonly line: string }[]> {
  const found: { path: string; line: string }[] = [];
  for (const entry of await readdir(SOURCE, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.[cm]?ts$/u.test(entry.name)) continue;
    const path = join(entry.parentPath, entry.name);
    for (const line of (await readFile(path, 'utf8')).split('\n'))
      if (notComment(line)) found.push({ path: path.slice(SOURCE.length + 1), line });
  }
  return found;
}

test('no running word names a screen that has moved', async () => {
  const lines = await runningWords();
  const gone = lines.filter(({ line }) => /Events →|Settings → AI providers|Linear in Settings/u.test(line));
  assert.deepEqual(gone, []);
  // Settings → Integrations stays, for agent sessions alone.
  const integrations = lines.filter(({ line }) => line.includes('Settings → Integrations'));
  assert.ok(integrations.length > 0, 'a control: the same read finds a place name that stays');
  for (const { path, line } of integrations) assert.match(line, /Agent sessions/u, `${path}: ${line.trim()}`);
  const capabilities = await readFile(join(ROOT, 'capabilities.json'), 'utf8');
  assert.doesNotMatch(capabilities, /Events →|Settings → AI providers/u);
  assert.match(capabilities, /Settings → Integrations/u, 'a control: the same read finds one that stays');
});

test('each screen they send a person to is in the sidebar', async () => {
  const sidebar = await readFile(join(ROOT, 'apps/desktop/src/copy.ts'), 'utf8');
  const lines = (await runningWords()).map(({ line }) => line).join('\n');
  for (const [screen, said] of [
    ['AI accounts', /in AI accounts/u],
    ['Workflows', /Workflows, Analyse/u],
    ['Projects', /where: 'Projects'/u],
    ['Deliveries', /'Deliveries'/u],
    ['Settings', /Settings, Watching your accounts/u],
  ] as const) {
    assert.match(sidebar, new RegExp(`label: '${screen}'`, 'u'), `${screen} is in the sidebar`);
    assert.match(lines, said, `the words that name ${screen} are still there`);
  }
  // Judges left the sidebar (screens rework 2026-11-16): judging is set up in the workspace's settings, AI part.
  assert.doesNotMatch(sidebar, /label: 'Judges'/u, 'Judges is no longer a row of the sidebar');
  assert.match(sidebar, /judges: 'Workspace settings'/u, 'a link to Judges opens the workspace’s settings');
  assert.match(lines, /Workspace settings, AI, Judging, and AI accounts/u, 'the words send a person to the AI part');
  assert.doesNotMatch(lines, /Judges, and AI accounts/u, 'never to Judges');
  const settings = await readFile(join(ROOT, 'apps/desktop/src/components/EventServiceSettings.tsx'), 'utf8');
  assert.match(settings, /title: 'Watching your accounts'/u, 'the section they name in Settings');
  // Event subscribers moved from Deliveries to the workspace's settings (screens rework design 2026-11-16, S1, §4).
  const workspace = await readFile(join(ROOT, 'apps/desktop/src/screens/tenant/WorkspacePage.tsx'), 'utf8');
  assert.match(workspace, /SubscribersTab/u, "Event subscribers is a part of the workspace's settings");
  const deliveries = await readFile(join(ROOT, 'apps/desktop/src/screens/Deliveries.tsx'), 'utf8');
  assert.doesNotMatch(deliveries, /SubscribersTab/u, 'and is no longer on the Deliveries screen');
});
