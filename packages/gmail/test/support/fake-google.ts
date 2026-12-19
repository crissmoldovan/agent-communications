import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A local stand-in for Google: the OAuth consent and token endpoints, revocation, and the Gmail and People calls this
 * package makes. Tests point `AGENT_COMMS_GOOGLE_ROOT_URL` at it, so the real bundled `@googleapis/*` and
 * `google-auth-library` code paths run — token refresh included — with no test-only branch in the shipped code.
 *
 * It is deliberately strict where Google is strict: PKCE is verified, an authorisation code is single-use, a wrong
 * client secret is rejected, and refresh tokens can be made to fail with `invalid_grant`.
 */

/**
 * The endpoint Gmail sends a draft through. Named here, in a file the send-path guard allows, so a test that scripts its
 * answer imports it rather than spelling a send endpoint out itself (test/send-path.test.mjs).
 */
export const DRAFT_SEND_PATH = '/gmail/v1/users/me/drafts/send';

export interface FakeAccount {
  sub: string;
  email: string;
  /** Scopes this account grants back. Defaults to whatever was asked for — set it to model a user unticking a box. */
  grantScopes?: string[];
  profile?: { messagesTotal?: number; threadsTotal?: number; historyId?: string };
  /** Pages returned by the unfiltered history route; the first page is keyed by `first`. */
  history?: { pages: Record<string, FakeHistoryPage> };
  labels?: Array<{
    id: string;
    name: string;
    type?: 'system' | 'user';
    messagesTotal?: number;
    messagesUnread?: number;
  }>;
  sendAs?: Array<{
    sendAsEmail: string;
    displayName?: string;
    isDefault?: boolean;
    isPrimary?: boolean;
    treatAsAlias?: boolean;
    signature?: string;
    verificationStatus?: string;
  }>;
  /** Messages this account holds, keyed by id, in the shape `users.messages.get(format=full)` returns. */
  messages?: Record<string, FakeMessage>;
  /** Attachment bytes, keyed by attachment id. */
  attachments?: Record<string, string>;
  /** People saved in this account's contacts. */
  contacts?: Array<{ name?: string; email: string }>;
  /** People Google recorded as corresponded with, but never saved. */
  otherContacts?: Array<{ name?: string; email: string }>;
  /**
   * Drafts this account holds, keyed by draft id. Created by the tests through the API, like a client would.
   *
   * `raw` is the message exactly as the client saved it, base64url, as Gmail keeps it and gives it back for
   * `format=raw`. A draft a test plants as a part tree alone has none; asked for its raw form, the fake writes one
   * from the tree.
   */
  drafts?: Record<string, { id: string; message: FakeMessage; raw?: string | undefined }>;
}

export interface FakeMessage {
  id?: string;
  threadId?: string;
  labelIds?: string[];
  snippet?: string;
  internalDate?: string;
  payload?: unknown;
}

export interface FakeHistoryPage {
  historyId: string;
  nextPageToken?: string;
  history: Array<{
    id: string;
    messagesAdded?: Array<{ message: { id: string; threadId?: string } }>;
    labelsAdded?: Array<{ message: { id: string; threadId?: string }; labelIds: string[] }>;
    labelsRemoved?: Array<{ message: { id: string; threadId?: string }; labelIds: string[] }>;
  }>;
}

/**
 * A connection that is open but not answering as it should: what a limit on time exists for, and what nothing else in
 * this fake can stand in for, since every other answer it gives arrives at once.
 *
 * - `silent` — the request is read and never answered: no status, no headers, the connection held open.
 * - `paced` — the real answer, its status and headers at once and then its body cut into `pieces`, one every
 *   `everyMs`. With `stallAfter`, the host falls silent after that many pieces, the connection still open.
 *
 * Whatever is held open is closed when the fake is.
 */
export type SlowAnswer =
  | { readonly kind: 'silent' }
  | { readonly kind: 'paced'; readonly pieces: number; readonly everyMs: number; readonly stallAfter?: number };

/**
 * Sends the answer `response` is about to end with slowly, as `slow` says, instead of in one piece.
 *
 * Every route here ends its answer with one `end`, so the end is where the answer is taken over: the status and the
 * headers have been set by then, and the body is all there is left to send.
 */
function paceAnswer(response: ServerResponse, slow: Extract<SlowAnswer, { kind: 'paced' }>): void {
  const end = response.end.bind(response) as (chunk?: unknown) => ServerResponse;
  response.end = ((chunk?: unknown) => {
    const body = typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from((chunk as Uint8Array | undefined) ?? []);
    const size = Math.max(1, Math.ceil(body.byteLength / slow.pieces));
    response.flushHeaders();
    let sent = 0;
    const next = (): void => {
      // A client that gave up, or a fake that closed: nothing more to send.
      if (response.destroyed || response.writableEnded) return;
      if (slow.stallAfter !== undefined && sent >= slow.stallAfter) return;
      if (sent * size >= body.byteLength) {
        end();
        return;
      }
      response.write(body.subarray(sent * size, (sent + 1) * size));
      sent += 1;
      setTimeout(next, slow.everyMs);
    };
    setTimeout(next, slow.everyMs);
    return response;
  }) as ServerResponse['end'];
}

export interface FakeGoogleOptions {
  clientId?: string;
  clientSecret?: string;
  accounts?: FakeAccount[];
  /** Which account a consent request signs in as; defaults to the first (or the one matching `login_hint`). */
  now?: () => number;
}

interface PendingCode {
  code: string;
  sub: string;
  scopes: string[];
  codeChallenge: string | null;
  redirectUri: string;
  used: boolean;
}

interface GrantedToken {
  refreshToken: string;
  sub: string;
  scopes: string[];
  revoked: boolean;
}

