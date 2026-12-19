import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Slack's Web API and its files host on a loopback port. Never the real ones.
 *
 * A real HTTP server rather than a function standing in for `fetch`, because what these tests have to show is about
 * the request as it leaves: which token rode on it, in which header, and that nothing else did. The guard is not
 * relaxed to reach it — `fetch` below is the *inner* fetch, which only ever sees a URL the guard has already
 * approved, as `https://slack.com/api/…` or `https://files.slack.com/files-pri/…`, and rewrites the origin to this
 * server after that approval. Any other URL reaching it means the guard let it through, and it throws rather than
 * sending — so a token cannot reach a third host through this fake, and a test that tried would fail.
 *
 * One server for both hosts, told apart by a prefix the rewrite adds: `/api/…` is the Web API, `/files/…` the files
 * host. Anything else that arrives — a redirect somebody followed, say — is recorded as `other`, so a test can say
 * nothing did.
 *
 * The files host takes uploads as well as downloads: `acceptUploads` scripts the three Web API methods a file post
 * makes — `files.getUploadURLExternal`, `files.completeUploadExternal` and `files.info` — and the upload URLs it hands
 * out are paths on the files host, whose bytes are kept exactly as they arrived.
 */

export const API = 'https://slack.com/api/';
export const FILES = 'https://files.slack.com/files-pri/';
/** Where the upload URLs `acceptUploads` hands out point: the files host, under `/upload/`, as Slack's do. */
export const UPLOADS = 'https://files.slack.com/upload/';

export interface SlackRequest {
  /** Which host it reached: the Web API, the files host, or neither — which is always a failure. */
  readonly host: 'api' | 'files' | 'other';
  /** The Slack method, from the last path segment: `apps.manifest.validate`. Empty for anything but the Web API. */
  readonly method: string;
  /** The HTTP verb. */
  readonly verb: string;
  /** The path as the real host would have seen it, without this server's prefix and without the query. */
  readonly path: string;
  readonly authorization: string | undefined;
  readonly contentType: string | undefined;
  readonly params: URLSearchParams;
  /** The body exactly as it arrived, byte for byte: what an upload sent. */
  readonly body: Buffer;
  /** The path and query exactly as received. */
  readonly url: string;
  /** Everything that arrived — request line, every header, the body — for "it appeared nowhere else" assertions. */
  readonly raw: string;
}

/**
 * What a scripted method returns to have the Web API take the request — it is recorded, and whatever the script did
 * before returning has happened — and then destroy the socket instead of answering: Slack acting on a post, and the
 * answer lost on the way back. The case that says nothing about whether a write happened.
 */
export const DROP: unique symbol = Symbol('drop the connection instead of answering');

/** A Web API answer with a chosen HTTP status and an ordinary JSON body. */
export interface HttpReply {
  readonly status: number;
  readonly body: unknown;
  /** Sent with it: `Retry-After` on a 429, as Slack sends it. */
  readonly headers?: Record<string, string>;
}

export type Reply =
  | ((request: SlackRequest) => unknown | HttpReply | typeof DROP)
  | ((request: SlackRequest) => Promise<unknown | HttpReply | typeof DROP>);

/** One cursor-addressed page from Slack's two event read methods. */
export interface SlackEventPageFixture {
  readonly messages?: readonly Record<string, unknown>[] | undefined;
  readonly nextCursor?: string | null | undefined;
  readonly retainedHistoryBoundary?: boolean | undefined;
  /** A loopback 429 with Slack's documented retry hint. */
  readonly retryAfterSeconds?: number | undefined;
  /** Holds this page after the request journal records it. */
  readonly delayed?: Promise<void> | undefined;
}

/** Cursor-addressed event fixtures; reply keys are `${parentTs}\u0000${cursor ?? ''}`. */
export interface SlackEventPages {
  readonly history: Readonly<Record<string, SlackEventPageFixture>>;
  readonly replies: Readonly<Record<string, SlackEventPageFixture>>;
}

/** How the files host answers one file. */
export interface FileReply {
  /** 200 unless said otherwise. */
  status?: number;
  /** Sent as given, after the defaults: a `content-length` here overrides the true one. */
  headers?: Record<string, string>;
  /** Sent in one piece, with its length declared. */
  body?: Uint8Array | string;
  /** Sent one after another with no length declared, so only a running count can tell how much is coming. */
  chunks?: readonly Uint8Array[];
  /**
   * Sent slowly: the headers at once, then one chunk every `everyMs`, then the end. No length is declared unless
   * `headers` declares one. A slow host that never stops — the case a limit on a whole download exists for.
   */
  pace?: { readonly chunks: readonly Uint8Array[]; readonly everyMs: number };
  /** With `pace`, how many of its chunks are sent before the host goes silent, holding the connection open. */
  stallAfter?: number;
  /**
   * Send the headers and one byte, then nothing more: the case a timeout exists for. For an upload, take the bytes
   * and never answer at all — no status, no headers.
   */
  stall?: boolean;
  /** Destroy the socket instead of answering. */
  drop?: boolean;
}

