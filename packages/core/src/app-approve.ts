import { kindOf } from './approval-stored.ts';
import type { ApprovalKind } from './approvals.ts';
import { type AppOriginCheck, touchedFolders } from './change-flow.ts';
import { beginChangeApproval, finishChangeApproval, revokeChange } from './changes.ts';
import { agentMarker } from './cli-runtime.ts';
import type { Core } from './core.ts';
import {
  type AppApprover,
  appApproverOf,
  appsThatMay,
  type DesktopOrigin,
  desktopAppOrigin,
  SESSION_BOARD_REFUSED,
  sessionBoardMayNot,
} from './desktop-origin.ts';
import { CommsError, toCommsError } from './errors.ts';
import { handoffSentence } from './handoff-text.ts';
import { requireHandoffs } from './handoffs.ts';
import { APPROVAL_ID_PATTERN } from './ids.ts';
import { MCP_SERVER_MARKER, mcpServerOf } from './mcp-marker.ts';
import { truncateDisplay } from './render.ts';
import { answerDownloadInForm, downloadQuestionForApp, type SaveOption } from './save-destination.ts';
import { beginStandingInApp, finishStandingInApp } from './standing-flow.ts';
import { newBoundary, wrapUntrusted } from './untrusted.ts';

/**
 * An approval an agent prepared, approved in the desktop app (0.37.0, screens rework §8, desktop design DA18).
 *
 * Until now a send, a download's question, a change an agent prepared and a standing approval waited for the person at
 * a terminal: `approve <id>` printed the preview, and they typed its code back. On a Mac the app now does the same in
 * two steps, each a run of that same `approve` the app itself starts:
 *
 * 1. `approve <id> --app-show` reads the approval back — the send's message from where it is kept (a Gmail draft, the
 *    record), the change, the question — renders the preview the terminal would print, and issues the code, as the
 *    terminal does. The answer carries the record's digest, which binds what was shown.
 * 2. `approve <id> --app-answer <digest>` takes the person's code (or, for a download's question, where they chose) on
 *    stdin, and approves it through the same function the terminal uses, recorded `approvedVia: 'app'`, only when the
 *    digest is the record's: what the person read is what they approve. Every check the terminal's approval makes is
 *    made again here — the draft read again, the rules as they are now, three wrong codes void it.
 *
 * Who may: the person, in the Agent Comms app — on macOS a process the app itself started, its running code checked by
 * codesign (`desktopAppOrigin`) — or, from 0.39.0, in the Session Board app, for a caller that says it takes it
 * (`acceptSessionBoard`): a send, a change and a standing approval, each shown there and answered with its code. A
 * download's question, which has no code, is shown to it and answered only by Agent Comms' own app; a secret
 * (`secretFromApp`) is never taken from it. The audit and the approval's record say which app it was (`approvedBy`).
 * Refused, and audited, under an agent's marker and inside an MCP server's process before anything is read, and where
 * nothing attests the app (Windows and Linux), where the person approves at their terminal as before. A speed bump
 * against agents, as the terminal's own check is, not a boundary against code running as the person. No MCP tool reaches
 * either step. Approving sends nothing: the agent that prepared it sends it, as after a
 * terminal's approval.
 */

/** The person's answer, as the app hands it on stdin: a code, or where a download's files go. */
export type AppAnswer =
  | { readonly code: string }
  | { readonly choice: 'downloads' | 'current' }
  | { readonly choice: 'other'; readonly folder: string };

/**
 * A send's own approval, as its channel reads its message again and approves it — the same two functions its terminal
 * `approve` runs. Core has none: a send is approved through its channel's CLI.
 */
export interface SendInApp {
  /**
   * Reads the message again, renders the preview, and issues the code (the channel's `beginApproval`); `where` is the
   * conversation's name as the channel shows it (Slack's `#channel`, or a person's name for a direct message), when it
   * has one: for the words macOS shows, never its id.
   */
  begin(
    approvalId: string,
  ): Promise<{ readonly preview: string; readonly challenge: string; readonly where?: string | null | undefined }>;
  /** Reads the message again and approves it with the code, `approvedVia: 'app'` (the channel's `finishApproval`). */
  finish(approvalId: string, code: string, approvedBy: AppApprover): Promise<unknown>;
}

