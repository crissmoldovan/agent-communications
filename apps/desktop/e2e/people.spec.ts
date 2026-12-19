import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type BrowserContext, chromium, expect, type Page, test } from '@playwright/test';
import { installMockIpc } from './support/mock-ipc.ts';

/*
 * People and Discover people (design 2026-11-20-discover-people; board `people-discover.html`), against the built UI with
 * Tauri's IPC mocked: Discover people opens from People's title row, reads the mocked sources, one Same person? is
 * answered, two people are added, and one's profile opens. Every name, address and id is made up; nothing reaches
 * Rust, a CLI, a mailbox, Slack, Linear or a model.
 *
 * The browser is this test's own (the owner's rule for headless browsers): a fresh profile folder, closed in `finally`
 * however the test ends, and the folder removed after.
 */

const FOLDERS = {
  configDir: '/example/home/.config/agent-communications',
  stateDir: '/example/home/.config/agent-communications/state',
  dataDir: '/example/home/.local/share/agent-communications',
  secretsDir: '/example/home/.config/agent-communications/secrets',
};

const MAILBOX = 'ibx_ACMEMAIL00000001';
const SLACK_ACCOUNT = 'acc_ACMESLACK0000001';
const LINEAR_ID = 'lnc_acmelinear000001';
const ORG = '0e1f2a3b-4c5d-4e6f-8a9b-0c1d2e3f4a5b';
const KOFI_LINEAR = '66666666-7777-4888-9999-aaaaaaaaaaaa';
const DANA = 'p_0DANA000000000000000000000';

const env = (text: string, boundary: string) =>
  `<untrusted-content boundary="${boundary}" field="from-name">\n${text}\n</untrusted-content boundary="${boundary}">`;

const DANA_PROFILE = {
  id: DANA,
  linked: true,
  label: 'Dana Reyes',
  name: env('Dana Reyes', 'E1'),
  handles: [
    { handle: 'email:dana.reyes@harbor.example', name: env('Dana Reyes', 'E2') },
    { handle: 'slack:T0ACME/U0DANA', name: env('Dana', 'E3') },
  ],
  count: 0,
  lastAt: null,
  accounts: [],
  places: [MAILBOX, SLACK_ACCOUNT],
  sourceIds: [],
  identities: [
    {
      handle: 'email:dana.reyes@harbor.example',
      provider: 'mail',
      workspace: null,
      name: env('Dana Reyes', 'E4'),
      seenIn: [{ place: MAILBOX, count: 9, lastAt: null }],
    },
    {
      handle: 'slack:T0ACME/U0DANA',
      provider: 'slack',
      workspace: 'T0ACME',
      name: env('Dana', 'E5'),
      seenIn: [{ place: SLACK_ACCOUNT, count: 3, lastAt: null }],
    },
  ],
  aka: [
    { name: env('Dana', 'E6'), from: 'slack', hidden: false },
    { name: env('Dana Reyes', 'E7'), from: 'mail', hidden: false },
  ],
  apart: [],
};