export type FileAnswer = (request: SlackRequest) => FileReply;

/** How the files host answers an upload: at once, or — a promise — once the test lets it, after its bytes arrived. */
export type UploadAnswer = (request: SlackRequest) => FileReply | Promise<FileReply>;

/** One upload URL `files.getUploadURLExternal` handed out, and what it was asked for. */
export interface IssuedUpload {
  readonly fileId: string;
  readonly url: string;
  readonly filename: string;
  readonly length: number;
}

/** One `files.completeUploadExternal`, as Slack was asked it. */
export interface CompletedUpload {
  readonly channelId: string | null;
  readonly initialComment: string | null;
  readonly threadTs: string | null;
  readonly files: readonly { id: string; title?: string }[];
}

/** What the scripted file post has seen, for a test to hold the request against. */
export interface FakeUploads {
  readonly issued: IssuedUpload[];
  /** The bytes each upload URL received, by the file id it was issued for. */
  readonly received: Record<string, Buffer>;
  readonly completed: CompletedUpload[];
}

export interface UploadOptions {
  /**
   * The message ts `files.info` reports in the file's shares for the channel. `null` reports no shares at all — Slack
   * has not attached the file to a message yet — which is what a post returns `ts: null` for.
   */
  ts?: string | null;
  /** Whether the channel is private, so the share is under `shares.private` rather than `shares.public`. */
  private?: boolean;
  /** A Slack error for `files.completeUploadExternal` to answer with, in place of success. */
  completeError?: string;
  /** A Slack error for `files.getUploadURLExternal` to answer with, in place of an upload URL. */
  urlError?: string;
  /**
   * Runs as `files.getUploadURLExternal` is asked for a file, before it answers: after a send's first pass over every
   * file, and before that file's own read and upload — the gap a test changes a file in.
   */
  onUploadUrl?: (filename: string) => void;
}

/** One person or bot in a {@link SlackWorld}, as `users.info` returns them. */
export interface WorldUser {
  readonly display_name?: string;
  readonly real_name?: string;
  readonly image_192?: string;
  readonly image_512?: string;
  readonly is_bot?: boolean;
  /** The workspace they belong to: the world's own (`teamId`) when left out, another organisation's when set. */
  readonly team_id?: string;
  /** Slack's `is_stranger`: someone from another organisation this account shares a conversation with. */
  readonly is_stranger?: boolean;
  /** A guest: Slack's `is_restricted` (a multi-channel guest) and `is_ultra_restricted` (a single-channel one). */
  readonly is_restricted?: boolean;
  readonly is_ultra_restricted?: boolean;
}

/** One conversation in a {@link SlackWorld}: what `conversations.info` says of it, and who is in it. */
export interface WorldRoom {
  readonly name?: string;
  readonly is_private?: boolean;
  readonly is_im?: boolean;
  readonly is_mpim?: boolean;
  readonly is_ext_shared?: boolean;
  /** Shared with another organisation, the invitation not yet accepted. */
  readonly is_pending_ext_shared?: boolean;
  /** Shared across an Enterprise Grid's own workspaces: one organisation, not another. */
  readonly is_org_shared?: boolean;
  /** For a DM: whose it is. */
  readonly user?: string;
  /** Everyone in it, the bot user included when it has joined: what `conversations.members` pages through. */
  members: string[];
  /**
   * What `conversations.info` says its `num_members` is: the members counted when left out, none at all for `null` —
   * as Slack leaves it out of some answers, a group DM's among them.
   */
  num_members?: number | null;
  /** `conversations.members` refuses, so nobody in it can be counted one by one. */
  members_unreadable?: boolean;
}