export interface AppApproveOptions {
  readonly env: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform | undefined;
  /** Where the command came from (`desktopAppOrigin`); injected by tests only, which cannot be the signed app. */
  readonly appOrigin?: AppOriginCheck | undefined;
  /**
   * Session Board's app is taken too, for an approval it shows the person (0.39.0). Each CLI's `approve` says it; left
   * out, only Agent Comms' own app is, so a caller that has not thought of it is closed to Session Board.
   */
  readonly acceptSessionBoard?: true | undefined;
  /** The CLI's own channel, as its audit lines name it: `core`, `gmail`, `slack`, `resend`. */
  readonly channel: string;
  /** A send's approval, as this channel makes it; left out by core, whose CLI approves no send. */
  readonly send?: SendInApp | undefined;
}

/** What the app shows the person: read back by the CLI, never anything the window said. */
export interface AppApprovalShown {
  readonly approvalId: string;
  readonly kind: 'send' | 'download' | 'change' | 'standing';
  /** The record's `contentDigest`: the app's answer carries it back, and nothing else is approved. */
  readonly digest: string;
  /** The preview the terminal prints, whole, inside the untrusted-content envelope: shown as text, never as markup. */
  readonly preview: string;
  /**
   * The code the approval is answered with; a download's question has none. For the app's own side alone: the desktop
   * app keeps it in Rust and answers with it only after macOS has confirmed the device's owner is there (DA18, after
   * the security review of phase 7a, MED-1); its window never receives it.
   */
  readonly challenge: string | null;
  /** A download's question: the places it offers, each with why it is not offered. Empty for every other kind. */
  readonly places: readonly SaveOption[];
  /**
   * What the approval is about, from its record, for the words macOS shows when it asks for the device's owner: where
   * it goes (a send's recipients or conversation), its one line (a change's, a standing approval's or a question's
   * summary, a send's subject), a question's file names, and a Slack act's conversation by the name Slack gives it
   * (`where`, null when it has none, as a reaction's screen asks Slack nothing). Each inside the untrusted-content
   * envelope: an agent or a sender chose them.
   */
  readonly about: {
    readonly to: readonly string[];
    readonly subject: string | null;
    readonly files: readonly string[];
    readonly where: string | null;
  };
}

export interface AppApprovalAnswered {
  readonly approvalId: string;
  readonly kind: 'send' | 'download' | 'change' | 'standing';
  readonly state: 'approved';
}

/** The longest answer read from stdin: a code is four letters, a folder a path. */
const ANSWER_LIMIT = 8192;

/** A digest the app carries back: a SHA-256, as a record keeps it. */
const DIGEST = /^[0-9a-f]{64}$/;

/** The kinds the app approves here. A disclosure is the event service's, approved through its own app path. */
type InAppKind = AppApprovalShown['kind'];

/**
 * Checks, before anything of the approval is read, that the person's app started this: no agent's marker, no MCP
 * server's process, and on macOS Agent Comms' own running code, or Session Board's where the caller takes it. A refusal
 * is audited, as a change's is, and thrown.
 */
