/**
 * Made-up session reads for Active work's session area (screens rework design 2026-11-16 §10), in the shapes core's
 * `activity transcript` and the event service's `sessions list` and `session events` answer with. Every word, folder
 * and id is invented; nothing here was read from a real session.
 */
import { SESSIONS } from './active-work-scenario.ts';

/** The Claude Code session id the deploy's take records, made up. */
export const CLAUDE_SESSION_ID = '0f8b6c2e-4d1a-4b7e-9c3f-2a5d8e1f6b70';
/** The deploy session's id in Claude Stream's relay, made up. */
export const RELAY_SESSION = 'sess_0f8fad5b-d9cb-469f-a165-70867728950e';
/** What the deploy's session asked, word for word: a sender's words, which the area must show as text. */
export const DEPLOY_ASKED = 'David (Slack) asks: Can you look at the deploy before 5? It fails on the second step.';
export const DEPLOY_SAID = 'I’ll look at the failing run first.';
export const MARCH_SAID = 'The reply waits for your approval in Agent Comms.';
/** Claude Code's link to the deploy's session, as core writes it. */
export const DEPLOY_OPEN = `claude-cli://open?cwd=${encodeURIComponent(SESSIONS.claude.folder)}&q=${encodeURIComponent(`/resume ${CLAUDE_SESSION_ID}`)}`;

const envelope = (field: string, text: string) =>
  `<untrusted-content boundary="s7Rk2QaB" field="session-${field}">\n${text}\n</untrusted-content boundary="s7Rk2QaB">`;

type Line = readonly [kind: 'asked' | 'said' | 'did' | 'waiting' | 'ended', text: string | null, more?: object];

function lines(now: number, list: readonly Line[]) {
  return list.map(([kind, text, more], index) => ({
    key: `${kind}-${index + 1}`,
    at: new Date(now - (list.length - index) * 20_000).toISOString(),
    kind,
    ...(text === null ? {} : { text: envelope(kind === 'did' ? 'tool' : kind === 'asked' ? 'prompt' : 'said', text) }),
    ...more,
  }));
}

/** The deploy's session at work, as its transcript's last lines say (the board's own example). */
export const DEPLOY_LINES: readonly Line[] = [
  ['asked', 'Agent Comms: a message from David Example (Slack) waits in lane david.'],
  ['did', 'mcp__slack__slack_read', { verb: 'used' }],
  ['said', 'David says the deploy fails on its second step. I’ll find the failing run.'],
  ['did', 'gh run list --limit 5', { verb: 'ran' }],
  ['asked', DEPLOY_ASKED],
  ['said', DEPLOY_SAID],
  ['did', '.github/workflows/deploy.yml', { verb: 'read' }],
  ['did', 'gh run view --log-failed', { verb: 'ran' }],
  [
    'said',
    'The second step runs the migration before the environment is loaded, so it can’t reach the database. I’ll load the environment first.',
  ],
  ['did', 'scripts/migrate.ts', { verb: 'edited' }],
  ['did', 'pnpm run deploy:check', { verb: 'ran', running: true }],
];

/** `activity transcript` for the deploy's Claude Code session, working. */
export function deployTranscript(now: number) {
  return {
    session: SESSIONS.claude.key,
    app: 'claude-code',
    found: true,
    reason: null,
    lines: lines(now, DEPLOY_LINES),
    partial: true,
    lastAt: new Date(now - 20_000).toISOString(),
    open: DEPLOY_OPEN,
  };
}

/** `activity transcript` for the March invoice's session, which has ended. */
export function marchTranscript(now: number) {
  return {
    session: SESSIONS.claude.key,
    app: 'claude-code',
    found: true,
    reason: null,
    lines: lines(now, [
      ['asked', 'Ana asks: can you send the March invoice?'],
      ['did', 'invoices/2026-03', { verb: 'searched' }],
      ['said', 'Found the March invoice.'],
      ['did', 'invoices/2026-03/acme-0312.pdf', { verb: 'read' }],
      ['did', 'mcp__gmail__gmail_draft_create', { verb: 'used' }],
      ['said', MARCH_SAID],
    ]),
    partial: false,
    lastAt: new Date(now - 40 * 60_000).toISOString(),
    open: DEPLOY_OPEN,
  };
}

/** `activity transcript` when core recorded no session id: the area keeps core's activity. */
export function noTranscript(call: unknown) {
  return {
    session: (call as { session: string }).session,
    app: null,
    found: false,
    reason: 'NO_SESSION_ID',
    lines: [],
    partial: false,
    lastAt: null,
    open: null,
  };
}

/** `sessions list` with no relay to ask. */
export const NO_RELAY = { relay: { ready: false, problem: 'RELAY_NOT_FOUND' }, sessions: [], more: false };

/** `sessions list` with the deploy's session in it, busy. */
export const DEPLOY_RELAY_LIST = {
  relay: { ready: true, problem: null },
  sessions: [
    {
      session: RELAY_SESSION,
      provider: 'claude',
      nativeSession: CLAUDE_SESSION_ID,
      state: 'busy',
      folder: SESSIONS.claude.folder,
      title: envelope('title', 'deploy'),
      createdAt: '2026-11-16T02:59:00.000Z',
    },
  ],
  more: false,
};

/** `session events` for the deploy's relay session, working. */
export function deployRelayEvents(now: number) {
  return {
    session: DEPLOY_RELAY_LIST.sessions[0],
    turn: {
      run: 'run_7c9e6679-7425-40de-944b-e07fc1f90ae7',
      status: 'running',
      startedAt: new Date(now - 300_000).toISOString(),
      endedAt: null,
    },
    waitingForYou: 0,
    lines: lines(now, DEPLOY_LINES.slice(4)),
    partial: false,
  };
}

/** The scenario's takes, with the deploy's holder naming its Claude Code session id. */
export function withClaudeSessionId(takesList: unknown): unknown {
  const copy = JSON.parse(JSON.stringify(takesList)) as {
    takes: { holder?: { key?: string; sessionId?: string | null } | null }[];
  };
  for (const take of copy.takes)
    if (take.holder?.key === SESSIONS.claude.key) take.holder.sessionId = CLAUDE_SESSION_ID;
  return copy;
}

/** `activity transcript` for the October invoice's Codex session, which has ended: Codex has no link that opens it. */
export function poTranscript(now: number) {
  return {
    session: SESSIONS.codex.key,
    app: 'codex',
    found: true,
    reason: null,
    lines: lines(now - 12 * 60_000, [
      ['asked', 'David asks: which PO number goes on the October invoice?'],
      ['did', 'rg "PO-" invoices/2026-10', { verb: 'ran' }],
      ['said', 'The October shows were billed under PO-7731; the last two invoices use it.'],
      ['did', 'mcp__gmail__gmail_draft_create', { verb: 'used' }],
      ['said', 'Drafted a reply to David for you to approve.'],
    ]),
    partial: false,
    lastAt: new Date(now - 12 * 60_000).toISOString(),
    open: null,
  };
}