/** A message the world holds: one posted through it, or one planted to be edited or deleted. */
export interface WorldMessage {
  readonly channel: string;
  readonly ts: string;
  text: string;
  blocks?: unknown;
  readonly user: string;
  /** Set on a message the bot posted, as Slack sets it on every app message. */
  readonly bot_id?: string;
  /** What Slack attaches to a message an app or a workflow sent: who the bot is, `is_workflow_bot` for a workflow. */
  readonly bot_profile?: Record<string, unknown>;
  readonly app_id?: string;
  /** `bot_message`, `thread_broadcast`, `channel_join` and the like: anything but a person's own message. */
  readonly subtype?: string;
  /** The team of whoever wrote it, and the team it was posted from, as Slack sets them in a shared conversation. */
  readonly user_team?: string;
  readonly source_team?: string;
  /** Legacy attachments, which can carry buttons (`actions`) of their own. */
  readonly attachments?: unknown;
  readonly username?: string;
  readonly icon_emoji?: string;
  readonly icon_url?: string;
  /** Which token posted it, by what it is: the person's, or the app's bot's. */
  readonly via: 'user' | 'bot';
  /**
   * The thread it is a reply in, by its first message's ts: absent at the top of a conversation. A parent's own is
   * filled in when it is shown, once it has replies.
   */
  readonly thread_ts?: string;
  deleted?: boolean;
  edited?: { ts: string };
}

/**
 * A small workspace with state, for the agent label's tests (design 2026-10-15 §9): people, rooms and paged
 * membership, and a bot token that posts and reacts as the app. What it assumes of Slack is what the design read,
 * and §10's live check settles: a bot posting to a private or shared room it has not joined gets `not_in_channel`, and
 * to a DM or group DM `channel_not_found`; an app message carries `bot_id`, the bot user and any `username` and icon.
 */
export interface SlackWorld {
  /** The workspace's own team id, which each user's `team_id` is unless they say otherwise. */
  readonly teamId: string;
  readonly userToken: string;
  readonly botToken: string;
  readonly self: string;
  readonly botUserId: string;
  readonly users: Record<string, WorldUser>;
  readonly rooms: Record<string, WorldRoom>;
  /** How many members a page of `conversations.members` holds: small, so a test can make Slack page. */
  pageSize?: number;
  readonly messages: WorldMessage[];
  /** Every reaction added or removed, and with which token. */
  readonly reactions: { channel: string; ts: string; name: string; via: 'user' | 'bot'; remove: boolean }[];
  /**
   * The clock a message posted through the world is timed by, in milliseconds: its ts says when it was posted. Left
   * out, posted messages count up from 1700000100, as they always did.
   */
  readonly tsNow?: (() => number) | undefined;
  /**
   * What Slack sets on a message an app posts with the person's own token: nothing when left out — the message reads
   * as the person's, `user` and all — or, given, these marks too. Which one Slack does for every app was not settled
   * by what the design read, so the tests of what this product sent as the person run under both: where neither mark
   * is set, the audit, the app-posts record and the label at the start of the words are what tell it apart.
   */
  readonly userTokenMarks?: { readonly bot_id?: string; readonly app_id?: string } | undefined;
}

export interface FakeSlack {
  readonly requests: SlackRequest[];
  /** Replies by method. A method with no reply answers `unknown_method`, as Slack does. */
  script: Record<string, Reply>;
  /** Answers by `<TEAM>-<FILEID>`, the pair the files path names. A file with no answer is a 404. */
  files: Record<string, FileAnswer>;
  /**
   * How the files host answers an upload. `200 OK` unless replaced. A promise holds the answer back — the bytes have
   * arrived and been recorded — until it settles: an upload as long as a test needs it to be.
   */
  uploadAnswer: UploadAnswer;
  /** Installs the narrow, read-only history/replies routes used by local event tests. */
  eventPages(pages: SlackEventPages): void;
  /**
   * Scripts the three Web API methods a file post makes, and returns what they see as they are called.
   *
   * Replaces any `files.info` already scripted: a test that posts files is not also downloading them.
   */
  acceptUploads(options?: UploadOptions): FakeUploads;
  /**
   * Scripts the methods a labelled post, reaction, edit or deletion makes against `world`, which it reads and changes
   * as they are called: see {@link SlackWorld}.
   */
  world(world: Partial<SlackWorld>): SlackWorld;
  /** This server's own origin, for a reply that must point somewhere the guard never approved — a redirect. */
  readonly local: string;
  /** The inner fetch to hand the CLI. */
  readonly fetch: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  close(): Promise<void>;
}

function read(request: IncomingMessage): Promise<Buffer> {
  return new Promise((settle, fail) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
    });
    request.on('end', () => settle(Buffer.concat(chunks)));
    request.on('error', fail);
  });
}

function sendReply(reply: FileReply, response: ServerResponse): void {
  if (reply.drop) {
    response.socket?.destroy();
    return;
  }
  // The bytes were read before this was asked; the answer never comes, and the connection is held until the fake closes.
  if (reply.stall) return;
  const status = reply.status ?? 200;
  const headers = { 'content-type': 'application/octet-stream', ...reply.headers };
  const body = typeof reply.body === 'string' ? Buffer.from(reply.body) : Buffer.from(reply.body ?? new Uint8Array());
  response.writeHead(status, { 'content-length': String(body.byteLength), ...headers });
  response.end(body);
}