async function attestedApp(
  core: Core,
  approvalId: string,
  options: AppApproveOptions & { readonly operation?: string | undefined; readonly hint?: string | undefined },
): Promise<AppApprover> {
  const apps = appsThatMay(options);
  let refusedAs: 'desktop-app (unattested)' | undefined;
  let origin: DesktopOrigin = { ok: false, reason: 'not-checked' };
  try {
    const marker = agentMarker(options.env);
    if (marker !== null) {
      throw new CommsError('APPROVAL_REQUIRED', 'only a person can approve in the app, not an agent', {
        hint: `Ask the person to approve it in ${apps}, or at their own terminal.`,
        details: { reason: 'AGENT_MARKER', marker },
      });
    }
    if (mcpServerOf(options.env) !== undefined) {
      throw new CommsError(
        'APPROVAL_REQUIRED',
        "only a person can approve in the app, and an MCP server's process is not the app",
        { details: { reason: 'MCP_SERVER_PROCESS', marker: MCP_SERVER_MARKER } },
      );
    }
    origin = await (options.appOrigin ?? desktopAppOrigin)({
      configDir: core.paths.configDir,
      folders: touchedFolders(core, options.env, undefined),
      ...(options.acceptSessionBoard === true ? { acceptSessionBoard: true } : {}),
    });
    if (!origin.ok && origin.reason === 'unattested-platform') {
      refusedAs = 'desktop-app (unattested)';
      throw new CommsError(
        'APPROVAL_REQUIRED',
        'nothing on this platform attests that the Agent Comms app started this, so approve it at your terminal',
        {
          hint: options.hint ?? atYourTerminal(core, approvalId, options.platform),
          details: { reason: 'ORIGIN_UNATTESTED' },
        },
      );
    }
    if (!origin.ok && origin.reason === 'check-timed-out') {
      throw new CommsError(
        'TRANSIENT',
        `this Mac was too busy to check in time that ${apps} started this, so nothing was approved`,
        { hint: 'Try again in a moment.', details: { reason: origin.reason } },
      );
    }
    if (!origin.ok) {
      throw new CommsError(
        'APPROVAL_REQUIRED',
        options.operation === undefined
          ? `only ${apps} can approve in the app, and this was not started by ${options.acceptSessionBoard === true ? 'either' : 'it'}${sessionBoardMayNot(origin)}`
          : `only ${apps} can hand this in, and this was not started by it${sessionBoardMayNot(origin)}`,
        {
          hint:
            options.operation === undefined
              ? `Approve it in ${apps}, or at your own terminal.`
              : `Do it in ${apps}, or at your own terminal.`,
          details: { reason: origin.reason, ...(origin.outside === undefined ? {} : { outside: origin.outside }) },
        },
      );
    }
  } catch (error) {
    await audit(core, approvalId, options, {
      outcome: 'refused',
      reason: withWhy(error),
      operation: options.operation,
      ...(refusedAs === undefined ? {} : { approvedBy: refusedAs }),
    });
    throw error;
  }
  if (!origin.ok) throw new CommsError('APPROVAL_REQUIRED', `only ${apps} can approve in the app`);
  return appApproverOf(origin);
}

/** Where nothing attests the app: the same `approve`, at the person's own terminal, where they type its code. */
function atYourTerminal(core: Core, approvalId: string, platform: NodeJS.Platform | undefined): string {
  const instead = 'In the app, press Approve in Terminal; or run approve with this id at your own terminal.';
  try {
    return handoffSentence(
      requireHandoffs(core, platform).own(['approve', approvalId]),
      (command) => `In the app, press Approve in Terminal; or run ${command} at your own terminal.`,
      { instead },
    );
  } catch {
    return instead;
  }
}

/** A refusal's message, and why in a word, as its audit line records it. */
function withWhy(error: unknown): string {
  const refusal = toCommsError(error);
  const details = refusal.details ?? {};
  const why = [details.marker === undefined ? undefined : `marker ${String(details.marker)}`, details.reason]
    .filter((part) => part !== undefined)
    .map(String)
    .join(': ');
  return why === '' ? refusal.message : `${refusal.message} (${why})`;
}

/** One audit line for a step in the app: ids and words of this package's only, never a sender's. */
async function audit(
  core: Core,
  approvalId: string,
  options: AppApproveOptions,
  entry: {
    readonly outcome: 'ok' | 'refused';
    readonly reason: string;
    readonly approvedBy?: AppApprover | 'desktop-app (unattested)' | undefined;
    readonly kind?: ApprovalKind | undefined;
    readonly operation?: string | undefined;
  },
): Promise<void> {
  await core.audit
    .append({
      inboxId: '',
      operation: entry.operation ?? 'approval.app',
      outcome: entry.outcome,
      surface: entry.approvedBy === undefined || entry.approvedBy === 'desktop-app (unattested)' ? 'cli' : 'app',
      ...(approvalId === '' ? {} : { approvalId }),
      ids: { channel: options.channel, ...(entry.kind === undefined ? {} : { kind: entry.kind }) },
      reason: truncateDisplay(entry.reason, 300),
      ...(entry.approvedBy === undefined ? {} : { approvedBy: entry.approvedBy }),
    })
    .catch(() => undefined);
}

/**
 * The approval's kind, from a record that verifies, for the kinds the app approves here; anything else is the one
 * `NOT_FOUND` an id nobody prepared is, or a refusal for what it is.
 */