export interface FakeGoogle {
  readonly url: string;
  readonly server: Server;
  /**
   * Every request the server saw: method, path and parsed body or query — and every value of each query parameter,
   * for one that repeats (`metadataHeaders`), where `params` keeps the last.
   */
  readonly requests: Array<{
    method: string;
    path: string;
    params: Record<string, string>;
    all?: Record<string, string[]>;
  }>;
  accounts: Map<string, FakeAccount>;
  tokens: Map<string, GrantedToken>;
  /** Makes the next N calls to a path fail with this status (and optional Google error `reason`). */
  failNext(path: string, times: number, status: number, reason?: string, retryAfter?: string): void;
  /** Makes the next call to a path answer slowly, or not at all, with the connection held open: {@link SlowAnswer}. */
  slowNext(path: string, answer: SlowAnswer): void;
  /**
   * Holds the next call to a path once it is recorded, before anything is decided about it — forced failures and slow
   * answers included — until `release` is called: a provider still working, for as long as a test needs. `reached`
   * settles when the request has arrived.
   */
  holdNext(path: string): { reached: Promise<void>; release(): void };
  /** Called after a draft has become a sent message, to lose or replace the answer to that send. */
  afterSend: ((message: FakeMessage) => { status: number; body?: unknown; drop?: boolean } | undefined) | null;
  /**
   * Answers a draft send before Gmail does anything — a throttle or a quota, as Gmail refuses them: the draft stays,
   * nothing is sent. Undefined lets the send go ahead.
   */
  beforeSend:
    | ((draftId: string) => { status: number; body?: unknown; headers?: Record<string, string> } | undefined)
    | null;
  /**
   * At most this many rows to a page of a listing, whatever `maxResults` asked for — as Gmail may return fewer than it
   * was asked for, with a next page. Null: as many as asked.
   */
  pageLimit: number | null;
  /** Turns a stored refresh token into one Google refuses, as revocation or a Testing-app expiry would. */
  revoke(refreshToken: string): void;
  /** Completes a consent the way a browser would, returning the redirect URL with `code` and `state`. */
  consent(authUrl: string, options?: { sub?: string | undefined; deny?: string | undefined }): string;
  close(): Promise<void>;
}

/** An `after:` or `before:` value, in milliseconds: epoch seconds, or a day as `YYYY/MM/DD` (read as UTC midnight). */
function dayOrSeconds(value: string): number {
  const day = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(value);
  return day === null ? Number(value) * 1000 : Date.UTC(Number(day[1]), Number(day[2]) - 1, Number(day[3]));
}

/**
 * The part of Gmail's query language the fake understands: `from:`, `to:`, `subject:`, `in:`, `rfc822msgid:`,
 * `has:attachment`, `is:unread`, `after:`/`before:` as epoch seconds or a `YYYY/MM/DD` day, `older_than:`/`newer_than:`
 * in days, `OR` and `{a b}` groups, `-` negation, and bare words against the subject and snippet. Enough that a test
 * proves the compiled query does what it claims, rather than proving the fake agrees with itself.
 */
function matchesQuery(
  message: { internalDate?: string; snippet?: string; labelIds?: string[]; payload?: unknown },
  query: string,
  now: number,
): boolean {
  if (!query.trim()) return true;
  const headers =
    ((message.payload as { headers?: Array<{ name?: string; value?: string }> } | undefined)?.headers ?? []).map(
      (header) => `${(header.name ?? '').toLowerCase()}:${header.value ?? ''}`,
    ) ?? [];
  const headerValue = (name: string): string =>
    headers.find((header) => header.startsWith(`${name}:`))?.slice(name.length + 1) ?? '';

  const matchesTerm = (term: string): boolean => {
    if (term.startsWith('-')) return !matchesTerm(term.slice(1));
    const colon = term.indexOf(':');
    const operator = colon > 0 ? term.slice(0, colon).toLowerCase() : '';
    const value = (colon > 0 ? term.slice(colon + 1) : term).replace(/^"|"$/g, '').toLowerCase();
    const at = Number(message.internalDate ?? 0);
    const labels = (message.labelIds ?? []).map((label) => label.toLowerCase());
    switch (operator) {
      case 'from':
        return headerValue('from').toLowerCase().includes(value);
      case 'to':
        return headerValue('to').toLowerCase().includes(value) || headerValue('cc').toLowerCase().includes(value);
      case 'cc':
        return headerValue('cc').toLowerCase().includes(value);
      case 'bcc':
        return headerValue('bcc').toLowerCase().includes(value);
      case 'subject':
        return headerValue('subject').toLowerCase().includes(value);
      case 'in':
        return labels.includes(value);
      case 'label':
        return labels.includes(value);
      case 'after':
        return at >= dayOrSeconds(value);
      case 'before':
        return at < dayOrSeconds(value);
      case 'older_than':
        return at <= now - Number.parseInt(value, 10) * 86_400_000;
      case 'newer_than':
        return at >= now - Number.parseInt(value, 10) * 86_400_000;
      case 'is':
        return value !== 'unread' || labels.includes('unread');
      case 'has':
        return value !== 'attachment' || JSON.stringify(message.payload ?? {}).includes('attachmentId');
      case 'category':
        // No categories are modelled, so a category never matches — and `-category:x` therefore always does.
        return false;
      case 'rfc822msgid':
        // The whole Message-ID, as Gmail matches it: not a part of it, and its angle brackets not needed.
        return headerValue('message-id').trim().replace(/^<|>$/g, '').toLowerCase() === value.replace(/^<|>$/g, '');
      default:
        return `${message.snippet ?? ''} ${headerValue('subject')}`.toLowerCase().includes(value);
    }
  };

  // `{a b}` and `a OR b` are any-of; everything else is all-of.
  const tokens = query.match(/\{[^}]*\}|"[^"]*"|\S+/g) ?? [];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index] ?? '';
    if (token.toUpperCase() === 'OR') continue;
    if (token.startsWith('{')) {
      const any = token.slice(1, -1).split(/\s+/).filter(Boolean);
      if (!any.some(matchesTerm)) return false;
      continue;
    }
    const nextIsOr = (tokens[index + 1] ?? '').toUpperCase() === 'OR';
    if (nextIsOr) {
      // Collect the whole OR chain and accept it if any side matches.
      const chain = [token];
      while ((tokens[index + 1] ?? '').toUpperCase() === 'OR' && tokens[index + 2] !== undefined) {
        chain.push(tokens[index + 2] ?? '');
        index += 2;
      }
      if (!chain.some(matchesTerm)) return false;
      continue;
    }
    if (!matchesTerm(token)) return false;
  }
  return true;
}

