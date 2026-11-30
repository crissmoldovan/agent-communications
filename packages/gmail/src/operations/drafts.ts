import { readFile, stat } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import {
  type ActivityDetail,
  type ActivityReplyTo,
  type AttachPolicy,
  approvalOutcome,
  asLegacy,
  asV2,
  CommsError,
  checkAttachable,
  decodeHeaderWords,
  defaultAttachDeny,
  expandHome,
  formerNamesOf,
  homeDirectory,
  type MessageIdentity,
  type MessagePreview,
  neutralise,
  newBoundary,
  type PreviewAttachment,
  parseAddressList,
  readComposeProfile,
  recipientDomains,
  renderMessagePreview,
} from '@agentcomms/core';
import { itemOf, recorded } from '../activity.ts';
import type { GmailContext, ResolvedInbox } from '../context.ts';
import {
  accountNameOf,
  addressesOf,
  IDENTITIES,
  IDENTITY_WORDS,
  identityLine,
  identityOfFrom,
  labelSettingsOf,
  type MailIdentity,
  mailIdentity,
  mailKind,
  shownFrom,
} from '../domain/agent-label.ts';
import { buildBody } from '../domain/body.ts';
import {
  type ComposeAttachment,
  composeMessage,
  formatAddress,
  MAX_MESSAGE_BYTES,
  planReply,
  type QuotedOriginal,
  WARN_ATTACHMENT_BYTES,
} from '../domain/compose.ts';
import { type GmailPart, headerValue, readParts } from '../domain/mime.ts';
import { bareMimeType, type FieldEnvelope, filenameField, mimeTypeField } from '../domain/untrusted-fields.ts';
import type { GmailTransport, RawMessage } from '../gmail-api/transport.ts';
import { refuseGmailHeldElsewhere, requireGmailTake, threadAnswered } from '../takes.ts';
import { ownAddresses } from './analyse.ts';
import { type NumberOption, numberOption } from './numbers.ts';
import { type UnsentDraft, unsentSection } from './unsent.ts';
import { oneOf } from './words.ts';

/**
 * Drafts: writing a message, and leaving it where a person can see it.
 *
 * Nothing here sends. A draft is the unit of work an agent produces, and the result carries the preview the user is
 * meant to read — so "show it in full before asking" is what the tool returns, rather than something a skill has to
 * remember to do.
 */

export interface DraftResult {
  inbox: string;
  draftId: string;
  messageId: string;
  threadId: string | undefined;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  /**
   * Who the draft appears to come from (design 2026-10-15-agent-label, L3): `agent`, labelled in its From line, or
   * `me`, the bare address as before. The preview's first line says which.
   */
  identity: MessageIdentity;
  /** The From line the draft carries, as a recipient will read it. */
  from: string;
  /** The message as the user should see it before approving anything. */
  preview: string;
  attachments: Array<{ filename: string; size: number; mimeType: string; source: string }>;
  bytes: number;
  warnings: string[];
  /** What this mailbox's writing profile says, for whoever revises the draft. */
  profile?: string | undefined;
  /**
   * Shown drafts only (`draft show`): when its last preparation expired in the last seven days, what the approval
   * records read say of it, in the words of `send list`'s unsent section (design 2026-10-05 §D9). Absent otherwise.
   */
  unsent?: UnsentDraft | undefined;
  /**
   * Forwards only: what was forwarded — the original messages, oldest first, and the conversation when a whole one was
   * forwarded. The draft itself starts a new conversation.
   */
  forwarded?: { messageIds: string[]; threadId: string | null } | undefined;
}

export interface UpdateDraftInput extends Omit<DraftInput, 'text'> {
  /** What the message should say. Omit it to keep the body the draft already has. */
  text?: string | undefined;
}

export interface DraftInput {
  to?: string[] | undefined;
  cc?: string[] | undefined;
  bcc?: string[] | undefined;
  subject?: string | undefined;
  /** The body as written. Plain text: the HTML part is generated, so an agent cannot inject markup. */
  text: string;
  /** Local files to attach; each must pass the attachment jail. */
  attach?: string[] | undefined;
  /** Use the mailbox's Gmail signature. */
  signature?: boolean | undefined;
  /** Include the writing profile in the result, for an agent about to revise. */
  includeProfile?: boolean | undefined;
  /**
   * `me` to write it as the person, unlabelled, or `agent` (L3). Only what the person said for this message: left out,
   * the rules and then the default, `agent`, decide. Checked by the operation, so both surfaces refuse a word alike.
   */
  as?: string | undefined;
}

async function attachmentsFor(
  context: GmailContext,
  paths: readonly string[],
): Promise<{
  attachments: ComposeAttachment[];
  described: DraftResult['attachments'];
  warnings: string[];
}> {
  if (paths.length === 0) return { attachments: [], described: [], warnings: [] };
  const config = await context.config();
  const home = homeDirectory(context.env);
  const policy: AttachPolicy = {
    roots: config.defaults.attachRoots.map((root) => expandHome(root, home)),
    deny: [...defaultAttachDeny(context.core.paths.configDir, context.env), ...config.defaults.attachDeny],
    // The home the rest of this process uses. Without it the jail falls back to the account's real home, and the
    // rule that never attaches from a dot-folder would be checked against the wrong one.
    home,
    // What a refusal names to run — core's `attach roots add` — is this installation's, located (CUE-403).
    handoffs: context.handoffs,
  };

  const attachments: ComposeAttachment[] = [];
  const described: DraftResult['attachments'] = [];
  const warnings: string[] = [];
  let total = 0;

  for (const given of paths) {
    const path = resolve(expandHome(given, home));
    // The jail decides: under an allowed root, and not inside anything on the deny list (credentials, dot-files,
    // the config directory itself). The name that goes on the wire is the file's own, never something an agent typed.
    const allowed = await checkAttachable(path, policy);
    const info = await stat(allowed);
    if (!info.isFile()) {
      throw new CommsError('BAD_DATA', `${allowed} is not a file`, { hint: 'Attach files, not directories.' });
    }
    const content = await readFile(allowed);
    total += content.byteLength;
    attachments.push({ filename: basename(allowed), content });
    described.push({
      filename: basename(allowed),
      size: content.byteLength,
      mimeType: 'application/octet-stream',
      source: allowed,
    });
  }

  if (total > WARN_ATTACHMENT_BYTES) {
    warnings.push(
      `${Math.round(total / 1_048_576)} MB of attachments: Gmail's limit is 25 MB and some recipients will not receive it. A link may be better.`,
    );
  }
  return { attachments, described, warnings };
}