async function inAppKind(core: Core, approvalId: string, options: AppApproveOptions): Promise<InAppKind> {
  if (!APPROVAL_ID_PATTERN.test(approvalId)) {
    throw new CommsError('USAGE', 'that is not an approval id', { details: { approvalId } });
  }
  const stored = await core.approvals.get(approvalId);
  const kind = kindOf(stored);
  if (kind === 'send') {
    if (options.send === undefined) {
      throw new CommsError('USAGE', "a send is approved in the app through its channel's own approve", {
        details: { approvalId, kind },
      });
    }
    return kind;
  }
  if (kind === 'download' || kind === 'change' || kind === 'standing') return kind;
  throw new CommsError('NOT_FOUND', `no approval ${approvalId} the app can approve here`, {
    hint: 'Read the approvals again: it may have been answered, or have ended.',
    details: { approvalId },
  });
}

/** The record's `contentDigest`, read again: what binds what the app showed to what it approves. */
async function recordDigest(core: Core, approvalId: string): Promise<string> {
  const stored = await core.approvals.get(approvalId);
  if (stored === null || stored.form !== 'v2') {
    throw new CommsError('NOT_FOUND', `no approval ${approvalId} the app can approve here`, {
      details: { approvalId },
    });
  }
  return stored.record.contentDigest;
}

/** What the approval is about, from its record, each string inside one envelope (`AppApprovalShown.about`). */
async function aboutOf(
  core: Core,
  approvalId: string,
  where: string | null = null,
): Promise<AppApprovalShown['about']> {
  const stored = await core.approvals.get(approvalId);
  const record = stored !== null && stored.form === 'v2' ? stored.record : null;
  const boundary = newBoundary();
  const wrap = (text: string, field: string) => wrapUntrusted(text, { field }, boundary);
  const subject = record?.expect?.subject;
  return {
    to: (record?.expect?.to ?? []).slice(0, 20).map((to) => wrap(to, 'to')),
    subject: subject === undefined || subject === '' ? null : wrap(subject, 'subject'),
    files: (record?.download?.names ?? []).slice(0, 20).map((name) => wrap(name, 'filename')),
    where: where === null || where === '' ? null : wrap(where, 'where'),
  };
}

/** The preview, whole, inside the envelope: it holds what a sender wrote, quoted in a reply or named in a file. */
function enveloped(preview: string): string {
  return wrapUntrusted(preview, { field: 'preview' });
}

/**
 * Step one: the approval read back and its preview rendered, as `approve` prints it at a terminal, with its code
 * issued. Only in a process the app started.
 */
export async function showInApp(core: Core, approvalId: string, options: AppApproveOptions): Promise<AppApprovalShown> {
  const approvedBy = await attestedApp(core, approvalId, options);
  const kind = await inAppKind(core, approvalId, options);
  try {
    if (kind === 'download') {
      const question = await downloadQuestionForApp(core, approvalId, options.env);
      await audit(core, approvalId, options, { outcome: 'ok', reason: 'shown in the app', approvedBy, kind });
      return {
        approvalId,
        kind,
        digest: question.digest,
        preview: enveloped(question.text),
        challenge: null,
        places: question.places,
        about: await aboutOf(core, approvalId),
      };
    }
    // A change an agent prepared: its preview rendered from the record, believed only once it reproduces its digest.
    // A standing approval: its preview from the record, as the terminal shows it (S8).
    const prompt =
      kind === 'change'
        ? await beginChangeApproval(core, approvalId, { surface: 'app', platform: options.platform })
        : kind === 'standing'
          ? await beginStandingInApp(core, approvalId, options.platform)
          : await (options.send as SendInApp).begin(approvalId);
    // Read after the message was: a begin that found the draft changed voided the record before this.
    const digest = await recordDigest(core, approvalId);
    await audit(core, approvalId, options, { outcome: 'ok', reason: 'shown in the app', approvedBy, kind });
    return {
      approvalId,
      kind,
      digest,
      preview: enveloped(prompt.preview),
      challenge: prompt.challenge,
      places: [],
      about: await aboutOf(core, approvalId, 'where' in prompt ? (prompt.where ?? null) : null),
    };
  } catch (error) {
    await audit(core, approvalId, options, { outcome: 'refused', reason: withWhy(error), approvedBy, kind });
    throw error;
  }
}