/** Undoes the quoted-printable encoding MailComposer applies, so the body reads back as it was written. */
/**
 * Decodes quoted-printable into a string, reassembling the **bytes** before decoding them as UTF-8.
 *
 * Turning each `=XX` straight into a character code decodes UTF-8 as latin-1, so an em dash came back as `â` and
 * every test involving a non-ASCII signature, subject or name compared two different strings without saying so.
 */
function decodeQuotedPrintable(text: string): string {
  const unfolded = text.replace(/=\r?\n/g, '');
  const bytes: number[] = [];
  for (let index = 0; index < unfolded.length; index++) {
    const char = unfolded[index] ?? '';
    const hex = char === '=' ? unfolded.slice(index + 1, index + 3) : '';
    if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
      bytes.push(Number.parseInt(hex, 16));
      index += 2;
      continue;
    }
    for (const byte of Buffer.from(char, 'utf8')) bytes.push(byte);
  }
  return Buffer.from(bytes).toString('utf8');
}

/** Parses the raw message a client saved into the shape Gmail returns when the draft is read back. */
function messageFromRaw(id: string, raw: string, threadId?: string): FakeMessage {
  const text = Buffer.from(raw, 'base64url').toString('utf8');
  const split = text.indexOf('\r\n\r\n');
  const headerBlock = split >= 0 ? text.slice(0, split) : text;
  const bodyBlock = split >= 0 ? text.slice(split + 4) : '';
  // Unfold continuation lines, then split each header once on its colon.
  const headers = headerBlock
    .replace(/\r\n[ \t]+/g, ' ')
    .split(/\r\n/)
    .map((line) => {
      const colon = line.indexOf(':');
      return colon > 0 ? { name: line.slice(0, colon).trim(), value: line.slice(colon + 1).trim() } : null;
    })
    .filter((header): header is { name: string; value: string } => header !== null);

  const contentType = headers.find((header) => header.name.toLowerCase() === 'content-type')?.value ?? '';
  const boundary = /boundary="?([^";]+)"?/i.exec(contentType)?.[1];
  const payload = boundary
    ? {
        partId: '',
        mimeType: contentType.split(';')[0]?.trim() ?? 'multipart/mixed',
        headers,
        parts: splitParts(bodyBlock, boundary, ''),
      }
    : {
        partId: '',
        mimeType: contentType.split(';')[0]?.trim() || 'text/plain',
        headers,
        body: bodyFor(decodeBodyBlock(bodyBlock, headers)),
      };
  return { id, threadId: threadId ?? id, labelIds: ['DRAFT'], internalDate: String(Date.now()), payload };
}

/**
 * A raw message written from a part tree, for a draft a test planted without one: each leaf base64 under its own
 * headers, each multipart under a boundary of its own. Read back with `messageFromRaw`, it is the same tree.
 */
function rawFromPayload(part: unknown, attachments: Record<string, string> | undefined): string {
  const node = (part ?? {}) as {
    partId?: string;
    mimeType?: string;
    headers?: Array<{ name?: string; value?: string }>;
    body?: { data?: string; attachmentId?: string };
    parts?: unknown[];
  };
  const headers = (node.headers ?? []).filter(
    (header) => !/^content-(type|transfer-encoding)$/i.test(header.name ?? ''),
  );
  const lines = headers.map((header) => `${header.name}: ${header.value}`);
  if (node.parts && node.parts.length > 0) {
    const boundary = `fake_${(node.partId || 'root').replace(/\W/g, '_')}`;
    lines.push(`Content-Type: ${node.mimeType ?? 'multipart/mixed'}; boundary="${boundary}"`, '');
    for (const child of node.parts) lines.push(`--${boundary}`, rawFromPayload(child, attachments));
    lines.push(`--${boundary}--`, '');
    return lines.join('\r\n');
  }
  const type =
    (node.headers ?? []).find((header) => (header.name ?? '').toLowerCase() === 'content-type')?.value ??
    `${node.mimeType ?? 'text/plain'}; charset="UTF-8"`;
  const content = node.body?.data
    ? Buffer.from(node.body.data, 'base64url')
    : node.body?.attachmentId
      ? Buffer.from(attachments?.[node.body.attachmentId] ?? '')
      : Buffer.alloc(0);
  lines.push(`Content-Type: ${type}`, 'Content-Transfer-Encoding: base64', '');
  lines.push(...(content.toString('base64').match(/.{1,76}/g) ?? ['']), '');
  return lines.join('\r\n');
}

function bodyFor(content: Buffer): { size: number; data: string; attachmentId?: string } {
  return { size: content.length, data: content.toString('base64url') };
}

function headerLine(headers: Array<{ name: string; value: string }>, name: string): string {
  return headers.find((header) => header.name.toLowerCase() === name.toLowerCase())?.value ?? '';
}

/** Decodes one part's body according to its transfer encoding — quoted-printable, base64, or neither. */
function decodeBodyBlock(block: string, headers: Array<{ name: string; value: string }>): Buffer {
  const encoding = headerLine(headers, 'Content-Transfer-Encoding').toLowerCase();
  if (encoding === 'base64') return Buffer.from(block.replace(/\s+/g, ''), 'base64');
  if (encoding === 'quoted-printable') return Buffer.from(decodeQuotedPrintable(block.trimEnd()), 'utf8');
  return Buffer.from(block.trimEnd(), 'utf8');
}

