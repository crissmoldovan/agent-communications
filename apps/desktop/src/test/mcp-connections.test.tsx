import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PAGE_HELP_COPY } from '../components/PageHelp.tsx';
import type { Call, CliResult, Installation, TerminalCommand } from '../ipc.ts';
import { askFor } from '../navigation.tsx';
import { ADD_COPY, KEY_COPY, MCP_COPY, ONE_COPY, SNIPPET_COPY } from '../screens/connections/copy.ts';
import { createFakeBridge, EXAMPLE_INSTALLATION, type FakeBridge, failed, ok } from './fake-bridge.ts';
import channels from './fixtures/channels.connections.json';
import list from './fixtures/connection-list.json';
import shown from './fixtures/connection-show.json';
import label from './fixtures/label.connections.json';
import updateCheck from './fixtures/update-check.json';
import { renderApp } from './render.tsx';

/*
 * Tools for agents in the app (0.35.0, single-server design §11; boards McpServers, AddConnection and Connection),
 * against the fake bridge and fixtures in core's own shapes. Nothing runs, and nothing reaches a CLI or an app's config.
 * The key below is a stand-in: nobody's, and no key's shape.
 */

const platform = vi.hoisted(() => ({ mac: true }));
vi.mock('../platform.ts', () => ({ isMac: () => platform.mac }));
afterEach(() => {
  platform.mac = true;
});

const SLOW = { timeout: 30_000 };
const ID = 'ap_0123456789ABCDEFGHJKMNPQRS';
const OTHER_ID = 'ap_ABCDEFGHJKMNPQRSTVWXYZ0123';
const KEY = 'ack_example-not-a-real-key';
const WORK = list.connections[0]?.id ?? '';
const RAYCAST = list.connections[4]?.id ?? '';

/** Core's preview of a change, with markup that must stay text. */
const PREVIEW = 'CHANGE PREVIEW\nAdd the connection <b>Work</b> for Claude Code';

const SNIPPETS = {
  json: `{\n  "mcpServers": {\n    "agentcomms": {\n      "command": "/example/home/.local/share/agent-communications/launch/core",\n      "args": ["mcp", "--connection", "${RAYCAST}"],\n      "env": { "AGENT_COMMS_CONNECTION_KEY": "${KEY}" }\n    }\n  }\n}\n`,
  toml: `[mcp_servers.agentcomms]\ncommand = "/example/home/.local/share/agent-communications/launch/core"\n\n[mcp_servers.agentcomms.env]\nAGENT_COMMS_CONNECTION_KEY = "${KEY}"\n`,
  vscode: `{\n  "servers": {\n    "agentcomms": { "type": "stdio", "env": { "AGENT_COMMS_CONNECTION_KEY": "${KEY}" } }\n  }\n}\n`,
};

type Answers = Partial<Record<Call['kind'], (call: Call) => CliResult>>;

const pending = (approvalId = ID, preview = PREVIEW): CliResult => ({
  status: 'approvalPending',
  approvalId,
  preview,
  expiresAt: null,
});

const BASE: Answers = {
  connectionList: () => ok(structuredClone(list)),
  connectionShow: () => ok(structuredClone(shown)),
  channels: () => ok(structuredClone(channels)),
  label: () => ok(structuredClone(label)),
  updateCheck: () => ok({ ...structuredClone(updateCheck), behind: [] }),
};

/** Core at `version` (0.35.0 by default, the first with connections), answering from the fixtures and `answers`. */
function bridgeAt(version = '0.35.0', answers: Answers = {}): FakeBridge {
  const installation: Installation = { ...EXAMPLE_INSTALLATION, version };
  const base = createFakeBridge({ installation: async () => installation });
  const given = { ...BASE, ...answers };
  return createFakeBridge({
    installation: async () => installation,
    cli: async (call) => given[call.kind]?.(call) ?? base.cli(call),
  });
}

function asked<K extends Call['kind']>(bridge: FakeBridge, kind: K): Extract<Call, { kind: K }>[] {
  return bridge.calls
    .filter((call) => call.command === 'cli' && (call.args as Call).kind === kind)
    .map((call) => call.args as Extract<Call, { kind: K }>);
}
const changes = (bridge: FakeBridge): Call[] =>
  bridge.calls
    .filter((call) => call.command === 'cli')
    .map((call) => call.args as Call)
    .filter(
      (call) => call.kind.startsWith('connection') && call.kind !== 'connectionList' && call.kind !== 'connectionShow',
    );
const terminals = (bridge: FakeBridge): TerminalCommand[] =>
  bridge.calls.filter((call) => call.command === 'openInTerminal').map((call) => call.args as TerminalCommand);

const main = (): HTMLElement => screen.getByRole('main');

/** What an element shows, without what is said only to a screen reader. */
function seen(element: Element): string {
  const copy = element.cloneNode(true) as HTMLElement;
  for (const hidden of copy.querySelectorAll('.sr-only')) hidden.remove();
  return copy.textContent ?? '';
}

async function openList(bridge: FakeBridge) {
  renderApp(bridge, { screen: 'connections' });
  expect(await screen.findByRole('heading', { level: 1, name: MCP_COPY.title })).toBeTruthy();
  await within(main()).findByRole('list', { name: MCP_COPY.title });
  return within(main());
}