/**
 * Step two: the person's answer, for exactly the approval the app showed. A digest that is not the record's voids it —
 * what the person read is not what is there — and nothing is approved; otherwise the terminal's own approval runs, with
 * `approvedVia: 'app'`.
 */
export async function answerInApp(
  core: Core,
  approvalId: string,
  digest: string,
  /**
   * The person's answer, or how to read it: read only once the caller is known to be the app (the security review of
   * phase 7a, LOW-1), so an agent's shell is refused and audited whatever it put on stdin, and a stdin left open never
   * holds a refusal up.
   */
  given: AppAnswer | (() => Promise<AppAnswer>),
  options: AppApproveOptions,
): Promise<AppApprovalAnswered> {
  if (!DIGEST.test(digest)) throw new CommsError('USAGE', '--app-answer takes the digest the app was shown');
  const approvedBy = await attestedApp(core, approvalId, options);
  const kind = await inAppKind(core, approvalId, options);
  try {
    // A download's question has no code: the folder is the answer, and only Agent Comms' own window asks for one.
    if (kind === 'download' && approvedBy === 'session-board') {
      throw new CommsError(
        'APPROVAL_REQUIRED',
        `only ${appsThatMay({})} can answer where a download's files go, and this was started by the Session Board app`,
        {
          hint: `Answer it in ${appsThatMay({})}, or at your own terminal.`,
          details: { reason: SESSION_BOARD_REFUSED },
        },
      );
    }
    const answer = typeof given === 'function' ? await given() : given;
    if ((await recordDigest(core, approvalId)) !== digest) {
      const why = 'the approval answered in the app is not the one it showed';
      if (kind === 'change') await revokeChange(core, approvalId, why, { surface: 'app', disposition: 'integrity' });
      else await core.approvals.revoke(approvalId, why, { disposition: 'integrity', expect: { kind } });
      throw new CommsError('APPROVAL_VOID', 'nothing was approved: what the app showed is not this approval now', {
        hint: 'Ask the agent to prepare it again.',
        details: { approvalId, state: 'revoked' },
      });
    }
    if (kind === 'download') {
      if (!('choice' in answer)) throw new CommsError('USAGE', 'a download is answered with where its files go');
      await answerDownloadInForm(core, approvalId, answer, options.env, options.platform, 'app', approvedBy);
    } else if (!('code' in answer)) {
      throw new CommsError('USAGE', 'it is approved with its code');
    } else if (kind === 'standing') {
      await finishStandingInApp(core, approvalId, answer.code, { platform: options.platform, approvedBy });
    } else if (kind === 'change') {
      await finishChangeApproval(core, approvalId, answer.code, {
        surface: 'app',
        platform: options.platform,
        via: 'app',
        approvedBy,
      });
    } else {
      await (options.send as SendInApp).finish(approvalId, answer.code, approvedBy);
    }
    await audit(core, approvalId, options, { outcome: 'ok', reason: 'approved in the app', approvedBy, kind });
    return { approvalId, kind, state: 'approved' };
  } catch (error) {
    await audit(core, approvalId, options, { outcome: 'refused', reason: withWhy(error), approvedBy, kind });
    throw error;
  }
}

/**
 * The answer the app hands on stdin, as one JSON object: `{ "code": "ABCD" }`, or `{ "choice": "downloads" | "current"
 * }`, or `{ "choice": "other", "folder": "/abs/path" }`. Never an option: a code typed in argv lands in the process list.
 */
export async function readAppAnswer(stdin: NodeJS.ReadableStream): Promise<AppAnswer> {
  let text = '';
  for await (const chunk of stdin) {
    text += String(chunk);
    if (text.length > ANSWER_LIMIT) throw new CommsError('USAGE', 'the answer on stdin is too long');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new CommsError('USAGE', 'the answer on stdin is not JSON');
  }
  return appAnswerOf(parsed);
}