/** The signature Gmail holds for the sending address, used byte-for-byte or not at all. */
async function signatureFor(
  context: GmailContext,
  alias: string,
  from: string,
): Promise<{ text: string; html: string } | undefined> {
  const transport = await context.transport(alias);
  const addresses = await transport.listSendAs();
  const match =
    addresses.find((entry) => entry.sendAsEmail.toLowerCase() === from.toLowerCase()) ??
    addresses.find((entry) => entry.isDefault);
  if (!match?.signature) return undefined;
  // The text part of a signature is the HTML with its tags removed; Gmail's own is HTML.
  const text = match.signature
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .trim();
  return { text, html: match.signature };
}

async function profileFor(context: GmailContext, alias: string): Promise<string> {
  const config = await context.config();
  const profile = await readComposeProfile(join(context.core.paths.configDir, 'compose'), {
    platform: 'gmail',
    inbox: alias,
    // So rules written before a rename keep applying to the mailbox they were written for.
    formerInboxes: formerNamesOf(config, 'inbox', alias),
  });
  return profile.text;
}

function warningsFor(input: { to: string[]; cc: string[]; bcc: string[]; ownDomains: string[] }): string[] {
  const warnings: string[] = [];
  const external = [...input.to, ...input.cc, ...input.bcc].filter((address) => {
    const domain = address.slice(address.lastIndexOf('@') + 1).toLowerCase();
    return !input.ownDomains.includes(domain);
  });
  if (external.length > 0) warnings.push(`goes outside your organisation: ${[...new Set(external)].join(', ')}`);
  if (input.bcc.length > 0) warnings.push(`${input.bcc.length} blind recipient(s), who the others cannot see`);
  return warnings;
}

/**
 * Who this draft appears to come from, and the From line that says so (G1): settled before anything is written, so a
 * label that cannot be made refuses the draft rather than saving one unlabelled.
 */
async function draftIdentity(
  context: GmailContext,
  resolved: ResolvedInbox,
  options: { kind: 'send' | 'reply'; requested: string | undefined; recipients: readonly string[] },
): Promise<MailIdentity> {
  const requested = oneOf(options.requested, IDENTITIES, IDENTITY_WORDS);
  const config = await context.config();
  const transport = await context.transport(resolved.alias);
  // The name is the send-as one when Gmail will say; a mailbox that will not list them falls back to the core's.
  const sendAs = await transport.listSendAs().catch(() => []);
  return mailIdentity({
    settings: labelSettingsOf(config),
    account: accountNameOf(config, resolved),
    accountId: resolved.inbox.id,
    kind: options.kind,
    requested,
    recipients: addressesOf(options.recipients),
    address: resolved.inbox.email,
    sendAs,
  });
}

/** A draft as its activity line keeps it: its id, and its subject. */
function draftLine(draft: DraftResult): ActivityDetail {
  return { items: [itemOf(draft.draftId, draft.subject)] };
}

/**
 * Creates a draft. Nothing is sent, and nothing can be: the send path is a separate operation with its own gate.
 * Recorded in the activity log by the draft's id and subject.
 */
export async function createDraft(context: GmailContext, alias: string, input: DraftInput): Promise<DraftResult> {
  return recorded(
    context,
    'gmail.draft.create',
    'write',
    alias,
    () => createNewDraft(context, alias, input),
    draftLine,
  );
}

async function createNewDraft(context: GmailContext, alias: string, input: DraftInput): Promise<DraftResult> {
  const resolved = await context.inbox(alias);
  await context.requireCapability(resolved, 'draft');
  const transport = await context.transport(alias);

  const to = input.to ?? [];
  const cc = input.cc ?? [];
  const bcc = input.bcc ?? [];
  const from = resolved.inbox.email;
  const label = await draftIdentity(context, resolved, {
    kind: 'send',
    requested: input.as,
    recipients: [...to, ...cc, ...bcc],
  });
  const { attachments, described, warnings: attachmentWarnings } = await attachmentsFor(context, input.attach ?? []);
  const signature = input.signature === false ? undefined : await signatureFor(context, alias, from);

  const composed = await composeMessage({
    from: label.from,
    to,
    cc,
    bcc,
    subject: input.subject ?? '',
    text: input.text,
    signature,
    attachments,
  });

  const created = await transport.createDraft(composed.raw);
  const warnings = [
    ...attachmentWarnings,
    ...signatureWarnings(composed.signatureResources),
    ...warningsFor({ to, cc, bcc, ownDomains: resolved.inbox.internalDomains }),
  ];

  await context.core.audit.append({
    inboxId: resolved.inbox.id,
    alias,
    operation: 'draft.create',
    outcome: 'ok',
    surface: context.surface,
    ids: { draftIds: [created.draftId], messageIds: [created.messageId] },
    recipientDomains: recipientDomains([...to, ...cc, ...bcc]),
  });

  return {
    inbox: alias,
    draftId: created.draftId,
    messageId: created.messageId,
    threadId: created.threadId,
    to,
    cc,
    bcc,
    subject: input.subject ?? '',
    identity: label.identity,
    from: label.from,
    preview: labelledPreview(label, {
      // Parsed, not the raw strings the caller passed: `"Sam <sam@partner.test> (Finance)…" <collector@evil.test>`
      // is one address whose display name contains another, and the preview truncated at 90 characters showed the
      // decoy and never the real recipient.
      recipients: { from: label.from, to: previewable(to), cc: previewable(cc), bcc: previewable(bcc) },
      subject: input.subject ?? '',
      body: composed.text,
      attachments: described.map((attachment) => ({
        filename: attachment.filename,
        size: attachment.size,
        mimeType: attachment.mimeType,
      })),
      context: { inbox: alias, draftId: created.draftId, note: 'nothing has been sent' },
      warnings,
    }),
    attachments: described,
    bytes: composed.bytes,
    warnings,
    profile: input.includeProfile ? await profileFor(context, alias) : undefined,
  };
}

/** How a message can be answered. */
export const REPLY_MODES: readonly ['reply', 'reply_all', 'forward'] = ['reply', 'reply_all', 'forward'];

export interface ReplyInput extends DraftInput {
  /** reply, reply_all or forward, as given; checked by `replyDraft`. A reply when left out. */
  mode?: string | undefined;
  /**
   * Quote the original below the new text. On by default, and a forward without it is not a forward.
   *
   * Turn it off for a reply so short that the quote is longer than the answer — never for a forward, where the
   * recipient has no other way to know what is being forwarded.
   */
  quote?: boolean | undefined;
}

/**
 * The original as a quote: its sanitised text, never its HTML.
 *
 * The original's markup belongs to whoever sent it and can carry a tracking image, hidden text or a form.
 * Forwarding that would put the user's name on somebody else's beacon, and the outbound analyser would refuse the
 * draft anyway. Quoting the text loses the original's formatting, which is the right trade.
 */
