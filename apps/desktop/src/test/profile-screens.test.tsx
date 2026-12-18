import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BridgeProvider } from '../bridge-context.tsx';
import { JOURNEY_COPY } from '../components/Journey.tsx';
import { AppDataProvider } from '../data.tsx';
import type { Call, CliResult } from '../ipc.ts';
import { ADD_WORKSPACE_COPY, ADD_WORKSPACE_HELP, wordFrom } from '../screens/tenant/AddWorkspace.tsx';
import { PROFILE_CHECK_EVERY_MS, PROFILE_COPY, ProfilePart, profileChipOf } from '../screens/tenant/ProfilePage.tsx';
import { SET_UP_PART_COPY } from '../screens/tenant/SetUpPart.tsx';
import { SET_UP_COPY } from '../screens/tenant/set-up.ts';
import { TenantProvider } from '../screens/tenant/TenantProvider.tsx';
import { WORKSPACE_COPY, WORKSPACE_HELP } from '../screens/tenant/WorkspacePage.tsx';
import { fingerprintOf, readOrgCheck, readPendingProfile, TENANT_VIEW_KEY } from '../tenants.ts';
import { createFakeBridge, EXAMPLE_INSTALLATION, type FakeBridge } from './fake-bridge.ts';
import { renderApp } from './render.tsx';

/*
 * Profiles in the app (design 2026-11-06-workspaces §11, WS37; boards `WorkspaceAdd`, `WorkspaceProfile`): adding one from a
 * file, its page, and that the page only ever holds a path. All made up: acme and northwind are nobody's.
 */

// These run as macOS, where the app's own approval counts.
vi.mock('../platform.ts', () => ({ isMac: () => true }));

const SLOW = { timeout: 30_000 };
const ID = 'ap_0123456789ABCDEFGHJKMNPQRS';
const SHA = `7f3a91c2e04d${'0'.repeat(52)}`;
const NEW_SHA = `b21c08fa6d17${'1'.repeat(52)}`;
const PATH = '/example/home/Downloads/acme profile (1).json';
const AT_037 = { ...EXAMPLE_INSTALLATION, version: '0.37.0' };

type Pending = Extract<CliResult, { status: 'approvalPending' }>;

const PROFILE_FILE = JSON.stringify({
  agentcomms: 'organisation-profile',
  version: 1,
  organisation: 'acme',
  label: 'Acme',
  gmail: {
    clientId: '111111111111-aaaaaaaaaaaa.apps.googleusercontent.com',
    clientSecret: 'fake-secret',
    serves: 'any',
  },
});

/**
 * What real core answers `org add <file>`, as `runner::parse_output` hands it to the page: its own CLI on a temporary
 * home with the file store pinned, and nothing else of this Mac. A preview written here says what this test expects, and
 * the page once passed against one while the real line had lost its digest.
 */
function realPrepared(folders: string, name: string): { result: Pending; path: string } {
  const home = mkdtempSync(join(tmpdir(), 'comms-profile-page-'));
  const configDir = join(home, 'config');
  mkdirSync(configDir);
  writeFileSync(join(configDir, 'config.json'), JSON.stringify({ version: 2, secrets: { store: 'file' } }));
  const folder = join(home, folders);
  mkdirSync(folder, { recursive: true });
  const path = join(folder, name);
  writeFileSync(path, PROFILE_FILE);
  const run = spawnSync(
    process.execPath,
    [
      '--experimental-strip-types',
      '--disable-warning=ExperimentalWarning',
      join(process.cwd(), '..', '..', 'packages', 'core', 'src', 'cli.ts'),
      'org',
      'add',
      path,
      '--json',
    ],
    {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH ?? '',
        HOME: home,
        USERPROFILE: home,
        AGENT_COMMS_CONFIG_DIR: configDir,
        NO_COLOR: '1',
        AGENT_COMMS_CLIENT_CLI_DIRS: '',
        AGENT_COMMS_UPDATE_CHECK: 'off',
      },
    },
  );
  const details = (JSON.parse(run.stdout) as { error: { details: Record<string, unknown> } }).error.details;
  return {
    path,
    result: {
      status: 'approvalPending',
      approvalId: ID,
      preview: details.preview as string,
      expiresAt: (details.expiresAt as string | undefined) ?? null,
      ...(details.profile === undefined ? {} : { profile: details.profile as NonNullable<Pending['profile']> }),
    },
  };
}

const FILE_SHA = createHash('sha256').update(PROFILE_FILE).digest('hex');
const CLAIMED_DIGEST = `abcdabcdabcd${'0'.repeat(52)}`;
let REAL: Pending;
let SPOOFING: { result: Pending; path: string };
let LONG: { result: Pending; path: string };

beforeAll(() => {
  REAL = realPrepared('Downloads', 'acme profile (1).json').result;
  SPOOFING = realPrepared('Downloads', `acme profile SHA-256 ${CLAIMED_DIGEST}.json`);
  LONG = realPrepared('Downloads', `${'x'.repeat(170)}.json`);
}, 180_000);

const ORG = {
  organisation: 'acme',
  label: 'Acme',
  source: { kind: 'file', path: PATH },
  sha256: SHA,
  readAt: '2026-11-06T09:00:00.000Z',
  addedAt: '2026-11-06T09:00:00.000Z',
  forOtherAddresses: false,
  gmail: { active: 'acme-1', generations: [{ name: 'acme-1', mailboxes: [] }] },
  slack: { workspaceName: 'Acme Team', apps: { read: { clientId: '1.2' }, send: null, agent: null } },
  accounts: [],
  drift: [],
  kept: { sha256: 'd'.repeat(64) },
  suggests: [{ urlKey: 'acme', label: 'Acme', teams: ['Product'] }],
};

const UP_TO_DATE = {
  organisation: 'acme',
  state: 'up-to-date',
  before: [],
  after: [],
  drift: [],
  kept: { sha256: 'd'.repeat(64) },
  copy: 'trusted',
  sha256: SHA,
};