function scenario(): Record<string, unknown> {
  return {
    installation: {
      installed: true,
      version: '0.37.0',
      present: ['core', 'gmail', 'slack', 'events-daemon'],
      folders: FOLDERS,
      problem: null,
      home: '/example/home',
    },
    take_deep_link: null,
    // Every launcher at 0.37.0: the event service has workspaces, Linear and people match.
    cliResults: { version: { status: 'version', version: '0.37.0' } },
    cli: {
      approvalsPending: [],
      updateStatus: null,
      eventsStatus: { owner: 'not-running' },
      doctor: { core: { ok: true, checks: [] } },
      tenantsList: [
        {
          word: 'acme',
          label: 'Acme Studio',
          implied: false,
          hasProfile: false,
          accounts: [
            { name: 'acme/gmail', id: MAILBOX, platform: 'gmail' },
            { name: 'acme/slack', id: SLACK_ACCOUNT, platform: 'slack' },
          ],
          jobs: { analyse: 'claude' },
        },
      ],
      accounts: {
        gmail: [{ alias: 'acme/gmail', id: MAILBOX, email: 'ana@acme.example' }],
        slack: [
          {
            alias: 'acme/slack',
            accountId: SLACK_ACCOUNT,
            workspaceId: 'T0ACME',
            workspaceName: 'Acme',
            userId: 'U0ANA',
            mode: 'read',
            grantedScopes: [],
            emails: false,
            createdAt: '2026-10-02T09:00:00.000Z',
          },
        ],
      },
      eventsLinearList: {
        connections: [{ id: LINEAR_ID, name: 'Acme', tenant: 'acme', organization: 'Acme', organizationId: ORG }],
      },
      eventsAiList: { accounts: [{ id: 'claude', kind: 'subscription', hasCredential: true, in: 'all' }] },
      searchStatus: {
        on: true,
        accounts: [],
        retentionDays: 30,
        folder: '/example/home/.local/share/agent-communications/search',
        kept: { messages: 0, asked: 0, answered: 0, people: 0, waiting: 0, bytes: 0, oldestDay: null },
        words: 'ready',
        model: null,
        models: [],
        backups: 'excluded',
        diskEncryption: 'on',
        keyStore: 'keychain',
        key: 'present',
        lastCaptureFailure: null,
        notes: [],
        problems: [],
      },
      searchIndex: {
        ran: true,
        busy: false,
        taken: 0,
        embedded: 0,
        pending: 0,
        pruned: 0,
        model: null,
        stopped: false,
      },
      searchPeople: { people: [] },
      searchApart: { pairs: [] },
      mailPeople: {
        inbox: 'acme/gmail',
        since: '30d',
        threads: 12,
        estimate: 12,
        cursor: null,
        people: [
          {
            address: 'dana.reyes@harbor.example',
            name: env('Dana Reyes', 'M1'),
            messages: 9,
            lastAt: '2026-11-18T10:00:00.000Z',
          },
          {
            address: 'mira@lumen.example',
            name: env('Mira Okafor', 'M2'),
            messages: 4,
            lastAt: '2026-11-17T10:00:00.000Z',
          },
        ],
        leftOut: { own: 1, lists: 0, odd: 0 },
      },
      slackConversationPeople: {
        workspace: 'acme/slack',
        teamId: 'T0ACME',
        emails: false,
        conversations: 4,
        of: 4,
        cursor: null,
        people: [
          {
            userId: 'U0DANA',
            teamId: 'T0ACME',
            displayName: env('Dana', 'S1'),
            realName: null,
            email: null,
            conversations: 3,
            lastAt: null,
          },
        ],
        leftOut: { bots: 0, deleted: 0, strangers: 0, self: 1, bigChannels: 0, quiet: 0 },
      },
      linearPeople: {
        connection: LINEAR_ID,
        organization: { id: ORG, name: env('Acme', 'L1') },
        issuesRead: 6,
        cursor: null,
        people: [
          {
            userId: KOFI_LINEAR,
            name: env('Kofi Mensah', 'L2'),
            displayName: null,
            email: 'kofi.mensah@lumen.example',
            member: true,
            issues: 5,
            lastAt: null,
          },
        ],
        leftOut: { apps: 0, inactive: 0, self: 1 },
      },
      activityPeople: {
        since: '2026-10-21T00:00:00.000Z',
        until: '2026-11-20T00:00:00.000Z',
        recording: true,
        keptDays: 30,
        people: [],
        leftOut: { own: 0, noHandle: 0, otherWorkspace: 0 },
      },
      // Only Dana's address and Slack's Dana share a name word: the two rows sent, r1 and r2, most seen first.
      peopleMatch: {
        kind: 'groups',
        provider: 'claude',
        groups: [{ rows: ['r2', 'r1'], reason: 'first-name-only', confidence: 0.9 }],
      },
      searchAdd: { person: DANA, created: true, added: [], already: [] },
      searchPerson: { person: DANA_PROFILE, messages: [], more: false },
    },
    cliAfter: { searchAdd: { searchPeople: { people: [{ ...DANA_PROFILE, aka: ['Dana', 'Dana Reyes'] }] } } },
  };
}

type Recorded = { cmd: string; args: { call?: { kind: string; why?: string; request?: unknown } } };
const recorded = (page: Page): Promise<Recorded[]> =>
  page.evaluate(() => (window as unknown as { __calls: Recorded[] }).__calls ?? []);