/**
 * Splits a multipart body into the part tree Gmail returns.
 *
 * The fake used to flatten every draft into one text part, which meant a draft with an attachment read back without
 * it — and a test asserting that attachments survive an edit passed while the product dropped them. A fake that is
 * wrong in the same direction as the bug proves nothing.
 */
function splitParts(body: string, boundary: string, parentPartId: string): Array<Record<string, unknown>> {
  const sections = body.split(new RegExp(`--${boundary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(--)?\r?\n`));
  const parts: Array<Record<string, unknown>> = [];
  for (const section of sections.slice(1)) {
    if (!section || section === '--' || !section.trim()) continue;
    const split = section.indexOf('\r\n\r\n');
    if (split < 0) continue;
    const partHeaders = section
      .slice(0, split)
      .replace(/\r\n[ \t]+/g, ' ')
      .split(/\r\n/)
      .map((line) => {
        const colon = line.indexOf(':');
        return colon > 0 ? { name: line.slice(0, colon).trim(), value: line.slice(colon + 1).trim() } : null;
      })
      .filter((header): header is { name: string; value: string } => header !== null);
    const partBody = section.slice(split + 4);
    const partId = parentPartId ? `${parentPartId}.${parts.length}` : String(parts.length);
    const type = headerLine(partHeaders, 'Content-Type');
    const mimeType = type.split(';')[0]?.trim() || 'text/plain';
    const nested = /boundary="?([^";]+)"?/i.exec(type)?.[1];
    const disposition = headerLine(partHeaders, 'Content-Disposition');
    const filename = /filename="?([^";]+)"?/i.exec(`${disposition};${type}`)?.[1];

    if (nested) {
      parts.push({ partId, mimeType, headers: partHeaders, parts: splitParts(partBody, nested, partId) });
      continue;
    }
    const content = decodeBodyBlock(partBody, partHeaders);
    parts.push({
      partId,
      mimeType,
      filename: filename ?? '',
      headers: partHeaders,
      // An attachment is fetched by id, exactly as Gmail does it; the id encodes the bytes so the fetch can serve them.
      body: /attachment/i.test(disposition)
        ? { size: content.length, attachmentId: `att_${content.toString('base64url')}` }
        : bodyFor(content),
    });
  }
  return parts;
}

/** The draft stored under `id`, and only one stored there: an id such as `__proto__` names no draft, as at Gmail. */
function ownDraft(
  account: FakeAccount | undefined,
  id: string | undefined,
): NonNullable<FakeAccount['drafts']>[string] | undefined {
  const drafts = account?.drafts;
  return id !== undefined && drafts !== undefined && Object.hasOwn(drafts, id) ? drafts[id] : undefined;
}

/** An account's labels: whatever the test gave it, or the two every mailbox has. */
function labelsOf(account: FakeAccount | undefined): NonNullable<FakeAccount['labels']> {
  return (
    account?.labels ?? [
      { id: 'INBOX', name: 'INBOX', type: 'system', messagesTotal: 12, messagesUnread: 3 },
      { id: 'Label_1', name: 'Clients', type: 'user', messagesTotal: 4, messagesUnread: 0 },
    ]
  );
}

/** A partial-response selection (`fields`), parsed: each field kept, whole (`true`) or by its own selection. */
type Selection = Map<string, Selection | true>;

/**
 * Google's `fields` syntax, as much of it as this package sends: `a,b` several fields, `a/b` one inside another, `a(b,c)`
 * several inside one. A selection it cannot read is a test's mistake, so it throws rather than answering everything.
 */
function parseFields(text: string): Selection {
  let at = 0;
  const unreadable = () => new Error(`the fake cannot read the fields selection ${JSON.stringify(text)}`);
  // One field and what is kept inside it: `a`, `a/b…` or `a(…)`.
  const one = (into: Selection): void => {
    const start = at;
    while (at < text.length && !',/()'.includes(text[at] as string)) at++;
    const name = text.slice(start, at);
    if (name === '') throw unreadable();
    if (text[at] === '/') {
      at++;
      const inner: Selection = new Map();
      one(inner);
      into.set(name, inner);
    } else if (text[at] === '(') {
      at++;
      const inner = list();
      if (text[at] !== ')') throw unreadable();
      at++;
      into.set(name, inner);
    } else {
      into.set(name, true);
    }
  };
  const list = (): Selection => {
    const selection: Selection = new Map();
    one(selection);
    while (text[at] === ',') {
      at++;
      one(selection);
    }
    return selection;
  };
  const parsed = list();
  if (at !== text.length) throw unreadable();
  return parsed;
}

/** What a partial response leaves of a value: only the fields selected, at every depth, in arrays alike. */
function selectFields(value: unknown, selection: Selection): unknown {
  if (Array.isArray(value)) return value.map((item) => selectFields(item, selection));
  if (typeof value !== 'object' || value === null) return value;
  const object = value as Record<string, unknown>;
  const kept: Record<string, unknown> = {};
  for (const [name, inner] of selection) {
    if (!(name in object)) continue;
    kept[name] = inner === true ? object[name] : selectFields(object[name], inner);
  }
  return kept;
}

function withoutMetadataBodyBytes(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutMetadataBodyBytes);
  if (typeof value !== 'object' || value === null) return value;
  const object = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(object).flatMap(([key, child]) => {
      if (key === 'body' && typeof child === 'object' && child !== null && !Array.isArray(child)) {
        const body = Object.fromEntries(
          Object.entries(child as Record<string, unknown>).filter(([name]) => name !== 'data'),
        );
        return [[key, body]];
      }
      return [[key, withoutMetadataBodyBytes(child)]];
    }),
  );
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    request.on('data', (chunk) => {
      data += chunk;
    });
    request.on('end', () => resolve(data));
    request.on('error', reject);
  });
}

