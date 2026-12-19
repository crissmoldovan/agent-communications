/**
 * Every failure a user or an agent can act on carries a specific, stable code from this registry, a message, an
 * optional one-line hint and structured `details`. The code decides the process exit status; agents and skills branch
 * on the code, humans read the message. Exit statuses follow BSD sysexits where one fits; 10 is ours.
 *
 * 11 was ours too, for a command the daily update check stopped (design 2026-09-28). Nothing is stopped for being behind
 * any more (design 2026-10-16, U1), so `UPDATE_REQUIRED` and 11 are retired: a client that still sees one is talking to
 * a server older than 0.20.0.
 */
export const EXIT_CODES = {
  OK: 0,
  UNEXPECTED: 1,
  APPROVAL: 10,
  USAGE: 64,
  BAD_DATA: 65,
  NOT_FOUND: 66,
  UNAVAILABLE: 69,
  TRANSIENT: 75,
  AUTH: 77,
  CONFIG: 78,
} as const;

export interface ErrorSpec {
  exit: number;
  retryable: boolean;
  summary: string;
}

export type ErrorCode =
  | 'UNEXPECTED'
  | 'APPROVAL_REQUIRED'
  | 'APPROVAL_PENDING'
  | 'APPROVAL_EXPIRED'
  | 'APPROVAL_VOID'
  | 'SEND_OUTCOME_UNKNOWN'
  | 'SEND_REFUSED'
  | 'POLICY_NEVER'
  | 'ACT_NOT_ALLOWED'
  | 'STANDING_REFUSED'
  | 'STANDING_LIMIT'
  | 'TAKE_REQUIRED'
  | 'TAKEN_ELSEWHERE'
  | 'TAKE_UNREADABLE'
  | 'RATE_CAPPED'
  | 'UNSENDABLE_HTML'
  | 'LOOSENING_REFUSED'
  | 'NEEDS_NEWER_RELEASE'
  | 'USAGE'
  | 'CURSOR_MISMATCH'
  | 'BAD_DATA'
  | 'CONFLICT'
  | 'KEPT_APART'
  | 'REPLY_INVALID'
  | 'NOT_FOUND'
  | 'PROVIDER_UNAVAILABLE'
  | 'SOURCE_UNAVAILABLE'
  | 'SECRET_STORE_UNAVAILABLE'
  | 'TRANSIENT'
  | 'KEYCHAIN_APPROVAL_PENDING'
  | 'LOCK_TIMEOUT'
  | 'AUTH_REQUIRED'
  | 'SCOPE_MISSING'
  | 'WHATSAPP_VISIBILITY_SEAM_REQUIRED'
  | 'CONFIG';