/** A connection's page, beside the list: opened from its row unless it is the one open already. */
async function openOne(bridge: FakeBridge, name: string): Promise<HTMLElement> {
  await openList(bridge);
  return showOne(name);
}

/** The same, on the list already shown. */
async function showOne(name: string): Promise<HTMLElement> {
  const row = within(main()).getByRole('button', { name: MCP_COPY.openLabel(name) });
  if (row.getAttribute('aria-current') !== 'true') fireEvent.click(row);
  return waitFor(() => {
    const page = main().querySelector<HTMLElement>('[data-slot="connection-page"]');
    if (page === null || !seen(page.querySelector('[data-slot="detail-title"]') ?? page).includes(name))
      throw new Error(`no page for ${name}`);
    return page;
  });
}

/** One item of the page's ⋯. */
async function fromMenu(page: HTMLElement, name: string, item: string): Promise<void> {
  fireEvent.click(within(page).getByRole('button', { name: ONE_COPY.more(name) }));
  fireEvent.click(await screen.findByRole('menuitem', { name: item }));
}

/** The journey, opened from + Add. */
async function journey(bridge: FakeBridge): Promise<HTMLElement> {
  const view = await openList(bridge);
  fireEvent.click(view.getByRole('button', { name: MCP_COPY.addLabel }));
  return screen.findByRole('dialog', { name: ADD_COPY.title });
}

const PROJECTS = {
  projects: [
    {
      projectId: 'billing-tool',
      name: 'billing-tool',
      repo: 'github.com/example/billing-tool',
      profile: '',
      profileBy: null,
      profileAt: null,
      hints: { senderDomains: [], slackConversations: [], people: [] },
      folders: [
        { folder: '/example/home/archive/billing-tool', kind: 'checkout', defaultBranch: 'main', worktreeRoot: null },
      ],
      createdAt: 0,
      updatedAt: 0,
    },
  ],
};

/** Work's own entry, found behind by `update --check`. */
const WORK_BEHIND = {
  ...structuredClone(updateCheck),
  behind: [
    {
      kind: 'registration',
      channel: 'core',
      package: '@agentcomms/core',
      client: 'claude-code',
      name: 'agentcomms',
      scope: 'user',
      path: '/example/home/.claude.json',
      launcher: 'managed',
      version: '0.35.0',
      latest: '0.37.0',
      narrowing: [],
      updatable: true,
    },
  ],
  latest: { '@agentcomms/core': '0.37.0' },
};

