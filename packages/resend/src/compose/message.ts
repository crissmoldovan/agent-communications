import { randomBytes } from 'node:crypto';
import { type BigIntStats, constants } from 'node:fs';
import { type FileHandle, lstat, open, realpath } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import {
  AGENT_LABEL_WORDS,
  analyseOutboundHtml,
  type BehaviourAct,
  type CliHandoffs,
  CommsError,
  canonicalAddress,
  canonicalJson,
  checkAttachable,
  collapseWhitespace,
  defaultAttachDeny,
  domainOf,
  homeDirectory,
  isControl,
  isInvisible,
  isLabelIcon,
  type MessageIdentity,
  safeFilename,
  sha256Hex,
} from '@agentcomms/core';

/**
 * One outbound email, exactly as it will be sent — validated, and bound to a digest.
 *
 * The send gate's whole promise rests on this: **what the person approves is what Resend receives.** So the message is
 * built once, at prepare, from what the agent asked for; everything a recipient could see is in the digest; and the
 * request execute sends is built from this stored form, never from anything passed at execute time.
 *
 * Two things are deliberately not in the digest, because they are derived from the approval after it exists: the
 * `Idempotency-Key` header and the `agentcomms_approval` tag. Both are the approval id, and the guard refuses a send
 * that does not carry it in both places.
 */

/**
 * Above this many unique recipients a send needs a person at a terminal, whatever the account's send policy says —
 * the mail counterpart of Slack's @channel. Not a setting: the contract allows no new safety settings.
 */
export const REACH_CONFIRM_THRESHOLD = 10;
/** Resend accepts at most 50 addresses in `to`; one email to more than 50 people is not a one-off email. */
export const MAX_RECIPIENTS = 50;
/** Resend's limit is 40 MB of attachments per email after Base64 encoding. */
export const MAX_ATTACHMENT_BASE64_BYTES: number = 40 * 1024 * 1024;
/** Emails can be scheduled up to 30 days ahead. */
export const MAX_SCHEDULE_MS: number = 30 * 24 * 60 * 60 * 1000;

export interface SendInput {
  from: string;
  to: readonly string[];
  cc?: readonly string[] | undefined;
  bcc?: readonly string[] | undefined;
  subject: string;
  text?: string | undefined;
  html?: string | undefined;
  /** Local paths, each checked against the attachment jail. */
  attachments?: readonly string[] | undefined;
  replyTo?: readonly string[] | undefined;
  /** The Message-ID of the email this replies to, as `<…@…>`. */
  inReplyTo?: string | undefined;
  references?: readonly string[] | undefined;
  /** ISO 8601 with a time zone, in the future, at most 30 days ahead. */
  scheduledAt?: string | undefined;
}

export interface OutboundAttachment {
  /** Where the bytes are read from, again, at execute. Not in the digest: the bytes' hash is. */
  path: string;
  filename: string;
  contentType: string;
  size: number;
  sha256: string;
}

export interface OutboundMessage {
  /** `Name <address>` or a bare address, as it will appear. */
  from: string;
  fromAddress: string;
  fromDomain: string;
  to: string[];
  cc: string[];
  bcc: string[];
  replyTo: string[];
  subject: string;
  /** The text part exactly as sent. */
  text: string;
  /** The HTML part exactly as sent, or null. */
  html: string | null;
  attachments: OutboundAttachment[];
  inReplyTo: string | null;
  references: string[];
  scheduledAt: string | null;
}

export interface BuiltMessage {
  message: OutboundMessage;
  /** The name the caller put in From, or empty for a bare address: what an agent label is made from (L1). */
  fromName: string;
  /** Every link in the message, with its full query string. */
  links: string[];
  /** Things a person should see before approving that are not refusals. */
  warnings: string[];
}

