import { randomUUID } from 'node:crypto';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

/**
 * A loopback stand-in for a claude-stream relay (0.33.0 design §3.5), serving the shapes of its API contract
 * (`agent-stream/docs/agent-relay/api-contract.md`, read 2026-10-26) and nothing else: `GET /v1/relay`,
 * `GET /v1/workspace`, the session list and snapshot, `POST /v1/sessions`, `POST /v1/sessions/:id/runs` with
 * `startId` idempotency and its 409, `POST /v1/runs/:id/interrupt`, and the `GET /v1/events?follow=1` SSE stream with
 * `Last-Event-ID` resume. No real
 * claude-stream is ever started or contacted; tests drive what its sessions do through this object.
 */

export const FAKE_RELAY_TOKEN = 'fake-relay-control-token-0123456789abcdef';

export interface FakeSession {
  id: string;
  provider: string;
  cwd: string;
  title: string;
  createdAt: string;
  nativeSessionId?: string;
  activeRunId?: string;
  requestedMode?: string;
  attached?: 'observer';
  executor?: { generation: number; state: 'active' | 'fenced' | 'moved' };
  capabilities: Record<string, boolean>;
}

export interface FakeRun {
  id: string;
  sessionId: string;
  status: string;
  createdAt: string;
  endedAt?: string;
  startId?: string;
  prompt: string;
  requestedMode?: string;
  sender?: unknown;
  /** The `outputFormat` the run was started with, when it was given one (Claude only, workflows §6.4). */
  outputFormat?: unknown;
}

export interface FakeRelayRecord {
  readonly method: string;
  readonly path: string;
  readonly authorised: boolean;
  readonly body: unknown;
  readonly lastEventId: string | undefined;
  readonly origin: string | undefined;
}

interface Journal {
  readonly id: string;
  readonly cursor: number;
  readonly sessionId: string;
  readonly runId?: string;
  readonly type: string;
  readonly payload?: Record<string, unknown>;
}

export interface FakeRelayOptions {
  readonly protocol?: number;
  readonly capabilities?: readonly string[];
  /** Answer `GET /v1/relay` with 404, as a relay older than 2026-10-18 does. */
  readonly noRelayInfo?: boolean;
  readonly allowedRoots?: readonly string[] | null;
  /** What `GET /v1/workspace` says as `addWorkingFoldersLink`, any value at all; left out when undefined. */
  readonly addWorkingFoldersLink?: unknown;
  /** What `POST /v1/workspace/add-folders-ticket` answers, with 201; 404 when undefined, as a relay before §7.3. */
  readonly foldersTicket?: unknown;
}

const uuid = () => randomUUID();

export class FakeRelay {
  readonly sessions: FakeSession[] = [];
  readonly runs: FakeRun[] = [];
  readonly requests: FakeRelayRecord[] = [];
  #journal: Journal[] = [];
  #journalId = 'jrn_00000000-0000-4000-8000-000000000001';
  readonly #streams = new Set<ServerResponse>();
  readonly #options: FakeRelayOptions;
  #server: Server | undefined;
  #port = 0;
  /** When set, the stream resends the record at the resumed cursor, as the relay's at-least-once delivery may. */
  resendBoundary = true;
  /** When set, the next run start is made and its answer lost — the connection drops — as a crash or a blip would. */
  dropNextRunAnswer = false;
  /** When set, the next run start is refused as busy — another client's run won the race — and nothing is started. */
  refuseNextRunAsBusy = false;
  /** How many run starts in a row to refuse as busy, after `refuseNextRunAsBusy`: a session someone keeps busy. */
  refuseRunsAsBusy = 0;
  /** When set, the next run start fails with this status, and nothing is started. */
  failNextRunWith: number | undefined;
  /** When set, every session made from now on is fenced or moved to another executor as soon as it is made. */
  fenceNewSessions: 'fenced' | 'moved' | undefined;
  /** When each record in a page was observed, as the relay says it. */
  observedAt = '2026-11-16T03:00:00.000Z';

  constructor(options: FakeRelayOptions = {}) {
    this.#options = options;
  }