describe('Tools for agents: the list (board: List, Empty)', () => {
  it(
    'a calm row for each connection: its name, app and where, and a dot and a word only for what needs you',
    SLOW,
    async () => {
      const bridge = bridgeAt();
      const view = await openList(bridge);
      expect(
        within(screen.getByRole('navigation', { name: 'Sections' }))
          .getByRole('button', { name: /^Tools for agents/ })
          .getAttribute('aria-current'),
      ).toBe('page');
      // What a connection is, who can reach the tools and separate entries are the page's help, not lines on it.
      expect(view.queryByText(MCP_COPY.sub)).toBeNull();
      fireEvent.click(view.getByRole('button', { name: PAGE_HELP_COPY.open }));
      const sheet = await screen.findByRole('dialog', { name: MCP_COPY.title });
      expect(within(sheet).getByText(MCP_COPY.sub)).toBeTruthy();
      expect(
        within(within(sheet).getByRole('region', { name: MCP_COPY.reach })).getByText(MCP_COPY.yesLine),
      ).toBeTruthy();
      expect(within(sheet).getByText(MCP_COPY.moveLead)).toBeTruthy();
      fireEvent.keyDown(sheet, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      const rows = view.getAllByRole('listitem');
      const named = rows.map((row) => seen(row.querySelector('[data-slot="row-title"]') ?? row));
      expect(named).toEqual([
        'Work — Claude Code',
        'Acme site — Claude Code',
        'Personal — Claude Desktop',
        'Reviews — Codex',
        'Raycast',
        'Cursor',
      ]);
      const meta = (index: number) => seen(rows[index]?.querySelector('[data-slot="row-meta"]') ?? main());
      expect(meta(0)).toBe('Claude Code · every folder');
      expect(meta(1)).toBe('Claude Code · acme-site');
      expect(meta(3)).toBe('Codex · ~/.codex-reviews');
      expect(meta(4)).toBe(MCP_COPY.pasted);
      expect(meta(5)).toBe(MCP_COPY.separate('Cursor'));
      const state = (index: number) => rows[index]?.querySelector('[data-slot="row-state"], [data-slot="status-mark"]');
      // Connected needs nothing: no mark. Old key, Not opened yet, Not used yet and Separate entries do.
      expect(state(0)).toBeNull();
      expect(state(1)?.textContent).toBe('Not opened yet');
      expect(state(2)?.textContent).toBe('Old key');
      expect(state(4)?.textContent).toBe('Not used yet');
      expect(state(5)?.textContent).toBe(MCP_COPY.separateEntries);
      // No strip: nothing is behind. The first is open beside the list.
      expect(main().querySelector('[data-slot="update-strip"]')).toBeNull();
      expect(rows[0]?.hasAttribute('data-current')).toBe(true);
      // + Add is on the list's title row (L2); no raw ids anywhere (W1).
      expect(
        screen.getByRole('button', { name: MCP_COPY.addLabel }).closest('[data-slot="screen-list"]'),
      ).not.toBeNull();
      expect(main().textContent).not.toMatch(/cn_[0-9A-Z]{26}/u);
      await waitFor(() => expect(asked(bridge, 'updateCheck')).toHaveLength(1));
      expect(changes(bridge)).toEqual([]);
    },
  );

  it(
    'one strip when connections start an older Agent Comms; Update… is the one approve card, approved in the app',
    SLOW,
    async () => {
      const bridge = bridgeAt('0.37.0', {
        updateCheck: () => ok(structuredClone(WORK_BEHIND)),
        update: () =>
          pending(ID, 'Bring Agent Comms up to date\n  claude-code (user, ~/.claude.json): 0.35.0 → 0.37.0'),
        updateApproved: () => ok({ ok: true }),
      });
      const view = await openList(bridge);
      const strip = await waitFor(() => {
        const found = main().querySelector<HTMLElement>('[data-slot="update-strip"]');
        if (found === null) throw new Error('no strip');
        return found;
      });
      expect(strip.textContent).toContain(MCP_COPY.needUpdate(1));
      const work = view.getAllByRole('listitem')[0] as HTMLElement;
      expect(work.textContent).toContain(MCP_COPY.olderVersion);
      // Its page says so first, with Update… too.
      const page = await showOne('Work — Claude Code');
      const card = page.querySelector<HTMLElement>('[data-slot="needs-card"]') as HTMLElement;
      expect(card.textContent).toContain(ONE_COPY.older);
      expect(card.textContent).toContain(ONE_COPY.olderLine('0.35.0', '0.37.0'));
      fireEvent.click(within(strip).getByRole('button', { name: MCP_COPY.update }));
      const dialog = await screen.findByRole('dialog', { name: MCP_COPY.updateTitle });
      const approve = await within(dialog).findByRole('region', {
        name: `Approve: ${MCP_COPY.updateWhat('Work — Claude Code')}`,
      });
      expect(approve.textContent).toContain('0.35.0 in Claude Code');
      fireEvent.click(within(approve).getByRole('button', { name: MCP_COPY.updateApprove }));
      expect(await screen.findByText(MCP_COPY.updated)).toBeTruthy();
      expect(asked(bridge, 'update')).toEqual([{ kind: 'update' }]);
      expect(asked(bridge, 'updateApproved')).toEqual([{ kind: 'updateApproved', approvalId: ID }]);
    },
  );

  it(
    'an app that still starts separate entries has a row whose page combines them, approved in the app',
    SLOW,
    async () => {
      const bridge = bridgeAt('0.35.0', {
        connectionMigrate: (call) =>
          (call as Extract<Call, { kind: 'connectionMigrate' }>).appApproval === undefined
            ? pending(ID, 'Move "gmail", "agentcomms" in ~/.cursor/mcp.json into one connection')
            : ok({
                migrated: [{ id: RAYCAST, name: 'Cursor', app: 'cursor', replaced: 2, backups: [] }],
                left: [],
                next: ['Restart Cursor once.'],
              }),
      });
      const view = await openList(bridge);
      fireEvent.click(view.getByRole('button', { name: MCP_COPY.openLabel('Cursor') }));
      const page = await waitFor(() => {
        const found = main().querySelector<HTMLElement>('[data-slot="separate-page"]');
        if (found === null) throw new Error('no page');
        return found;
      });
      expect(page.querySelector('[data-slot="needs-card"]')?.textContent).toContain(ONE_COPY.separateLine(2));
      fireEvent.click(within(page).getByRole('button', { name: ONE_COPY.combineOne }));
      const dialog = await screen.findByRole('dialog', { name: MCP_COPY.combineTitle });
      expect(await within(dialog).findByText(/Move "gmail", "agentcomms"/u)).toBeTruthy();
      fireEvent.click(within(dialog).getByRole('button', { name: MCP_COPY.approve }));
      expect(await screen.findByText(/Moved 2 entries into the connection “Cursor” \(cursor\)\./u)).toBeTruthy();
      expect(asked(bridge, 'connectionMigrate')).toEqual([
        { kind: 'connectionMigrate', client: 'cursor' },
        { kind: 'connectionMigrate', client: 'cursor', appApproval: ID },
      ]);
    },
  );

  it('with none, one empty state offers Combine them into connections… and Add a connection…', SLOW, async () => {
    const empty = bridgeAt('0.35.0', { connectionList: () => ok({ connections: [], problems: [] }) });
    renderApp(empty, { screen: 'connections' });
    const state = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-slot="page-empty"]');
      if (found === null) throw new Error('no empty state');
      return found;
    });
    expect(state.textContent).toContain(MCP_COPY.empty);
    expect(within(state).getByRole('button', { name: MCP_COPY.combine })).toBeTruthy();
    expect(within(state).getByRole('button', { name: MCP_COPY.addFirst })).toBeTruthy();
    expect(screen.queryByRole('button', { name: MCP_COPY.addLabel })).toBeNull();
  });

  it('on an older core reads no connection at all', SLOW, async () => {
    const older = bridgeAt('0.34.0');
    renderApp(older, { screen: 'connections' });
    expect(await screen.findByRole('heading', { level: 1, name: MCP_COPY.title })).toBeTruthy();
    await waitFor(() => expect(asked(older, 'channels').length).toBeGreaterThan(0));
    expect(asked(older, 'connectionList')).toEqual([]);
  });

  it('the test build only shows: no Add, no ⋯, nothing changed', SLOW, async () => {
    const bridge = bridgeAt();
    bridge.appBuild = async () => ({
      identifier: 'com.cueplusplus.agentcomms.test',
      isTest: true,
      isDev: false,
      commit: null,
      builtAt: null,
    });
    const view = await openList(bridge);
    expect(await view.findByText(MCP_COPY.testBanner)).toBeTruthy();
    expect(view.queryByRole('button', { name: MCP_COPY.addLabel })).toBeNull();
    const page = await showOne('Work — Claude Code');
    expect(within(page).queryByRole('button', { name: ONE_COPY.more('Work — Claude Code') })).toBeNull();
    expect(changes(bridge)).toEqual([]);
  });
});