/** Scripts a file post on `fake`: see {@link FakeSlack.acceptUploads}. */
function acceptUploads(fake: FakeSlack, options: UploadOptions = {}): FakeUploads {
  const seen: FakeUploads = { issued: [], received: {}, completed: [] };
  let next = 0;
  fake.script['files.getUploadURLExternal'] = (request) => {
    options.onUploadUrl?.(request.params.get('filename') ?? '');
    if (options.urlError) return { ok: false, error: options.urlError };
    next += 1;
    const fileId = `F0UP${String(next).padStart(4, '0')}`;
    // Opaque, as Slack's are, and different for every file.
    const url = `${UPLOADS}v1/CwAB${fileId}x${String(next * 7919)}`;
    seen.issued.push({
      fileId,
      url,
      filename: request.params.get('filename') ?? '',
      length: Number(request.params.get('length')),
    });
    return { ok: true, upload_url: url, file_id: fileId };
  };
  fake.script['files.completeUploadExternal'] = (request) => {
    const files = JSON.parse(request.params.get('files') ?? '[]') as { id: string; title?: string }[];
    seen.completed.push({
      channelId: request.params.get('channel_id'),
      initialComment: request.params.get('initial_comment'),
      threadTs: request.params.get('thread_ts'),
      files,
    });
    if (options.completeError) return { ok: false, error: options.completeError };
    // Slack's answer: the files, and no message ts anywhere in it.
    return { ok: true, files: files.map((file) => ({ id: file.id, title: file.title ?? '' })) };
  };
  fake.script['files.info'] = (request) => {
    const id = request.params.get('file') ?? '';
    const done = seen.completed.find((completed) => completed.files.some((file) => file.id === id));
    const ts = options.ts === undefined ? '1700000000.000200' : options.ts;
    const channel = done?.channelId ?? '';
    const share = { ts: ts ?? '', ...(done?.threadTs ? { thread_ts: done.threadTs } : {}) };
    return {
      ok: true,
      file: {
        id,
        name: seen.issued.find((issued) => issued.fileId === id)?.filename ?? '',
        shares:
          ts === null || done === undefined ? {} : { [options.private ? 'private' : 'public']: { [channel]: [share] } },
      },
    };
  };
  // Kept apart from `uploadAnswer`, so a test that changes how the host answers still sees what it was sent.
  receivers.set(fake, (request) => {
    const issued = seen.issued.find((upload) => upload.url === `https://files.slack.com${request.path}`);
    if (issued) seen.received[issued.fileId] = request.body;
  });
  return seen;
}

/** What each fake does with an upload's bytes before it answers: `acceptUploads` keeps them. */
const receivers = new WeakMap<FakeSlack, (request: SlackRequest) => void>();

function answerFile(fake: FakeSlack, recorded: SlackRequest, response: ServerResponse): void {
  if (recorded.path.startsWith('/upload/')) {
    receivers.get(fake)?.(recorded);
    const reply = fake.uploadAnswer(recorded);
    if (reply instanceof Promise) void reply.then((held) => sendReply(held, response));
    else sendReply(reply, response);
    return;
  }
  const pair = recorded.path.split('/')[2] ?? '';
  const answer = fake.files[pair];
  const reply: FileReply = answer ? answer(recorded) : { status: 404, body: 'file_not_found' };
  if (reply.drop) {
    response.socket?.destroy();
    return;
  }
  const status = reply.status ?? 200;
  const headers = { 'content-type': 'application/octet-stream', ...reply.headers };
  if (reply.stall) {
    response.writeHead(status, headers);
    response.write(Buffer.from([0]));
    return;
  }
  if (reply.chunks) {
    response.writeHead(status, headers);
    for (const chunk of reply.chunks) response.write(chunk);
    response.end();
    return;
  }
  if (reply.pace) {
    sendPaced(reply.pace, reply.stallAfter, status, headers, response);
    return;
  }
  const body = typeof reply.body === 'string' ? Buffer.from(reply.body) : Buffer.from(reply.body ?? new Uint8Array());
  response.writeHead(status, { 'content-length': String(body.byteLength), ...headers });
  response.end(body);
}