const TENANTS = [
  { word: 'acme', label: 'Acme', implied: false, hasProfile: true, accounts: [], jobs: {} },
  { word: 'northwind', label: 'northwind', implied: false, hasProfile: false, accounts: [], jobs: {} },
  { word: 'personal', label: 'Personal', implied: true, hasProfile: false, accounts: [], jobs: {} },
];

const pending = (preview?: string): CliResult => (preview === undefined ? REAL : { ...REAL, preview });

/** What core says of a profile not added yet, which keeps Add workspace on its check until the person answers. */
const NOT_ADDED = {
  orgShow: (): CliResult => ({ status: 'failed', exit: 1, code: 'NOT_FOUND', message: 'no such profile', hint: null }),
};

type Answers = Partial<Record<Call['kind'], (call: Call) => CliResult>>;

function bridgeWith(answers: Answers = {}, overrides: Partial<FakeBridge> = {}): FakeBridge {
  const base = createFakeBridge(
    { installation: async () => AT_037 },
    {
      tenantsList: TENANTS,
      tenantAdopt: { dryRun: true, records: [], stamps: [], disagreements: [] },
      orgCheck: UP_TO_DATE,
      orgShow: ORG,
      accounts: () => [],
    },
  );
  const original = base.cli;
  return createFakeBridge({
    installation: async () => AT_037,
    cli: async (call) => {
      if (call.kind === 'version') return { status: 'version', version: '0.37.0' };
      return answers[call.kind]?.(call) ?? original(call);
    },
    pickProfileFile: async () => PATH,
    ...overrides,
  });
}

function asked<K extends Call['kind']>(bridge: FakeBridge, kind: K): Extract<Call, { kind: K }>[] {
  return bridge.calls
    .filter(({ command }) => command === 'cli')
    .map(({ args }) => args as Call)
    .filter((call): call is Extract<Call, { kind: K }> => call.kind === kind);
}

function renderProfile(bridge: FakeBridge) {
  return render(
    <BridgeProvider bridge={bridge}>
      <AppDataProvider>
        <TenantProvider>
          <ProfilePart word="acme" onScreen={() => undefined} />
        </TenantProvider>
      </AppDataProvider>
    </BridgeProvider>,
  );
}