  get port(): number {
    return this.#port;
  }

  get url(): string {
    return `http://127.0.0.1:${this.#port}`;
  }

  async start(): Promise<this> {
    this.#server = createServer((request, response) => {
      void this.#handle(request, response);
    });
    await new Promise<void>((resolve) => this.#server?.listen(0, '127.0.0.1', resolve));
    this.#port = (this.#server.address() as AddressInfo).port;
    return this;
  }

  async stop(): Promise<void> {
    for (const stream of this.#streams) stream.destroy();
    this.#streams.clear();
    await new Promise<void>((resolve) => this.#server?.close(() => resolve()));
  }

  /** Writes a relay home the way claude-stream does: `control.token` at 0600, and the Pilot app's port record. */
  async writeHome(root: string, mode = 0o600, record = true): Promise<string> {
    const home = join(root, 'relay-home');
    await mkdir(home, { recursive: true, mode: 0o700 });
    const token = join(home, 'control.token');
    await writeFile(token, `${FAKE_RELAY_TOKEN}\n`, { mode });
    await chmod(token, mode);
    if (record) await writeFile(join(root, 'owned-relay.json'), JSON.stringify({ port: this.#port }));
    return home;
  }

  /** A session the person or another client started, as the relay lists it. */
  addSession(input: Partial<FakeSession> & { readonly cwd: string }): FakeSession {
    const session: FakeSession = {
      id: `sess_${uuid()}`,
      provider: 'claude',
      title: 'existing',
      createdAt: new Date().toISOString(),
      capabilities: { streamingText: true },
      ...input,
    };
    this.sessions.push(session);
    this.#publish({ sessionId: session.id, type: 'session.created' });
    return session;
  }

  /** A run someone else started in `sessionId`: the session is busy until `endRun`. */
  startRunElsewhere(sessionId: string, prompt = 'from elsewhere'): FakeRun {
    const run = this.#newRun(sessionId, prompt, undefined);
    return run;
  }

  /**
   * Ends the session's live run with a terminal status, publishing its `run.*` record — first, when `final` is given,
   * the `structured.final` record a Claude turn started with an `outputFormat` publishes, holding that value.
   */
  endRun(
    sessionId: string,
    status: 'completed' | 'failed' | 'cancelled' | 'interrupted' = 'completed',
    final?: unknown,
    publish = true,
  ): void {
    const session = this.sessions.find((candidate) => candidate.id === sessionId);
    const run = this.runs.find((candidate) => candidate.id === session?.activeRunId);
    if (session === undefined || run === undefined) throw new Error('no live run to end');
    run.status = status;
    run.endedAt = new Date().toISOString();
    delete session.activeRunId;
    if (final !== undefined)
      this.#publish({ sessionId, runId: run.id, type: 'structured.final', payload: { value: final } }, publish);
    this.#publish({ sessionId, runId: run.id, type: `run.${status}` }, publish);
  }

  /**
   * A relay whose journal starts again — a new journal id, no records — as a reinstall or a reset does; its sessions
   * and runs stay. Followers are dropped, and find the new journal when they come back.
   */
  resetJournal(): void {
    this.#journalId = `jrn_${uuid()}`;
    this.#journal = [];
    this.disconnectStreams();
  }

  /** Publishes a run-end record for the session without ending anything: a relay that repeats or invents them. */
  publishRunEnd(sessionId: string, status = 'completed'): void {
    this.#publish({ sessionId, runId: `run_${uuid()}`, type: `run.${status}` });
  }

  /** The open requests to the person, as a session's snapshot lists them: who asked, never what. */
  readonly personRequests: { requestId: string; sessionId: string; runId: string; kind: string; state: string }[] = [];

  /** The session's live turn asks the person something (an approval), as claude-stream's `request.requested`. */
  askThePerson(sessionId: string): void {
    const session = this.sessions.find((candidate) => candidate.id === sessionId);
    if (session?.activeRunId === undefined) throw new Error('no live run to ask from');
    const requestId = `apr_${uuid()}`;
    this.personRequests.push({ requestId, sessionId, runId: session.activeRunId, kind: 'approval', state: 'pending' });
    this.#publish({ sessionId, runId: session.activeRunId, type: 'request.requested' });
  }

  /** The person answers every open request of the session. */
  answerThePerson(sessionId: string): void {
    for (let index = this.personRequests.length - 1; index >= 0; index -= 1)
      if (this.personRequests[index]?.sessionId === sessionId) this.personRequests.splice(index, 1);
    this.#publish({ sessionId, type: 'request.resolved' });
  }

  /**
   * Journals one record of a session's turn with its payload, as the relay does while a turn runs — a prompt, a piece of
   * the assistant's text, a tool asked for or done — for a test of what Active work's session reads make of them.
   */
  record(sessionId: string, runId: string | undefined, type: string, payload: Record<string, unknown> = {}): number {
    this.#publish({ sessionId, ...(runId === undefined ? {} : { runId }), type, payload });
    return this.#journal.length;
  }

  /** Writes `text` as it is to every open follow stream: a relay that sends what no record is. */
  writeRaw(text: string): void {
    for (const stream of this.#streams) stream.write(text);
  }

  /** Drops every open follow stream, as a relay restart or a network blip does; followers resume. */
  disconnectStreams(): void {
    for (const stream of this.#streams) stream.destroy();
    this.#streams.clear();
  }

  get streamCount(): number {
    return this.#streams.size;
  }

  #newRun(sessionId: string, prompt: string, body: Record<string, unknown> | undefined): FakeRun {
    const session = this.sessions.find((candidate) => candidate.id === sessionId);
    if (session === undefined) throw new Error('no such session');
    const run: FakeRun = {
      id: `run_${uuid()}`,
      sessionId,
      status: 'running',
      createdAt: new Date().toISOString(),
      prompt,
      ...(typeof body?.startId === 'string' ? { startId: body.startId } : {}),
      ...(typeof body?.requestedMode === 'string' ? { requestedMode: body.requestedMode } : {}),
      ...(body?.sender === undefined ? {} : { sender: body.sender }),
      ...(body?.outputFormat === undefined ? {} : { outputFormat: body.outputFormat }),
    };
    this.runs.push(run);
    session.activeRunId = run.id;
    // `run.started` carries its prompt, as the relay journals it (api-contract, read 2026-11-16).
    this.#publish({ sessionId, runId: run.id, type: 'run.started', payload: { prompt } });
    return run;
  }

  #publish(event: Omit<Journal, 'id' | 'cursor'>, live = true): void {
    const record: Journal = { id: `evt_${uuid()}`, cursor: this.#journal.length + 1, ...event };
    this.#journal.push(record);
    // `live: false` journals it without telling an open stream: a record the follower missed while it was away.
    if (live) for (const stream of this.#streams) this.#write(stream, record);
  }

  #write(stream: ServerResponse, record: Journal): void {
    const types = (stream as ServerResponse & { types?: readonly string[] }).types ?? [];
    if (types.length > 0 && !types.includes(record.type)) return;
    stream.write(
      `id: ${record.cursor}\nevent: relay\ndata: ${JSON.stringify({ schemaVersion: 1, provider: 'claude', observedAt: new Date().toISOString(), payload: {}, ...record })}\n\n`,
    );
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString('utf8');
    let body: unknown = null;
    try {
      body = text.length === 0 ? null : JSON.parse(text);
    } catch {
      body = text;
    }
    const authorised = request.headers.authorization === `Bearer ${FAKE_RELAY_TOKEN}`;
    this.requests.push({
      method: request.method ?? 'GET',
      path: url.pathname + url.search,
      authorised,
      body,
      lastEventId: request.headers['last-event-id'] as string | undefined,
      origin: request.headers.origin,
    });
    const send = (status: number, value: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(value));
    };
    const refuse = (status: number, code: string, message: string) =>
      send(status, { error: { code, message: `${code}: ${message}` } });
    if (url.pathname === '/health') return send(200, { ok: true, service: 'agent-relay' });
    if (!authorised) return refuse(401, 'unauthorized', 'a bearer token is required');
    const method = request.method ?? 'GET';
    if (method === 'GET' && url.pathname === '/v1/relay') {
      if (this.#options.noRelayInfo) return refuse(404, 'not_found', 'no such route');
      return send(200, {
        relay: {
          journalId: this.#journalId,
          version: '0.2.20',
          protocol: this.#options.protocol ?? 1,
          capabilities: this.#options.capabilities ?? ['journal-id', 'sender', 'answered-by', 'command-ids'],
        },
      });
    }
    if (method === 'GET' && url.pathname === '/v1/workspace') {
      const roots = this.#options.allowedRoots;
      const link = this.#options.addWorkingFoldersLink;
      return send(200, {
        defaultCwd: null,
        cwdLocation: 'relay-host',
        ...(roots === undefined || roots === null ? {} : { allowedRoots: roots }),
        ...(link === undefined ? {} : { addWorkingFoldersLink: link }),
      });
    }
    if (method === 'POST' && url.pathname === '/v1/workspace/add-folders-ticket') {
      const ticket = this.#options.foldersTicket;
      return ticket === undefined ? refuse(404, 'not_found', 'no such route') : send(201, ticket);
    }
    if (method === 'GET' && url.pathname === '/v1/sessions') return send(200, { sessions: this.sessions });
    const sessionMatch = /^\/v1\/sessions\/(sess_[0-9a-f-]{36})(\/runs)?$/u.exec(url.pathname);
    if (method === 'GET' && sessionMatch !== null && sessionMatch[2] === undefined) {
      const session = this.sessions.find((candidate) => candidate.id === sessionMatch[1]);
      if (session === undefined) return refuse(404, 'not_found', 'no such session');
      return send(200, {
        session,
        runs: this.runs.filter((run) => run.sessionId === session.id),
        pendingApprovals: [],
        pendingRequests: this.personRequests.filter((request) => request.sessionId === session.id),
        cursor: this.#journal.length,
      });
    }
    if (method === 'POST' && url.pathname === '/v1/sessions') {
      const input = body as Record<string, unknown>;
      const roots = this.#options.allowedRoots ?? null;
      if (
        typeof input?.cwd !== 'string' ||
        (roots !== null && !roots.some((root) => input.cwd === root || String(input.cwd).startsWith(`${root}/`)))
      )
        return refuse(400, 'bad_request', 'cwd is outside the allowed roots');
      const session: FakeSession = {
        id: `sess_${uuid()}`,
        provider: String(input.provider),
        cwd: input.cwd,
        title: typeof input.title === 'string' ? input.title : 'new',
        createdAt: new Date().toISOString(),
        capabilities: { streamingText: true },
        ...(typeof input.requestedMode === 'string' ? { requestedMode: input.requestedMode } : {}),
      };
      this.sessions.push(session);
      this.#publish({ sessionId: session.id, type: 'session.created' });
      const answer = send(201, { session: { ...session } });
      if (this.fenceNewSessions !== undefined) session.executor = { generation: 2, state: this.fenceNewSessions };
      return answer;
    }
    if (method === 'POST' && sessionMatch?.[2] === '/runs') {
      const session = this.sessions.find((candidate) => candidate.id === sessionMatch[1]);
      if (session === undefined) return refuse(404, 'not_found', 'no such session');
      const input = body as Record<string, unknown>;
      if (typeof input?.prompt !== 'string') return refuse(400, 'bad_request', 'a prompt is required');
      if (input.prompt.length > 100_000) return refuse(413, 'payload_too_large', 'the prompt is too long');
      const repeated = this.runs.find((run) => run.sessionId === session.id && run.startId === input.startId);
      if (typeof input.startId === 'string' && repeated !== undefined)
        return send(200, { run: repeated, repeated: true });
      if (session.attached === 'observer') return refuse(409, 'conflict', 'a watched session takes no prompt');
      if (session.executor !== undefined && session.executor.state !== 'active')
        return refuse(409, `session_${session.executor.state}`, `session ${session.id} is ${session.executor.state}`);
      if (this.failNextRunWith !== undefined) {
        const status = this.failNextRunWith;
        this.failNextRunWith = undefined;
        return refuse(status, 'internal', 'the relay failed');
      }
      if (this.refuseNextRunAsBusy || this.refuseRunsAsBusy > 0) {
        if (this.refuseNextRunAsBusy) this.refuseNextRunAsBusy = false;
        else this.refuseRunsAsBusy -= 1;
        return refuse(409, 'conflict', `session ${session.id} already has active run run_${uuid()}`);
      }
      if (session.activeRunId !== undefined)
        return refuse(409, 'conflict', `session ${session.id} already has active run ${session.activeRunId}`);
      const made = this.#newRun(session.id, input.prompt, input);
      if (this.dropNextRunAnswer) {
        this.dropNextRunAnswer = false;
        response.destroy();
        return;
      }
      return send(202, { run: made });
    }
    // `POST /v1/runs/:id/interrupt` (api-contract, read 2026-10-27): 200 for a live run, which ends `interrupted`; 404 for
    // a run it does not know; 409 for one no longer live.
    const interruptMatch = /^\/v1\/runs\/(run_[0-9a-f-]{36})\/interrupt$/u.exec(url.pathname);
    if (method === 'POST' && interruptMatch !== null) {
      const run = this.runs.find((candidate) => candidate.id === interruptMatch[1]);
      if (run === undefined) return refuse(404, 'not_found', 'no such run');
      if (run.status !== 'running') return refuse(409, 'conflict', `run ${run.id} is not active`);
      this.endRun(run.sessionId, 'interrupted');
      return send(200, { ok: true });
    }
    if (method === 'GET' && url.pathname === '/v1/events' && url.searchParams.get('follow') !== '1') {
      // One page, every filter honoured, as `GET /v1/events?follow=0` answers.
      const after = Number(url.searchParams.get('after') ?? '0');
      const sessionId = url.searchParams.get('sessionId');
      const runId = url.searchParams.get('runId');
      const types = (url.searchParams.get('types') ?? '').split(',').filter((type) => type.length > 0);
      // A page of at most `limit`, 200 by default and 500 at most, as the relay clamps it.
      const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit') ?? '200') || 200));
      const matching = this.#journal
        .filter((record) => record.cursor > after)
        .filter((record) => sessionId === null || record.sessionId === sessionId)
        .filter((record) => runId === null || record.runId === runId)
        .filter((record) => types.length === 0 || types.includes(record.type));
      const events = matching.slice(0, limit).map((record) => ({
        schemaVersion: 1,
        provider: 'claude',
        observedAt: this.observedAt,
        payload: {},
        ...record,
      }));
      return send(200, {
        journalId: this.#journalId,
        events,
        nextCursor: events.at(-1)?.cursor ?? after,
        hasMore: matching.length > limit,
        limit,
        maxLimit: 500,
        gap: false,
        retentionFloor: 0,
      });
    }
    if (method === 'GET' && url.pathname === '/v1/events' && url.searchParams.get('follow') === '1') {
      const after = Number(url.searchParams.get('after') ?? '0');
      const last = Number(request.headers['last-event-id'] ?? '0');
      const from = Math.max(after, Number.isFinite(last) ? last : 0);
      const types = (url.searchParams.get('types') ?? '').split(',').filter((type) => type.length > 0);
      response.writeHead(200, {
        'content-type': 'text/event-stream',
        'x-relay-journal': this.#journalId,
      });
      Object.assign(response, { types });
      response.write(`: subscribed after=${from}\n\n`);
      // At least once: on a resume the record at the cursor may come again, and the client drops the repeat.
      const start = this.resendBoundary && request.headers['last-event-id'] !== undefined ? from - 1 : from;
      for (const record of this.#journal.slice(Math.max(0, start))) this.#write(response, record);
      response.write(': keepalive\n\n');
      this.#streams.add(response);
      response.on('close', () => this.#streams.delete(response));
      return;
    }
    return refuse(404, 'not_found', 'no such route');
  }
}