/** The headers now, then a chunk every `everyMs` — or silence, with the connection open, after `stallAfter` of them. */
function sendPaced(
  pace: NonNullable<FileReply['pace']>,
  stallAfter: number | undefined,
  status: number,
  headers: Record<string, string>,
  response: ServerResponse,
): void {
  response.writeHead(status, headers);
  response.flushHeaders();
  let sent = 0;
  const next = (): void => {
    // A client that gave up, or a fake that closed: nothing more to send.
    if (response.destroyed || response.writableEnded) return;
    if (stallAfter !== undefined && sent >= stallAfter) return;
    const chunk = pace.chunks[sent];
    if (chunk === undefined) {
      response.end();
      return;
    }
    response.write(chunk);
    sent += 1;
    setTimeout(next, pace.everyMs);
  };
  setTimeout(next, pace.everyMs);
}

function eventPageAnswer(page: SlackEventPageFixture): Reply {
  return async () => {
    await page.delayed;
    if (page.retryAfterSeconds !== undefined)
      return {
        status: 429,
        headers: { 'retry-after': String(page.retryAfterSeconds) },
        body: { ok: false, error: 'ratelimited' },
      };
    return {
      ok: true,
      messages: page.messages ?? [],
      ...(page.retainedHistoryBoundary === true ? { is_limited: true } : {}),
      response_metadata:
        page.nextCursor === null || page.nextCursor === undefined ? {} : { next_cursor: page.nextCursor },
    };
  };
}

function installEventPages(fake: FakeSlack, pages: SlackEventPages): void {
  fake.script['conversations.history'] = (request) => {
    const cursor = request.params.get('cursor') ?? '';
    const page = pages.history[cursor];
    return page === undefined ? { ok: false, error: 'invalid_cursor' } : eventPageAnswer(page)(request);
  };
  fake.script['conversations.replies'] = (request) => {
    const parent = request.params.get('ts') ?? '';
    const cursor = request.params.get('cursor') ?? '';
    const page = pages.replies[`${parent}\u0000${cursor}`];
    return page === undefined ? { ok: false, error: 'invalid_cursor' } : eventPageAnswer(page)(request);
  };
}