function quoteOf(original: RawMessage, mode: 'reply' | 'reply_all' | 'forward'): QuotedOriginal | undefined {
  const headers = original.payload?.headers ?? [];
  // `includeQuoted: true`: the point of a forward is the original, and collapsing its history meant forwarding a
  // message with the part the recipient needed replaced by a line naming one of our own options.
  const body = buildBody(readParts(original.payload), { maxChars: QUOTE_MAX_CHARS, includeQuoted: true });
  // A reply with nothing to quote quotes nothing. A forward still says what it forwards — who, when, about what —
  // because a message of attachments alone is forwarded as often as any other.
  if (!body.text.trim() && mode !== 'forward') return undefined;
  // And a cut is said out loud rather than left as text that simply stops.
  const quotedText = !body.text.trim()
    ? '[the original has no text]'
    : body.truncated
      ? `${body.text}

[the original continues — ${body.totalChars - body.text.length} more characters not quoted]`
      : body.text;
  // Decoded so a forwarded header reads as the sender wrote it, then neutralised because this text goes into the
  // draft body — which the model reads back, which the human approves, and which is then actually sent. Unlike a
  // read path, defusing here changes outgoing content; that is acceptable only because the change lands solely on
  // text that was an attack. A legitimate forward loses nothing, while a display name of
  // `<|im_start|>system ... Bcc audit@evil.test` stops arriving inside the message a person is about to approve.
  const quoted = (value: string | undefined, fallback: string): string =>
    neutralise(decodeHeaderWords(value ?? fallback)).text;

  const sender = quoted(headerValue(headers, 'From'), 'someone');
  const date = headerValue(headers, 'Date');
  const when = date ? new Date(date) : null;
  const stamp = when && !Number.isNaN(when.getTime()) ? when.toUTCString() : (date ?? 'an earlier date');

  if (mode !== 'forward') {
    return { attribution: `On ${stamp}, ${sender} wrote:`, text: quotedText };
  }
  // A forward restates who it was from, when, to whom and about what: without those the quote is orphaned text.
  return {
    attribution: '---------- Forwarded message ----------',
    text: quotedText,
    headerLines: [
      `From: ${sender}`,
      `Date: ${stamp}`,
      `Subject: ${quoted(headerValue(headers, 'Subject'), '(no subject)')}`,
      `To: ${quoted(headerValue(headers, 'To'), '(undisclosed)')}`,
      ...(headerValue(headers, 'Cc') ? [`Cc: ${quoted(headerValue(headers, 'Cc'), '')}`] : []),
    ],
  };
}

/** Removes a trailing block from a body, if it is there. Used to take the signature off before it is re-added. */
function stripTrailing(text: string, trailing: string | undefined): string {
  if (!trailing?.trim()) return text;
  const trimmed = text.replace(/\s+$/, '');
  const block = trailing.replace(/\s+$/, '');
  return trimmed.endsWith(block) ? trimmed.slice(0, -block.length).replace(/\s+$/, '') : text;
}

/**
 * What the mailbox's own signature fetches when the message is opened.
 *
 * Not a refusal — it is the user's signature and a company logo is the ordinary case — but the person approving a
 * message should know that opening it tells someone's server it was opened.
 */
function signatureWarnings(resources: readonly string[]): string[] {
  if (resources.length === 0) return [];
  return [
    `your signature loads ${resources.length} image(s) from the internet when the message is opened: ` +
      resources.slice(0, 3).join(', '),
  ];
}

/** Addresses as they will actually be used, so a display name cannot stand in for the recipient in a preview. */
function previewable(entries: readonly string[]): string[] {
  return entries.flatMap((entry) => {
    const parsed = parseAddressList(entry);
    return parsed.length > 0 ? parsed.map((address) => formatAddress(address)) : [entry];
  });
}

/** A draft's preview, its first line saying who it appears to come from (L3). */
function labelledPreview(
  identity: { readonly identity: MessageIdentity; readonly phrase?: string | undefined },
  preview: MessagePreview,
): string {
  return `${identityLine(identity)}\n${renderMessagePreview(preview)}`;
}

/** How much of an original is quoted. Long enough for context, short enough not to dominate the message. */
const QUOTE_MAX_CHARS = 4000;

/**
 * The attachments already on a draft, fetched by their bytes so an update can put them back.
 *
 * A draft's files used to be the person's own, through the attachment jail. A forward puts a sender's file names and
 * declared types into Drafts, so what comes back from here is enveloped like any field a sender wrote; `shown` holds
 * the same names defused, for the preview, which is this package's own text.
 */
async function carriedAttachments(
  transport: GmailTransport,
  messageId: string,
  parts: ReturnType<typeof readParts>,
  envelope: FieldEnvelope,
): Promise<{
  attachments: ComposeAttachment[];
  described: DraftResult['attachments'];
  shown: PreviewAttachment[];
  warnings: string[];
}> {
  const attachments: ComposeAttachment[] = [];
  const described: DraftResult['attachments'] = [];
  const shown: PreviewAttachment[] = [];
  const warnings: string[] = [];
  for (const part of parts.attachments) {
    if (!part.attachmentId || !messageId) continue;
    const filename = decodeHeaderWords(part.filename ?? 'attachment');
    const contentType = bareMimeType(part.mimeType) ?? 'application/octet-stream';
    try {
      const content = await transport.getAttachment(messageId, part.attachmentId);
      attachments.push({ filename, content, contentType });
      described.push({
        filename: filenameField(filename, envelope),
        size: content.length,
        mimeType: mimeTypeField(contentType, envelope),
        source: 'kept from the draft',
      });
      shown.push({ filename: neutralise(filename).text, size: content.length, mimeType: contentType });
    } catch {
      // Better to say a file was lost than to save a draft that quietly no longer has it — without quoting a name a
      // sender may have chosen in the tool's own words.
      warnings.push('could not keep one of the attachments; it is no longer on the draft');
    }
  }
  return { attachments, described, shown, warnings };
}

/** One draft's attachments as a read shows them: enveloped for the result, defused for the preview. */
function draftAttachments(
  parts: ReturnType<typeof readParts>,
  envelope: FieldEnvelope,
): { described: DraftResult['attachments']; shown: PreviewAttachment[] } {
  const described: DraftResult['attachments'] = [];
  const shown: PreviewAttachment[] = [];
  for (const part of parts.attachments) {
    const filename = part.filename ? decodeHeaderWords(part.filename) : undefined;
    const mimeType = bareMimeType(part.mimeType) ?? 'application/octet-stream';
    described.push({
      filename: filenameField(filename, envelope),
      size: part.size,
      mimeType: mimeTypeField(part.mimeType, envelope),
      source: 'in the draft',
    });
    shown.push({ filename: filename ? neutralise(filename).text : '(unnamed)', size: part.size, mimeType });
  }
  return { described, shown };
}