/** A hand-made workspace's Profile part, and its Add a profile…, which opens Add workspace for it. */
async function addProfileFromItsPart(): Promise<void> {
  const rail = await screen.findByRole('navigation', { name: WORKSPACE_COPY.rail });
  fireEvent.click(await within(rail).findByRole('button', { name: /^Profile/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Add a profile…' }));
}

/** Add workspace's journey, from Workspaces, at its step that picks a file: how to start is answered first. */
async function openAdd(bridge: FakeBridge): Promise<HTMLElement> {
  renderApp(bridge, { screen: 'workspace' });
  await screen.findByRole('heading', { level: 1, name: 'All workspaces' });
  fireEvent.click(screen.getByRole('button', { name: 'Add workspace…' }));
  const journey = await screen.findByRole('dialog', { name: ADD_WORKSPACE_COPY.title });
  fireEvent.click(journey.querySelector('[data-choice="file"]') as HTMLElement);
  fireEvent.click(within(journey).getByRole('button', { name: ADD_WORKSPACE_COPY.next }));
  await within(journey).findByRole('button', { name: ADD_WORKSPACE_COPY.choose });
  return journey;
}

beforeEach(() => {
  localStorage.removeItem(TENANT_VIEW_KEY);
  localStorage.setItem('agent-comms.tenant-adopt-answered', 'yes');
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the page never holds a profile’s contents', () => {
  // The tests run from the app's folder: `import.meta.url` is no file's under jsdom.
  const dir = join(process.cwd(), 'src', 'screens', 'tenant');
  const sources = readdirSync(dir).map((name) => ({ name, text: readFileSync(join(dir, name), 'utf8') }));

  it('no File or FileReader in screens/tenant, and no drop on the page', () => {
    expect(sources.length).toBeGreaterThan(5);
    for (const { name, text } of sources) {
      for (const banned of [/FileReader/, /new File\(/, /\.arrayBuffer\(/, /onDrop/, /onDragOver/, /dataTransfer/]) {
        expect(banned.test(text), `${name}: ${banned}`).toBe(false);
      }
    }
  });

  it('a drop on the page does nothing: Add workspace draws no place to drop', SLOW, async () => {
    const bridge = bridgeWith();
    const journey = await openAdd(bridge);
    fireEvent.drop(document.querySelector('main') as HTMLElement, { dataTransfer: { files: [{ name: 'acme.json' }] } });
    fireEvent.drop(journey, { dataTransfer: { files: [{ name: 'acme.json' }] } });
    expect(bridge.calls.filter(({ command }) => command === 'pickProfileFile')).toEqual([]);
    expect(asked(bridge, 'orgAdd')).toEqual([]);
    expect(within(journey).getByRole('button', { name: ADD_WORKSPACE_COPY.next }).hasAttribute('disabled')).toBe(true);
  });

  it('only a path string reaches the call', SLOW, async () => {
    const bridge = bridgeWith({ orgAdd: () => pending() });
    await openAdd(bridge);
    fireEvent.click(screen.getByRole('button', { name: ADD_WORKSPACE_COPY.choose }));
    await screen.findByText('acme profile (1).json');
    fireEvent.click(screen.getByRole('button', { name: ADD_WORKSPACE_COPY.next }));
    await waitFor(() => expect(asked(bridge, 'orgAdd')).toEqual([{ kind: 'orgAdd', file: PATH }]));
  });

  it('a file the small window refuses says why', SLOW, async () => {
    const bridge = bridgeWith({ orgAdd: () => pending() });
    await openAdd(bridge);
    fireEvent.click(screen.getByRole('button', { name: ADD_WORKSPACE_COPY.drop }));
    await waitFor(() => expect(bridge.calls.some(({ command }) => command === 'openProfileDrop')).toBe(true));
    const reason = 'Give one file at a time: a profile is a single file.';
    act(() => bridge.emit('profile-file-refused', { reason }));
    expect((await screen.findByRole('alert')).textContent).toContain(reason);
    // A good one after it takes its place.
    act(() => bridge.emit('profile-file-dropped', { path: PATH }));
    await screen.findByText('acme profile (1).json');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a path the dialog refuses says why, and doesn’t read as Cancel', SLOW, async () => {
    const reason = 'That file’s path can’t be passed on safely. Rename it or move it, and try again.';
    const bridge = bridgeWith(
      {},
      {
        pickProfileFile: async () => {
          throw { code: 'APP_REFUSED', message: reason };
        },
      },
    );
    await openAdd(bridge);
    fireEvent.click(screen.getByRole('button', { name: ADD_WORKSPACE_COPY.choose }));
    expect((await screen.findByRole('alert')).textContent).toContain(reason);
  });

  it('a file dropped on the small window arrives as a path', SLOW, async () => {
    const bridge = bridgeWith({ orgAdd: () => pending() });
    await openAdd(bridge);
    fireEvent.click(screen.getByRole('button', { name: ADD_WORKSPACE_COPY.drop }));
    await waitFor(() => expect(bridge.calls.some(({ command }) => command === 'openProfileDrop')).toBe(true));
    act(() => bridge.emit('profile-file-dropped', { path: PATH }));
    await screen.findByText('acme profile (1).json');
  });
});

describe('adding a workspace', () => {
  async function toStep2(bridge: FakeBridge): Promise<void> {
    await openAdd(bridge);
    fireEvent.click(screen.getByRole('button', { name: ADD_WORKSPACE_COPY.choose }));
    await screen.findByText('acme profile (1).json');
    fireEvent.click(screen.getByRole('button', { name: ADD_WORKSPACE_COPY.next }));
    await screen.findByRole('region', { name: 'What the profile brings' });
  }

  it('step 2 is org add’s preview, with the fingerprint as the first 12 digits', SLOW, async () => {
    expect(fingerprintOf(SHA)).toBe('7f3a 91c2 e04d');
    // Real core says what the file brings: its own Google app, for any address, and nothing else.
    expect(readPendingProfile(REAL.profile)).toEqual({
      organisation: 'acme',
      label: 'Acme',
      sha256: FILE_SHA,
      brings: { google: { serves: 'any' }, slack: null, linear: [], updates: null },
    });
    await toStep2(bridgeWith({ ...NOT_ADDED, orgAdd: () => pending() }));
    expect(screen.getByText(`Fingerprint ${fingerprintOf(FILE_SHA)}`)).toBeTruthy();
    const said = screen.getByRole('region', { name: 'What the profile brings' });
    expect(within(said).getByText(ADD_WORKSPACE_COPY.googleSignIn)).toBeTruthy();
    expect(within(said).getByText('Acme’s own Google app')).toBeTruthy();
    // What it doesn't set has no row (screen text design T1).
    expect(within(said).queryByText(ADD_WORKSPACE_COPY.slackApps)).toBeNull();
    expect(within(said).queryByText(ADD_WORKSPACE_COPY.updates)).toBeNull();
    expect(screen.getByText(/keeps a private copy, without its secret, in/)).toBeTruthy();
    // What to compare the fingerprint with, and where secrets go, are the help's (screen text design T3).
    const brings = screen.getByRole('region', { name: 'What the profile brings' });
    expect(brings.textContent).not.toContain(ADD_WORKSPACE_COPY.secretsSay);
    expect(brings.textContent).not.toContain('Compare it with');
  });

  it('what a profile brings is a row for each thing it sets, its words drawn as text', SLOW, async () => {
    const brings = {
      google: { serves: ['acme.example', 'acme-studio.example'] },
      slack: { team: '<b>Acme</b>', apps: ['read'], agent: false },
      linear: [{ label: 'acme', teams: ['ENG'] }],
      updates: { max: 'every-14-days', background: null },
    };
    const withBrings = (): CliResult => ({
      ...REAL,
      profile: { ...(REAL.profile as NonNullable<Pending['profile']>), label: 'Acme Studio', brings },
    });
    await toStep2(bridgeWith({ ...NOT_ADDED, orgAdd: withBrings }));
    const said = screen.getByRole('region', { name: 'What the profile brings' });
    const rows = [...said.querySelectorAll('[data-slot="profile-brings"] > div')].map((row) =>
      [...row.children].map((cell) => cell.textContent),
    );
    expect(rows).toEqual([
      ['Google sign-in', 'Acme Studio’s own Google app, for acme.example, acme-studio.example'],
      ['Slack apps', 'One to read, in the <b>Acme</b> team'],
      ['Linear', 'Suggests acme'],
      ['Updates', 'Checked at most every 14 days'],
    ]);
    // The file's words are text, never markup.
    expect(said.querySelector('b')).toBeNull();
    expect(screen.getByText(`Fingerprint ${fingerprintOf(FILE_SHA)}`)).toBeTruthy();
  });

  it('with no word of what it brings, the step shows the profile’s name and file as before', SLOW, async () => {
    const without = (): CliResult => {
      const { brings: _gone, ...profile } = REAL.profile as NonNullable<Pending['profile']> & { brings?: unknown };
      return { ...REAL, profile };
    };
    await toStep2(bridgeWith({ ...NOT_ADDED, orgAdd: without }));
    const said = screen.getByRole('region', { name: 'What the profile brings' });
    expect(within(said).getByText(ADD_WORKSPACE_COPY.organisation)).toBeTruthy();
    expect(said.querySelector('[data-slot="profile-brings"]')).toBeNull();
  });

  it('a file name that says a digest of its own sets nothing the page shows', SLOW, async () => {
    expect(SPOOFING.result.preview, 'real core quotes it in its line').toContain(`profile SHA-256 ${CLAIMED_DIGEST}`);
    await openAdd(
      bridgeWith({ ...NOT_ADDED, orgAdd: () => SPOOFING.result }, { pickProfileFile: async () => SPOOFING.path }),
    );
    fireEvent.click(screen.getByRole('button', { name: ADD_WORKSPACE_COPY.choose }));
    fireEvent.click(await screen.findByRole('button', { name: ADD_WORKSPACE_COPY.next }));
    await waitFor(() => expect(document.querySelector('[data-slot="fingerprint"]')).not.toBeNull());
    expect(document.querySelector('[data-slot="fingerprint"]')?.textContent).toBe(
      `Fingerprint ${fingerprintOf(FILE_SHA)}`,
    );
  });

  it('a long path keeps the fingerprint, and the refusal of another word', SLOW, async () => {
    expect(LONG.result.preview, 'real core’s line has lost the digest').not.toContain(FILE_SHA);
    await openAdd(bridgeWith({ ...NOT_ADDED, orgAdd: () => LONG.result }, { pickProfileFile: async () => LONG.path }));
    fireEvent.click(screen.getByRole('button', { name: ADD_WORKSPACE_COPY.choose }));
    fireEvent.click(await screen.findByRole('button', { name: ADD_WORKSPACE_COPY.next }));
    await waitFor(() => expect(document.querySelector('[data-slot="fingerprint"]')).not.toBeNull());
    expect(document.querySelector('[data-slot="fingerprint"]')?.textContent).toBe(
      `Fingerprint ${fingerprintOf(FILE_SHA)}`,
    );
  });

  it('from a hand-made workspace, a long path is still refused for another word', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'northwind');
    const bridge = bridgeWith({ orgAdd: () => LONG.result }, { pickProfileFile: async () => LONG.path });
    renderApp(bridge, { screen: 'workspace' });
    await addProfileFromItsPart();
    fireEvent.click(await screen.findByRole('button', { name: ADD_WORKSPACE_COPY.choose }));
    fireEvent.click(await screen.findByRole('button', { name: ADD_WORKSPACE_COPY.next }));
    expect(await screen.findByText(/This profile is for acme, not northwind/)).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'What the profile brings' })).toBeNull();
  });

  it('a file dropped during the check goes back to the start, and takes the approval back', SLOW, async () => {
    const revoked: string[] = [];
    const bridge = bridgeWith(
      { ...NOT_ADDED, orgAdd: () => pending() },
      {
        revokePreview: async (id) => {
          revoked.push(id);
          return { status: 'ok', exit: 0, data: {} };
        },
      },
    );
    await toStep2(bridge);
    const other = '/example/home/Downloads/northwind profile.json';
    act(() => bridge.emit('profile-file-dropped', { path: other }));
    // The start again, with the new file: nothing here shows one file's name beside another's fingerprint.
    await screen.findByText('northwind profile.json');
    expect(screen.queryByRole('region', { name: 'What the profile brings' })).toBeNull();
    expect(document.querySelector('[data-slot="fingerprint"]')).toBeNull();
    await waitFor(() => expect(revoked).toEqual([ID]));
    expect(asked(bridge, 'orgAdd')).toHaveLength(1);
  });

  it('a file dropped once it is added changes nothing', SLOW, async () => {
    const bridge = bridgeWith({
      orgAdd: (call) =>
        (call as { appApproval?: string }).appApproval === undefined
          ? pending()
          : { status: 'ok', exit: 0, data: { organisation: 'acme' } },
    });
    await toStep2(bridge);
    fireEvent.click(screen.getByRole('button', { name: ADD_WORKSPACE_COPY.addThis }));
    await screen.findByRole('list', { name: ADD_WORKSPACE_COPY.left });
    act(() => bridge.emit('profile-file-dropped', { path: '/example/home/other.json' }));
    act(() => bridge.emit('profile-file-refused', { reason: 'Give one file at a time.' }));
    await screen.findByRole('list', { name: ADD_WORKSPACE_COPY.left });
    expect(screen.queryByText('other.json')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('no secret-keeping words say a store this Mac may not use', () => {
    for (const words of [ADD_WORKSPACE_COPY.secretsSay, PROFILE_COPY.secretsSay]) {
      expect(words).not.toMatch(/keychain/i);
      expect(words).toMatch(/secret store/);
    }
    // Said once, in each page's help, rather than as a line of the page (screen text design T3).
    expect(ADD_WORKSPACE_HELP.what).toContain(ADD_WORKSPACE_COPY.secretsSay);
    expect(WORKSPACE_HELP.steps.join(' ')).toContain(PROFILE_COPY.secretsSay);
  });

  it('with no fields saying which profile, the step refuses to go on, and takes its approval back', SLOW, async () => {
    const revoked: string[] = [];
    const { profile: _gone, ...bare } = REAL;
    expect(readPendingProfile({ organisation: 'acme', label: 'Acme', sha256: 'abcd' })).toBeNull();
    expect(readPendingProfile({ organisation: 'acme', sha256: FILE_SHA })).toBeNull();
    expect(readPendingProfile({ label: 'Acme', sha256: FILE_SHA })).toBeNull();
    expect(readPendingProfile('acme')).toBeNull();
    const bridge = bridgeWith(
      { orgAdd: () => bare },
      {
        revokePreview: async (id) => {
          revoked.push(id);
          return { status: 'ok', exit: 0, data: {} };
        },
      },
    );
    await openAdd(bridge);
    fireEvent.click(screen.getByRole('button', { name: ADD_WORKSPACE_COPY.choose }));
    fireEvent.click(await screen.findByRole('button', { name: ADD_WORKSPACE_COPY.next }));
    expect((await screen.findByRole('alert')).textContent).toContain(ADD_WORKSPACE_COPY.notAdded(''));
    expect(screen.queryByRole('region', { name: 'What the profile brings' })).toBeNull();
    expect(screen.queryByRole('button', { name: ADD_WORKSPACE_COPY.addThis })).toBeNull();
    expect(revoked).toEqual([ID]);
  });

  it('it is approved in the app, for that very file, and step 3 follows', SLOW, async () => {
    const bridge = bridgeWith({
      orgAdd: (call) =>
        (call as { appApproval?: string }).appApproval === undefined
          ? pending()
          : { status: 'ok', exit: 0, data: { organisation: 'acme' } },
    });
    await toStep2(bridge);
    fireEvent.click(screen.getByRole('button', { name: ADD_WORKSPACE_COPY.addThis }));
    await waitFor(() =>
      expect(asked(bridge, 'orgAdd').at(-1)).toEqual({ kind: 'orgAdd', file: PATH, appApproval: ID }),
    );
    await screen.findByRole('list', { name: ADD_WORKSPACE_COPY.left });
  });

  it(
    'step 3 is a checklist kept on the workspace: read from what is there, and a suggestion connects nothing',
    SLOW,
    async () => {
      localStorage.setItem(TENANT_VIEW_KEY, 'acme');
      const tenants = [
        {
          ...TENANTS[0],
          accounts: [{ name: 'acme/slack', id: 'acc_A', platform: 'slack' }],
        },
        TENANTS[1],
        TENANTS[2],
      ];
      const opened: unknown[] = [];
      const bridge = bridgeWith(
        { tenantsList: () => ({ status: 'ok', exit: 0, data: tenants }) },
        {
          openInTerminal: async (command) => {
            opened.push(command);
            return { outcome: 'opened', via: 'Terminal', revoked: null };
          },
        },
      );
      renderApp(bridge, { screen: 'workspace' });
      // The workspace's Set up part, as the board draws it: what is done in one ticked line, then each step still to
      // do. The page opens on it while something is left.
      const left = await screen.findByRole('list', { name: SET_UP_PART_COPY.steps });
      const row = (list: HTMLElement, key: string) => list.querySelector(`[data-connect="${key}"]`) as HTMLElement;
      const done = screen
        .getByRole('region', { name: SET_UP_PART_COPY.title })
        .querySelector('[data-slot="set-up-done"]');
      expect(done?.textContent).toContain(SET_UP_COPY.signedIn('Slack'));
      expect(within(row(left, 'gmail')).getByText(SET_UP_COPY.signInGoogle)).toBeTruthy();
      expect(row(left, 'slack')).toBeNull();
      expect(
        within(screen.getByRole('navigation', { name: WORKSPACE_COPY.rail })).getByRole('button', {
          name: /^Set up\s*1/,
        }),
      ).toBeTruthy();
      // A suggestion connects nothing, and is no step: it is Linear's to show.
      expect(document.querySelector('[data-connect="linear-acme"]')).toBeNull();
      expect(asked(bridge, 'orgShow').length).toBeGreaterThan(0);
      // On a Mac it signs in from the app (DA17): the channel's own start, and nothing in Terminal.
      fireEvent.click(within(row(left, 'gmail')).getByRole('button', { name: SET_UP_COPY.signInAct }));
      await waitFor(() =>
        expect(asked(bridge, 'signInStart')).toEqual([
          { kind: 'signInStart', channel: 'gmail', account: 'acme/gmail', again: false },
        ]),
      );
      expect(opened).toEqual([]);
    },
  );

  it('a list with nothing left leaves the workspace’s page', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    const tenants = [
      {
        ...TENANTS[0],
        accounts: [
          { name: 'acme/slack', id: 'acc_A', platform: 'slack' },
          { name: 'acme/gmail', id: 'ibx_A', platform: 'gmail' },
        ],
      },
      TENANTS[1],
      TENANTS[2],
    ];
    const bridge = bridgeWith({ tenantsList: () => ({ status: 'ok', exit: 0, data: tenants }) });
    renderApp(bridge, { screen: 'workspace' });
    await screen.findByRole('heading', { level: 1, name: 'Acme' });
    await waitFor(() => expect(asked(bridge, 'orgShow').length).toBeGreaterThan(0));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(screen.queryByRole('list', { name: SET_UP_PART_COPY.steps })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Set up/ })).toBeNull();
  });

  it('a profile of another word, from a hand-made workspace, is refused and offered as new', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'northwind');
    const revoked: string[] = [];
    const bridge = bridgeWith(
      { orgAdd: () => pending() },
      {
        revokePreview: async (id) => {
          revoked.push(id);
          return { status: 'ok', exit: 0, data: {} };
        },
      },
    );
    renderApp(bridge, { screen: 'workspace' });
    await addProfileFromItsPart();
    fireEvent.click(await screen.findByRole('button', { name: ADD_WORKSPACE_COPY.choose }));
    await screen.findByText('acme profile (1).json');
    fireEvent.click(screen.getByRole('button', { name: ADD_WORKSPACE_COPY.next }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText(/This profile is for acme, not northwind/)).toBeTruthy();
    // Its approval is taken back: nothing waits for a change nobody will make.
    expect(revoked).toEqual([ID]);
    expect(screen.queryByRole('region', { name: 'What the profile brings' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: ADD_WORKSPACE_COPY.asNew('acme') }));
    await screen.findByRole('region', { name: 'What the profile brings' });
  });

  it('a file that is no profile says why, on the first step', SLOW, async () => {
    const bridge = bridgeWith({
      orgAdd: () => ({
        status: 'failed',
        exit: 65,
        code: 'BAD_DATA',
        message: 'the organisation profile is not valid JSON',
        hint: 'Ask your organisation for its profile again.',
      }),
    });
    await openAdd(bridge);
    fireEvent.click(screen.getByRole('button', { name: ADD_WORKSPACE_COPY.choose }));
    await screen.findByText('acme profile (1).json');
    fireEvent.click(screen.getByRole('button', { name: ADD_WORKSPACE_COPY.next }));
    await screen.findByText('the organisation profile is not valid JSON');
    expect(screen.getByText('Ask your organisation for its profile again.')).toBeTruthy();
  });

  it(
    'an empty workspace needs only a name: its word is made from it, and a word typed under More is checked',
    SLOW,
    async () => {
      const bridge = bridgeWith({ tenantAdd: () => ({ status: 'ok', exit: 0, data: { word: 'example-labs' } }) });
      renderApp(bridge, { screen: 'workspace' });
      await screen.findByRole('heading', { level: 1, name: 'All workspaces' });
      fireEvent.click(screen.getByRole('button', { name: 'Add workspace…' }));
      const journey = await screen.findByRole('dialog', { name: ADD_WORKSPACE_COPY.title });
      expect(journey.querySelector('[data-slot="journey-step"]')?.textContent).toBe(JOURNEY_COPY.step(1, 4));
      fireEvent.click(journey.querySelector('[data-choice="empty"]') as HTMLElement);
      fireEvent.click(within(journey).getByRole('button', { name: ADD_WORKSPACE_COPY.next }));
      // Step 2 of 2, its start ticked with Change; only what it is called.
      expect(journey.querySelector('[data-slot="journey-step"]')?.textContent).toBe(JOURNEY_COPY.step(2, 2));
      expect(journey.querySelector('[data-done="how"]')?.textContent).toContain(ADD_WORKSPACE_COPY.emptyChoice);
      fireEvent.change(within(journey).getByRole('textbox', { name: ADD_WORKSPACE_COPY.emptyName }), {
        target: { value: 'Northwind' },
      });
      // northwind is taken: the word made from the name is the next one free.
      expect(
        (within(journey).getByRole('textbox', { name: ADD_WORKSPACE_COPY.emptyWord }) as HTMLInputElement).value,
      ).toBe('northwind-2');
      fireEvent.change(within(journey).getByRole('textbox', { name: ADD_WORKSPACE_COPY.emptyWord }), {
        target: { value: 'con' },
      });
      fireEvent.click(within(journey).getByRole('button', { name: ADD_WORKSPACE_COPY.emptyMake }));
      await within(journey).findByText(ADD_WORKSPACE_COPY.badWord);
      expect(asked(bridge, 'tenantAdd')).toEqual([]);
      fireEvent.change(within(journey).getByRole('textbox', { name: ADD_WORKSPACE_COPY.emptyName }), {
        target: { value: 'Example Labs' },
      });
      fireEvent.change(within(journey).getByRole('textbox', { name: ADD_WORKSPACE_COPY.emptyWord }), {
        target: { value: 'example-labs' },
      });
      fireEvent.click(within(journey).getByRole('button', { name: ADD_WORKSPACE_COPY.emptyMake }));
      await waitFor(() =>
        expect(asked(bridge, 'tenantAdd')).toEqual([
          { kind: 'tenantAdd', word: 'example-labs', label: 'Example Labs' },
        ]),
      );
      await waitFor(() => expect(screen.queryByRole('dialog', { name: ADD_WORKSPACE_COPY.title })).toBeNull());
    },
  );

  it('a word made from a name: lowercase, hyphens, no accents, past the words taken', () => {
    expect(wordFrom('Example Labs', new Set())).toBe('example-labs');
    expect(wordFrom('  Café Ünïcode & Co. ', new Set())).toBe('cafe-unicode-co');
    expect(wordFrom('Acme', new Set(['acme', 'acme-2']))).toBe('acme-3');
    expect(wordFrom('!!!', new Set())).toBe('');
    expect(wordFrom('Northwind Traders and Logistics International Limited', new Set()).length).toBeLessThanOrEqual(32);
  });

  it('no Tools list, no GitHub, no Notion', SLOW, async () => {
    const journey = await openAdd(bridgeWith());
    const text = journey.textContent ?? '';
    for (const word of ['GitHub', 'Notion', 'Tools']) expect(text).not.toContain(word);
  });
});

