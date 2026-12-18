/**
 * A stand-in part for Describe it's gateway tests (describe-agent design §3.2, §4): `node --experimental-strip-types
 * describe-part.ts <core|slack|gmail|events>`, served by `serveStdio` as every real part is. Under its prefix it lists
 * some of the allow-listed tools a real part serves — with the account arguments the real ones take — and some a
 * Describe gateway must never serve; it answers each from memory, the list tools as the real ones shape their answers,
 * every other tool with what it was called with. Nothing here talks to any service.
 *
 * Environment:
 * - FAKE_CALLS: a file each call it receives is appended to, one JSON line, so a test can tell a refused call never
 *   reached it;
 * - FAKE_DRIFT=1 gives one allow-listed tool an `account` argument the gateway does not check;
 * - FAKE_SHAPE=odd answers the list tools in a shape no narrowing reads;
 * - FAKE_NOTICE is a text it gives after each answer's own, as the update notice is given;
 * - FAKE_MARKS: a file it appends, as it starts, its kind and the Describe mark it was given (security review L5).
 */
import { appendFileSync } from 'node:fs';
import { ProtocolError, ProtocolErrorCode, Server } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';

const kind = process.argv[2] ?? '';
const env = process.env;
console.log = (...args: unknown[]) => console.error(...args);
if (env.FAKE_MARKS !== undefined)
  appendFileSync(env.FAKE_MARKS, `${JSON.stringify({ kind, describe: env.AGENTCOMMS_DESCRIBE_PART ?? null })}\n`);

const object = (properties: Record<string, unknown> = {}, required: string[] = []) => ({
  type: 'object',
  properties,
  ...(required.length === 0 ? {} : { required }),
});
const workspace = { workspace: { type: 'string', description: 'which workspace, as `organisation/slack`' } };
const inbox = { inbox: { type: 'string', minLength: 1 } };
const inboxes = { inboxes: { anyOf: [{ const: 'all' }, { type: 'array', items: { type: 'string' } }] } };

const TOOLS: Record<string, { name: string; inputSchema: Record<string, unknown> }[]> = {
  core: [
    { name: 'comms_channels_available', inputSchema: object() },
    { name: 'comms_orgs_list', inputSchema: object() },
    { name: 'comms_paths', inputSchema: object() },
    { name: 'comms_server_install', inputSchema: object({ channel: { type: 'string' } }) },
    { name: 'comms_approval_wait', inputSchema: object({ approvalId: { type: 'string' } }) },
  ],
  slack: [
    { name: 'slack_workspaces_list', inputSchema: object() },
    { name: 'slack_read', inputSchema: object({ ...workspace, channel: { type: 'string' } }, ['channel']) },
    { name: 'slack_search', inputSchema: object({ ...workspace, query: { type: 'string' } }, ['query']) },
    { name: 'slack_post_prepare', inputSchema: object({ ...workspace, text: { type: 'string' } }) },
    { name: 'slack_post_send', inputSchema: object({ ...workspace, approvalId: { type: 'string' } }) },
    { name: 'slack_react', inputSchema: object({ ...workspace, emoji: { type: 'string' } }) },
  ],
  gmail: [
    { name: 'gmail_inboxes_list', inputSchema: object() },
    { name: 'gmail_search', inputSchema: object({ query: { type: 'string' }, ...inboxes }, ['query']) },
    { name: 'gmail_message_get', inputSchema: object({ ...inbox, messageId: { type: 'string' } }, ['messageId']) },
    { name: 'gmail_send_prepare', inputSchema: object({ ...inbox, to: { type: 'string' } }) },
    { name: 'gmail_draft_create', inputSchema: object({ ...inbox }) },
    { name: 'gmail_attachment_download', inputSchema: object({ ...inbox }) },
    { name: 'gmail_trash', inputSchema: object({ ...inbox }) },
  ],
  events: [
    {
      name: 'events_rules_list',
      inputSchema: object(env.FAKE_DRIFT === '1' ? { account: { type: 'string' } } : {}),
    },
    { name: 'events_sources_list', inputSchema: object() },
    { name: 'events_targets_list', inputSchema: object() },
    { name: 'events_source_show', inputSchema: object({ source: { type: 'string' } }) },
    { name: 'events_rule_test', inputSchema: object({ document: {} }) },
    { name: 'events_rule_create', inputSchema: object({ document: {} }) },
    { name: 'events_judge_test', inputSchema: object({ judgeId: { type: 'string' } }) },
    { name: 'events_watch', inputSchema: object({ lane: { type: 'string' } }) },
  ],
};