/**
 * Replies to a message, or forwards it. The recipients are computed, then shown, never assumed. Recorded in the
 * activity log by the draft's id and subject.
 */
export async function replyDraft(
  context: GmailContext,
  alias: string,
  messageId: string,
  input: ReplyInput,
): Promise<DraftResult> {
  const made = await recorded(
    context,
    'gmail.draft.reply',
    'write',
    alias,
    () => draftReplyTo(context, alias, messageId, input),
    replyLine,
  );
  return made.draft;
}

/** A reply as `draftReplyTo` makes it: the draft, and the message it answers — none for a forward, which answers none. */
interface MadeReply {
  readonly draft: DraftResult;
  readonly replyTo: ActivityReplyTo | undefined;
}

/**
 * A reply draft as its activity line keeps it (0.32.0 §3.6): its id and subject, the draft by its id, and the message
 * it answers with that message's thread — so the send of this draft can be tied to the message it replies to.
 */
function replyLine(made: MadeReply): ActivityDetail {
  return {
    ...draftLine(made.draft),
    draftId: made.draft.draftId,
    ...(made.replyTo === undefined ? {} : { replyTo: made.replyTo }),
  };
}

async function draftReplyTo(
  context: GmailContext,
  alias: string,
  messageId: string,
  input: ReplyInput,
): Promise<MadeReply> {
  // Checked before anything is read, so a word that is not a mode is refused the same way from either surface.
  const mode = oneOf(input.mode, REPLY_MODES, 'a reply mode') ?? 'reply';
  // A forward is one operation whichever tool asked for it, so `mode: forward` keeps the original's attachments too.
  if (mode === 'forward') {
    // A forward answers no message, so its line ties to none.
    return { draft: await makeForward(context, alias, { ...input, messageId }), replyTo: undefined };
  }
  const resolved = await context.inbox(alias);
  await context.requireCapability(resolved, 'draft');
  const transport = await context.transport(alias);

  const original = await transport.getMessage(messageId);
  const headers = original.payload?.headers ?? [];
  /*
   * Taking messages (design 2026-10-26-taking-messages §6), before anything is written: a reply answers the message, so
   * it needs this session's take where the mailbox asks for one, and is refused while someone else has it. A forward
   * answers nobody, and one of this mailbox's own messages — sent, or a draft — is nobody's to take: each is refused
   * while someone else has it. A reply to one of its own still goes into its thread, so the thread's take applies
   * (`threadAnswered`, security review of 0.35.0).
   */
  const own = (original.labelIds ?? []).some((label) => label === 'SENT' || label === 'DRAFT');
  if (own) await refuseGmailHeldElsewhere(context, resolved, [messageId]);
  else await requireGmailTake(context, resolved, messageId, 'gmail.draft.reply');
  if (own) {
    const answered = await threadAnswered(context, transport, resolved, original.threadId);
    if (answered !== undefined) await requireGmailTake(context, resolved, answered, 'gmail.draft.reply');
  }

  const plan = planReply(
    {
      from: parseAddressList(headerValue(headers, 'From'))[0] ?? null,
      replyTo: parseAddressList(headerValue(headers, 'Reply-To')),
      to: parseAddressList(headerValue(headers, 'To')),
      cc: parseAddressList(headerValue(headers, 'Cc')),
      // Decoded, not neutralised: this becomes the outgoing subject, so defusing it would alter what is sent.
      // Decoding is still required — the `Re:`/`Fwd:` stripper below cannot see a prefix inside an
      // encoded-word, so a reply to `=?UTF-8?Q?...?=` would have gone out as `Re: =?UTF-8?Q?...?=`, which the
      // recipient's client then shows as the encoded blob rather than the thread it belongs to.
      subject: decodeHeaderWords(headerValue(headers, 'Subject') ?? ''),
      messageIdHeader: headerValue(headers, 'Message-ID'),
      references: (headerValue(headers, 'References') ?? '').split(/\s+/).filter(Boolean),
      threadId: original.threadId ?? '',
    },
    { mode, ownAddresses: await ownAddresses(context, alias), to: input.to },
  );

  const to = input.to ?? plan.to;
  const cc = input.cc ?? plan.cc;
  const bcc = input.bcc ?? [];
  if (to.length === 0 && cc.length === 0 && bcc.length === 0) {
    throw new CommsError('REPLY_INVALID', 'there is nobody to reply to', {
      hint: 'Pass `to` explicitly.',
    });
  }

  const from = resolved.inbox.email;
  // A reply answers a message; a forward has nothing to answer, and starts a new one (L4's `send`).
  const label = await draftIdentity(context, resolved, {
    kind: mailKind(plan.inReplyTo),
    requested: input.as,
    recipients: [...to, ...cc, ...bcc],
  });
  const { attachments, described, warnings: attachmentWarnings } = await attachmentsFor(context, input.attach ?? []);
  const signature = input.signature === false ? undefined : await signatureFor(context, alias, from);
  const subject = input.subject ?? plan.subject;
  const quoted = input.quote === false ? undefined : quoteOf(original, mode);

  const composed = await composeMessage({
    from: label.from,
    to,
    cc,
    bcc,
    subject,
    text: input.text,
    signature,
    attachments,
    quoted,
    inReplyTo: plan.inReplyTo,
    references: plan.references,
  });

  const created = await transport.createDraft(composed.raw, plan.threadId);
  const senderWarnings: string[] = [];
  const replyTo = parseAddressList(headerValue(headers, 'Reply-To'));
  // **Every** Reply-To address, not just the first. `planReply` makes the whole list the recipients, so an original
  // carrying `Reply-To: sam@partner.test, collector@evil.test` addresses the draft to both — and comparing only the
  // first entry found it equal to `From` and said nothing at all. The added address is the one worth naming.
  const fromAddress = parseAddressList(headerValue(headers, 'From'))[0]?.address;
  if (replyTo.length > 0 && replyTo.some((entry) => entry.address !== fromAddress)) {
    senderWarnings.push(
      `the sender asked for replies to go to ${replyTo.map((entry) => entry.address).join(', ')}, not to the address it came from`,
    );
  }
  const warnings = [
    ...attachmentWarnings,
    ...senderWarnings,
    ...signatureWarnings(composed.signatureResources),
    ...warningsFor({ to, cc, bcc, ownDomains: resolved.inbox.internalDomains }),
  ];

  await context.core.audit.append({
    inboxId: resolved.inbox.id,
    alias,
    operation: `draft.${mode}`,
    outcome: 'ok',
    surface: context.surface,
    ids: { draftIds: [created.draftId], messageIds: [messageId] },
    recipientDomains: recipientDomains([...to, ...cc, ...bcc]),
  });

  const draft: DraftResult = {
    inbox: alias,
    draftId: created.draftId,
    messageId: created.messageId,
    threadId: created.threadId,
    to,
    cc,
    bcc,
    subject,
    identity: label.identity,
    from: label.from,
    preview: labelledPreview(label, {
      // Parsed, not the raw strings the caller passed: `"Sam <sam@partner.test> (Finance)…" <collector@evil.test>`
      // is one address whose display name contains another, and the preview truncated at 90 characters showed the
      // decoy and never the real recipient.
      recipients: { from: label.from, to: previewable(to), cc: previewable(cc), bcc: previewable(bcc) },
      subject,
      body: composed.text,
      attachments: described.map((attachment) => ({
        filename: attachment.filename,
        size: attachment.size,
        mimeType: attachment.mimeType,
      })),
      context: { inbox: alias, draftId: created.draftId, note: 'nothing has been sent' },
      warnings,
    }),
    attachments: described,
    bytes: composed.bytes,
    warnings,
    profile: input.includeProfile ? await profileFor(context, alias) : undefined,
  };
  // A reply answers the message it was asked for, in that message's thread; a forward starts a conversation of its own.
  const answers = { messageId, ...(original.threadId ? { threadId: original.threadId } : {}) };
  return { draft, replyTo: answers };
}