describe('Tools for agents: Add a connection, in four steps (board: Add)', () => {
  it(
    'Claude Code in one of your projects: app, where by the project’s name, parts, then its name over the one approve card',
    SLOW,
    async () => {
      const bridge = bridgeAt('0.35.0', {
        eventsProjectsList: () => ok(structuredClone(PROJECTS)),
        connectionAdd: (call) =>
          (call as Extract<Call, { kind: 'connectionAdd' }>).appApproval === undefined
            ? pending()
            : ok({ connection: list.connections[1], next: 'Open the folder in Claude Code', verification: 'ok' }),
      });
      const dialog = await journey(bridge);
      expect(within(dialog).getByText('Step 1 of 3')).toBeTruthy();
      fireEvent.click(within(dialog).getByRole('radio', { name: /^Claude Code/u }));
      await within(dialog).findByText('Step 2 of 4');
      expect(dialog.querySelector('[data-done="app"]')?.textContent).toContain('Claude Code');
      // Every folder says who has it already.
      expect(within(dialog).getByRole('radio', { name: /Every folder/u }).textContent).toContain(
        ADD_COPY.has('Work — Claude Code'),
      );
      fireEvent.click(await within(dialog).findByRole('radio', { name: /billing-tool/u }));
      await within(dialog).findByText('Step 3 of 4');
      expect(dialog.querySelector('[data-done="where"]')?.textContent).toContain(
        ADD_COPY.inWhere('billing-tool', '~/archive/billing-tool'),
      );
      expect(within(dialog).getByText(ADD_COPY.partsTitle('billing-tool'))).toBeTruthy();
      const core = within(dialog).getByRole('switch', { name: 'Agent Comms itself, always included' });
      expect(core.getAttribute('aria-checked')).toBe('true');
      fireEvent.click(within(dialog).getByRole('button', { name: ADD_COPY.continue }));
      await within(dialog).findByText('Step 4 of 4');
      expect((within(dialog).getByRole('textbox', { name: ADD_COPY.nameLabel }) as HTMLInputElement).value).toBe(
        'billing-tool',
      );
      const card = await within(dialog).findByRole('region', {
        name: `Approve: ${ADD_COPY.approveWhat('billing-tool', 'Claude Code')}`,
      });
      expect(card.textContent).toContain('Agents in Claude Code, in ~/archive/billing-tool, could then:');
      // Core's preview is text, folded under Exact change.
      expect(card.querySelector('[data-slot="approve-exact"]')?.textContent).toContain(
        'Add the connection <b>Work</b>',
      );
      expect(dialog.querySelector('b')).toBeNull();
      const prepared = {
        kind: 'connectionAdd',
        app: 'claude-code',
        name: 'billing-tool',
        parts: [
          { server: 'core' },
          { server: 'gmail' },
          { server: 'resend' },
          { server: 'slack' },
          { server: 'whatsapp' },
          { server: 'events' },
        ],
        folder: '/example/home/archive/billing-tool',
      };
      expect(asked(bridge, 'connectionAdd')).toEqual([prepared]);
      fireEvent.click(within(card).getByRole('button', { name: ADD_COPY.approveAdd }));
      const added = await within(dialog).findByText(ADD_COPY.added('Acme site — Claude Code'));
      expect(added).toBeTruthy();
      expect(seen(dialog)).toContain(ADD_COPY.openFolder('~/archive/billing-tool', 'Claude Code'));
      expect(asked(bridge, 'connectionAdd')).toEqual([prepared, { ...prepared, appApproval: ID }]);
      expect(document.body.textContent).not.toContain('ack_');
      fireEvent.click(within(dialog).getByRole('button', { name: ADD_COPY.openIt }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: ADD_COPY.title })).toBeNull());
    },
  );

  it(
    'Gmail kept to one account and to reading, Slack taken off; a name another has is refused before anything is asked',
    SLOW,
    async () => {
      const bridge = bridgeAt('0.35.0', { connectionAdd: () => pending() });
      Object.assign(bridge, { pickFolder: async () => '/example/home/work/acme-api' });
      const dialog = await journey(bridge);
      fireEvent.click(within(dialog).getByRole('radio', { name: /^Claude Code/u }));
      fireEvent.click(await within(dialog).findByRole('button', { name: /Another folder/u }));
      await within(dialog).findByText(ADD_COPY.partsTitle('acme-api'));
      const gmail = within(dialog.querySelector('[data-part="gmail"]') as HTMLElement);
      fireEvent.click(gmail.getByRole('radio', { name: 'Only acme/gmail' }));
      fireEvent.click(gmail.getByRole('checkbox', { name: 'Read only' }));
      const slack = dialog.querySelector('[data-part="slack"]') as HTMLElement;
      expect(within(slack).queryByRole('checkbox')).toBeNull();
      fireEvent.click(within(slack).getByRole('switch'));
      fireEvent.click(within(dialog).getByRole('button', { name: ADD_COPY.continue }));
      const name = await within(dialog).findByRole('textbox', { name: ADD_COPY.nameLabel });
      fireEvent.change(name, { target: { value: 'Work — Claude Code' } });
      expect(await within(dialog).findByText(ADD_COPY.nameTaken('Work — Claude Code'))).toBeTruthy();
      fireEvent.change(name, { target: { value: 'Acme two' } });
      await waitFor(() =>
        expect(asked(bridge, 'connectionAdd').at(-1)).toEqual({
          kind: 'connectionAdd',
          app: 'claude-code',
          name: 'Acme two',
          parts: [
            { server: 'core' },
            { server: 'gmail', account: 'acme/gmail', readOnly: true },
            { server: 'resend' },
            { server: 'whatsapp' },
            { server: 'events' },
          ],
          folder: '/example/home/work/acme-api',
        }),
      );
      expect(asked(bridge, 'connectionAdd').some((call) => call.name === 'Work — Claude Code')).toBe(false);
    },
  );

  it('another app: its name, then its snippet with its key, shown this once, and let go at Done', SLOW, async () => {
    const bridge = bridgeAt('0.35.0', {
      connectionAdd: (call) =>
        (call as Extract<Call, { kind: 'connectionAdd' }>).appApproval === undefined
          ? pending()
          : ok({ connection: null, next: 'Paste the snippet…', snippets: SNIPPETS }),
    });
    const dialog = await journey(bridge);
    fireEvent.click(within(dialog).getByRole('radio', { name: new RegExp(ADD_COPY.anotherApp) }));
    fireEvent.change(await within(dialog).findByRole('textbox', { name: ADD_COPY.manualLabel }), {
      target: { value: 'Raycast two' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: ADD_COPY.continue }));
    fireEvent.click(await within(dialog).findByRole('button', { name: ADD_COPY.continue }));
    const card = await within(dialog).findByRole('region', {
      name: `Approve: ${ADD_COPY.approveWhat('Raycast two', 'Raycast two')}`,
    });
    expect(document.body.textContent).not.toContain(KEY);
    fireEvent.click(within(card).getByRole('button', { name: ADD_COPY.approveAdd }));
    await within(dialog).findByText(ADD_COPY.added('Raycast two'));
    const snippet = () => dialog.querySelector('[data-slot="snippet"]')?.textContent ?? '';
    expect(snippet()).toBe(SNIPPETS.json);
    fireEvent.click(within(dialog).getByRole('button', { name: SNIPPET_COPY.formats.toml }));
    expect(snippet()).toBe(SNIPPETS.toml);
    fireEvent.click(within(dialog).getByRole('button', { name: ADD_COPY.done }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: ADD_COPY.title })).toBeNull());
    expect(await screen.findByText(MCP_COPY.addedSaid('Raycast two', 'Raycast two', true))).toBeTruthy();
    expect(document.body.textContent).not.toContain(KEY);
  });

  it(
    'on Windows and Linux, Approve opens the prepared addition in Terminal, and nothing is approved here',
    SLOW,
    async () => {
      platform.mac = false;
      const bridge = bridgeAt('0.35.0', { connectionAdd: () => pending() });
      const dialog = await journey(bridge);
      // Claude Desktop has nowhere to choose: three steps.
      fireEvent.click(within(dialog).getByRole('radio', { name: /^Claude Desktop/u }));
      await within(dialog).findByText('Step 2 of 3');
      fireEvent.click(within(dialog).getByRole('button', { name: ADD_COPY.continue }));
      fireEvent.click(await within(dialog).findByRole('button', { name: 'Approve in Terminal' }));
      expect(await within(dialog).findByText(ADD_COPY.terminalKnown)).toBeTruthy();
      const [prepared] = asked(bridge, 'connectionAdd');
      expect(prepared?.appApproval).toBeUndefined();
      expect(terminals(bridge)).toEqual([{ kind: 'change', call: prepared, revoke: ID }]);
    },
  );

  it('prepares an addition again when core calls its approval void', SLOW, async () => {
    let prepares = 0;
    const bridge = bridgeAt('0.35.0', {
      connectionAdd: (call) => {
        if ((call as Extract<Call, { kind: 'connectionAdd' }>).appApproval === undefined) {
          prepares += 1;
          return pending(prepares === 1 ? ID : OTHER_ID);
        }
        return (call as Extract<Call, { kind: 'connectionAdd' }>).appApproval === ID
          ? failed('APPROVAL_VOID', 'that approval was handed another change')
          : ok({ connection: list.connections[2] });
      },
    });
    const dialog = await journey(bridge);
    fireEvent.click(within(dialog).getByRole('radio', { name: /^Cursor/u }));
    fireEvent.click(await within(dialog).findByRole('button', { name: ADD_COPY.continue }));
    fireEvent.click(await within(dialog).findByRole('button', { name: ADD_COPY.approveAdd }));
    expect(await within(dialog).findByText(MCP_COPY.prepareAgain)).toBeTruthy();
    fireEvent.click(await within(dialog).findByRole('button', { name: ADD_COPY.approveAdd }));
    expect(await within(dialog).findByText(ADD_COPY.added('Personal — Claude Desktop'))).toBeTruthy();
    expect(asked(bridge, 'connectionAdd').map((call) => call.appApproval)).toEqual([
      undefined,
      ID,
      undefined,
      OTHER_ID,
    ]);
  });
});