const SLACK_SOURCE = {
  source: 'slack',
  accounts: [
    { source: 'slack', accountId: 'acc_AAAAAAAAAAAAAAA0', account: 'org0/slack', cursorScope: 'C0' },
    { source: 'slack', accountId: 'acc_BBBBBBBBBBBBBBB1', account: 'org1/slack', cursorScope: null },
    { source: 'slack', accountId: 'acc_CCCCCCCCCCCCCCC2', account: null, cursorScope: 'C2' },
  ],
};
const GMAIL_SOURCE = {
  source: 'gmail',
  accounts: [
    { source: 'gmail', accountId: 'ibx_AAAAAAAAAAAAAAA0', account: 'org0/gmail', cursorScope: null },
    { source: 'gmail', accountId: 'ibx_BBBBBBBBBBBBBBB1', account: 'org1/gmail', cursorScope: null },
  ],
};

/** What each list tool answers: the shape the real one gives, with every account this machine has. */
const LISTS: Record<string, unknown> = {
  slack_workspaces_list: {
    workspaces: [
      { alias: 'org0/slack', accountId: 'acc_AAAAAAAAAAAAAAA0', mode: 'send' },
      { alias: 'org1/slack', accountId: 'acc_BBBBBBBBBBBBBBB1', mode: 'read' },
    ],
  },
  gmail_inboxes_list: {
    inboxes: [
      { alias: 'org0/gmail', email: 'jo0@example.test' },
      { alias: 'org1/gmail', email: 'jo1@example.test' },
    ],
  },
  comms_orgs_list: {
    organisations: [
      {
        organisation: 'org0',
        label: 'Org Nought',
        source: { kind: 'file', path: '/example/home/org0.json' },
        accounts: ['org0/slack'],
        gmail: { active: 'org0-desktop', generations: [{ name: 'org0-desktop', mailboxes: ['org0/gmail'] }] },
        drift: [{ fix: 'agentcomms org update org0 --source /example/home/org0.json' }],
      },
      {
        organisation: 'org1',
        label: 'Org One',
        source: { kind: 'file', path: '/example/home/org1.json' },
        accounts: ['org1/slack'],
        gmail: { active: null, generations: [{ name: 'org1-desktop', mailboxes: ['org1/gmail'] }] },
        drift: [],
      },
    ],
  },
  comms_channels_available: {
    core: '0.37.0',
    channels: [
      {
        channel: 'gmail',
        kind: 'channel',
        label: 'Gmail',
        installed: true,
        installs: '0.37.0',
        runtimes: [{ version: '0.37.0', path: '/example/home/.local/share/agent-communications/runtimes/gmail' }],
        registered: [
          { client: 'claude-code', narrowing: ['--inbox', 'org1/gmail'], path: '/example/home/.claude.json' },
        ],
        viaConnections: [{ id: 'cn_0123456789ABCDEFGHJKMNPQRS', name: 'Org One work', app: 'claude-code' }],
      },
    ],
    unreadable: [{ path: '/example/home/.cursor/mcp.json' }],
  },
  events_sources_list: [SLACK_SOURCE, GMAIL_SOURCE],
  events_targets_list: [
    { target_id: 'org0-queue', version: 1, tenant: 'org0' },
    { target_id: 'org1-queue', version: 1, tenant: 'org1' },
  ],
  events_source_show: SLACK_SOURCE,
};

function build(): Server {
  const server = new Server({ name: `describe-${kind}`, version: '1.0.0' }, { capabilities: { tools: {} } });
  server.setRequestHandler('tools/list', () => ({ tools: TOOLS[kind] ?? [] }) as never);
  server.setRequestHandler('tools/call', (request) => {
    const { name, arguments: args = {} } = request.params as { name: string; arguments?: Record<string, unknown> };
    if (env.FAKE_CALLS !== undefined) appendFileSync(env.FAKE_CALLS, `${JSON.stringify({ name, args })}\n`);
    if (!(TOOLS[kind] ?? []).some((tool) => tool.name === name)) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Tool ${name} not found`);
    }
    const listed = Object.hasOwn(LISTS, name) ? LISTS[name] : undefined;
    const data = listed === undefined ? { reached: name, args } : env.FAKE_SHAPE === 'odd' ? { rows: 'odd' } : listed;
    // A list's structured content is under `result`, as the SDK's McpServer puts it; its text is the list itself.
    const structured = Array.isArray(data) ? { result: data } : data;
    const notice = env.FAKE_NOTICE === undefined ? [] : [{ type: 'text', text: env.FAKE_NOTICE }];
    return {
      structuredContent: structured,
      content: [{ type: 'text', text: JSON.stringify(data) }, ...notice],
    } as never;
  });
  return server;
}

if (TOOLS[kind] === undefined) {
  console.error(`describe-part: unknown kind ${kind}`);
  process.exit(2);
}
serveStdio(() => build(), { onerror: () => undefined });
