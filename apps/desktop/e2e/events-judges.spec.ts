import { expect, type Page, test } from '@playwright/test';
import contract from '../../../packages/events-daemon/test/fixtures/judges/desktop-contract-judges-v1.json' with {
  type: 'json',
};
import placeholder from '../src/test/fixtures/events-judge-model-status.unavailable-placeholder.json' with {
  type: 'json',
};
import { installMockIpc } from './support/mock-ipc.ts';
import { openSection, openSettings, openWorkspaceSettings } from './support/sections.ts';

/*
 * The Judges screen (0.27.1, a screen of its own since 0.37 test round 3), against the built UI with Tauri's IPC mocked: Jev,
 * Laya and a local model server, each with where its messages go and its state, from the events daemon's own answers
 * (`desktop-contract-judges-v1.json`). A kind that is off turns on in the terminal; one that is on turns off at once,
 * once its dialog is answered. Nothing approves.
 */

const FOLDERS = {
  configDir: '/example/home/.config/agent-communications',
  stateDir: '/example/home/.config/agent-communications/state',
  dataDir: '/example/home/.local/share/agent-communications',
  secretsDir: '/example/home/.config/agent-communications/secrets',
};


/** One of the daemon's vectors. */
function at(name: string): { kinds: unknown[]; judges: unknown[] } {
  const found = (contract as { vectors: { name: string; kinds: unknown[]; judges: unknown[] }[] }).vectors.find(
    (vector) => vector.name === name,
  );
  if (found === undefined) throw new Error(`no vector ${name}`);
  return found;
}

/** Every product installed, the events service at 0.27.0, and its kinds and judges as the vector `name` has them. */
function scenario(name: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const vector = at(name);
  return {
    installation: {
      installed: true,
      version: '0.27.0',
      present: ['core', 'gmail', 'slack', 'resend', 'whatsapp', 'events-daemon'],
      folders: FOLDERS,
      problem: null,
    },
    take_deep_link: null,
    cli: {
      approvalsPending: [],
      updateStatus: null,
      doctor: { core: { ok: true, checks: [] } },
      eventsStatus: { owner: 'running', enabled: true, paused: false },
      eventsRules: [],
      eventsDeliveries: [],
      eventsJudgeModelStatus: placeholder,
      judgeKindsList: vector.kinds,
      judgesList: vector.judges,
      judgeKindDisable: (contract as { disable: Record<string, unknown> }).disable.typesafe,
    },
    cliResults: { version: { status: 'version', version: '0.27.0' } },
    open_link: null,
    ...extra,
  };
}

type Recorded = { cmd: string; args: { call?: { kind: string }; command?: unknown; url?: string } };

async function calls(page: Page): Promise<Recorded[]> {
  return page.evaluate(() => (window as unknown as { __calls: Recorded[] }).__calls);
}