describe('Tools for agents: one connection (board: A connection, ⋯ menu, Parts)', () => {
  it(
    'Overview: what runs for it now, a row a part, and its use; See its activity and ⋯ on the header',
    SLOW,
    async () => {
      const bridge = bridgeAt();
      const page = await openOne(bridge, 'Work — Claude Code');
      await waitFor(() =>
        expect(asked(bridge, 'connectionShow')).toEqual([{ kind: 'connectionShow', connectionId: WORK }]),
      );
      const running = within(page).getByRole('region', { name: ONE_COPY.running });
      await waitFor(() => expect(running.querySelectorAll('[data-slot="running-part"]')).toHaveLength(4));
      expect(seen(running)).toContain('Gmail');
      expect(seen(running)).toContain('acme/gmail');
      expect(seen(running)).toContain('Starting again');
      expect(page.querySelector('[data-slot="detail-meta"]')?.textContent).toContain('Running now');
      // Nothing waits on the person: no card.
      expect(page.querySelector('[data-slot="needs-card"]')).toBeNull();
      const use = within(page).getByRole('region', { name: ONE_COPY.use });
      expect(seen(use)).toContain(ONE_COPY.key);
      expect(within(page).getByRole('button', { name: ONE_COPY.seeActivity })).toBeTruthy();
      // No entry's file, no versions, no ids on the page (W1).
      expect(page.textContent).not.toContain('.claude.json');
      expect(page.textContent).not.toMatch(/cn_[0-9A-Z]{26}|0\.35\.0/u);
      expect(changes(bridge)).toEqual([]);
    },
  );

  it('Use: when it was last used and how many calls came through it today, as core counted them', SLOW, async () => {
    const lastUsed = new Date(Date.now() - 25 * 60_000).toISOString();
    const listed = () => {
      const answer = structuredClone(list);
      for (const each of answer.connections) each.lastUsed = lastUsed;
      return ok(answer);
    };
    const answers = (calls: unknown) => ({
      connectionList: listed,
      connectionShow: () => ok({ ...structuredClone(shown), lastUsed, callsToday: calls }),
    });
    const lastUsedRow = async (page: HTMLElement) => {
      const use = within(page).getByRole('region', { name: ONE_COPY.use });
      return waitFor(() => {
        const used = use.querySelector('[data-slot="connection-used"]');
        if (used === null) throw new Error('not read yet');
        return used;
      });
    };
    let bridge = bridgeAt('0.35.0', answers(14));
    let used = await lastUsedRow(await openOne(bridge, 'Work — Claude Code'));
    await waitFor(() => expect(seen(used)).toMatch(/^25 min · 14 calls today$/u));
    expect(used.querySelector('[data-slot="calls-today"]')?.textContent).toBe('14 calls today');
    cleanup();

    bridge = bridgeAt('0.35.0', answers(1));
    used = await lastUsedRow(await openOne(bridge, 'Work — Claude Code'));
    await waitFor(() => expect(seen(used)).toContain('1 call today'));
    cleanup();

    // None today, a core that does not count them, or one whose activity recording is off: the time alone.
    for (const calls of [0, undefined, null, -3, 'many']) {
      bridge = bridgeAt('0.35.0', answers(calls));
      used = await lastUsedRow(await openOne(bridge, 'Work — Claude Code'));
      await waitFor(() => expect(seen(used)).toBe('25 min'));
      expect(used.querySelector('[data-slot="calls-today"]'), String(calls)).toBeNull();
      cleanup();
    }
  });

  it('an old key is the one problem first, fixed by Replace key… from its card', SLOW, async () => {
    const bridge = bridgeAt('0.35.0', {
      connectionKeyReplace: () => ok({ connection: list.connections[2], next: '' }),
    });
    const page = await openOne(bridge, 'Personal — Claude Desktop');
    const card = await waitFor(() => {
      const found = page.querySelector<HTMLElement>('[data-slot="needs-card"]');
      if (found === null) throw new Error('no card');
      return found;
    });
    expect(card.textContent).toContain(ONE_COPY.oldKey);
    fireEvent.click(within(card).getByRole('button', { name: ONE_COPY.replace }));
    const confirm = await screen.findByRole('alertdialog');
    fireEvent.click(within(confirm).getByRole('button', { name: ONE_COPY.replaceButton }));
    await waitFor(() =>
      expect(changes(bridge)).toEqual([{ kind: 'connectionKeyReplace', connectionId: list.connections[2]?.id }]),
    );
  });

  it('⋯ renames it in a small dialog, replaces its key and removes it, each asked, each at once', SLOW, async () => {
    const bridge = bridgeAt('0.35.0', {
      connectionRename: () =>
        ok({ connection: { ...list.connections[0], name: 'Work' }, before: 'Work — Claude Code' }),
      connectionKeyReplace: () =>
        ok({ connection: list.connections[0], next: 'The new key is in Claude Code’s entry' }),
      connectionRemove: () => ok({ id: WORK, name: 'Work — Claude Code', entry: { removed: 1, kept: [] }, next: '' }),
    });
    const page = await openOne(bridge, 'Work — Claude Code');
    await fromMenu(page, 'Work — Claude Code', ONE_COPY.rename);
    const rename = await screen.findByRole('dialog', { name: ONE_COPY.renameTitle });
    fireEvent.change(within(rename).getByRole('textbox', { name: ONE_COPY.renameLabel }), {
      target: { value: 'Work' },
    });
    fireEvent.click(within(rename).getByRole('button', { name: ONE_COPY.save }));
    expect(await screen.findByText(ONE_COPY.renamed('Work'))).toBeTruthy();
    await fromMenu(page, 'Work — Claude Code', ONE_COPY.replace);
    fireEvent.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: ONE_COPY.replaceButton }),
    );
    expect(await screen.findByText(ONE_COPY.replacedKnown('Claude Code'))).toBeTruthy();
    await fromMenu(page, 'Work — Claude Code', ONE_COPY.remove);
    fireEvent.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: ONE_COPY.removeConfirm }),
    );
    expect(await screen.findByText(MCP_COPY.removedSaid('Work — Claude Code', 'Claude Code', false))).toBeTruthy();
    expect(changes(bridge)).toEqual([
      { kind: 'connectionRename', connectionId: WORK, name: 'Work' },
      { kind: 'connectionKeyReplace', connectionId: WORK },
      { kind: 'connectionRemove', connectionId: WORK },
    ]);
  });

  it(
    'removing one project’s connection over the one for every folder asks first, with the approve card',
    SLOW,
    async () => {
      const acme = list.connections[1]?.id ?? '';
      const bridge = bridgeAt('0.35.0', {
        connectionRemove: (call) =>
          (call as Extract<Call, { kind: 'connectionRemove' }>).appApproval === undefined
            ? pending(
                ID,
                'Remove the connection "Acme site — Claude Code"\nIt loosens: agents in ~/work/acme-site use the connection "Work — Claude Code"',
              )
            : ok({ id: acme, name: 'Acme site — Claude Code', entry: { removed: 1, kept: [] }, next: '' }),
      });
      const page = await openOne(bridge, 'Acme site — Claude Code');
      await fromMenu(page, 'Acme site — Claude Code', ONE_COPY.remove);
      fireEvent.click(
        within(await screen.findByRole('alertdialog')).getByRole('button', { name: ONE_COPY.removeConfirm }),
      );
      const card = await screen.findByRole('region', {
        name: `Approve: ${ONE_COPY.removeWhat('Acme site — Claude Code')}`,
      });
      expect(card.textContent).toContain('use the connection "Work — Claude Code"');
      fireEvent.click(within(card).getByRole('button', { name: ONE_COPY.removeConfirm }));
      expect(
        await screen.findByText(MCP_COPY.removedApprovedSaid('Acme site — Claude Code', 'Claude Code')),
      ).toBeTruthy();
      expect(changes(bridge)).toEqual([
        { kind: 'connectionRemove', connectionId: acme },
        { kind: 'connectionRemove', connectionId: acme, appApproval: ID },
      ]);
    },
  );

  it(
    'a Manual connection’s new key comes as its snippet, shown this once, and it has no separate entries to go back to',
    SLOW,
    async () => {
      const bridge = bridgeAt('0.35.0', {
        connectionKeyReplace: () =>
          ok({ connection: list.connections[4], next: 'Paste the new snippet…', snippets: SNIPPETS }),
      });
      const page = await openOne(bridge, 'Raycast');
      fireEvent.click(within(page).getByRole('button', { name: ONE_COPY.more('Raycast') }));
      expect(screen.queryByRole('menuitem', { name: ONE_COPY.undo })).toBeNull();
      fireEvent.click(await screen.findByRole('menuitem', { name: ONE_COPY.replace }));
      const confirm = await screen.findByRole('alertdialog');
      expect(confirm.textContent).toContain(ONE_COPY.replaceManual);
      fireEvent.click(within(confirm).getByRole('button', { name: ONE_COPY.replaceButton }));
      const shown = await screen.findByRole('dialog', { name: ONE_COPY.newSnippet });
      expect(shown.querySelector('[data-slot="snippet"]')?.textContent).toBe(SNIPPETS.json);
      fireEvent.click(within(shown).getByRole('button', { name: MCP_COPY.done }));
      await waitFor(() => expect(document.querySelector('[data-slot="snippet"]')).toBeNull());
      expect(document.body.textContent).not.toContain(KEY);
    },
  );

  it(
    'Parts: a switch off applies at once; one on shows the approve card under that part, approved in the app',
    SLOW,
    async () => {
      const bridge = bridgeAt('0.35.0', {
        connectionChange: (call) => {
          const change = call as Extract<Call, { kind: 'connectionChange' }>;
          if (change.parts.some((part) => part.server === 'resend'))
            return change.appApproval === undefined
              ? pending(ID, 'Let agents in "Work — Claude Code" reach more')
              : ok({});
          return ok({ connection: list.connections[0], appliedAtOnce: ['Slack taken out'], next: '' });
        },
      });
      const page = await openOne(bridge, 'Work — Claude Code');
      fireEvent.click(within(page).getByRole('tab', { name: ONE_COPY.parts }));
      const part = (server: string) => page.querySelector(`[data-part="${server}"]`) as HTMLElement;
      fireEvent.click(within(part('slack')).getByRole('switch'));
      expect(await within(page).findByText(ONE_COPY.partsAtOnce('Slack taken out', 'Claude Code'))).toBeTruthy();
      fireEvent.click(within(part('resend')).getByRole('switch'));
      const card = await within(page).findByRole('region', {
        name: `Approve: ${ONE_COPY.partsWhat('Work — Claude Code', 'Resend')}`,
      });
      // In place: right under the part it is for.
      expect(part('resend').nextElementSibling?.contains(card)).toBe(true);
      expect(card.textContent).toContain('Agents in Work — Claude Code could then:');
      expect(card.textContent).toContain('prepare an email, which goes only after your yes');
      fireEvent.click(within(card).getByRole('button', { name: MCP_COPY.approve }));
      expect(await within(page).findByText(ONE_COPY.partsApproved('Work — Claude Code', 'Claude Code'))).toBeTruthy();
      const everyPart = [{ server: 'core' }, { server: 'gmail', account: 'acme/gmail' }];
      expect(asked(bridge, 'connectionChange')).toEqual([
        { kind: 'connectionChange', connectionId: WORK, parts: [...everyPart, { server: 'events' }] },
        {
          kind: 'connectionChange',
          connectionId: WORK,
          parts: [...everyPart, { server: 'resend' }, { server: 'slack' }, { server: 'events' }],
        },
        {
          kind: 'connectionChange',
          connectionId: WORK,
          parts: [...everyPart, { server: 'resend' }, { server: 'slack' }, { server: 'events' }],
          appApproval: ID,
        },
      ]);
    },
  );

  it('Back to separate entries…, in ⋯, is the approve card, and says what it registered', SLOW, async () => {
    const bridge = bridgeAt('0.35.0', {
      connectionMigrateUndo: (call) =>
        (call as Extract<Call, { kind: 'connectionMigrateUndo' }>).appApproval === undefined
          ? pending(ID, 'Undo the connection "Personal — Claude Desktop"')
          : ok({
              id: list.connections[2]?.id,
              name: 'Personal — Claude Desktop',
              registered: [
                { server: 'core', name: 'agentcomms', applied: true },
                { server: 'gmail', name: 'gmail', applied: true },
              ],
              next: '',
            }),
    });
    const page = await openOne(bridge, 'Personal — Claude Desktop');
    await fromMenu(page, 'Personal — Claude Desktop', ONE_COPY.undo);
    const dialog = await screen.findByRole('dialog', { name: ONE_COPY.undoTitle });
    fireEvent.click(await within(dialog).findByRole('button', { name: MCP_COPY.approve }));
    expect(
      await screen.findByText(ONE_COPY.undone('Agent Comms itself as “agentcomms”; Gmail as “gmail”')),
    ).toBeTruthy();
  });

  it('opens at the part a link asks for, and its help says what the key is for', SLOW, async () => {
    askFor({ screen: 'connections', connection: WORK, part: 'parts' });
    renderApp(bridgeAt(), { screen: 'connections' });
    const tab = await within(await screen.findByRole('main')).findByRole('tab', { name: ONE_COPY.parts });
    expect(tab.getAttribute('aria-selected')).toBe('true');
    expect(main().textContent).not.toContain(KEY_COPY.title);
    fireEvent.click(within(main()).getByRole('button', { name: PAGE_HELP_COPY.open }));
    const sheet = await screen.findByRole('dialog', { name: MCP_COPY.title });
    expect(within(within(sheet).getByRole('region', { name: KEY_COPY.title })).getByText(KEY_COPY.body)).toBeTruthy();
  });
});