const ADDRESS = /^[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;
const MESSAGE_ID = /^<[^<>\s@]+@[^<>\s@]+>$/;
const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/;

function bad(message: string, hint?: string): CommsError {
  return new CommsError('BAD_DATA', message, hint === undefined ? {} : { hint });
}

/** A bare address, checked and canonicalised. Display names are only accepted on From. */
function address(value: string, field: string): string {
  const trimmed = value.trim();
  if (!ADDRESS.test(trimmed)) {
    throw bad(`${field} contains a value that is not a bare email address`, 'Give bare addresses.');
  }
  return canonicalAddress(trimmed);
}

function list(values: readonly string[] | undefined, field: string): string[] {
  const out: string[] = [];
  for (const value of values ?? []) {
    const canonical = address(value, field);
    if (!out.includes(canonical)) out.push(canonical);
  }
  return out;
}

/** A header-bound text: no control character at all, no invisible one, not empty when required. */
function headerText(value: string, field: string, max: number): string {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (isControl(code) || code === 0x0a || code === 0x09 || isInvisible(code)) {
      throw bad(`${field} contains a control or invisible character (U+${code.toString(16).toUpperCase()})`);
    }
  }
  const trimmed = value.trim();
  if ([...trimmed].length > max) throw bad(`${field} is longer than ${max} characters`);
  return trimmed;
}