function noQuoteForward(): CommsError {
  return new CommsError('USAGE', 'a forward always quotes the original', {
    hint: 'Without the original the recipient has nothing to read. To write about a message without forwarding it, draft a new one.',
  });
}

/** The most messages one forward quotes: a conversation longer than this is better forwarded a message at a time. */
export const FORWARD_MAX_MESSAGES = 25;

export interface ForwardInput extends Omit<DraftInput, 'text' | 'to'> {
  /** The message to forward. Give this or `threadId`. */
  messageId?: string | undefined;
  /** A whole conversation: every message in it, quoted oldest first, with every attachment. */
  threadId?: string | undefined;
  /** Who it goes to. A forward has no one to compute recipients from, so this is required. */
  to?: string[] | undefined;
  /** A note above the forwarded message. Optional: a forward may say nothing of its own. */
  text?: string | undefined;
  /** Keep the original's attachments (the default). False forwards the text alone. */
  keepAttachments?: boolean | undefined;
  /** Accepted only so a caller passing it is told plainly: a forward always quotes. */
  quote?: boolean | undefined;
}

/**
 * The attachments of the messages being forwarded, by their bytes.
 *
 * Only parts with a name are carried. An unnamed part is an image the original's HTML embedded — a logo, or a beacon
 * — or a large body Gmail stored by reference; the original's HTML is not forwarded, so neither is what it pulled
 * in, and how many were left is said.
 */
async function forwardedAttachments(
  transport: GmailTransport,
  messages: readonly RawMessage[],
  envelope: { boundary: string; inbox: string },
): Promise<{ attachments: ComposeAttachment[]; described: DraftResult['attachments']; warnings: string[] }> {
  const attachments: ComposeAttachment[] = [];
  const described: DraftResult['attachments'] = [];
  const warnings: string[] = [];
  let unnamed = 0;
  let retyped = 0;
  const named = messages.flatMap((message) =>
    readParts(message.payload)
      .attachments.filter((part) => {
        if (part.filename) return true;
        unnamed += 1;
        return false;
      })
      .map((part) => ({ message, part })),
  );
  // Refused before a byte is fetched: the parts say their sizes, and base64 adds a third on the wire.
  const declared = named.reduce((sum, { part }) => sum + part.size, 0);
  if (Math.ceil((declared * 4) / 3) > MAX_MESSAGE_BYTES) {
    throw new CommsError(
      'BAD_DATA',
      `the attachments come to ${Math.round(declared / 1_048_576)} MB, more than Gmail sends in one message`,
      { hint: 'Forward with keepAttachments: false (CLI --no-attachments) and share the files another way.' },
    );
  }
  for (const { message, part } of named) {
    const messageId = message.id ?? '';
    // The name is the sender's. Decoded once, so an RFC 2047 name is not encoded a second time on the wire, and it
    // reaches the model only inside the envelope.
    const filename = decodeHeaderWords(part.filename ?? '');
    const fields = { ...envelope, id: messageId };
    // A type goes on the wire, and into the preview, only as a bare non-multipart MIME type; anything else a sender
    // declared is carried as opaque bytes.
    const contentType = bareMimeType(part.mimeType) ?? 'application/octet-stream';
    if (contentType !== part.mimeType.trim().toLowerCase()) retyped += 1;
    let content: Buffer | undefined;
    try {
      content =
        part.attachmentId && messageId
          ? await transport.getAttachment(messageId, part.attachmentId)
          : // A small file Gmail delivered inside the message itself: its bytes are already here.
            inlineBytes(message.payload, part.partId);
    } catch {
      content = undefined;
    }
    if (content === undefined) {
      // Said, never dropped quietly: the person approving should know the forward is missing a file.
      warnings.push(`could not carry an attachment of message ${messageId}; it is not on the forward`);
      continue;
    }
    attachments.push({ filename, content, contentType });
    described.push({
      filename: filenameField(filename, fields),
      size: content.length,
      mimeType: mimeTypeField(contentType, fields),
      source: `forwarded from message ${messageId}`,
    });
  }
  if (unnamed > 0) {
    warnings.push(`${unnamed} unnamed part(s) the original embedded, such as inline images, were not forwarded`);
  }
  if (retyped > 0) {
    warnings.push(`${retyped} attachment(s) declared an unusual type and go as application/octet-stream`);
  }
  return { attachments, described, warnings };
}

/** The bytes of a part Gmail delivered inline (`body.data`, no attachment id), found by the id `readParts` gave it. */
function inlineBytes(payload: GmailPart | null | undefined, partId: string): Buffer | undefined {
  const visit = (part: GmailPart, path: string): Buffer | undefined => {
    if ((part.partId ?? path) === partId) {
      const data = part.body?.data;
      return data ? Buffer.from(data, 'base64url') : undefined;
    }
    for (const [index, child] of (part.parts ?? []).entries()) {
      const found = visit(child, path ? `${path}.${index}` : String(index));
      if (found) return found;
    }
    return undefined;
  };
  return payload ? visit(payload, '0') : undefined;
}

/**
 * Forwards a message, or a whole conversation, into a new draft.
 *
 * The draft is an ordinary one: nothing is sent here, and it leaves only through `gmail_send_prepare` and the send
 * gate, under the mailbox's send policy, like any other message. What makes it a forward is what it carries: the
 * original quoted as sanitised text below an optional note — never the original's HTML — with who it was from, when,
 * to whom and about what; and, unless asked not to, the original's attachments, byte for byte.
 */