function json(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const text = JSON.stringify(body);
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers });
  response.end(text);
}

function base64url(value: object): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

/** An unsigned JWT: this package reads the claims of an ID token it received itself over TLS, and checks no signature. */
function idToken(claims: Record<string, unknown>): string {
  return `${base64url({ alg: 'none', typ: 'JWT' })}.${base64url(claims)}.`;
}

export async function startFakeGoogle(options: FakeGoogleOptions = {}): Promise<FakeGoogle> {
  const clientId = options.clientId ?? 'test-client.apps.googleusercontent.com';
  const clientSecret = options.clientSecret ?? 'test-client-secret-not-a-real-credential';
  const now = options.now ?? (() => Date.now());
  const accounts = new Map<string, FakeAccount>(
    (options.accounts ?? [{ sub: '10000000000000000001', email: 'jo@example.test' }]).map((a) => [a.sub, a]),
  );
  const codes = new Map<string, PendingCode>();
  const tokens = new Map<string, GrantedToken>();
  const access = new Map<string, { sub: string; scopes: string[]; expiresAt: number }>();
  const failures = new Map<
    string,
    Array<{ status: number; reason?: string | undefined; retryAfter?: string | undefined }>
  >();
  const requests: FakeGoogle['requests'] = [];
  let afterSend: FakeGoogle['afterSend'] = null;
  let beforeSend: FakeGoogle['beforeSend'] = null;
  let pageLimit: number | null = null;

  const fail = (
    path: string,
  ): { status: number; reason?: string | undefined; retryAfter?: string | undefined } | undefined =>
    failures.get(path)?.shift();
  const slow = new Map<string, SlowAnswer[]>();
  const holds = new Map<string, Array<{ arrived(): void; released: Promise<void> }>>();

  const accountOf = (request: IncomingMessage): { sub: string; scopes: string[] } | null => {
    const header = request.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    const granted = access.get(token);
    if (!granted || granted.expiresAt < now()) return null;
    return granted;
  };

  const server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      // PUT carries a body too — drafts are updated with one — and a route that never reads it silently stores an
      // empty message, which reads back as a draft the author never wrote.
      const body = request.method === 'POST' || request.method === 'PUT' ? await readBody(request) : '';
      // Built as entries, so a name a client sends — `__proto__` among them — is only ever a key of its own, never a
      // write through to what the record inherits. The last value of a name wins in `params`, as it always has.
      const form =
        body && (request.headers['content-type'] ?? '').includes('x-www-form-urlencoded')
          ? [...new URLSearchParams(body)]
          : [];
      const params: Record<string, string> = Object.fromEntries([...url.searchParams, ...form]);
      const repeated = new Map<string, string[]>();
      for (const [key, value] of url.searchParams) repeated.set(key, [...(repeated.get(key) ?? []), value]);
      const all: Record<string, string[]> = Object.fromEntries(repeated);
      requests.push({ method: request.method ?? 'GET', path: url.pathname, params, all });

      const hold = holds.get(url.pathname)?.shift();
      if (hold) {
        hold.arrived();
        await hold.released;
      }

      const forced = fail(url.pathname);
      if (forced) {
        if (forced.retryAfter) response.setHeader('retry-after', forced.retryAfter);
        json(response, forced.status, {
          error: {
            code: forced.status,
            message:
              forced.reason === 'accessNotConfigured'
                ? 'Gmail API has not been used in project 111 before or it is disabled. Enable it by visiting https://console.developers.google.com/apis/api/gmail.googleapis.com/overview?project=111 then retry.'
                : `forced ${forced.status}`,
            errors: forced.reason ? [{ reason: forced.reason }] : [],
            status: forced.reason,
          },
        });
        return;
      }

      const slowly = slow.get(url.pathname)?.shift();
      // Read, recorded, and never answered: the connection stays open until the client gives up or the fake closes.
      if (slowly?.kind === 'silent') return;
      if (slowly?.kind === 'paced') paceAnswer(response, slowly);

      // ---- OAuth ----------------------------------------------------------------
      if (url.pathname === '/token') {
        if (params.client_id !== clientId || params.client_secret !== clientSecret) {
          json(response, 401, { error: 'invalid_client', error_description: 'client not recognised' });
          return;
        }
        if (params.grant_type === 'authorization_code') {
          const pending = codes.get(params.code ?? '');
          if (!pending || pending.used) {
            json(response, 400, { error: 'invalid_grant', error_description: 'code already used' });
            return;
          }
          if (pending.codeChallenge) {
            const verifier = params.code_verifier ?? '';
            const challenge = createHash('sha256').update(verifier).digest('base64url');
            if (challenge !== pending.codeChallenge) {
              json(response, 400, { error: 'invalid_grant', error_description: 'PKCE verification failed' });
              return;
            }
          }
          if (params.redirect_uri !== pending.redirectUri) {
            json(response, 400, { error: 'redirect_uri_mismatch' });
            return;
          }
          pending.used = true;
          const account = accounts.get(pending.sub);
          const refreshToken = `rt_${randomBytes(12).toString('hex')}`;
          tokens.set(refreshToken, { refreshToken, sub: pending.sub, scopes: pending.scopes, revoked: false });
          const accessToken = `at_${randomBytes(12).toString('hex')}`;
          access.set(accessToken, { sub: pending.sub, scopes: pending.scopes, expiresAt: now() + 3600_000 });
          json(response, 200, {
            access_token: accessToken,
            refresh_token: refreshToken,
            expires_in: 3600,
            token_type: 'Bearer',
            scope: pending.scopes.join(' '),
            id_token: idToken({ sub: pending.sub, email: account?.email, email_verified: true }),
          });
          return;
        }
        if (params.grant_type === 'refresh_token') {
          const grant = tokens.get(params.refresh_token ?? '');
          if (!grant || grant.revoked) {
            json(response, 400, { error: 'invalid_grant', error_description: 'token revoked or expired' });
            return;
          }
          const accessToken = `at_${randomBytes(12).toString('hex')}`;
          access.set(accessToken, { sub: grant.sub, scopes: grant.scopes, expiresAt: now() + 3600_000 });
          json(response, 200, {
            access_token: accessToken,
            expires_in: 3600,
            token_type: 'Bearer',
            scope: grant.scopes.join(' '),
          });
          return;
        }
        json(response, 400, { error: 'unsupported_grant_type' });
        return;
      }

      if (url.pathname === '/revoke') {
        const grant = tokens.get(params.token ?? '');
        if (grant) grant.revoked = true;
        json(response, 200, {});
        return;
      }

      // ---- Gmail ----------------------------------------------------------------
      const granted = accountOf(request);
      if (!granted) {
        json(response, 401, {
          error: { code: 401, message: 'Invalid Credentials', errors: [{ reason: 'authError' }] },
        });
        return;
      }
      const account = accounts.get(granted.sub);
      const requires = (scope: string): boolean => granted.scopes.includes(scope);
      const readScopes = [
        'https://www.googleapis.com/auth/gmail.readonly',
        'https://www.googleapis.com/auth/gmail.modify',
      ];
      if (url.pathname.startsWith('/gmail/v1/') && !readScopes.some(requires)) {
        json(response, 403, {
          error: {
            code: 403,
            message: 'Request had insufficient authentication scopes.',
            status: 'PERMISSION_DENIED',
            errors: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }],
          },
        });
        return;
      }
      if (url.pathname === '/gmail/v1/users/me/profile') {
        json(response, 200, {
          emailAddress: account?.email,
          messagesTotal: account?.profile?.messagesTotal ?? 42,
          threadsTotal: account?.profile?.threadsTotal ?? 17,
          historyId: account?.profile?.historyId ?? '9001',
        });
        return;
      }
      if (url.pathname === '/gmail/v1/users/me/history' && request.method === 'GET') {
        const page = account?.history?.pages[params.pageToken ?? 'first'];
        if (!page) {
          json(response, 404, {
            error: { code: 404, message: 'Requested entity was not found.', errors: [{ reason: 'notFound' }] },
          });
          return;
        }
        json(response, 200, page);
        return;
      }
      if (url.pathname === '/gmail/v1/users/me/labels' && request.method === 'GET') {
        json(response, 200, { labels: labelsOf(account) });
        return;
      }
      // Listing: ids only, newest first, paged. `q` is recorded so a test can assert what was actually sent.
      if (url.pathname === '/gmail/v1/users/me/messages' || url.pathname === '/gmail/v1/users/me/threads') {
        const wantsThreads = url.pathname.endsWith('/threads');
        const all = Object.entries(account?.messages ?? {})
          .map(([messageId, value]) => ({ id: messageId, ...value }))
          .sort((a, b) => Number(b.internalDate ?? 0) - Number(a.internalDate ?? 0));
        const matching = all.filter((value) => matchesQuery(value, params.q ?? '', now()));
        const rows = wantsThreads
          ? [...new Map(matching.map((value) => [value.threadId ?? value.id, value])).values()]
          : matching;
        const pageSize = Math.max(1, Math.min(Number(params.maxResults ?? 25), pageLimit ?? Number.POSITIVE_INFINITY));
        const start = Number(params.pageToken ?? '0');
        const page = rows.slice(start, start + pageSize);
        const next = start + pageSize < rows.length ? String(start + pageSize) : undefined;
        json(response, 200, {
          [wantsThreads ? 'threads' : 'messages']: page.map((value) =>
            wantsThreads ? { id: value.threadId ?? value.id } : { id: value.id, threadId: value.threadId },
          ),
          ...(next ? { nextPageToken: next } : {}),
          resultSizeEstimate: rows.length,
        });
        return;
      }

      const attachment = /^\/gmail\/v1\/users\/me\/messages\/([^/]+)\/attachments\/([^/]+)$/.exec(url.pathname);
      if (attachment) {
        const attachmentId = decodeURIComponent(attachment[2] ?? '');
        // An id this fake minted while parsing a saved draft carries its own bytes, so a draft read back can be
        // fetched part by part exactly as Gmail allows.
        if (attachmentId.startsWith('att_')) {
          const content = Buffer.from(attachmentId.slice(4), 'base64url');
          json(response, 200, { size: content.length, data: content.toString('base64url') });
          return;
        }
        const bytes = account?.attachments?.[attachmentId];
        if (bytes === undefined) {
          json(response, 404, { error: { code: 404, message: 'Not Found', errors: [{ reason: 'notFound' }] } });
          return;
        }
        json(response, 200, { size: Buffer.byteLength(bytes), data: Buffer.from(bytes).toString('base64url') });
        return;
      }

      const thread = /^\/gmail\/v1\/users\/me\/threads\/([^/]+)$/.exec(url.pathname);
      if (thread) {
        const id = decodeURIComponent(thread[1] ?? '');
        const messages = Object.entries(account?.messages ?? {})
          .map(([messageId, value]) => ({ id: messageId, ...value }))
          .filter((value) => (value.threadId ?? '') === id);
        if (messages.length === 0) {
          json(response, 404, {
            error: { code: 404, message: 'Requested entity was not found.', errors: [{ reason: 'notFound' }] },
          });
          return;
        }
        /*
         * `format=metadata`, as Gmail answers it: no body and no parts, only the headers named — but each message's
         * labels and its `snippet`, its first words, all the same. A `fields` selection leaves only what it names.
         */
        if ((params.format ?? '') === 'metadata') {
          const named = new Set((all.metadataHeaders ?? []).map((name) => name.toLowerCase()));
          const answer = {
            id,
            messages: messages.map(({ id: messageId, threadId, labelIds, snippet, internalDate, payload }) => ({
              id: messageId,
              threadId,
              labelIds,
              snippet,
              internalDate,
              payload: {
                headers: (
                  (payload as { headers?: Array<{ name?: string; value?: string }> } | undefined)?.headers ?? []
                ).filter((header) => named.has((header.name ?? '').toLowerCase())),
              },
            })),
          };
          json(response, 200, params.fields === undefined ? answer : selectFields(answer, parseFields(params.fields)));
          return;
        }
        json(response, 200, { id, messages });
        return;
      }

      // `batchModify` sits at the same depth as a message id, so it is matched before this route, not by it.
      const message = /^\/gmail\/v1\/users\/me\/messages\/(?!batchModify$)([^/]+)$/.exec(url.pathname);
      if (message) {
        const id = decodeURIComponent(message[1] ?? '');
        const found = account?.messages?.[id];
        if (!found) {
          json(response, 404, {
            error: { code: 404, message: 'Requested entity was not found.', errors: [{ reason: 'notFound' }] },
          });
          return;
        }
        if ((params.format ?? '') === 'raw') {
          const headers = (
            (found.payload as { headers?: Array<{ name?: string; value?: string }> } | undefined)?.headers ?? []
          )
            .map((header) => `${header.name}: ${header.value}`)
            .join('\r\n');
          const raw = `${headers}\r\n\r\n${found.snippet ?? ''}`;
          json(response, 200, { id, threadId: found.threadId, raw: Buffer.from(raw).toString('base64url') });
          return;
        }
        json(
          response,
          200,
          params.fields === undefined ? { id, ...found } : { id, ...(withoutMetadataBodyBytes(found) as object) },
        );
        return;
      }

      if (url.pathname === '/gmail/v1/users/me/settings/sendAs') {
        json(response, 200, {
          sendAs: account?.sendAs ?? [
            {
              sendAsEmail: account?.email,
              displayName: 'Jo Example',
              isDefault: true,
              isPrimary: true,
              treatAsAlias: false,
              verificationStatus: 'accepted',
            },
          ],
        });
        return;
      }

      // ---- Organising -------------------------------------------------------------
      if (url.pathname === '/gmail/v1/users/me/messages/batchModify' && request.method === 'POST') {
        const parsed = JSON.parse(body || '{}') as {
          ids?: string[];
          addLabelIds?: string[];
          removeLabelIds?: string[];
        };
        for (const messageId of parsed.ids ?? []) {
          const message = account?.messages?.[messageId];
          if (!message) continue;
          const labels = new Set(message.labelIds ?? []);
          for (const label of parsed.removeLabelIds ?? []) labels.delete(label);
          for (const label of parsed.addLabelIds ?? []) labels.add(label);
          message.labelIds = [...labels];
        }
        json(response, 200, {});
        return;
      }
      const trashPath = /^\/gmail\/v1\/users\/me\/messages\/([^/]+)\/(trash|untrash)$/.exec(url.pathname);
      if (trashPath) {
        const message = account?.messages?.[decodeURIComponent(trashPath[1] ?? '')];
        if (!message) {
          json(response, 404, { error: { code: 404, message: 'Not Found', errors: [{ reason: 'notFound' }] } });
          return;
        }
        const labels = new Set(message.labelIds ?? []);
        if (trashPath[2] === 'trash') {
          labels.add('TRASH');
          labels.delete('INBOX');
        } else {
          labels.delete('TRASH');
          labels.add('INBOX');
        }
        message.labelIds = [...labels];
        json(response, 200, { id: message.id, labelIds: message.labelIds });
        return;
      }
      if (url.pathname === '/gmail/v1/users/me/labels' && request.method === 'POST') {
        const parsed = JSON.parse(body || '{}') as { name?: string };
        const id = `Label_${randomBytes(3).toString('hex')}`;
        if (account) {
          account.labels = [...labelsOf(account), { id, name: parsed.name ?? '', type: 'user' }];
        }
        json(response, 200, { id, name: parsed.name, type: 'user' });
        return;
      }

      // ---- Drafts ---------------------------------------------------------------
      // Gmail gives a draft's message a new id on every save; that is what lets an edit be detected later, so the
      // fake does the same rather than keeping one id.
      if (url.pathname === '/gmail/v1/users/me/drafts' && request.method === 'POST') {
        const parsed = JSON.parse(body || '{}') as { message?: { raw?: string; threadId?: string } };
        const draftId = `d_${randomBytes(6).toString('hex')}`;
        const messageId = `dm_${randomBytes(6).toString('hex')}`;
        const message = messageFromRaw(messageId, parsed.message?.raw ?? '', parsed.message?.threadId);
        if (account) {
          account.drafts = { ...(account.drafts ?? {}), [draftId]: { id: draftId, message, raw: parsed.message?.raw } };
        }
        json(response, 200, { id: draftId, message: { id: messageId, threadId: message.threadId } });
        return;
      }
      if (url.pathname === '/gmail/v1/users/me/drafts' && request.method === 'GET') {
        json(response, 200, {
          drafts: Object.values(account?.drafts ?? {}).map((draft) => ({
            id: draft.id,
            message: { id: draft.message.id },
          })),
        });
        return;
      }
      // Sending a draft: it leaves Drafts, gains SENT, and Gmail files it in the thread it was replying to.
      if (url.pathname === DRAFT_SEND_PATH && request.method === 'POST') {
        const parsed = JSON.parse(body || '{}') as { id?: string };
        const draft = ownDraft(account, parsed.id);
        if (!draft) {
          json(response, 404, { error: { code: 404, message: 'Not Found', errors: [{ reason: 'notFound' }] } });
          return;
        }
        const refusal = beforeSend?.(parsed.id ?? '');
        if (refusal) {
          json(response, refusal.status, refusal.body ?? {}, refusal.headers);
          return;
        }
        const message: FakeMessage = {
          ...draft.message,
          labelIds: [...(draft.message.labelIds ?? []).filter((label) => label !== 'DRAFT'), 'SENT'],
        };
        const messageId = message.id ?? `m_${randomBytes(6).toString('hex')}`;
        message.id = messageId;
        if (account) {
          account.messages = { ...(account.messages ?? {}), [messageId]: message };
          delete account.drafts?.[draft.id];
        }
        const answer = afterSend?.(message);
        if (answer?.drop) {
          request.socket.destroy();
          return;
        }
        if (answer) {
          json(response, answer.status, answer.body ?? {});
          return;
        }
        json(response, 200, { id: message.id, threadId: message.threadId, labelIds: message.labelIds });
        return;
      }

      const draftPath = /^\/gmail\/v1\/users\/me\/drafts\/([^/]+)$/.exec(url.pathname);
      if (draftPath) {
        const draftId = decodeURIComponent(draftPath[1] ?? '');
        const existing = ownDraft(account, draftId);
        if (!existing) {
          json(response, 404, { error: { code: 404, message: 'Not Found', errors: [{ reason: 'notFound' }] } });
          return;
        }
        if (request.method === 'DELETE') {
          if (account?.drafts) delete account.drafts[draftId];
          response.writeHead(204).end();
          return;
        }
        if (request.method === 'PUT') {
          const parsed = JSON.parse(body || '{}') as { message?: { raw?: string; threadId?: string } };
          const messageId = `dm_${randomBytes(6).toString('hex')}`;
          const message = messageFromRaw(messageId, parsed.message?.raw ?? '', parsed.message?.threadId);
          if (account?.drafts) account.drafts[draftId] = { id: draftId, message, raw: parsed.message?.raw };
          json(response, 200, { id: draftId, message: { id: messageId, threadId: message.threadId } });
          return;
        }
        // The draft as it is stored, its bytes as the client saved them: what a header-only rewrite starts from.
        if ((params.format ?? '') === 'raw') {
          const raw =
            existing.raw ??
            Buffer.from(rawFromPayload(existing.message.payload, account?.attachments), 'utf8').toString('base64url');
          json(response, 200, {
            id: draftId,
            message: { id: existing.message.id, threadId: existing.message.threadId, raw },
          });
          return;
        }
        json(response, 200, { id: draftId, message: existing.message });
        return;
      }

      // ---- People ---------------------------------------------------------------
      if (url.pathname === '/v1/people:searchContacts' || url.pathname === '/v1/otherContacts:search') {
        const saved = url.pathname.endsWith('searchContacts');
        const needle = (params.query ?? '').toLowerCase();
        const people = (saved ? account?.contacts : account?.otherContacts) ?? [];
        json(response, 200, {
          results: people
            .filter(
              (person) =>
                person.email.toLowerCase().includes(needle) || (person.name ?? '').toLowerCase().includes(needle),
            )
            .map((person) => ({
              person: {
                names: person.name ? [{ displayName: person.name }] : [],
                emailAddresses: [{ value: person.email }],
              },
            })),
        });
        return;
      }

      json(response, 404, { error: { code: 404, message: `no fake handler for ${url.pathname}` } });
    })().catch((error) => {
      json(response, 500, { error: { code: 500, message: String(error) } });
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const url = `http://127.0.0.1:${port}`;

  return {
    url,
    server,
    requests,
    accounts,
    tokens,
    get afterSend() {
      return afterSend;
    },
    get beforeSend() {
      return beforeSend;
    },
    set beforeSend(value) {
      beforeSend = value;
    },
    set afterSend(value) {
      afterSend = value;
    },
    get pageLimit() {
      return pageLimit;
    },
    set pageLimit(value) {
      pageLimit = value;
    },
    failNext(path, times, status, reason, retryAfter) {
      const list = failures.get(path) ?? [];
      for (let i = 0; i < times; i++) list.push({ status, reason, retryAfter });
      failures.set(path, list);
    },
    slowNext(path, answer) {
      slow.set(path, [...(slow.get(path) ?? []), answer]);
    },
    holdNext(path) {
      let arrived!: () => void;
      let release!: () => void;
      const reached = new Promise<void>((settle) => {
        arrived = settle;
      });
      const released = new Promise<void>((settle) => {
        release = settle;
      });
      holds.set(path, [...(holds.get(path) ?? []), { arrived, released }]);
      return { reached, release };
    },
    revoke(refreshToken) {
      const grant = tokens.get(refreshToken);
      if (grant) grant.revoked = true;
    },
    consent(authUrl, consentOptions = {}) {
      const parsed = new URL(authUrl);
      const redirectUri = parsed.searchParams.get('redirect_uri') ?? '';
      const state = parsed.searchParams.get('state') ?? '';
      const redirect = new URL(redirectUri);
      if (consentOptions.deny) {
        redirect.searchParams.set('error', consentOptions.deny);
        redirect.searchParams.set('state', state);
        return redirect.toString();
      }
      const hint = parsed.searchParams.get('login_hint');
      const chosen =
        consentOptions.sub ??
        [...accounts.values()].find((a) => hint && a.email.toLowerCase() === hint.toLowerCase())?.sub ??
        [...accounts.keys()][0];
      if (chosen === undefined) throw new Error('the fake Google server has no accounts');
      const asked = (parsed.searchParams.get('scope') ?? '').split(' ').filter(Boolean);
      const code = `ac_${randomBytes(12).toString('hex')}`;
      codes.set(code, {
        code,
        sub: chosen,
        scopes: accounts.get(chosen)?.grantScopes ?? asked,
        codeChallenge: parsed.searchParams.get('code_challenge'),
        redirectUri,
        used: false,
      });
      redirect.searchParams.set('code', code);
      redirect.searchParams.set('state', state);
      return redirect.toString();
    },
    async close() {
      // A connection held open by a slow answer would otherwise keep `close` waiting for as long as it stayed open.
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    },
  };
}