describe('the profile’s page', () => {
  it('shows up-to-date', SLOW, async () => {
    renderProfile(bridgeWith());
    await screen.findByText(PROFILE_COPY.upToDate);
    expect(document.querySelector('[data-tenant-row="up-to-date"]')).not.toBeNull();
    expect(screen.getByText('7f3a 91c2 e04d')).toBeTruthy();
    // Why checks keep working without the original is the Workspace page's info sheet's to say.
    expect(screen.queryByText(PROFILE_COPY.copyNote)).toBeNull();
    expect(WORKSPACE_HELP.steps.join(' ')).toContain(PROFILE_COPY.copyNote);
  });

  it('shows file-changed, and Review lists what differs, then uses it through an approval', SLOW, async () => {
    const check = {
      ...UP_TO_DATE,
      state: 'file-changed',
      sha256: NEW_SHA,
      before: ['called Acme', 'Google client old'],
      after: ['called Acme', 'Google client new'],
    };
    const bridge = bridgeWith({
      orgCheck: () => ({ status: 'ok', exit: 0, data: check }),
      orgUpdate: (call) =>
        (call as { appApproval?: string }).appApproval === undefined
          ? pending('updates the organisation profile "acme" (Acme)')
          : { status: 'ok', exit: 0, data: { changed: true } },
    });
    renderProfile(bridge);
    await screen.findByText(PROFILE_COPY.changed);
    expect(asked(bridge, 'orgUpdate')).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: PROFILE_COPY.review }));
    const sheet = await screen.findByRole('dialog');
    expect(within(sheet).getByText('b21c 08fa 6d17')).toBeTruthy();
    expect(sheet.querySelector('[data-difference="new"]')?.textContent).toContain('Google client new');
    expect(sheet.querySelector('[data-difference="gone"]')?.textContent).toContain('Google client old');
    expect(sheet.querySelector('[data-difference="same"]')?.textContent).toContain('called Acme');
    fireEvent.click(within(sheet).getByRole('button', { name: PROFILE_COPY.useNew }));
    await waitFor(() => expect(asked(bridge, 'orgUpdate')).toEqual([{ kind: 'orgUpdate', organisation: 'acme' }]));
    const approve = await within(sheet).findByRole('button', { name: 'Approve' });
    fireEvent.click(approve);
    await waitFor(() =>
      expect(asked(bridge, 'orgUpdate').at(-1)).toEqual({ kind: 'orgUpdate', organisation: 'acme', appApproval: ID }),
    );
  });

  it('shows drift, and Repair runs org update, which applies at once', SLOW, async () => {
    const drift = { detail: 'the client "acme-1" has gone', fix: 'run org update', client: 'acme-1', kind: 'repair' };
    let repaired = false;
    const bridge = bridgeWith({
      orgCheck: () => ({ status: 'ok', exit: 0, data: { ...UP_TO_DATE, drift: repaired ? [] : [drift] } }),
      orgUpdate: () => {
        repaired = true;
        return { status: 'ok', exit: 0, data: { changed: true, applied: ['recreates "acme-1"'] } };
      },
    });
    renderProfile(bridge);
    fireEvent.click(await screen.findByRole('button', { name: PROFILE_COPY.repair }));
    const sheet = await screen.findByRole('dialog');
    expect(within(sheet).getByText('the client "acme-1" has gone')).toBeTruthy();
    fireEvent.click(within(sheet).getByRole('button', { name: PROFILE_COPY.repairAction }));
    await waitFor(() => expect(asked(bridge, 'orgUpdate')).toEqual([{ kind: 'orgUpdate', organisation: 'acme' }]));
    await waitFor(() => expect(screen.queryByRole('button', { name: PROFILE_COPY.repair })).toBeNull());
  });

  it('a file that can’t be read says so, and doesn’t say it has gone', SLOW, async () => {
    const problem = 'the updates file at /example/home/Downloads/acme.updates.json could not be opened';
    const bridge = bridgeWith({
      orgCheck: () => ({
        status: 'ok',
        exit: 0,
        data: { ...UP_TO_DATE, state: 'cannot-read', problem, sha256: null },
      }),
    });
    renderProfile(bridge);
    const row = await waitFor(() => {
      const found = document.querySelector('[data-tenant-row="cannot-read"]');
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    // Its chip is a few words; what it means, and the problem, are the chip's hover (screen text design T2).
    expect(row.textContent).toContain(PROFILE_COPY.cannotRead);
    const say = row.querySelector('[data-slot="row-say"]')?.textContent;
    expect(say).toContain(PROFILE_COPY.cannotReadSay);
    expect(say).toContain(problem);
    expect(screen.queryByText(PROFILE_COPY.gone)).toBeNull();
    expect(screen.queryByText(PROFILE_COPY.goneSay)).toBeNull();
    expect(profileChipOf(readOrgCheck({ ...UP_TO_DATE, state: 'cannot-read', problem })).words).toBe(
      PROFILE_COPY.cannotRead,
    );
    for (const words of [PROFILE_COPY.upToDate, PROFILE_COPY.changed, PROFILE_COPY.drifted, PROFILE_COPY.gone])
      expect(words.split(' ').length).toBeLessThanOrEqual(3);
    expect(readOrgCheck({ ...UP_TO_DATE, state: 'a state of a later release' })).toBeNull();
  });

  it('file-gone with a copy that isn’t this record’s says to pick the file again', SLOW, async () => {
    renderProfile(
      bridgeWith({
        orgCheck: () => ({
          status: 'ok',
          exit: 0,
          data: { ...UP_TO_DATE, state: 'file-gone', copy: 'not-trusted', sha256: null },
        }),
      }),
    );
    await screen.findByText(PROFILE_COPY.goneNotTrusted);
    expect(screen.queryByText(PROFILE_COPY.goneSay)).toBeNull();
  });

  it('file-gone says the board’s words, and Choose file gives a new source', SLOW, async () => {
    const bridge = bridgeWith({
      orgCheck: () => ({ status: 'ok', exit: 0, data: { ...UP_TO_DATE, state: 'file-gone', sha256: null } }),
      orgUpdate: () => pending('updates the organisation profile "acme" (Acme)'),
    });
    renderProfile(bridge);
    await screen.findByText('The file isn’t there any more. Agent Comms keeps its own copy, so nothing stops.');
    fireEvent.click(within(document.querySelector('[data-tenant-row="file-gone"]') as HTMLElement).getByRole('button'));
    await waitFor(() =>
      expect(asked(bridge, 'orgUpdate')).toEqual([{ kind: 'orgUpdate', organisation: 'acme', source: PATH }]),
    );
  });

  it('a file the small window refuses says why here too', SLOW, async () => {
    const bridge = bridgeWith();
    renderProfile(bridge);
    await screen.findByText(PROFILE_COPY.upToDate);
    const reason = 'Give one file at a time: a profile is a single file.';
    act(() => bridge.emit('profile-file-refused', { reason }));
    await screen.findByText(reason);
    expect(asked(bridge, 'orgUpdate')).toEqual([]);
  });

  it('a newer file dropped on the small window goes the same way', SLOW, async () => {
    const bridge = bridgeWith({ orgUpdate: () => pending('updates the organisation profile "acme" (Acme)') });
    renderProfile(bridge);
    await screen.findByText(PROFILE_COPY.upToDate);
    fireEvent.click(screen.getByRole('button', { name: PROFILE_COPY.drop }));
    await waitFor(() => expect(bridge.calls.some(({ command }) => command === 'openProfileDrop')).toBe(true));
    act(() => bridge.emit('profile-file-dropped', { path: PATH }));
    await waitFor(() =>
      expect(asked(bridge, 'orgUpdate')).toEqual([{ kind: 'orgUpdate', organisation: 'acme', source: PATH }]),
    );
  });

  it('it checks on open, on Check again, and at most hourly while open; nothing while closed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const bridge = bridgeWith();
    const { unmount } = renderProfile(bridge);
    await waitFor(() => expect(asked(bridge, 'orgCheck').length).toBe(1));
    // Up to date: the row's Check again is the one way to check now, said once (N14).
    await screen.findByText(PROFILE_COPY.upToDate);
    expect(screen.queryByRole('button', { name: PROFILE_COPY.checkNow })).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: PROFILE_COPY.checkAgain }));
    await waitFor(() => expect(asked(bridge, 'orgCheck').length).toBe(2));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PROFILE_CHECK_EVERY_MS - 1000);
    });
    expect(asked(bridge, 'orgCheck').length).toBe(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    await waitFor(() => expect(asked(bridge, 'orgCheck').length).toBe(3));
    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PROFILE_CHECK_EVERY_MS * 3);
    });
    expect(asked(bridge, 'orgCheck').length).toBe(3);
  });

  it('remove says acme stays, and D8’s refusal reads First: disconnect them', SLOW, async () => {
    const bridge = bridgeWith({
      orgShow: () => ({
        status: 'ok',
        exit: 0,
        data: { ...ORG, gmail: { active: 'acme-1', generations: [{ name: 'acme-1', mailboxes: ['acme/gmail'] }] } },
      }),
    });
    renderProfile(bridge);
    // What removing it leaves is the help's, not a line under the row (screen text design T1).
    const remove = await screen.findByRole('button', { name: PROFILE_COPY.removeOpen });
    expect(screen.queryByText(PROFILE_COPY.removeSay('Acme'))).toBeNull();
    fireEvent.click(remove);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('First')).toBeTruthy();
    expect(
      within(dialog).getByText(/acme\/gmail still sign in through it. Disconnect them, then remove it\./),
    ).toBeTruthy();
    expect(
      (within(dialog).getByRole('button', { name: PROFILE_COPY.removeAction }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(asked(bridge, 'orgRemove')).toEqual([]);
  });

  it('with nothing signing in through it, Remove is prepared, and approved in the app', SLOW, async () => {
    const bridge = bridgeWith({
      orgRemove: (call) =>
        (call as { appApproval?: string }).appApproval === undefined
          ? pending('forgets the organisation profile "acme" (Acme)')
          : { status: 'ok', exit: 0, data: { organisation: 'acme', removed: [], kept: [], secretsLeft: [] } },
    });
    renderProfile(bridge);
    fireEvent.click(await screen.findByRole('button', { name: PROFILE_COPY.removeOpen }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: PROFILE_COPY.removeAction }));
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Approve' }));
    await waitFor(() =>
      expect(asked(bridge, 'orgRemove').at(-1)).toEqual({ kind: 'orgRemove', organisation: 'acme', appApproval: ID }),
    );
  });

  it('no Tools list, no GitHub, no Notion', SLOW, async () => {
    renderProfile(bridgeWith());
    await screen.findByText(PROFILE_COPY.upToDate);
    const text = document.body.textContent ?? '';
    for (const word of ['GitHub', 'Notion', 'Tools for']) expect(text).not.toContain(word);
  });
});