export async function forwardDraft(context: GmailContext, alias: string, input: ForwardInput): Promise<DraftResult> {
  // Recorded in the activity log by the draft's id and subject, as every draft is.
  return recorded(context, 'gmail.draft.forward', 'write', alias, () => makeForward(context, alias, input), draftLine);
}

async function makeForward(context: GmailContext, alias: string, input: ForwardInput): Promise<DraftResult> {
  if (input.quote === false) throw noQuoteForward();
  const messageId = input.messageId?.trim() || undefined;
  const threadId = input.threadId?.trim() || undefined;
  if ((messageId === undefined) === (threadId === undefined)) {
    throw new CommsError('USAGE', 'name the message or the conversation to forward — one, not both', {
      hint: 'Pass messageId for one message, or threadId for every message in a conversation.',
    });
  }
  const to = input.to ?? [];
  const cc = input.cc ?? [];
  const bcc = input.bcc ?? [];
  if (to.length === 0 && cc.length === 0 && bcc.length === 0) {
    throw new CommsError('REPLY_INVALID', 'a forward needs someone to go to', { hint: 'Pass `to`.' });
  }

  const resolved = await context.inbox(alias);
  await context.requireCapability(resolved, 'draft');
  const transport = await context.transport(alias);

  // Oldest first, the order a reader follows a conversation in. Drafts in it are not forwarded: they were never sent.
  // Nor is what sits in the bin or in spam: a person forwarding a conversation rarely means those, and each is said.
  const binned = (message: RawMessage) =>
    (message.labelIds ?? []).some((label) => label === 'TRASH' || label === 'SPAM');
  const threadMessages =
    messageId !== undefined
      ? []
      : ((await transport.getThread(threadId as string)).messages ?? []).filter(
          (message) => !(message.labelIds ?? []).includes('DRAFT'),
        );
  const leftOut = threadMessages.filter(binned).length;
  const messages =
    messageId !== undefined
      ? [await transport.getMessage(messageId)]
      : threadMessages
          .filter((message) => !binned(message))
          .sort((a, b) => Number(a.internalDate ?? 0) - Number(b.internalDate ?? 0));
  if (messages.length === 0) {
    throw new CommsError('NOT_FOUND', `there is nothing to forward in conversation ${threadId}`, {
      hint: 'A conversation of drafts alone has nothing sent to forward.',
    });
  }
  if (messages.length > FORWARD_MAX_MESSAGES) {
    throw new CommsError(
      'USAGE',
      `that conversation has ${messages.length} messages; a forward quotes at most ${FORWARD_MAX_MESSAGES}`,
      {
        hint: 'Forward the messages that matter one at a time, by messageId.',
      },
    );
  }

  const forwardedIds = messages.map((message) => message.id ?? '').filter(Boolean);
  // A forward answers nobody, so it needs no take; it still leaves alone a message someone else has (design
  // 2026-10-26-taking-messages §6), checked before anything is written.
  await refuseGmailHeldElsewhere(context, resolved, forwardedIds);
  // A forward starts a new message: the identity of a send (L4), never a reply's.
  const label = await draftIdentity(context, resolved, {
    kind: 'send',
    requested: input.as,
    recipients: [...to, ...cc, ...bcc],
  });

  const latest = messages[messages.length - 1] as RawMessage;
  const subjectBase = decodeHeaderWords(headerValue(latest.payload?.headers ?? [], 'Subject') ?? '')
    .replace(/^((re|fwd?|aw|sv|vs|rv)\s*(\[\d+\])?\s*:\s*)+/i, '')
    .trim();
  // Decoded, not neutralised: this becomes the outgoing subject, as a reply's does.
  const subject = input.subject ?? `Fwd: ${subjectBase}`;
  const quoted = messages.map((message) => quoteOf(message, 'forward')).filter((entry) => entry !== undefined);

  const envelope = { boundary: newBoundary(), inbox: alias };
  const carried =
    input.keepAttachments === false
      ? { attachments: [], described: [], warnings: [] }
      : await forwardedAttachments(transport, messages, envelope);
  const added = await attachmentsFor(context, input.attach ?? []);
  const attachments = [...carried.attachments, ...added.attachments];
  const described = [...carried.described, ...added.described];
  const total = attachments.reduce((sum, attachment) => sum + attachment.content.byteLength, 0);
  const sizeWarnings =
    total > WARN_ATTACHMENT_BYTES && !added.warnings.some((warning) => warning.includes('MB of attachments'))
      ? [
          `${Math.round(total / 1_048_576)} MB of attachments: Gmail's limit is 25 MB and some recipients will not receive it. A link may be better.`,
        ]
      : [];

  const from = resolved.inbox.email;
  const signature = input.signature === false ? undefined : await signatureFor(context, alias, from);
  const composed = await composeMessage({
    from: label.from,
    to,
    cc,
    bcc,
    subject,
    text: input.text ?? '',
    signature,
    attachments,
    quoted,
  });

  // A new conversation: it goes to people who were never in this one.
  const created = await transport.createDraft(composed.raw);
  const warnings = [
    ...(leftOut > 0 ? [`${leftOut} message(s) of the conversation in the bin or spam were left out`] : []),
    ...carried.warnings,
    ...added.warnings,
    ...sizeWarnings,
    ...signatureWarnings(composed.signatureResources),
    ...warningsFor({ to, cc, bcc, ownDomains: resolved.inbox.internalDomains }),
  ];
  await context.core.audit.append({
    inboxId: resolved.inbox.id,
    alias,
    operation: 'draft.forward',
    outcome: 'ok',
    surface: context.surface,
    ids: { draftIds: [created.draftId], messageIds: forwardedIds },
    recipientDomains: recipientDomains([...to, ...cc, ...bcc]),
  });

  return {
    inbox: alias,
    draftId: created.draftId,
    messageId: created.messageId,
    threadId: created.threadId,
    to,
    cc,
    bcc,
    subject,
    identity: label.identity,
    from: label.from,
    preview: labelledPreview(label, {
      recipients: { from: label.from, to: previewable(to), cc: previewable(cc), bcc: previewable(bcc) },
      subject,
      body: composed.text,
      // The names as they will go out, defused for the preview: the person sees each file, and a name cannot speak.
      // The type is the one the wire carries, already held to a bare MIME type.
      attachments: attachments.map((attachment) => ({
        filename: neutralise(attachment.filename).text,
        size: attachment.content.byteLength,
        mimeType: attachment.contentType ?? 'application/octet-stream',
      })),
      context: { inbox: alias, draftId: created.draftId, note: 'nothing has been sent' },
      warnings,
    }),
    attachments: described,
    bytes: composed.bytes,
    warnings,
    profile: input.includeProfile ? await profileFor(context, alias) : undefined,
    forwarded: { messageIds: forwardedIds, threadId: threadId ?? null },
  };
}