function parseFrom(raw: string): { from: string; fromAddress: string; fromDomain: string; name: string } {
  const value = raw.trim();
  const angled = /^(.*)<([^<>]+)>$/.exec(value);
  const bare = angled ? (angled[2] ?? '') : value;
  const fromAddress = address(bare, 'from');
  const fromDomain = domainOf(fromAddress) ?? '';
  if (!angled) return { from: fromAddress, fromAddress, fromDomain, name: '' };
  const name = headerText((angled[1] ?? '').trim().replace(/^"(.*)"$/, '$1'), 'the From name', 100);
  if (/[<>"@,;]/.test(name)) throw bad('the From name may not contain < > " @ , or ;');
  return { from: name ? `${name} <${fromAddress}>` : fromAddress, fromAddress, fromDomain, name };
}

/**
 * The From an agent's send carries (design 2026-10-15-agent-label, R1): L1's phrase, quoted — unquoted, `(agent)` is
 * an RFC 5322 comment, which a mail client may drop — then the address. `parseFrom` never writes a quote, so a quoted
 * From is always one this package labelled.
 */
export function labelledFrom(phrase: string, fromAddress: string): string {
  return `"${phrase}" <${fromAddress}>`;
}

/**
 * Who a prepared From says the email comes from: the label this package wrote, with its phrase, or the person. Only
 * `labelledFrom` writes a quoted From, so a quoted one is a label: ending with the word, or, with the word off (L9), led
 * by the icon.
 */
export function identityOfFrom(from: string): { identity: MessageIdentity; phrase?: string } {
  const phrase = /^"(.+)" <[^<>]+>$/.exec(from)?.[1];
  if (phrase === undefined) return { identity: 'me' };
  const space = phrase.indexOf(' ');
  return AGENT_LABEL_WORDS.some((word) => phrase.endsWith(` (${word})`) || phrase === `(${word})`) ||
    isLabelIcon(space < 0 ? phrase : phrase.slice(0, space))
    ? { identity: 'agent', phrase }
    : { identity: 'me' };
}

/** A body: controls other than newline and tab are refused, invisible characters are counted for a warning. */
function bodyText(value: string): { text: string; invisible: number } {
  const text = value.replace(/\r\n/g, '\n');
  let invisible = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (isControl(code)) throw bad(`the text contains a control character (U+${code.toString(16).toUpperCase()})`);
    if (isInvisible(code)) invisible += 1;
  }
  return { text, invisible };
}

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.md': 'text/markdown',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.zip': 'application/zip',
  '.json': 'application/json',
  '.ics': 'text/calendar',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

export interface AttachPolicyInput {
  configDir: string;
  env: NodeJS.ProcessEnv;
  roots: readonly string[];
  deny: readonly string[];
  /** The context's handoffs, for the command the jail's refusal names: core's `attach roots add`, located from here. */
  handoffs: CliHandoffs;
}

/*
 * A file is opened without following a link at its own name, and without waiting on one that is not a file: a FIFO put
 * in its place would hold a blocking open until something wrote to it. Neither flag exists on Windows, where the
 * identity checks below refuse a link all the same.
 */
const READ_FLAGS =
  process.platform === 'win32' ? constants.O_RDONLY : constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

function sameFile(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino;
}

function moved(shown: string): CommsError {
  return bad(
    `${shown} moved while it was being read`,
    'Wait until nothing is moving or replacing it, or a folder above it, then try again.',
  );
}

/** What a look or an open that failed says: gone, or a link where the file was, is a file that moved; else as it was. */
function movedOr(error: unknown, shown: string): unknown {
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP' ? moved(shown) : error;
}

/**
 * The bytes of the file the attachment jail judged, and of no other — as Gmail's attachments are read.
 *
 * The jail judges the file's real path. It was then looked at and read by that path again, so a link put in its place
 * between the two — or a folder above it swapped for one — was followed, and whatever it led to, a key, was what the
 * preview's size and hash described under the file's name (code scanning, js/file-system-race). So: the file is looked
 * at without following its name, opened without following it either, and the open file must be the one looked at —
 * the same device, the same file on it — and a regular file no larger than Resend accepts, refused before a byte is
 * read; it is read through that open file; and after the read the path must still be its own real path and still
 * name that file, so no folder above it was swapped in either gap.
 */
async function readJudged(real: string, shown: string): Promise<Uint8Array> {
  let judged: BigIntStats;
  try {
    judged = await lstat(real, { bigint: true });
  } catch (error) {
    throw movedOr(error, shown);
  }
  if (!judged.isFile()) throw moved(shown);
  let handle: FileHandle;
  try {
    handle = await open(real, READ_FLAGS);
  } catch (error) {
    throw movedOr(error, shown);
  }
  let bytes: Uint8Array;
  try {
    const info = await handle.stat({ bigint: true });
    if (!info.isFile() || !sameFile(info, judged)) throw moved(shown);
    if (info.size > BigInt(MAX_ATTACHMENT_BASE64_BYTES)) throw bad(`${basename(real)} is larger than Resend accepts`);
    bytes = new Uint8Array(await handle.readFile());
  } finally {
    await handle.close();
  }
  // Grown while it was read: still refused, as it would have been had it been that size when it was looked at.
  if (bytes.byteLength > MAX_ATTACHMENT_BASE64_BYTES) throw bad(`${basename(real)} is larger than Resend accepts`);
  let where: string;
  let after: BigIntStats;
  try {
    [where, after] = await Promise.all([realpath(real), lstat(real, { bigint: true })]);
  } catch (error) {
    throw movedOr(error, shown);
  }
  if (where !== real || !sameFile(after, judged)) throw moved(shown);
  return bytes;
}

/** Reads an attachment through core's attachment jail, and says exactly what it is. */
export async function readAttachment(
  path: string,
  policy: AttachPolicyInput,
): Promise<{ attachment: OutboundAttachment; bytes: Uint8Array }> {
  const home = homeDirectory(policy.env);
  const real = await checkAttachable(path, {
    roots: [...policy.roots],
    deny: [...defaultAttachDeny(policy.configDir, policy.env), ...policy.deny],
    home,
    handoffs: policy.handoffs,
  });
  const bytes = await readJudged(real, path);
  const filename = safeFilename(basename(real));
  return {
    attachment: {
      path: real,
      filename,
      contentType: CONTENT_TYPES[extname(filename).toLowerCase()] ?? 'application/octet-stream',
      size: bytes.byteLength,
      sha256: sha256Hex(bytes),
    },
    bytes,
  };
}

function linksInText(text: string): string[] {
  return [...new Set(text.match(/\bhttps?:\/\/[^\s<>"')\]]+/gi) ?? [])];
}

/** Builds and checks the outbound message. Refuses anything an agent could not show a person in full. */
export async function buildMessage(
  input: SendInput,
  options: { now: Date; attach: AttachPolicyInput },
): Promise<BuiltMessage> {
  const warnings: string[] = [];
  const { from, fromAddress, fromDomain, name: fromName } = parseFrom(input.from);
  const to = list(input.to, 'to');
  const cc = list(input.cc, 'cc');
  const bcc = list(input.bcc, 'bcc');
  const replyTo = list(input.replyTo, 'reply-to');
  if (to.length === 0) throw bad('an email needs at least one address in `to`');
  const reach = uniqueRecipients({ to, cc, bcc });
  if (reach.length > MAX_RECIPIENTS) {
    throw bad(`this email reaches ${reach.length} people; one email may reach at most ${MAX_RECIPIENTS}`);
  }
  const listed = to.length + cc.length + bcc.length;
  if (listed > reach.length)
    warnings.push(`${listed - reach.length} address(es) appear in more than one of To, Cc and Bcc`);

  const subject = headerText(input.subject, 'the subject', 998);
  if (subject === '') throw bad('an email needs a subject');

  if ((input.text === undefined || input.text === '') && (input.html === undefined || input.html === '')) {
    throw bad('an email needs a text or an HTML body');
  }
  let text = '';
  let invisible = 0;
  if (input.text !== undefined && input.text !== '') ({ text, invisible } = bodyText(input.text));
  let html: string | null = null;
  const links: string[] = [];
  if (input.html !== undefined && input.html !== '') {
    const report = analyseOutboundHtml(input.html);
    const problems: string[] = [];
    if (report.remoteResources.length > 0) {
      problems.push(`it loads ${report.remoteResources.length} thing(s) from the internet when opened`);
    }
    const images = imagesIn(input.html, report.urls);
    if (images > 0) problems.push(`it shows ${images} image(s) or embedded object(s) the preview cannot`);
    if (report.hidden.length > 0) problems.push(`${report.hidden.length} part(s) a reader would not see`);
    if (report.forms + report.formFields > 0) problems.push('it has form elements');
    if (report.scripts > 0) problems.push('it has scripts');
    // Markup that makes the recipient read other text, or the same text in another order, than the text compared:
    // a stylesheet's `content`, `<bdo>`, a bidi override and the rest, as core's analyser names them.
    const alterations = [...new Set(report.alterations.map((entry) => entry.reason))];
    for (const reason of alterations.slice(0, 3)) problems.push(`it has ${reason}`);
    if (alterations.length > 3) problems.push(`and ${alterations.length - 3} more thing(s) that change what it shows`);
    if (text !== '' && collapseWhitespace(report.comparableText) !== collapseWhitespace(text)) {
      problems.push('what it shows is not the text part');
    }
    if (problems.length > 0) {
      throw new CommsError('UNSENDABLE_HTML', `this HTML cannot be sent by an agent: ${problems.join('; ')}`, {
        hint: 'Send plain text, or simple HTML whose visible text is exactly the text part, in the same order: no images, styles beyond simple formatting, hidden parts, forms or scripts.',
      });
    }
    html = input.html;
    if (text === '') ({ text, invisible } = bodyText(report.comparableText));
    for (const url of report.urls) if (!links.includes(url.url)) links.push(url.url);
    warnings.push(
      `HTML part: ${html.length} characters, sha256 ${sha256Hex(html).slice(0, 12)}…; it shows exactly the text above`,
    );
  }
  for (const url of linksInText(text)) if (!links.includes(url)) links.push(url);
  if (invisible > 0) warnings.push(`the text contains ${invisible} invisible character(s), shown as <U+…>`);

  const attachments: OutboundAttachment[] = [];
  let base64 = 0;
  for (const path of input.attachments ?? []) {
    const { attachment } = await readAttachment(path, options.attach);
    base64 += Math.ceil(attachment.size / 3) * 4;
    attachments.push(attachment);
  }
  if (base64 > MAX_ATTACHMENT_BASE64_BYTES) throw bad('the attachments are larger than Resend accepts (40 MB encoded)');

  let inReplyTo: string | null = null;
  if (input.inReplyTo !== undefined && input.inReplyTo !== '') {
    inReplyTo = input.inReplyTo.trim();
    if (!MESSAGE_ID.test(inReplyTo)) throw bad('In-Reply-To must be a Message-ID, like <id@example.com>');
  }
  const references = (input.references ?? []).map((value) => value.trim()).filter(Boolean);
  for (const reference of references) {
    if (!MESSAGE_ID.test(reference)) throw bad(`References: "${reference.slice(0, 80)}" is not a Message-ID`);
  }
  if (inReplyTo !== null && !references.includes(inReplyTo)) references.push(inReplyTo);

  let scheduledAt: string | null = null;
  if (input.scheduledAt !== undefined && input.scheduledAt !== '') {
    const raw = input.scheduledAt.trim();
    const at = ISO_WITH_ZONE.test(raw) ? new Date(raw) : null;
    if (!at || Number.isNaN(at.getTime())) {
      throw bad(
        'scheduledAt must be an ISO 8601 time with a zone, like 2026-10-01T09:00:00Z',
        'Natural language is not accepted: the preview has to show one exact time.',
      );
    }
    const ahead = at.getTime() - options.now.getTime();
    if (ahead < 60_000) throw bad('scheduledAt must be at least a minute in the future');
    if (ahead > MAX_SCHEDULE_MS) throw bad('Resend schedules at most 30 days ahead');
    scheduledAt = at.toISOString();
  }

  return {
    message: {
      from,
      fromAddress,
      fromDomain,
      to,
      cc,
      bcc,
      replyTo,
      subject,
      text,
      html,
      attachments,
      inReplyTo,
      references,
      scheduledAt,
    },
    fromName,
    links,
    warnings,
  };
}

/** Everyone the email reaches, once each — BCC included. */
export function uniqueRecipients(message: Pick<OutboundMessage, 'to' | 'cc' | 'bcc'>): string[] {
  return [...new Set([...message.to, ...message.cc, ...message.bcc])];
}

/**
 * What the behaviour rules are asked about a send (design 2026-10-19-agent-behaviour-rules, B2, B4): the act, and the
 * places it lands. Prepare stores it beside the message and the digest binds it, so execute asks again exactly what
 * the person approved.
 */
export interface BehaviourCheck {
  acts: BehaviourAct[];
  places: string[][];
}

/**
 * A send as the rules see it: the act is `send` — Resend has no threads here, so a message with In-Reply-To is one too
 * (B2) — and every recipient, To, Cc and Bcc, is a place of its own, lower-cased, so one a rule forbids refuses the
 * whole send (B4). The Reply-To is no place: it receives nothing.
 */
export function behaviourCheckOf(message: Pick<OutboundMessage, 'to' | 'cc' | 'bcc'>): BehaviourCheck {
  const places = [...new Set(uniqueRecipients(message).map((address) => address.toLowerCase()))];
  return { acts: ['send'], places: places.map((address) => [address]) };
}

/**
 * Elements that show a recipient something that is not text: images, SVG, media, frames, embedded objects — and
 * `link`, which pulls a stylesheet in. Matched on the source rather than on what a parser makes of it, so a spelling
 * the analyser does not know (`xlink:href`, say) is refused all the same; a false match only refuses HTML, and plain
 * text is always there.
 */
const IMAGE_ELEMENT = /<(?:img|image|picture|svg|video|audio|object|embed|iframe|frame|canvas|link)\b/gi;
/** Where a URL is shown or loaded on open, whatever its scheme — `data:` and `cid:` as much as `https:`. */
const SHOWN_ON_OPEN = /\[(?:src|srcset|background|poster|data|style)\]$|^style block$/;

/**
 * How many images, or other things a preview cannot show, the HTML carries. The analyser counts only what a mail
 * client fetches from the internet; an image inlined as `data:` or attached as `cid:` fetches nothing and still puts
 * pixels in front of the recipient — a bank detail, say — that the approver never saw. So none are sent, as the
 * refusal's hint has always said.
 */
function imagesIn(html: string, urls: readonly { where: string; url: string }[]): number {
  const elements = html.match(IMAGE_ELEMENT)?.length ?? 0;
  return elements + urls.filter((entry) => SHOWN_ON_OPEN.test(entry.where)).length;
}

/**
 * The digest an approval is bound to: everything a recipient can see or that decides who receives it — and, from this
 * release, what the behaviour rules are asked about it (`BehaviourCheck`), as prepare stored it. Version 1 is a message
 * an earlier release prepared, which stored none: its digest is as it was, so its approval still matches.
 */
export function digestOf(message: OutboundMessage, behaviour?: BehaviourCheck | undefined): string {
  return sha256Hex(
    canonicalJson({
      v: behaviour === undefined ? 1 : 2,
      // As stored, whatever it holds: a check changed after the preview is a digest the approval does not match.
      ...(behaviour === undefined ? {} : { behaviour }),
      from: message.from,
      to: message.to,
      cc: message.cc,
      bcc: message.bcc,
      replyTo: message.replyTo,
      subject: message.subject,
      text: message.text,
      html: message.html === null ? null : sha256Hex(message.html),
      attachments: message.attachments.map(({ filename, contentType, size, sha256 }) => ({
        filename,
        contentType,
        size,
        sha256,
      })),
      inReplyTo: message.inReplyTo,
      references: message.references,
      scheduledAt: message.scheduledAt,
    }),
  );
}

/** A fresh id for a prepared message's file: `rp_` + 26 characters. */
export function newPreparedId(): string {
  const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  const bytes = randomBytes(26);
  let out = 'rp_';
  for (const byte of bytes) out += alphabet[byte & 31];
  return out;
}

export const PREPARED_ID_PATTERN: RegExp = /^rp_[0-9A-HJKMNP-TV-Z]{26}$/;