/** An answer, checked as the app is allowed to send one. */
export function appAnswerOf(value: unknown): AppAnswer {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new CommsError('USAGE', 'the answer is one object');
  }
  const answer = value as Record<string, unknown>;
  const keys = Object.keys(answer).sort().join(',');
  if (keys === 'code' && typeof answer.code === 'string' && /^[A-Za-z]{1,16}$/.test(answer.code.trim())) {
    return { code: answer.code.trim() };
  }
  if (keys === 'choice' && (answer.choice === 'downloads' || answer.choice === 'current')) {
    return { choice: answer.choice };
  }
  if (
    keys === 'choice,folder' &&
    answer.choice === 'other' &&
    typeof answer.folder === 'string' &&
    answer.folder !== '' &&
    answer.folder.length <= 4096
  ) {
    return { choice: 'other', folder: answer.folder };
  }
  throw new CommsError('USAGE', 'the answer is a code, or where the files go');
}

/**
 * `approve <id> --app-show | --app-answer <digest>`, as every CLI that approves runs it: the one step asked for, its
 * answer read from `stdin` for the second. Both together is a usage error.
 */
export async function approveInAppCommand(
  core: Core,
  approvalId: string,
  step: { readonly show: boolean; readonly answer: string | undefined },
  options: AppApproveOptions,
  stdin: NodeJS.ReadableStream,
): Promise<AppApprovalShown | AppApprovalAnswered> {
  if (step.show === (step.answer !== undefined)) {
    throw new CommsError(
      'USAGE',
      'usage: approve <approvalId> --app-show, or --app-answer <digest> with the answer on stdin',
    );
  }
  if (step.show) return showInApp(core, approvalId, options);
  // Who called is checked before stdin is read (LOW-1): the answer is read inside, once the app is attested.
  return answerInApp(core, approvalId, step.answer as string, () => readAppAnswer(stdin), options);
}

/** Whether a command was given the app's steps: `--app-show` or `--app-answer`. */
export function asksInApp(flags: { readonly appShow?: unknown; readonly appAnswer?: unknown }): boolean {
  return flags.appShow === true || flags.appAnswer !== undefined;
}

/** What a step in the app prints without `--json`: the preview, or that it was approved. */
export function renderInApp(result: AppApprovalShown | AppApprovalAnswered): string {
  return 'preview' in result ? result.preview : `${result.approvalId} is ${result.state}`;
}

/** The two options `approve` takes in every CLI that approves, as commander declares them. */
export const APP_SHOW_HELP =
  'in the Agent Comms app, or the Session Board app, on a Mac: read the approval back and show it with its code (only from the app itself)';
export const APP_ANSWER_HELP =
  "in the Agent Comms app, or the Session Board app, on a Mac: the person's answer, on stdin, to the approval shown with this digest (only from the app itself)";

/** The longest secret read from stdin: a Slack app's client secret or a Resend key is far shorter. */
const SECRET_LIMIT = 4096;

/**
 * A secret the person typed in the Agent Comms app on a Mac (0.37.0, screens rework §8, DA18): a Slack app's client
 * secret, or a Resend key, handed on stdin by the app (`provider_key_set`'s pattern) — never argv, a variable or a file.
 * Read only in a process the app itself started, checked as an approval in the app is (`desktopAppOrigin`): refused, and
 * audited as `operation` with no word of the secret, under an agent's marker, inside an MCP server's process, where
 * nothing attests the app (`hint` says what to do there instead) and for any other parent, Session Board's app
 * included; nothing is read then. One line, trimmed; never echoed back.
 */
export async function secretFromApp(
  core: Core,
  options: Omit<AppApproveOptions, 'acceptSessionBoard'> & { readonly operation: string; readonly hint: string },
  stdin: NodeJS.ReadableStream,
): Promise<string> {
  // Agent Comms' own app alone, whatever the caller handed in: Session Board's hands in no secret.
  const approvedBy = await attestedApp(core, '', { ...options, acceptSessionBoard: undefined });
  let text = '';
  for await (const chunk of stdin) {
    text += String(chunk);
    if (text.length > SECRET_LIMIT) throw new CommsError('USAGE', 'what came on stdin is too long to be the secret');
  }
  const secret = text.trim();
  if (secret === '' || /[\s\p{Cc}\p{Cf}]/u.test(secret)) {
    throw new CommsError('USAGE', 'nothing usable came on stdin: one line, with no spaces');
  }
  await audit(core, '', options, {
    outcome: 'ok',
    reason: 'typed in the app',
    approvedBy,
    operation: options.operation,
  });
  return secret;
}