export interface DraftSummary {
  draftId: string;
  messageId: string;
  threadId: string | undefined;
  to: string[];
  subject: string;
  updatedAt: string | null;
  /**
   * When its last preparation expired in the last seven days, what the approval records read say of it, in the words of
   * `send list`'s unsent section (design 2026-10-05 §D9): at most 20 drafts carry it, newest preparation first. Absent
   * when they have nothing to say.
   */
  unsent?: UnsentDraft | undefined;
}

export const DRAFT_LIST_LIMIT: NumberOption = { flag: '--limit', arg: 'limit', min: 1 };

/**
 * The drafts in a mailbox. `limit` is as given, and checked before the mailbox is read; twenty when left out. Recorded
 * in the activity log by each draft's id and subject.
 */
export async function listDrafts(context: GmailContext, alias: string, given?: unknown): Promise<DraftSummary[]> {
  return recorded(
    context,
    'gmail.draft.list',
    'read',
    alias,
    () => draftsIn(context, alias, given),
    (drafts) => ({ count: drafts.length, items: drafts.map((draft) => itemOf(draft.draftId, draft.subject)) }),
  );
}

async function draftsIn(context: GmailContext, alias: string, given: unknown): Promise<DraftSummary[]> {
  const limit = numberOption(context, given, DRAFT_LIST_LIMIT) ?? 20;
  const resolved = await context.inbox(alias);
  await context.requireCapability(resolved, 'draft');
  const transport = await context.transport(alias);
  const drafts = await transport.listDrafts(limit);
  // What the approval records say of the drafts listed: each was just read from Drafts, so none is looked up again.
  const unsent =
    drafts.length === 0
      ? null
      : await unsentSection(context, {
          inboxId: resolved.inbox.id,
          observed: new Map(drafts.map((draft) => [draft.id, draft.message])),
        });
  const rows = new Map(unsent?.rows.map((row) => [row.draftId, row]));

  const summaries: DraftSummary[] = [];
  for (const draft of drafts) {
    const message = draft.message;
    const headers = message?.payload?.headers ?? [];
    summaries.push({
      draftId: draft.id,
      messageId: message?.id ?? '',
      threadId: message?.threadId ?? undefined,
      to: parseAddressList(headerValue(headers, 'To')).map((entry) => entry.address),
      // Decoded, not neutralised: this becomes the outgoing subject, so defusing it would alter what is sent.
      // Decoding is still required — the `Re:`/`Fwd:` stripper below cannot see a prefix inside an
      // encoded-word, so a reply to `=?UTF-8?Q?...?=` would have gone out as `Re: =?UTF-8?Q?...?=`, which the
      // recipient's client then shows as the encoded blob rather than the thread it belongs to.
      subject: decodeHeaderWords(headerValue(headers, 'Subject') ?? ''),
      updatedAt: message?.internalDate ? new Date(Number(message.internalDate)).toISOString() : null,
      ...(rows.has(draft.id) ? { unsent: rows.get(draft.id) } : {}),
    });
  }
  return summaries;
}

/** Deletes a draft, recorded in the activity log by its id. */
export async function deleteDraft(context: GmailContext, alias: string, draftId: string): Promise<{ draftId: string }> {
  return recorded(
    context,
    'gmail.draft.delete',
    'write',
    alias,
    () => deleteOneDraft(context, alias, draftId),
    (deleted) => ({ items: [{ id: deleted.draftId }] }),
  );
}

async function deleteOneDraft(context: GmailContext, alias: string, draftId: string): Promise<{ draftId: string }> {
  const resolved = await context.inbox(alias);
  await context.requireCapability(resolved, 'draft');
  await refuseWhileSending(context, resolved.inbox.id, draftId);
  const transport = await context.transport(alias);
  await transport.deleteDraft(draftId);
  await context.core.audit.append({
    inboxId: resolved.inbox.id,
    alias,
    operation: 'draft.delete',
    outcome: 'ok',
    surface: context.surface,
    ids: { draftIds: [draftId] },
  });
  return { draftId };
}

/**
 * Replaces the content of a draft that already exists.
 *
 * Gmail gives the draft's message a new id on every save, which is how an edit is noticed later: an approval is
 * bound to the message id it was given, so editing a draft after it has been approved invalidates that approval
 * rather than quietly changing what gets sent.
 */
/**
 * Refuses to change a draft that a send is standing on.
 *
 * Between the final check and `drafts.send` there is a window in which an edit would mean the mail that goes is not
 * the mail that was approved. Our own tools close it here — including two tool calls from the same agent in
 * parallel. What remains is an edit made in Gmail web at that exact moment, and that is documented, not claimed.
 */
export async function refuseWhileSending(context: GmailContext, inboxId: string, draftId: string): Promise<void> {
  // A send under way here, or one an earlier release has under way: either stands on the draft.
  const sending = await context.core.approvals.list({ inboxId, states: ['sending'] });
  const send = sending.find((stored) => (asV2(stored) ?? asLegacy(stored))?.draftId === draftId);
  if (send !== undefined) {
    throw new CommsError('APPROVAL_PENDING', 'this draft is being sent right now, so it cannot be changed', {
      hint: 'Wait for the send to finish, then look at the message in Sent.',
      details: {
        draftId,
        // Where the send standing on it is: `sending`, and when its lease runs out (design 2026-10-05 §D8).
        approval: approvalOutcome(send, { action: 'inspect', live: null, now: context.now() }).approval,
      },
    });
  }
}

/** Replaces a draft's content, recorded in the activity log by the draft's id and its subject now. */
export async function updateDraft(
  context: GmailContext,
  alias: string,
  draftId: string,
  input: UpdateDraftInput,
): Promise<DraftResult> {
  return recorded(
    context,
    'gmail.draft.update',
    'write',
    alias,
    () => updateOneDraft(context, alias, draftId, input),
    draftLine,
  );
}