/** Scripts `fake` as a workspace with state: see {@link SlackWorld}. */
function installWorld(fake: FakeSlack, given: Partial<SlackWorld>): SlackWorld {
  const world: SlackWorld = {
    teamId: 'T0001',
    userToken: 'fake-user-token-0',
    botToken: 'fake-bot-token-0',
    self: 'U0001',
    botUserId: 'U0BOT0001',
    users: {},
    rooms: {},
    messages: [],
    reactions: [],
    ...given,
  };
  /** Slack's ts order: the seconds, then the sequence within them. */
  const compareTs = (a: string, b: string): number => {
    const [aSeconds = '0', aSequence = '0'] = a.split('.');
    const [bSeconds = '0', bSequence = '0'] = b.split('.');
    const seconds = Number(aSeconds) - Number(bSeconds);
    return seconds !== 0 ? seconds : Number(aSequence.padEnd(6, '0')) - Number(bSequence.padEnd(6, '0'));
  };
  /** A reply that lives only in its thread: the history does not hold it, as Slack's does not. */
  const isReply = (message: WorldMessage): boolean =>
    message.thread_ts !== undefined && message.thread_ts !== message.ts && message.subtype !== 'thread_broadcast';
  /** Whether `ts` is inside the window `latest`, `oldest` and `inclusive` describe, as Slack reads them. */
  const inWindow = (ts: string, params: URLSearchParams): boolean => {
    const latest = params.get('latest');
    const oldest = params.get('oldest');
    const inclusive = params.get('inclusive') === 'true';
    if (latest !== null && (inclusive ? compareTs(ts, latest) > 0 : compareTs(ts, latest) >= 0)) return false;
    if (oldest !== null && (inclusive ? compareTs(ts, oldest) < 0 : compareTs(ts, oldest) <= 0)) return false;
    return true;
  };
  let clock = 0;
  const nextTs = (): string => {
    clock += 1;
    const now = world.tsNow?.();
    if (now === undefined) return `1700000100.${String(clock).padStart(6, '0')}`;
    // In the upper half of the second's sequence, so it never meets a ts a test planted for the same second.
    return `${Math.floor(now / 1000)}.${String(500_000 + clock).padStart(6, '0')}`;
  };
  const tokenOf = (request: SlackRequest): 'user' | 'bot' | 'other' => {
    const bearer = request.authorization?.replace(/^Bearer /, '');
    return bearer === world.userToken ? 'user' : bearer === world.botToken ? 'bot' : 'other';
  };
  const room = (request: SlackRequest): [string, WorldRoom | undefined] => {
    const id = request.params.get('channel') ?? '';
    return [id, world.rooms[id]];
  };
  /** Whether the bot may post or react here (§10 to confirm): never in a DM; elsewhere, in a private or shared room, only once it has joined. */
  const botRefusal = (target: WorldRoom | undefined): string | undefined => {
    if (target === undefined || target.is_im || target.is_mpim) return 'channel_not_found';
    if ((target.is_private || target.is_ext_shared) && !target.members.includes(world.botUserId))
      return 'not_in_channel';
    return undefined;
  };
  fake.script['conversations.info'] = (request) => {
    const [id, target] = room(request);
    if (target === undefined) return { ok: false, error: 'channel_not_found' };
    return {
      ok: true,
      channel: {
        id,
        ...(target.name === undefined ? {} : { name: target.name }),
        is_private: target.is_private === true,
        is_im: target.is_im === true,
        is_mpim: target.is_mpim === true,
        is_ext_shared: target.is_ext_shared === true,
        is_pending_ext_shared: target.is_pending_ext_shared === true,
        is_org_shared: target.is_org_shared === true,
        ...(target.user === undefined ? {} : { user: target.user }),
        // A DM's answer has no `is_member`, as Slack's has none.
        ...(target.is_im ? {} : { is_member: target.members.includes(world.self) }),
        ...(target.num_members === null ? {} : { num_members: target.num_members ?? target.members.length }),
      },
    };
  };
  fake.script['conversations.members'] = (request) => {
    if (tokenOf(request) !== 'user') return { ok: false, error: 'invalid_auth' };
    const [, target] = room(request);
    if (target === undefined) return { ok: false, error: 'channel_not_found' };
    if (target.members_unreadable === true) return { ok: false, error: 'missing_scope' };
    const size = world.pageSize ?? 100;
    const start = Number(request.params.get('cursor') || '0');
    const page = target.members.slice(start, start + size);
    const next = start + size < target.members.length ? String(start + size) : '';
    return { ok: true, members: page, response_metadata: { next_cursor: next } };
  };
  fake.script['users.info'] = (request) => {
    const id = request.params.get('user') ?? '';
    const user = world.users[id];
    if (user === undefined) return { ok: false, error: 'user_not_found' };
    return {
      ok: true,
      user: {
        id,
        name: id.toLowerCase(),
        ...(user.real_name === undefined ? {} : { real_name: user.real_name }),
        team_id: user.team_id ?? world.teamId,
        is_bot: user.is_bot === true,
        ...(user.is_stranger === true ? { is_stranger: true } : {}),
        ...(user.is_restricted === true ? { is_restricted: true } : {}),
        ...(user.is_ultra_restricted === true ? { is_ultra_restricted: true } : {}),
        profile: {
          display_name: user.display_name ?? '',
          real_name: user.real_name ?? '',
          ...(user.image_192 === undefined ? {} : { image_192: user.image_192 }),
          ...(user.image_512 === undefined ? {} : { image_512: user.image_512 }),
        },
      },
    };
  };
  fake.script['chat.postMessage'] = (request) => {
    const via = tokenOf(request);
    if (via === 'other') return { ok: false, error: 'invalid_auth' };
    const [channel, target] = room(request);
    if (via === 'bot') {
      const refused = botRefusal(target);
      if (refused) return { ok: false, error: refused };
    } else if (target === undefined) return { ok: false, error: 'channel_not_found' };
    const ts = nextTs();
    const field = (name: string): string | undefined => request.params.get(name) ?? undefined;
    const username = field('username');
    const icon_emoji = field('icon_emoji');
    const icon_url = field('icon_url');
    const thread_ts = field('thread_ts');
    world.messages.push({
      channel,
      ts,
      ...(thread_ts === undefined ? {} : { thread_ts }),
      text: field('text') ?? '',
      ...(field('blocks') ? { blocks: JSON.parse(field('blocks') as string) } : {}),
      user: via === 'bot' ? world.botUserId : world.self,
      ...(via === 'bot' ? { bot_id: 'B0BOT0001' } : {}),
      ...(via === 'user' && world.userTokenMarks?.bot_id !== undefined ? { bot_id: world.userTokenMarks.bot_id } : {}),
      ...(via === 'user' && world.userTokenMarks?.app_id !== undefined ? { app_id: world.userTokenMarks.app_id } : {}),
      ...(username === undefined ? {} : { username }),
      ...(icon_emoji === undefined ? {} : { icon_emoji }),
      ...(icon_url === undefined ? {} : { icon_url }),
      via,
    });
    return { ok: true, channel, ts };
  };
  /** How many replies a message has: a thread's parent's count, as Slack gives it. */
  const repliesTo = (message: WorldMessage): number =>
    world.messages.filter(
      (other) =>
        other.channel === message.channel &&
        !other.deleted &&
        other.ts !== message.ts &&
        other.thread_ts === message.ts,
    ).length;
  const shown = (message: WorldMessage) => {
    const replies = repliesTo(message);
    // A parent carries its own ts as `thread_ts` once it has replies, as Slack's do.
    const threadTs = message.thread_ts ?? (replies > 0 ? message.ts : undefined);
    return {
      type: 'message',
      ts: message.ts,
      user: message.user,
      text: message.text,
      ...(threadTs === undefined ? {} : { thread_ts: threadTs }),
      ...(replies > 0 ? { reply_count: replies } : {}),
      ...(message.blocks === undefined ? {} : { blocks: message.blocks }),
      ...(message.attachments === undefined ? {} : { attachments: message.attachments }),
      ...(message.bot_id ? { bot_id: message.bot_id } : {}),
      ...(message.bot_profile ? { bot_profile: message.bot_profile } : {}),
      ...(message.app_id ? { app_id: message.app_id } : {}),
      ...(message.subtype ? { subtype: message.subtype } : {}),
      ...(message.user_team ? { user_team: message.user_team } : {}),
      ...(message.source_team ? { source_team: message.source_team } : {}),
      ...(message.username ? { username: message.username } : {}),
      ...(message.edited ? { edited: message.edited } : {}),
    };
  };
  /*
   * The channel, newest first, as a read does — or one message by its ts, as an edit or a deletion reads it, with
   * `latest`, `oldest` and `inclusive` read as Slack reads them, and `limit`. A reply that lives only in its thread is
   * not here: `conversations.replies` holds it.
   */
  fake.script['conversations.history'] = (request) => {
    const channel = request.params.get('channel') ?? '';
    const limit = Number(request.params.get('limit') ?? '0');
    const found = world.messages
      .filter((m) => m.channel === channel && !m.deleted && !isReply(m) && inWindow(m.ts, request.params))
      .sort((a, b) => compareTs(b.ts, a.ts));
    const page = limit > 0 ? found.slice(0, limit) : found;
    return {
      ok: true,
      messages: page.map(shown),
      has_more: page.length < found.length,
      response_metadata: { next_cursor: '' },
    };
  };
  /*
   * A thread, as Slack reads one: named by any of its messages, in that conversation, and given from its first message —
   * the parent, then its replies, oldest first — within `latest`, `oldest` and `inclusive` as Slack reads them, up to
   * `limit`. A message nobody has replied to is a thread of one. A ts no message in that conversation has is
   * `thread_not_found`, as Slack says, wherever else a message with that ts may be.
   */
  fake.script['conversations.replies'] = (request) => {
    const channel = request.params.get('channel') ?? '';
    const ts = request.params.get('ts') ?? '';
    const here = world.messages.filter((m) => m.channel === channel && !m.deleted);
    const named = here.find((m) => m.ts === ts);
    if (named === undefined) return { ok: false, error: 'thread_not_found' };
    const root = named.thread_ts ?? named.ts;
    const thread = here
      .filter((m) => (m.ts === root || m.thread_ts === root) && inWindow(m.ts, request.params))
      .sort((a, b) => compareTs(a.ts, b.ts));
    const limit = Number(request.params.get('limit') ?? '0');
    const page = limit > 0 ? thread.slice(0, limit) : thread;
    return {
      ok: true,
      messages: page.map((m) => ({ ...shown(m), ...(m.thread_ts === undefined ? {} : { thread_ts: m.thread_ts }) })),
      has_more: page.length < thread.length,
      response_metadata: { next_cursor: '' },
    };
  };
  fake.script['chat.getPermalink'] = (request) => {
    const channel = request.params.get('channel') ?? '';
    const ts = request.params.get('message_ts') ?? '';
    const message = world.messages.find((m) => m.channel === channel && m.ts === ts && !m.deleted);
    if (message === undefined) return { ok: false, error: 'message_not_found' };
    return { ok: true, channel, permalink: `https://acme.slack.com/archives/${channel}/p${ts.replace('.', '')}` };
  };
  const own = (request: SlackRequest): WorldMessage | string => {
    const via = tokenOf(request);
    const channel = request.params.get('channel') ?? '';
    const ts = request.params.get('ts') ?? '';
    const message = world.messages.find((m) => m.channel === channel && m.ts === ts && !m.deleted);
    if (message === undefined) return 'message_not_found';
    // Each token changes only its own messages: the app's bot its posts, the person theirs.
    if (via === 'other') return 'invalid_auth';
    if (message.via !== via) return 'cant_update_message';
    return message;
  };
  fake.script['chat.update'] = (request) => {
    const message = own(request);
    if (typeof message === 'string') return { ok: false, error: message };
    message.text = request.params.get('text') ?? '';
    // Text without blocks replaces the blocks: Slack renders the message from its text alone (the edit design, §2).
    if (!request.params.has('blocks')) message.blocks = undefined;
    message.edited = { ts: nextTs() };
    return { ok: true, channel: message.channel, ts: message.ts, text: message.text };
  };
  fake.script['chat.delete'] = (request) => {
    const message = own(request);
    if (typeof message === 'string') {
      return { ok: false, error: message === 'cant_update_message' ? 'cant_delete_message' : message };
    }
    message.deleted = true;
    return { ok: true, channel: message.channel, ts: message.ts };
  };
  for (const method of ['reactions.add', 'reactions.remove'] as const) {
    fake.script[method] = (request) => {
      const via = tokenOf(request);
      if (via === 'other') return { ok: false, error: 'invalid_auth' };
      const [channel, target] = room(request);
      if (via === 'bot') {
        const refused = botRefusal(target);
        if (refused) return { ok: false, error: refused };
      }
      world.reactions.push({
        channel,
        ts: request.params.get('timestamp') ?? '',
        name: request.params.get('name') ?? '',
        via,
        remove: method === 'reactions.remove',
      });
      return { ok: true };
    };
  }
  return world;
}