export const ERROR_REGISTRY: Readonly<Record<ErrorCode, ErrorSpec>> = {
  UNEXPECTED: { exit: EXIT_CODES.UNEXPECTED, retryable: false, summary: 'an unexpected internal error' },
  APPROVAL_REQUIRED: {
    exit: EXIT_CODES.APPROVAL,
    retryable: false,
    summary: 'sending needs an approval it does not have',
  },
  APPROVAL_PENDING: {
    exit: EXIT_CODES.APPROVAL,
    retryable: true,
    summary: 'waiting for a human approval outside the chat',
  },
  APPROVAL_EXPIRED: {
    exit: EXIT_CODES.APPROVAL,
    retryable: false,
    summary: 'the approval window passed; prepare again',
  },
  APPROVAL_VOID: { exit: EXIT_CODES.APPROVAL, retryable: false, summary: 'the approval was voided; prepare again' },
  /*
   * Its own code, so nobody follows APPROVAL_VOID's "prepare again" after a send that may have gone out (design
   * 2026-10-05 §D2): the provider's answer was lost, or the claimant's lease ran out before it recorded one.
   */
  SEND_OUTCOME_UNKNOWN: {
    exit: EXIT_CODES.APPROVAL,
    retryable: false,
    summary: 'the send outcome is unknown; check before sending again',
  },
  SEND_REFUSED: {
    exit: EXIT_CODES.APPROVAL,
    retryable: false,
    summary: 'a send was attempted outside the one approved path',
  },
  POLICY_NEVER: { exit: EXIT_CODES.APPROVAL, retryable: false, summary: 'sending is turned off for this inbox' },
  /*
   * A behaviour rule (design 2026-10-19-agent-behaviour-rules, B4) does not allow this act — a post, a reply, a reaction,
   * an edit, a deletion, a file or a send — where it would land. Refused at prepare, before any preview or approval,
   * and again at send if the rule was tightened after the yes. The refusal class of POLICY_NEVER: nothing to retry, and
   * the rule is the person's to change.
   */
  ACT_NOT_ALLOWED: {
    exit: EXIT_CODES.APPROVAL,
    retryable: false,
    summary: 'a behaviour rule does not allow this act here',
  },
  /*
   * A standing approval (design 2026-10-19-standing-approvals, S4, S5, S7) does not cover this act: the message is not
   * fresh, not the newest, not from a person, or the place, the sharing or the identity is not what it allows.
   * `details.reason` says which. Nothing was sent; the agent stops and asks the person, and never retries.
   */
  STANDING_REFUSED: {
    exit: EXIT_CODES.APPROVAL,
    retryable: false,
    summary: 'this standing approval does not cover this act',
  },
  /*
   * A standing approval's limit is reached (S6): `details.limit` (perThread, perHour, perDay or perSender), `details.allowed` and
   * `details.freesAt`. Never queued, and not retryable: the agent asks the person instead.
   */
  STANDING_LIMIT: {
    exit: EXIT_CODES.APPROVAL,
    retryable: false,
    summary: "a standing approval's limit is reached",
  },
  /*
   * Taking messages (design 2026-10-26-taking-messages, §6): the account asks a session to take a message before it
   * acts on it, and this session has not — `details.reason` is `NOT_TAKEN`, with the act and the message. Refused at
   * prepare, before any preview or approval, and again at the claim. Not retryable: the session takes the message
   * first, if it is its own, or leaves it.
   */
  TAKE_REQUIRED: {
    exit: EXIT_CODES.APPROVAL,
    retryable: false,
    summary: 'this account asks a session to take a message before acting on it',
  },
  /*
   * Another session has the message (§6, T7): `details.reason` is `HELD`, `OFFERED` (with `until`), `DONE` or `PERSON`.
   * It never names the other session. Not retryable: the agent leaves it, and the person can give it to this session.
   */
  TAKEN_ELSEWHERE: {
    exit: EXIT_CODES.APPROVAL,
    retryable: false,
    summary: 'another session, or the person, has this message',
  },
  /*
   * The record of who has this message could not be read, or locked (workspaces, security review F9): nobody can say who
   * has it, so an act on it is refused, and this says that and no more. It does not say another session has it. Not
   * retryable: `doctor` names the record, and the person clears it or acts on the message themselves.
   */
  TAKE_UNREADABLE: {
    exit: EXIT_CODES.APPROVAL,
    retryable: false,
    summary: 'the record of who has this message could not be read',
  },
  RATE_CAPPED: { exit: EXIT_CODES.APPROVAL, retryable: true, summary: 'the send limit for this inbox is reached' },
  UNSENDABLE_HTML: { exit: EXIT_CODES.APPROVAL, retryable: false, summary: 'the draft has HTML an agent may not send' },
  LOOSENING_REFUSED: {
    exit: EXIT_CODES.APPROVAL,
    retryable: false,
    summary: 'a safety setting can only be loosened by a person',
  },
  /*
   * A document this release is too old to read in full: an organisation profile carrying an extension it must refuse
   * unless it understands it, or a later profile version (design 2026-10-19, X3). Nothing was changed, and nothing else
   * is stopped — the person updates, then runs the command again. Its own code, so an agent branches on "update first"
   * rather than on BAD_DATA's "ask for another"; exit 1, as the design gives it.
   */
  NEEDS_NEWER_RELEASE: {
    exit: EXIT_CODES.UNEXPECTED,
    retryable: false,
    summary: 'this needs a later agent-communications; update first, then run it again',
  },
  USAGE: { exit: EXIT_CODES.USAGE, retryable: false, summary: 'the command or arguments are wrong' },
  CURSOR_MISMATCH: { exit: EXIT_CODES.USAGE, retryable: false, summary: 'the cursor belongs to a different query' },
  BAD_DATA: { exit: EXIT_CODES.BAD_DATA, retryable: false, summary: 'the input is not acceptable' },
  /*
   * What was asked would contradict what the person already said in their own store (discover people design §5, §8): a
   * handle another person holds, or two handles they keep apart. `details.reason` says which — `HANDLE_TAKEN` or
   * `KEPT_APART` — with what it is about. Nothing was written; the person decides, not a retry.
   */
  CONFLICT: {
    exit: EXIT_CODES.BAD_DATA,
    retryable: false,
    summary: 'this contradicts what the person already kept',
  },
  /*
   * Joining two people the person said, of some of their handles, are not one person (discover people design §5.4): the
   * join asks first. `details.count` says how many pairs it would forget; the person joins anyway with `search link
   * --forget-apart`, which forgets them. Nothing was written. Not retryable: the person decides.
   */
  KEPT_APART: {
    exit: EXIT_CODES.BAD_DATA,
    retryable: false,
    summary: 'the person keeps some of these handles apart',
  },
  REPLY_INVALID: { exit: EXIT_CODES.BAD_DATA, retryable: false, summary: 'the reply would not thread correctly' },
  NOT_FOUND: { exit: EXIT_CODES.NOT_FOUND, retryable: false, summary: 'not found' },
  PROVIDER_UNAVAILABLE: { exit: EXIT_CODES.UNAVAILABLE, retryable: true, summary: 'the mail provider is unavailable' },
  SOURCE_UNAVAILABLE: {
    exit: EXIT_CODES.UNAVAILABLE,
    retryable: false,
    summary: 'the selected local event source is unavailable',
  },
  SECRET_STORE_UNAVAILABLE: {
    exit: EXIT_CODES.UNAVAILABLE,
    retryable: false,
    summary: 'the secret store cannot be used',
  },
  TRANSIENT: { exit: EXIT_CODES.TRANSIENT, retryable: true, summary: 'a temporary failure; retry later' },
  KEYCHAIN_APPROVAL_PENDING: {
    exit: EXIT_CODES.TRANSIENT,
    retryable: true,
    summary: 'the system keychain is waiting for a person',
  },
  LOCK_TIMEOUT: { exit: EXIT_CODES.TRANSIENT, retryable: true, summary: 'another process is busy with the same file' },
  AUTH_REQUIRED: { exit: EXIT_CODES.AUTH, retryable: false, summary: 'the inbox must be authorised again' },
  SCOPE_MISSING: { exit: EXIT_CODES.AUTH, retryable: false, summary: 'the inbox was not granted this permission' },
  WHATSAPP_VISIBILITY_SEAM_REQUIRED: {
    exit: EXIT_CODES.CONFIG,
    retryable: false,
    summary: 'the WhatsApp event visibility fence is unavailable',
  },
  CONFIG: { exit: EXIT_CODES.CONFIG, retryable: false, summary: 'a configuration problem' },
};

export interface CommsErrorOptions {
  hint?: string;
  details?: Record<string, unknown>;
  cause?: unknown;
}

export class CommsError extends Error {
  readonly code: ErrorCode;
  readonly hint: string | undefined;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: ErrorCode, message: string, options: CommsErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'CommsError';
    this.code = code;
    this.hint = options.hint;
    this.details = options.details;
  }

  get exitCode(): number {
    return ERROR_REGISTRY[this.code].exit;
  }

  get retryable(): boolean {
    return ERROR_REGISTRY[this.code].retryable;
  }
}

export function isCommsError(value: unknown): value is CommsError {
  return value instanceof CommsError;
}

/** Wraps anything thrown into a CommsError without leaking internals: unknown errors keep only their message. */
export function toCommsError(value: unknown): CommsError {
  if (isCommsError(value)) return value;
  const message = value instanceof Error ? value.message : String(value);
  return new CommsError('UNEXPECTED', message, { cause: value });
}