test('Judges: an events service older than judges asks for an update and reads nothing', async ({ page }) => {
  // Judging is set up in the workspace's settings now (screens rework design 2026-11-16, §4: `judges` → the workspace's AI
  // part), which an events service from before workspaces (0.37.0) cannot hold: they ask for the update, with no AI part.
  // Core here is 0.27.0, so the workspace's settings, which are core's, ask for it; AI accounts ask for the events service.
  await installMockIpc(page, {
    ...scenario('fresh'),
    cliResults: { version: { status: 'version', version: '0.16.0' } },
  });
  await page.goto('/');
  await openWorkspaceSettings(page);
  const workspace = page.getByRole('main');
  await expect(workspace.getByText('Update agent-communications to use this')).toBeVisible();
  await expect(workspace.getByText('Needs 0.37.0 or later; this machine has 0.27.0.')).toBeVisible();
  await expect(workspace.getByRole('navigation', { name: 'Workspace settings' }).getByRole('button')).toHaveText([
    'Accounts',
    'Event subscribers',
  ]);
  await expect(page.getByRole('region', { name: 'AI', exact: true })).toHaveCount(0);
  // This Mac's AI accounts, where Laya is, are as old: neither Laya nor any judge is offered there either.
  await openSection(page, /^AI accounts/);
  await expect(page.getByRole('main').getByText('Needs 0.37.0 or later; this machine has 0.16.0.')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Laya', exact: true })).toHaveCount(0);
  // Nothing of the judges is read.
  const kinds = (await calls(page)).filter((call) => call.cmd === 'cli').map((call) => call.args.call?.kind);
  expect(kinds).toContain('version');
  expect(kinds).not.toContain('judgeKindsList');
  expect(kinds).not.toContain('judgesList');
  expect(kinds).not.toContain('eventsJudgeModelStatus');
});

/** A workspace of the events service's 0.37.0, with no account and no AI job chosen yet. */
const ACME = { word: 'acme', label: 'Acme Studio', implied: false, hasProfile: false, accounts: [], jobs: {} };

/**
 * The vector `name` on core and an events service of 0.37.0, which have workspaces: one, Acme Studio, with nothing
 * adopted or set up yet, and Settings' update status read as nothing newer to install.
 */
function withWorkspaces(name: string): Record<string, unknown> {
  const base = scenario(name);
  return {
    ...base,
    installation: { ...(base.installation as Record<string, unknown>), version: '0.37.0' },
    cli: {
      ...(base.cli as Record<string, unknown>),
      updateStatus: {
        level: 'auto',
        set: 'auto',
        by: 'default',
        cap: null,
        pausedUntil: null,
        lastChecked: null,
        latest: null,
        running: '0.37.0',
        security: null,
        lastError: null,
        job: { state: 'not-set-up', where: null, installedAt: null, lastRun: null, working: null },
      },
      tenantsList: [ACME],
      tenantAdopt: { dryRun: true, records: [], stamps: [], disagreements: [], next: null },
      eventsTenantAdopt: { dryRun: true, aiAccounts: [], offers: [], jobs: [], linear: null },
      eventsAiList: { accounts: [] },
      eventsLinearList: { connections: [] },
      judgeRoutes: { routes: [] },
      eventsSubscribersList: [],
    },
    cliResults: { version: { status: 'version', version: '0.37.0' } },
  };
}

/** Chooses Acme Studio in the switcher, then opens its settings behind the cog, at `part`. */
async function openAcmeSettings(page: Page, part: RegExp): Promise<void> {
  await page.getByRole('button', { name: /^Workspace: .* Change workspace$/ }).click();
  await page.getByRole('menuitemcheckbox', { name: /^Acme Studio/ }).click();
  await page.getByRole('button', { name: /^Acme Studio settings/ }).click();
  await page.getByRole('navigation', { name: 'Workspace settings' }).getByRole('button', { name: part }).click();
}

test('Events and Judges are gone: the service is in Settings, Who gets events and judging are the workspace’s', async ({
  page,
}) => {
  await installMockIpc(page, withWorkspaces('typesafe-on'));
  await page.goto('/');
  // Service, Judges, Workflows, Deliveries and Subscribers were Events' tabs until 0.37 test round 3 (spec §5.2); Judges
  // then left the sidebar too (screens rework design 2026-11-16, §2, §4).
  const sections = page.getByRole('navigation', { name: 'Sections' });
  await expect(sections.getByRole('button', { name: /^Workflows/ })).toBeVisible();
  await expect(sections.getByRole('button', { name: 'Events' })).toHaveCount(0);
  await expect(sections.getByRole('button', { name: /^Judges/ })).toHaveCount(0);
  await expect(page.getByRole('tablist', { name: 'Events' })).toHaveCount(0);
  // What Service held is Settings' Event service, the first part under Automations.
  await openSettings(page, /^Event service/);
  await expect(page.getByRole('region', { name: 'Run the event service' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Judges' })).toHaveCount(0);
  // Deliveries is What was delivered alone: Who gets events, its second tab, is the workspace's Event subscribers.
  await openSection(page, /^Deliveries/);
  await expect(page.getByRole('region', { name: 'What was delivered' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Who gets events' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Judges' })).toHaveCount(0);
  await openAcmeSettings(page, /^Event subscribers/);
  await expect(page.getByRole('region', { name: 'Event subscribers', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Subscribers', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Event subscribers', exact: true }).getByRole('alert')).toHaveCount(0);
  // Jev is on with no judge, and Acme Studio has chosen nothing to judge with: its AI part says Judging is not set up,
  // with Set up, and its rail marks AI.
  await page.getByRole('navigation', { name: 'Workspace settings' }).getByRole('button', { name: /^AI/ }).click();
  const ai = page.getByRole('region', { name: 'AI', exact: true });
  const judging = ai.locator('[data-job="judging"]');
  await expect(judging).toContainText('Judging');
  await expect(judging).toContainText('Not set up');
  await expect(judging.getByRole('button', { name: 'Set up', exact: true })).toBeVisible();
  await expect(
    page.getByRole('navigation', { name: 'Workspace settings' }).getByRole('button', { name: /^AI/ }),
  ).toHaveText(/Not set up/);
  await expect(page.getByRole('region', { name: 'Judges' })).toHaveCount(0);
});