describe('the workspace’s Profile part', () => {
  it.each([
    [UP_TO_DATE, /^Profile\s*Up to date$/, PROFILE_COPY.upToDate],
    [{ ...UP_TO_DATE, state: 'file-changed' }, /^Profile\s*Changed$/, PROFILE_COPY.changed],
    [{ ...UP_TO_DATE, state: 'file-gone' }, /^Profile\s*Gone$/, PROFILE_COPY.gone],
    [{ ...UP_TO_DATE, drift: [{ detail: 'x', fix: 'y', client: 'z' }] }, /^Profile\s*Changed$/, PROFILE_COPY.drifted],
  ])('the rail says where the profile stands, and its part opens on it', SLOW, async (check, hint, words) => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    const bridge = bridgeWith({ orgCheck: () => ({ status: 'ok', exit: 0, data: check }) });
    renderApp(bridge, { screen: 'workspace' });
    const rail = await screen.findByRole('navigation', { name: WORKSPACE_COPY.rail });
    const part = await within(rail).findByRole('button', { name: hint });
    const before = asked(bridge, 'orgCheck').length;
    fireEvent.click(part);
    const profile = await screen.findByRole('region', { name: PROFILE_COPY.title });
    expect(await within(profile).findByText(words)).toBeTruthy();
    // Opening the part reads the file again, as its page did.
    await waitFor(() => expect(asked(bridge, 'orgCheck').length).toBe(before + 1));
  });

  it('a workspace made by hand has none, and offers to add one', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'northwind');
    renderApp(bridgeWith(), { screen: 'workspace' });
    const rail = await screen.findByRole('navigation', { name: WORKSPACE_COPY.rail });
    // No profile: its item has no dot.
    const item = await within(rail).findByRole('button', { name: /^Profile$/ });
    expect(item.querySelector('[data-slot="part-state"]')).toBeNull();
    fireEvent.click(item);
    const profile = await screen.findByRole('region', { name: PROFILE_COPY.title });
    fireEvent.click(within(profile).getByRole('button', { name: WORKSPACE_COPY.addProfile }));
    // The journey, from a file for this workspace: how to start is answered.
    const journey = await screen.findByRole('dialog', { name: ADD_WORKSPACE_COPY.title });
    expect(journey.querySelector('[data-done="how"]')?.textContent).toContain(ADD_WORKSPACE_COPY.fromFileDone);
    expect(within(journey).getByRole('button', { name: ADD_WORKSPACE_COPY.choose })).toBeTruthy();
  });
});