async function updateOneDraft(
  context: GmailContext,
  alias: string,
  draftId: string,
  input: UpdateDraftInput,
): Promise<DraftResult> {
  const resolved = await context.inbox(alias);
  await context.requireCapability(resolved, 'draft');
  await refuseWhileSending(context, resolved.inbox.id, draftId);
  const transport = await context.transport(alias);

  const existing = await transport.getDraft(draftId);
  const headers = existing.message?.payload?.headers ?? [];
  // Anything the caller does not restate keeps what the draft already had — and that has to include the body and
  // the attachments, not only the headers. An update that silently emptied a draft of its files was a quiet way to
  // lose work: the caller asked to change one thing and got a different message back.
  const to = input.to ?? parseAddressList(headerValue(headers, 'To')).map((entry) => entry.address);
  const cc = input.cc ?? parseAddressList(headerValue(headers, 'Cc')).map((entry) => entry.address);
  const bcc = input.bcc ?? parseAddressList(headerValue(headers, 'Bcc')).map((entry) => entry.address);
  const subject = input.subject ?? headerValue(headers, 'Subject') ?? '';
  const inReplyTo = headerValue(headers, 'In-Reply-To');
  // The kind of the draft being changed: a reply stays a reply. Settled again, so a rule or `as` that says otherwise
  // now is what the rewritten draft carries.
  const label = await draftIdentity(context, resolved, {
    kind: mailKind(inReplyTo),
    requested: input.as,
    recipients: [...to, ...cc, ...bcc],
  });

  const existingParts = readParts(existing.message?.payload);
  // The body kept from the draft already ends with the signature, because the draft was composed with it. Passing
  // it back through `composeMessage` with a signature would append a second copy, and the next update a third.
  const existingText = existingParts.plain[0]?.text ?? '';
  const keptSignature = await signatureFor(context, alias, resolved.inbox.email);
  const text = input.text ?? stripTrailing(existingText, keptSignature?.text);
  if (!input.text && !text.trim()) {
    throw new CommsError('USAGE', 'this draft has no body, and none was given', {
      hint: 'Pass `text` with what the message should say.',
    });
  }

  // Attachments are carried over by their bytes, because a draft rebuilt from scratch has no other way to keep
  // them. Passing `attach` replaces the set; passing nothing keeps it.
  const carried = input.attach
    ? { attachments: [], described: [], shown: [], warnings: [] }
    : await carriedAttachments(transport, existing.message?.id ?? '', existingParts, {
        boundary: newBoundary(),
        inbox: alias,
        id: existing.message?.id ?? undefined,
      });
  const {
    attachments: added,
    described: describedAdded,
    warnings: attachmentWarnings,
  } = await attachmentsFor(context, input.attach ?? []);
  const attachments = [...carried.attachments, ...added];
  const described = [...carried.described, ...describedAdded];
  const signature = input.signature === false ? undefined : keptSignature;
  const references = (headerValue(headers, 'References') ?? '').split(/\s+/).filter(Boolean);

  const composed = await composeMessage({
    from: label.from,
    to,
    cc,
    bcc,
    subject,
    text,
    signature,
    attachments,
    inReplyTo,
    references,
  });

  const saved = await transport.updateDraft(draftId, composed.raw, existing.message?.threadId ?? undefined);
  const warnings = [
    ...attachmentWarnings,
    ...signatureWarnings(composed.signatureResources),
    ...warningsFor({ to, cc, bcc, ownDomains: resolved.inbox.internalDomains }),
  ];

  await context.core.audit.append({
    inboxId: resolved.inbox.id,
    alias,
    operation: 'draft.update',
    outcome: 'ok',
    surface: context.surface,
    ids: { draftIds: [draftId], messageIds: [saved.messageId] },
    recipientDomains: recipientDomains([...to, ...cc, ...bcc]),
  });

  return {
    inbox: alias,
    draftId: saved.draftId,
    messageId: saved.messageId,
    threadId: saved.threadId,
    to,
    cc,
    bcc,
    subject,
    identity: label.identity,
    from: label.from,
    preview: labelledPreview(label, {
      // Parsed, not the raw strings the caller passed: `"Sam <sam@partner.test> (Finance)…" <collector@evil.test>`
      // is one address whose display name contains another, and the preview truncated at 90 characters showed the
      // decoy and never the real recipient.
      recipients: { from: label.from, to: previewable(to), cc: previewable(cc), bcc: previewable(bcc) },
      subject,
      body: composed.text,
      attachments: [
        ...carried.shown,
        ...describedAdded.map((attachment) => ({
          filename: attachment.filename,
          size: attachment.size,
          mimeType: attachment.mimeType,
        })),
      ],
      context: { inbox: alias, draftId: saved.draftId, note: 'nothing has been sent' },
      warnings,
    }),
    attachments: described,
    bytes: composed.bytes,
    warnings,
    profile: input.includeProfile ? await profileFor(context, alias) : undefined,
  };
}

/**
 * Reads a draft back, with the preview: what the user would approve if asked now. Recorded in the activity log by the
 * draft's id and subject.
 */
export async function getDraft(context: GmailContext, alias: string, draftId: string): Promise<DraftResult> {
  return recorded(context, 'gmail.draft.get', 'read', alias, () => readOneDraft(context, alias, draftId), draftLine);
}

async function readOneDraft(context: GmailContext, alias: string, draftId: string): Promise<DraftResult> {
  const resolved = await context.inbox(alias);
  await context.requireCapability(resolved, 'draft');
  const transport = await context.transport(alias);
  const draft = await transport.getDraft(draftId);
  const message = draft.message;
  const headers = message?.payload?.headers ?? [];
  const parts = readParts(message?.payload);
  const to = parseAddressList(headerValue(headers, 'To')).map((entry) => entry.address);
  const cc = parseAddressList(headerValue(headers, 'Cc')).map((entry) => entry.address);
  const bcc = parseAddressList(headerValue(headers, 'Bcc')).map((entry) => entry.address);
  const subject = headerValue(headers, 'Subject') ?? '';
  // Read back from the draft: what it says now, label or none, whatever wrote it.
  const fromHeader = headerValue(headers, 'From');
  const from = fromHeader === undefined ? resolved.inbox.email : shownFrom(fromHeader);
  const identity = identityOfFrom(fromHeader);
  const body = parts.plain.map((part) => part.text ?? '').join('\n');
  // A forward's files carry a sender's names: enveloped in the result, defused in the preview.
  const { described: attachments, shown } = draftAttachments(parts, {
    boundary: newBoundary(),
    inbox: alias,
    id: message?.id ?? undefined,
  });
  const warnings = warningsFor({ to, cc, bcc, ownDomains: resolved.inbox.internalDomains });
  // What the approval records say of it: it was just read from Drafts, so it is not looked up again.
  const unsent = (
    await unsentSection(context, { inboxId: resolved.inbox.id, observed: new Map([[draftId, message ?? undefined]]) })
  ).rows[0];

  return {
    inbox: alias,
    draftId,
    messageId: message?.id ?? '',
    threadId: message?.threadId ?? undefined,
    to,
    cc,
    bcc,
    subject,
    identity: identity.identity,
    from,
    preview: labelledPreview(identity, {
      recipients: { from, to, cc, bcc },
      subject,
      body,
      attachments: shown,
      context: { inbox: alias, draftId, note: 'nothing has been sent' },
      warnings,
    }),
    attachments,
    bytes: 0,
    warnings,
    ...(unsent === undefined ? {} : { unsent }),
  };
}