export async function startFakeSlack(script: Record<string, Reply> = {}): Promise<FakeSlack> {
  const requests: SlackRequest[] = [];
  const fake: FakeSlack = {
    requests,
    script,
    files: {},
    uploadAnswer: () => ({ status: 200, body: 'OK' }),
    eventPages: (pages) => installEventPages(fake, pages),
    acceptUploads: (options) => acceptUploads(fake, options),
    world: (world) => installWorld(fake, world),
    local: '',
    fetch: async () => {
      throw new Error('not started');
    },
    close: async () => undefined,
  };

  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    void (async () => {
      const bytes = await read(request);
      const body = bytes.toString('utf8');
      const url = request.url ?? '';
      const pathname = url.split('?')[0] ?? '';
      const host = pathname.startsWith('/api/') ? 'api' : pathname.startsWith('/files/') ? 'files' : 'other';
      const method = host === 'api' ? (pathname.split('/api/')[1] ?? '') : '';
      const headers: string[] = [];
      for (let i = 0; i < request.rawHeaders.length; i += 2) {
        headers.push(`${request.rawHeaders[i]}: ${request.rawHeaders[i + 1]}`);
      }
      const recorded: SlackRequest = {
        host,
        method,
        verb: request.method ?? '',
        path: host === 'files' ? pathname.slice('/files'.length) : pathname,
        authorization: request.headers.authorization,
        contentType: request.headers['content-type'],
        params: new URLSearchParams(body),
        body: bytes,
        url,
        raw: `${request.method} ${url}\n${headers.join('\n')}\n\n${body}`,
      };
      requests.push(recorded);
      if (host === 'files') {
        answerFile(fake, recorded, response);
        return;
      }
      if (host === 'other') {
        // Answered as if it were the file, so a redirect that was followed looks like a success to the client — and
        // only this record says otherwise.
        response.writeHead(200, { 'content-type': 'application/octet-stream' });
        response.end('followed');
        return;
      }
      // Only a method the script was given: a name such as `constructor` or `toString` reaches nothing it inherits.
      const reply = Object.hasOwn(fake.script, method) ? fake.script[method] : undefined;
      const answer = reply ? await reply(recorded) : { ok: false, error: 'unknown_method' };
      if (answer === DROP) {
        response.socket?.destroy();
        return;
      }
      const selected =
        typeof answer === 'object' && answer !== null && 'status' in answer && 'body' in answer
          ? (answer as HttpReply)
          : { status: 200, body: answer };
      response.writeHead(selected.status, {
        'content-type': 'application/json',
        ...('headers' in selected ? selected.headers : {}),
      });
      response.end(JSON.stringify(selected.body));
    })();
  });
  await new Promise<void>((settle) => server.listen(0, '127.0.0.1', () => settle()));
  const { port } = server.address() as AddressInfo;
  const origin = `http://127.0.0.1:${port}`;

  return Object.assign(fake, {
    local: origin,
    fetch: async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      // Only ever a URL the guard has approved. Anything else here means the guard let it through, which is a failure.
      if (url.startsWith(API)) return fetch(url.replace('https://slack.com', origin), init);
      if (url.startsWith(FILES) || url.startsWith(UPLOADS)) {
        return fetch(url.replace('https://files.slack.com', `${origin}/files`), init);
      }
      throw new Error(`the guard let ${url} through`);
    },
    close: () =>
      new Promise<void>((settle) => {
        server.closeAllConnections();
        server.close(() => settle());
      }),
  });
}