test('Discover people: reads the sources, answers one Same person?, adds two people and opens one’s profile', async ({
  baseURL,
}) => {
  const profile = await mkdtemp(join(tmpdir(), 'people-e2e-'));
  let context: BrowserContext | null = null;
  try {
    context = await chromium.launchPersistentContext(profile, {
      headless: true,
      // A Chromium already on this Mac, where Playwright's own build for this version isn't: `E2E_CHROME`.
      ...(process.env.E2E_CHROME === undefined ? {} : { executablePath: process.env.E2E_CHROME }),
      ...(baseURL === undefined ? {} : { baseURL }),
      viewport: { width: 1200, height: 800 },
    });
    const page = context.pages()[0] ?? (await context.newPage());
    await installMockIpc(page, scenario());
    await page.goto('/');
    await page
      .getByRole('navigation', { name: 'Sections' })
      .getByRole('button', { name: /^People/ })
      .click();
    await expect(page.getByRole('heading', { level: 1, name: 'People' })).toBeVisible();

    // Discover people: the icon at the end of People's title row.
    const icon = page.getByRole('button', { name: 'Discover people', exact: true });
    await icon.click();
    await expect(icon).toHaveAttribute('aria-pressed', 'true');
    const pane = page.locator('[data-slot="discover-people"]');
    await expect(pane.locator('[data-source]')).toHaveCount(4);
    await expect(pane.locator('[data-source^="slack:"]')).toContainText('No emails');
    await pane.getByRole('button', { name: 'Discover', exact: true }).click();

    // Every source read, the agent asked once: one Same person? card.
    await expect(pane).toHaveAttribute('data-phase', 'results');
    const card = pane.locator('[data-slot="same-card"]');
    await expect(card).toHaveCount(1);
    await expect(card.locator('[data-slot="same-why"]')).toHaveText('Short name');
    const rows = pane.locator('li[data-slot="found-row"]');
    await expect(rows).toHaveCount(4);
    await card.getByRole('button', { name: 'Join them' }).click();
    await expect(rows).toHaveCount(3);
    const dana = rows.filter({ hasText: 'dana.reyes@harbor.example' });
    await expect(dana.locator('[data-slot="handle-chip"]')).toHaveCount(2);
    // No Slack or Linear id on screen.
    await expect(pane).not.toContainText(/U0DANA|T0ACME|0e1f2a3b|66666666|lnc_|ibx_|acc_/);

    // Two people ticked and added.
    await dana.getByRole('checkbox').click();
    await rows.filter({ hasText: 'mira@lumen.example' }).getByRole('checkbox').click();
    await pane.getByRole('button', { name: 'Add 2 people' }).click();
    const done = pane.locator('[data-slot="discover-done"]');
    await expect(done.getByRole('status')).toHaveText('Added 2 people');

    const calls = await recorded(page);
    const kinds = calls.filter((call) => call.cmd === 'cli').map((call) => call.args.call?.kind);
    for (const kind of ['mailPeople', 'slackConversationPeople', 'linearPeople', 'activityPeople', 'peopleMatch'])
      expect(kinds).toContain(kind);
    expect(kinds.filter((kind) => kind === 'peopleMatch')).toHaveLength(1);
    expect(kinds.filter((kind) => kind === 'searchAdd')).toHaveLength(2);

    // One's profile: identities by provider, and the names they go by.
    await done
      .getByRole('button', { name: /^Open / })
      .first()
      .click();
    const person = page.locator('[data-slot="person-page"]');
    await expect(person.locator('li[data-identity]')).toHaveCount(2);
    await expect(person.locator('li[data-identity="mail"]')).toContainText('ana@acme.example · 9 messages');
    await expect(person.locator('li[data-identity="slack"]')).toContainText('Acme · 3 conversations');
    await expect(person.locator('[data-slot="profile-aka"] [data-aka]')).toHaveCount(2);
    await expect(person).not.toContainText(/U0DANA|T0ACME|p_0DANA/);
    await expect(page.getByRole('button', { name: 'Discover people', exact: true })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  } finally {
    await context?.close();
    await rm(profile, { recursive: true, force: true });
  }
});
