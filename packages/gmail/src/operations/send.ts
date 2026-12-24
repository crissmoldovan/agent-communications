import {
  type ActDecision,
  type ActivityReplyTo,
  type AppApprover,
  type ApprovalObject,
  type ApprovalRecord,
  approveAndWaitSentence,
  type Caps,
  CommsError,
  type Config,
  canonicalAddress,
  domainOf,
  type Expectation,
  ensureSendEpochConfig,
  fenceOrStop,
  findById,
  handoffSentence,
  isPreparedBy,
  LEASE_LOST_BEFORE_SEND,
  type LegacyDrainReport,
  type MessageIdentity,
  type MessagePreview,
  newBoundary,
  OTHER_WORKSPACE_FLAG,
  ownerOf,
  type PublicApprovalView,
  parseAddressList,
  preparedSessionOf,
  refuseCrossingAtClaim,
  renderMessagePreview,
  resolveName,
  type SendPolicy,
  type StoredApproval,
  sameExpectation,
  securityNotice,
  sendEpochOf,
  stricterPolicy,
  type TaintAggregate,
  takeRequiredIn,
  truncateDisplay,
  withApproval,
  withSendingLease,
} from '@agentcomms/core';
import { itemOf, plain, recorded } from '../activity.ts';
import type { GmailContext, ResolvedInbox } from '../context.ts';
import {
  accountNameOf,
  fromFits,
  IDENTITIES,
  IDENTITY_WORDS,
  identityLine,
  identityOfFrom,
  labelSettingsOf,
  mailDecision,
  mailFrom,
  mailKind,
  rewriteFromField,
  sendableAddresses,
  shownFrom,
} from '../domain/agent-label.ts';
import { analyseDraft, type DraftAnalysis, type Unsendable, unsendable } from '../domain/outbound.ts';
import {
  addressField,
  domainField,
  expectationFields,
  type FieldEnvelope,
  gmailApprovalView,
} from '../domain/untrusted-fields.ts';
import { sendCertainlyRefused, sendThrottleOf, throttledRefusal } from '../gmail-api/errors.ts';
import { type GmailTransport, providerId } from '../gmail-api/transport.ts';
import { SENT_FOR_SEARCH } from '../search-capture.ts';
import { gmailOtherWorkspace, pinGmailTake, requireGmailTake, takeCallerOf, threadAnswered } from '../takes.ts';
import { VERSION } from '../version.ts';
import { refuseWhileSending } from './drafts.ts';
import type { HistoryResult } from './history-cache.ts';
import {
  allowedHere,
  bindingOf,
  boundDigest,
  checkedAsLine,
  messageIdOf,
  placeActs,
  type ReplyProof,
  replyProofOf,
  requireMailActs,
  stillBound,
} from './mail-acts.ts';
import { type UnsentSection, unsentSection } from './unsent.ts';
import { oneOf } from './words.ts';

/**
 * The send gate: prepare → approve → execute.
 *
 * Everything here exists to make one guarantee true — **nothing leaves this mailbox that a person has not seen in the
 * form it will arrive in.** Prepare reads the draft, refuses it outright if an agent could not have written it,
 * computes a digest over everything a recipient would see, and writes an approval record bound to that digest and to
 * the draft's message id, which Gmail changes on every save. Approval happens in the chat (policy `chat`), or through
 * a channel the model cannot answer (policy `confirm`). Execute re-reads the draft, checks it against the record one
 * last time, and only then calls Gmail — once, never retried.
 *
 * **This is the only module in the package that may cause mail to leave.** A test asserts that `transport.sendDraft`
 * is called from here and nowhere else, and the transport itself refuses any request to a send endpoint that is not
 * inside that one call.
 */

export interface SendPreparation {
  approvalId: string;
  inbox: string;
  draftId: string;
  /** What the person must read before approving. Show it verbatim; do not summarise it. */
  preview: string;
  /**
   * Who the message appears to come from (design 2026-10-15-agent-label, L3), settled here and bound by the approval
   * with the From line that says it: `agent`, labelled, or `me`. The preview's first line says which.
   */
  identity: MessageIdentity;
  /** True when the draft's From did not fit its identity, and its From header alone was rewritten (G2). */
  fromRewritten: boolean;
  policy: SendPolicy;
  /** The stricter of the live policy and anything risk escalation raised. */
  effectivePolicy: SendPolicy;
  riskFlags: string[];
  /**
   * Why each recipient that raised `recipient-tainted` raised it (design 2026-10-05 §D4): the address and its domain
   * as untrusted fields, and the stored aggregate's facts in this package's own words. Empty when none did.
   */
  taint: RecipientTaint[];
  /**
   * Present when this mailbox's correspondent domains could not be known — its cache untrustworthy and the scan that
   * would replace it failed, or the scan not committed to it — so a lookalike could not be ruled out (§D4).
   */
  correspondentHistory?: CorrespondentHistory | undefined;
  expect: Expectation;
  digest: string;
  expiresAt: string;
  /** What has to happen next, in the words to repeat to the user. */
  nextStep: string;
  /**
   * Where the approval stands (design 2026-10-05 §D8): pending, on its route, and whether a yes in the chat sends it
   * (`claimable`) or it waits for a person outside the chat.
   */
  approval: ApprovalObject;
  /**
   * What became of the approvals an earlier release prepared, by id, when this call was one that retired them
   * (`ensureSendEpochConfig`). Absent otherwise.
   */
  legacyDrain?: LegacyDrainReport | undefined;
}

/** `send list` and `gmail_send_list`: every approval as its public object, and the unsent section. */
export interface ApprovalList {
  approvals: Array<PublicApprovalView & { inbox: string | null }>;
  unsent: UnsentSection;
}

/** What a send that Gmail accepted without naming the message says, exactly (design 2026-10-05 §D8). */
export const SENT_WITHOUT_ID = 'sent; the provider returned no id';

export interface SendResult {
  inbox: string;
  approvalId: string;
  draftId: string;
  /**
   * The message Gmail filed, by its id — absent when Gmail accepted the send without naming it: then nothing records it
   * as used, and the approval reads `sending`, then `unknown` (§D8). Never an empty string.
   */
  sentMessageId?: string | undefined;
  /** What happened, in the words to repeat: "sent, message id …", or exactly {@link SENT_WITHOUT_ID}. */
  said: string;
  threadId: string | undefined;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  /** What Gmail says about the message it filed in Sent, read back after the send. */
  verified: { threadId: string | undefined; labelIds: string[] } | null;
  /** Bookkeeping that could not be written after Gmail confirmed the send. */
  note?: string | undefined;
  /**
   * Where the approval stands now that Gmail has the message (design 2026-10-05 §D8): `used`, with the message id —
   * or still `sending`, when that could not be recorded, which later reads as `unknown`. Never a `used` invented.
   */
  approval: ApprovalObject;
  /**
   * What became of the approvals an earlier release prepared, by id, when this call was one that retired them
   * (`ensureSendEpochConfig`). Absent otherwise.
   */
  legacyDrain?: LegacyDrainReport | undefined;
}

const LOOKALIKE_DISTANCE = 2;

/** Levenshtein distance, capped: only used to notice that `partner.test` and `partners.test` are neighbours. */
function distance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > LOOKALIKE_DISTANCE) return LOOKALIKE_DISTANCE + 1;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(
        (previous[j] ?? 0) + 1,
        (current[j - 1] ?? 0) + 1,
        (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[b.length] ?? LOOKALIKE_DISTANCE + 1;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Keeps the failure that stopped the send visible, adding only what could not be settled afterwards — and where the
 * approval stands now that it is settled (decision 8), whatever the failure said of it before.
 */
function noSendError(
  error: unknown,
  unrecorded: readonly string[],
  approval: ApprovalObject,
  // Gmail's own refusal of the send: certain, and said as such — nothing was sent (§D2).
  sayNothingSent = false,
): CommsError {
  const original =
    error instanceof CommsError ? error : new CommsError('UNEXPECTED', messageOf(error), { cause: error });
  const hint = [original.hint, ...unrecorded].filter((part) => part !== undefined);
  const message =
    sayNothingSent && !original.message.startsWith('nothing was sent')
      ? `nothing was sent: ${original.message}`
      : original.message;
  return new CommsError(original.code, message, {
    ...(hint.length === 0 ? {} : { hint: hint.join(' ') }),
    details: { ...original.details, approval },
    cause: error,
  });
}

/**
 * Where a claimed send's approval stands now, read under its lock — or, when that read fails, what `fallback` said: a
 * report never turns into a failure of the send it reports on.
 */
async function approvalNow(
  context: GmailContext,
  approvalId: string,
  owner: string,
  fallback: ApprovalObject,
): Promise<ApprovalObject> {
  try {
    return (await context.core.approvals.inspect(approvalId, { kind: 'send', owner })).outcome.approval;
  } catch {
    return fallback;
  }
}

/**
 * Settles a failure known to have happened before Gmail sent anything, without one failed write skipping another.
 *
 * `recorded` is for a failure whose approval is settled already — the fence's, which records `lease-lost-before-send`
 * itself: the slot is given back and the audit written, and the refusal says where the approval stands now.
 */
async function recordNoSend(
  context: GmailContext,
  options: { alias: string; inboxId: string; approvalId: string; draftId: string },
  // The claim's own token, kept apart from what is audited: only the call that claimed records the outcome.
  claimToken: string,
  // Where the approval stood when it was claimed: what the refusal says if its failure cannot be recorded.
  claimed: ApprovalObject,
  error: unknown,
  how: { sayNothingSent?: boolean; recorded?: string } = {},
): Promise<CommsError> {
  const unrecorded: string[] = [];
  const said = how.recorded ?? messageOf(error);
  let settled = claimed;
  try {
    await context.core.ledger.release(options.inboxId, options.approvalId);
  } catch (failure) {
    unrecorded.push(`the capacity slot could not be released (${messageOf(failure)})`);
  }
  if (how.recorded === undefined) {
    try {
      settled = await context.core.approvals.approvalOf(
        await context.core.approvals.complete(options.approvalId, claimToken, { error: said }),
      );
    } catch (failure) {
      unrecorded.push(`the approval could not be marked failed (${messageOf(failure)})`);
    }
  } else {
    settled = await approvalNow(context, options.approvalId, options.inboxId, claimed);
  }
  try {
    await context.core.audit.append({
      inboxId: options.inboxId,
      alias: options.alias,
      operation: 'send.execute',
      outcome: 'failed',
      surface: context.surface,
      ids: { approvalIds: [options.approvalId], draftIds: [options.draftId] },
      reason: [said, ...unrecorded].join('; '),
    });
  } catch (failure) {
    unrecorded.push(`the audit log could not record the failure (${messageOf(failure)})`);
  }
  return noSendError(error, unrecorded, settled, how.sayNothingSent);
}

function capsFor(defaults: { sendCaps: { perHour: number; perDay: number } }): Caps {
  return { perHour: defaults.sendCaps.perHour, perDay: defaults.sendCaps.perDay };
}

/** Every address this mailbox can be: its own, plus each verified send-as. Never tainted, never "first-time". */
async function ownAddresses(transport: GmailTransport, inbox: ResolvedInbox): Promise<Set<string>> {
  const own = new Set<string>([canonicalAddress(inbox.inbox.email)]);
  try {
    for (const entry of await transport.listSendAs()) own.add(canonicalAddress(entry.sendAsEmail));
  } catch {
    // A mailbox that will not list its send-as addresses still has its own; this only widens the exemption.
  }
  return own;
}

/**
 * Where the correspondent domains came from, when it was not a fresh scan or a fresh cache entry: the cache could not
 * be trusted and its recovery scan failed, or the scan's observation could not be committed (design 2026-10-05 §D4).
 * Either keeps the lookalike check's escalation, rather than concluding there is no lookalike.
 */
export type CorrespondentHistory = 'cache-malformed' | 'cache-write-failed';

/**
 * The domains this mailbox has written to recently.
 *
 * From the last two hundred sent messages — one list, and at most two hundred metadata reads — or from the shared cache
 * while a scan's answer is fresh, so a prepare and the terminal approval of one draft scan once between them. It is the
 * yardstick a lookalike is measured against, so it has to come from the mailbox's history rather than from the draft
 * under examination.
 */
async function correspondentDomains(
  context: GmailContext,
  transport: GmailTransport,
  inboxId: string,
): Promise<{ domains: Set<string>; doubt: CorrespondentHistory | undefined }> {
  const cached = await context.historyCache.readCorrespondents(inboxId);
  if (cached.state === 'ok' && cached.value !== null) return { domains: new Set(cached.value), doubt: undefined };
  const domains = new Set<string>();
  let scanned = true;
  try {
    const page = await transport.listMessages({ query: 'in:sent', maxResults: 200 });
    for (const { id } of page.ids.slice(0, 200)) {
      const message = await transport.getMessageMetadata(id);
      for (const header of message.payload?.headers ?? []) {
        if (!/^(to|cc|bcc)$/i.test(header.name ?? '')) continue;
        for (const entry of (header.value ?? '').split(',')) {
          const domain = domainOf(canonicalAddress(entry.replace(/^.*<|>.*$/g, '').trim()));
          if (domain) domains.add(domain);
        }
      }
    }
  } catch {
    // A mailbox that will not answer leaves the set as far as it got, which fires fewer lookalike flags — a quieter
    // preview, not a wrong one, and every other check still runs. Not an observation: nothing is cached.
    scanned = false;
  }
  // A cache that could not be trusted, and no scan to put in its place: no conclusion that there is no lookalike.
  if (!scanned) return { domains, doubt: cached.state === 'malformed' ? 'cache-malformed' : undefined };
  try {
    await context.historyCache.recordCorrespondents(inboxId, [...domains]);
  } catch {
    return { domains, doubt: 'cache-write-failed' };
  }
  return { domains, doubt: undefined };
}

/**
 * How the check of this mailbox's prior sends to one address ended (design 2026-10-05 §D4): what was found — live, or
 * from the shared cache while fresh — or that the cache could not be trusted (`cache-malformed`) or what was found
 * could not be committed to it (`cache-write-failed`). Anything but `written` is treated as not written.
 */
export type HistoryCheck = HistoryResult | 'cache-malformed' | 'cache-write-failed';

/** The most Gmail history requests one recipient analysis starts, across all its recipients (§D4). */
export const HISTORY_BUDGET = 200;

/** The most hits one address's check reads before it answers "not written" (§D4). */
export const HISTORY_HITS = 50;

/** What each unchecked answer says in a preview: never turned into a correspondence exemption (§D4). */
const HISTORY_QUALIFICATION: Partial<Record<HistoryCheck, string>> = {
  'budget-exhausted':
    'prior-send history was not fully checked (the 200-read budget was reached); treated as not previously written.',
  'provider-error': 'prior-send history could not be checked; treated as not previously written.',
  'cache-malformed': 'prior-send history could not be read from its cache; treated as not previously written.',
  'cache-write-failed': 'prior-send history was checked but could not be recorded; treated as not previously written.',
};

/** What a removed mailbox is called where a stored aggregate names it: its id is software data, and means nothing. */
const REMOVED_MAILBOX = 'a mailbox no longer connected';

/** One operation's history requests: each `listMessages` and `getMessageMetadata` takes one before it starts. */
interface HistoryBudget {
  remaining: number;
}

/** The canonical recipients of a sent message, from its To, Cc and Bcc headers. */
function recipientsOf(message: {
  payload?: { headers?: Array<{ name?: string | null; value?: string | null }> | null } | null;
}): string[] {
  return (message.payload?.headers ?? [])
    .filter((header) => /^(to|cc|bcc)$/i.test(header.name ?? ''))
    .flatMap((header) => (header.value ?? '').split(','))
    .map((value) => canonicalAddress(value.replace(/^.*<|>.*$/g, '').trim()));
}

/**
 * Has this mailbox written to this exact address before — within both bounds (design 2026-10-05 §D4)?
 *
 * Gmail's search is fuzzy — it matches display names and partial addresses — so it asks for the address in To, Cc and
 * Bcc, pages through at most fifty hits, and confirms each by comparing its parsed recipients: the headers comma-split
 * and display-name wrappers regex-stripped before an exact canonical comparison, which is deliberately not RFC
 * mailbox-list parsing. A false "we have written to them" would remove exactly the warning a tainted or first-time
 * recipient is there to raise, so every doubt answers no: fifty fuzzy hits with the exact one fifty-first, a budget
 * spent (`budget`, shared by every recipient of one operation, is taken before each request starts), or a provider
 * error.
 */
async function hasWrittenTo(
  transport: GmailTransport,
  canonical: string,
  budget: HistoryBudget,
): Promise<HistoryResult> {
  const query = `in:sent {to:${canonical} cc:${canonical} bcc:${canonical}}`;
  let checked = 0;
  let pageToken: string | undefined;
  try {
    do {
      if (budget.remaining <= 0) return 'budget-exhausted';
      budget.remaining -= 1;
      const page = await transport.listMessages({ query, maxResults: HISTORY_HITS - checked, pageToken });
      for (const { id } of page.ids) {
        if (checked >= HISTORY_HITS) break;
        if (!id) continue;
        if (budget.remaining <= 0) return 'budget-exhausted';
        budget.remaining -= 1;
        const message = await transport.getMessageMetadata(id);
        checked += 1;
        if (recipientsOf(message).includes(canonical)) return 'written';
      }
      pageToken = page.nextPageToken;
    } while (pageToken !== undefined && checked < HISTORY_HITS);
    return 'not-written';
  } catch {
    return 'provider-error';
  }
}

interface RecipientFacts {
  /** As the draft has it: what the preview shows. */
  address: string;
  canonical: string;
  domain: string;
  external: boolean;
  firstTime: boolean;
  /** What the taint store matched, by D4's formula — the exact address, which wins, or its domain alone. */
  match: 'address' | 'domain' | null;
  tainted: boolean;
  /** The stored aggregate's facts, for a tainted recipient: trusted words, never the address or domain. */
  explanation: string[];
  /** `own` for this mailbox's own address, which is never checked. */
  historyCheck: HistoryCheck | 'own';
  lookalikeOf: string | null;
  note: string;
}

/**
 * Why a recipient raised `recipient-tainted`, as a result carries it (design 2026-10-05 §D4). The address and domain
 * are a sender's — through `addressField` and `domainField`, never in trusted prose; `facts` are this package's words
 * about the stored aggregate — the mailboxes by name, a date, a template — and say only what the store holds.
 */
export interface RecipientTaint {
  address: string;
  domain: string;
  match: 'address' | 'domain';
  facts: string[];
  historyCheck: HistoryCheck;
}

/**
 * D4's separate statements about one stored aggregate. Never one sighting: the store keeps the newest time, the
 * strongest source and the union of mailboxes independently, so they are said independently.
 */
function explain(aggregate: TaintAggregate | undefined, names: ReadonlyMap<string, string>): string[] {
  if (aggregate === undefined) return [];
  const known = [...new Set(aggregate.inboxIds.filter((id) => names.has(id)).map((id) => names.get(id) as string))];
  const removed = new Set(aggregate.inboxIds.filter((id) => !names.has(id))).size;
  const mailboxes = [
    ...known,
    ...(removed === 0 ? [] : [removed === 1 ? REMOVED_MAILBOX : `${removed} mailboxes no longer connected`]),
  ];
  return [
    `seen in mail read in these mailboxes within the last seven days: ${mailboxes.join(', ')}`,
    `most recently on ${aggregate.at.slice(0, 10)}`,
    ...(aggregate.source === 'header' ? ['seen at least once in a header'] : []),
  ];
}

/**
 * What is known about each recipient, and what it means for the policy.
 *
 * Risk escalation exists because `chat` trusts the agent to show the preview: a send to somebody the user has never
 * written to, at an address that arrived in a message we read this week, is exactly the shape of an exfiltration, and
 * it is worth taking out of the agent's hands entirely. D4's formula decides it:
 * `(seen.address || (seen.domain && external)) && !written` — an exact stored address escalates internal or external,
 * a domain match only for a recipient external to this mailbox, and a send this mailbox made to the exact address,
 * found within both bounds, suppresses either.
 */
async function studyRecipients(
  context: GmailContext,
  transport: GmailTransport,
  inbox: ResolvedInbox,
  analysis: DraftAnalysis,
): Promise<{ facts: RecipientFacts[]; flags: string[]; correspondentHistory: CorrespondentHistory | undefined }> {
  const own = await ownAddresses(transport, inbox);
  const internal = new Set(inbox.inbox.internalDomains.map((domain) => domain.toLowerCase()));
  // Each recipient once, in a deterministic order: To, then Cc, then Bcc, by canonical address.
  const everyone = new Map<string, string>();
  for (const address of [...analysis.to, ...analysis.cc, ...analysis.bcc]) {
    const canonical = canonicalAddress(address);
    if (!everyone.has(canonical)) everyone.set(canonical, address);
  }
  // The domains this mailbox actually corresponds with, read from Sent rather than assembled from this draft's own
  // recipients. Built the latter way, a message addressed *only* to a lookalike had nothing to compare against and
  // the check never fired — which is precisely the message the check exists for.
  const correspondents = await correspondentDomains(context, transport, inbox.inbox.id);
  const knownDomains = correspondents.domains;
  for (const address of own) {
    const domain = domainOf(address);
    if (domain) knownDomains.add(domain);
  }
  for (const domain of internal) knownDomains.add(domain);
  const names = new Map(Object.entries((await context.config()).inboxes).map(([alias, entry]) => [entry.id, alias]));
  const histories = await priorSends(context, transport, inbox.inbox.id, [...everyone.keys()], own);
  const facts: RecipientFacts[] = [];

  for (const [canonical, address] of everyone) {
    const domain = domainOf(canonical) ?? '';
    const external = !own.has(canonical) && !internal.has(domain);
    const seen = await context.core.taint.check(canonical);
    const historyCheck = histories.get(canonical) ?? 'own';
    const written = historyCheck === 'own' || historyCheck === 'written';
    // A domain in the store counts only for a recipient external to this mailbox (the store already leaves public
    // providers' domains out); an exact address counts either way, and wins the explanation.
    const match = seen.address ? 'address' : seen.domain && external ? 'domain' : null;
    const tainted = match !== null && !written;
    facts.push({
      address,
      canonical,
      domain,
      external,
      firstTime: external && !written,
      match,
      // A tainted address that we have written to before is somebody we already correspond with.
      tainted,
      explanation: tainted ? explain(match === 'address' ? seen.addressSeen : seen.domainSeen, names) : [],
      historyCheck,
      lookalikeOf: null,
      note: '',
    });
  }

  for (const fact of facts) {
    if (!fact.firstTime) continue;
    for (const known of knownDomains) {
      if (known !== fact.domain && distance(known, fact.domain) <= LOOKALIKE_DISTANCE) {
        fact.lookalikeOf = known;
        break;
      }
    }
  }

  for (const fact of facts) {
    // An unchecked history is said wherever its answer mattered: for an external recipient, or an exact sighting.
    const qualification =
      fact.historyCheck === 'own' || !(fact.external || fact.match === 'address')
        ? undefined
        : HISTORY_QUALIFICATION[fact.historyCheck];
    fact.note = [
      fact.external ? 'EXTERNAL' : 'internal',
      fact.firstTime ? 'FIRST-TIME' : '',
      fact.tainted
        ? `${fact.match === 'address' ? 'ADDRESS' : 'DOMAIN'} SEEN IN MAIL YOU READ (${fact.explanation.join('; ')})`
        : '',
      fact.lookalikeOf ? `LOOKS LIKE ${fact.lookalikeOf}` : '',
      qualification ?? '',
    ]
      .filter(Boolean)
      .join(' · ');
  }

  const flags: string[] = [];
  if (facts.some((fact) => fact.tainted)) flags.push('recipient-tainted');
  if (analysis.attachments.length > 0 && facts.some((fact) => fact.firstTime)) {
    flags.push('attachment-to-first-time-recipient');
  }
  if (facts.some((fact) => fact.lookalikeOf)) flags.push('lookalike-domain');
  // Correspondents that could not be known for a first-time recipient: a lookalike cannot be ruled out (§D4).
  const correspondentHistory = correspondents.doubt;
  if (correspondentHistory !== undefined && facts.some((fact) => fact.firstTime)) flags.push('lookalike-unchecked');
  return { facts, flags, correspondentHistory };
}

/**
 * Every recipient's prior-send answer, in order: from the shared cache while fresh — which costs nothing — and live,
 * within one budget of 200 requests, for the rest; then what was found live, committed to the cache in one locked
 * change (design 2026-10-05 §D4).
 *
 * Two doubts are never turned into "written". A cache file that cannot be trusted answers every address
 * `cache-malformed` — not written, and nothing asked of Gmail — and is replaced by a valid write. An observation that
 * could not be committed is `cache-write-failed`: whatever it found, it suppresses nothing.
 */
async function priorSends(
  context: GmailContext,
  transport: GmailTransport,
  inboxId: string,
  canonicals: readonly string[],
  own: ReadonlySet<string>,
): Promise<Map<string, HistoryCheck>> {
  const others = canonicals.filter((canonical) => !own.has(canonical));
  const answers = new Map<string, HistoryCheck>();
  const cached = await context.historyCache.readAddresses(inboxId, others);
  if (cached.state === 'malformed') {
    for (const canonical of others) answers.set(canonical, 'cache-malformed');
    // Replaced by a valid locked write, with nothing in it this operation could vouch for.
    await context.historyCache.recordAddresses(inboxId, new Map()).catch(() => undefined);
    return answers;
  }
  const budget: HistoryBudget = { remaining: HISTORY_BUDGET };
  const observed = new Map<string, HistoryResult>();
  for (const canonical of others) {
    const hit = cached.value.get(canonical);
    if (hit !== undefined) {
      answers.set(canonical, hit.result);
      continue;
    }
    const result = await hasWrittenTo(transport, canonical, budget);
    observed.set(canonical, result);
    answers.set(canonical, result);
  }
  if (observed.size > 0) {
    try {
      await context.historyCache.recordAddresses(inboxId, observed);
    } catch {
      for (const canonical of observed.keys()) answers.set(canonical, 'cache-write-failed');
    }
  }
  return answers;
}

/** The tainted recipients' explanations, the sender's parts through this package's field helpers (§D4). */
function taintOf(facts: readonly RecipientFacts[], envelope: FieldEnvelope): RecipientTaint[] {
  return facts.flatMap((fact) =>
    fact.tainted && fact.match !== null && fact.historyCheck !== 'own'
      ? [
          {
            address: addressField(fact.canonical, 'recipient', envelope),
            domain: domainField(fact.domain, 'recipient-domain', envelope),
            match: fact.match,
            facts: fact.explanation,
            historyCheck: fact.historyCheck,
          },
        ]
      : [],
  );
}

function expectationOf(analysis: DraftAnalysis): Expectation {
  return { to: analysis.to, cc: analysis.cc, bcc: analysis.bcc, subject: analysis.subject };
}

/** Reads the draft and everything the approval will be bound to. Used by prepare and again by execute. */
async function readDraft(
  context: GmailContext,
  alias: string,
  draftId: string,
): Promise<{ analysis: DraftAnalysis; draftMessageId: string; refusals: Unsendable[] }> {
  const transport = await context.transport(alias);
  const draft = await transport.getDraft(draftId);
  if (!draft.message?.id) {
    throw new CommsError('NOT_FOUND', `there is no draft ${draftId} in this mailbox`, {
      hint: handoffSentence(
        context.handoffs.own(['draft', 'list', '--inbox', alias]),
        (command) => `List them with ${command}.`,
      ),
    });
  }
  const sendAs = await transport.listSendAs().catch(() => []);
  const { analysis, refusals } = await analyseDraft({
    message: draft.message,
    threadId: draft.message.threadId ?? undefined,
    sendAs,
    fetchAttachment: (attachmentId) => transport.getAttachment(draft.message?.id ?? '', attachmentId),
  });
  return { analysis, draftMessageId: draft.message.id, refusals };
}

function previewFor(options: {
  analysis: DraftAnalysis;
  facts: RecipientFacts[];
  record: ApprovalRecord;
  alias: string;
  effectivePolicy: SendPolicy;
  /** The risk flags this look raised: one the preview says in words of its own. */
  flags?: readonly string[] | undefined;
  /** The From line this prepare rewrote, as it was (G2): said on the line after the identity. */
  rewrittenFrom?: string | undefined;
  /** A security fix is out (design 2026-10-16, U7): the line the preview opens with, asked once. Display only. */
  security?: string | null | undefined;
  /** What the behaviour rules allow where this send lands (design 2026-10-19-agent-behaviour-rules, B4). */
  allowedHere?: string | undefined;
  /** "Taken by this session at 11:02.": the take this send answers, when this session holds it (design 2026-10-26). */
  taken?: string | null | undefined;
  /** What it was checked as, when it answers a message here: `Checked as: reply to …` (B4). */
  checkedAs?: string | undefined;
  /** The preflight (workspaces WS36): this session is working on another workspace's message. Said before all else. */
  otherWorkspace?: string | null | undefined;
}): string {
  const { analysis, facts, record, alias } = options;
  // Every way the draft writes a recipient carries that recipient's note: the note is this package's words alone.
  const byCanonical = new Map(facts.map((fact) => [fact.canonical, fact.note]));
  const notes: Record<string, string> = {};
  for (const address of [...analysis.to, ...analysis.cc, ...analysis.bcc]) {
    const note = byCanonical.get(canonicalAddress(address));
    if (note) notes[address] = note;
  }
  const warnings: string[] = [];
  if (analysis.signatureResources.length > 0) {
    warnings.push(`signature loads ${analysis.signatureResources.length} image(s) from the internet when opened`);
  }
  if (analysis.bcc.length > 0) {
    warnings.push(`${analysis.bcc.length} blind recipient(s) — the others will not see them`);
  }
  if (options.flags?.includes('lookalike-unchecked')) {
    warnings.push(
      'the domains this mailbox writes to could not be read, so a lookalike recipient domain could not be ruled out',
    );
  }
  const preview: MessagePreview = {
    recipients: {
      from: analysis.from,
      to: analysis.to,
      cc: analysis.cc,
      bcc: analysis.bcc,
      // Only when it points somewhere else: a Reply-To equal to From is noise, and noise in a preview is what
      // teaches people to skim it.
      replyTo: analysis.replyTo.filter((address) => canonicalAddress(address) !== canonicalAddress(analysis.from)),
    },
    subject: analysis.subject,
    body: analysis.text,
    attachments: analysis.attachments,
    context: {
      inbox: alias,
      approvalId: record.approvalId,
      draftId: record.draftId,
      note: 'nothing has been sent',
    },
    recipientNotes: notes,
    /*
     * Only for a reply. Gmail gives every draft a thread id, a new message's too, so the id alone said "reply" for
     * everything. What makes a draft a reply is In-Reply-To or References. Display text only: the digest binds the
     * thread id and both headers, and is unchanged by this.
     */
    thread:
      analysis.threadId && (analysis.inReplyTo?.trim() || analysis.references.length > 0)
        ? `reply in conversation ${analysis.threadId}`
        : undefined,
    links: analysis.links,
    warnings,
    policy:
      options.effectivePolicy === 'confirm'
        ? 'Policy: confirm — this send needs approval outside the chat before it can go.'
        : 'Policy: chat — send only after the user approves this exact preview.',
  };
  // First, a send from another workspace than this session is working on (WS36): it is why this needs a yes. Then a
  // security fix this machine does not install on its own, when there is one to ask about (U7); then who it appears to
  // come from — read from the From line the approval binds, so the terminal's approval says what the prepare said (L3);
  // then, when this prepare rewrote that line, what it was; then what the rules allow here (B4).
  const lines = [
    ...(options.otherWorkspace ? [options.otherWorkspace] : []),
    ...(options.security ? [options.security] : []),
    identityLine(identityOfFrom(analysis.from)),
  ];
  if (options.rewrittenFrom !== undefined) {
    lines.push(
      `The From line was rewritten for this send, its header alone: it was ${truncateDisplay(options.rewrittenFrom, 120)}`,
    );
  }
  if (options.checkedAs !== undefined) lines.push(options.checkedAs);
  if (options.allowedHere !== undefined) lines.push(options.allowedHere);
  if (typeof options.taken === 'string') lines.push(options.taken);
  return `${lines.join('\n')}\n${renderMessagePreview(preview)}`;
}

/** A draft as `readDraft` reads it. */
type ReadDraft = Awaited<ReturnType<typeof readDraft>>;

/**
 * G2: settles who this send appears to come from and, when the draft's From does not say it, rewrites that header
 * alone and replaces the draft with the result — read again, so the approval is bound to what Gmail now holds. A
 * draft from an address this mailbox may not send as is refused rather than relabelled, and is left as it was.
 */
async function fitFrom(
  context: GmailContext,
  resolved: ResolvedInbox,
  draftId: string,
  read: ReadDraft,
  requested: MessageIdentity | undefined,
): Promise<{ read: ReadDraft; identity: MessageIdentity; rewrittenFrom: string | undefined }> {
  const config = await context.config();
  const transport = await context.transport(resolved.alias);
  const settings = labelSettingsOf(config);
  const { analysis } = read;
  const decision = mailDecision({
    settings,
    account: accountNameOf(config, resolved),
    accountId: resolved.inbox.id,
    kind: mailKind(analysis.inReplyTo),
    requested,
    recipients: [...analysis.to, ...analysis.cc, ...analysis.bcc],
  });
  const parsed = parseAddressList(analysis.from);
  const address = parsed.length === 1 ? (parsed[0]?.address ?? resolved.inbox.email) : resolved.inbox.email;
  // As `me`, a From that carries no label already fits, whatever address it names: nothing is rewritten, as before.
  if (decision.identity === 'me' && parsed.length === 1 && !identityOfFrom(analysis.from).phrase) {
    return { read, identity: 'me', rewrittenFrom: undefined };
  }
  const sendAs = await transport.listSendAs().catch(() => []);
  if (!sendableAddresses(resolved.inbox.email, sendAs).has(address)) {
    throw new CommsError(
      'BAD_DATA',
      'this draft is from an address this mailbox cannot send as, so it cannot be labelled',
      {
        hint: 'Review it and send it from Gmail, or write it again from one of this mailbox’s addresses.',
      },
    );
  }
  const wanted = mailFrom(decision, { address, sendAs, settings, accountId: resolved.inbox.id });
  if (fromFits(analysis.from, wanted)) return { read, identity: wanted.identity, rewrittenFrom: undefined };

  // A change to the draft, as `draft update` is one: never under a send that stands on it.
  await refuseWhileSending(context, resolved.inbox.id, draftId);
  const stored = await transport.getDraftRaw(draftId);
  if (stored.messageId !== read.draftMessageId) {
    throw new CommsError('APPROVAL_VOID', 'the draft changed while it was being prepared', {
      hint: 'Prepare the send again to see what it says now.',
    });
  }
  await transport.updateDraft(draftId, rewriteFromField(stored.raw, wanted.from), stored.threadId);
  await context.core.audit.append({
    inboxId: resolved.inbox.id,
    alias: resolved.alias,
    operation: 'draft.relabel',
    outcome: 'ok',
    surface: context.surface,
    ids: { draftIds: [draftId], messageIds: [read.draftMessageId] },
    reason: `From rewritten as ${wanted.identity}`,
  });
  const again = await readDraft(context, resolved.alias, draftId);
  if (again.refusals.length > 0) {
    throw unsendable(again.refusals, { boundary: newBoundary(), inbox: resolved.alias, id: draftId });
  }
  // What Gmail kept is what is bound: a From it did not keep as written is refused, never sent as something else.
  if (!fromFits(again.analysis.from, wanted)) {
    throw new CommsError('UNEXPECTED', 'Gmail did not keep the From line this draft was given', {
      hint: 'Nothing was sent. Review the draft and send it from Gmail.',
    });
  }
  return { read: again, identity: wanted.identity, rewrittenFrom: shownFrom(analysis.from) };
}

/**
 * Step one. Reads the draft, refuses it if an agent could not have written it, and records an approval bound to this
 * exact content. Nothing is sent, and preparing twice is free: each prepare is its own record.
 */
export async function prepareSend(
  context: GmailContext,
  alias: string,
  draftId: string,
  options: {
    /**
     * `me` or `agent`: what the person said for this message (L3). Left out, the rules and then `agent` decide.
     * Checked here, so a word that is not one is refused alike from either surface.
     */
    as?: string | undefined;
  } = {},
): Promise<SendPreparation> {
  /*
   * Recorded in the activity log as an approval asked for: its id, the draft and its subject, and the recipients — and,
   * when the draft answers a message this mailbox holds, that message and its thread (0.32.0 §3.6), as the proof the
   * prepare already made found it: no further call to Gmail.
   */
  const made = await recorded(
    context,
    'gmail.send.prepare',
    'approval',
    alias,
    () => prepareOneSend(context, alias, draftId, options),
    ({ prepared, replyTo }) => ({
      approvalId: prepared.approvalId,
      items: [itemOf(prepared.draftId, prepared.expect.subject)],
      recipients: activityRecipients(prepared.expect),
      draftId: prepared.draftId,
      ...(replyTo === undefined ? {} : { replyTo }),
    }),
  );
  return made.prepared;
}

/** The message a proof found, as an activity line names what a send answers. */
function replyToOf(proof: ReplyProof | undefined): ActivityReplyTo | undefined {
  return proof === undefined
    ? undefined
    : { messageId: proof.messageId, ...(proof.threadId === undefined ? {} : { threadId: proof.threadId }) };
}

/**
 * The message a proven reply answers, as a take names it (§6): a message this mailbox received, never its own. A
 * follow-up to its own mail answers its thread's newest message this mailbox received, and is refused while another
 * session has any of them (`threadAnswered`, security review of 0.35.0) — none, in a thread of its own mail alone.
 */
async function answeredBy(
  context: GmailContext,
  transport: GmailTransport,
  resolved: ResolvedInbox,
  proof: ReplyProof | undefined,
): Promise<string | undefined> {
  if (proof === undefined) return undefined;
  if (!proof.sent) return proof.messageId;
  return threadAnswered(context, transport, resolved, proof.threadId);
}

/**
 * The message a send answers, asked again at the claim (design 2026-10-26-taking-messages §6): from the proof the
 * binding already read, or — only where a take could matter, the mailbox requiring one or holding any — the mailbox,
 * once more. A mailbox where nobody takes anything is asked nothing more than before.
 */
async function answeredAtClaim(
  context: GmailContext,
  transport: GmailTransport,
  resolved: ResolvedInbox,
  config: Config,
  analysis: DraftAnalysis,
  known: ReplyProof | undefined,
): Promise<string | undefined> {
  if (messageIdOf(analysis.inReplyTo) === undefined) return undefined;
  if (known !== undefined) return answeredBy(context, transport, resolved, known);
  const matters = takeRequiredIn(config, resolved.inbox.id) || (await context.core.takes.recordsIn(resolved.inbox.id));
  return matters ? answeredBy(context, transport, resolved, await replyProofOf(transport, analysis)) : undefined;
}

/**
 * The preflight at the claim (design 2026-11-06-workspaces WS36). A send prepared with the line has been shown it, and
 * goes on as it stands. One prepared without it, by a session now working on another workspace's message, was never shown
 * it, so it is refused and voided: "prepare it again", so the preview is always what the person saw. What can't be read, or
 * can't be told, refuses and leaves the approval as it was (`refuseCrossingAtClaim`, security review F8).
 *
 * A mailbox where nobody takes anything is read nothing more for this: Gmail is asked what a reply answers only when that
 * is all that stands between this send and a refusal, as when the message was handed over and never taken.
 */
async function refuseNewCrossing(
  context: GmailContext,
  resolved: ResolvedInbox,
  config: Config,
  record: ApprovalRecord,
  analysis: DraftAnalysis,
  answered: string | undefined,
): Promise<void> {
  if (record.riskFlags.includes(OTHER_WORKSPACE_FLAG)) return;
  let crossing = await gmailOtherWorkspace(context, resolved, config, answered);
  if (crossing.crossing && answered === undefined && messageIdOf(analysis.inReplyTo) !== undefined) {
    const transport = await context.transport(resolved.alias);
    const proven = await answeredBy(context, transport, resolved, await replyProofOf(transport, analysis));
    if (proven !== undefined) crossing = await gmailOtherWorkspace(context, resolved, config, proven);
  }
  await refuseCrossingAtClaim(context.core.approvals, {
    approvalId: record.approvalId,
    crossing,
    expect: { kind: 'send' },
    preparedByCaller: isPreparedBy(record, await takeCallerOf(context)),
  });
}

/** A send's recipients as its activity line keeps them: To, Cc and Bcc, as addresses. */
function activityRecipients(expect: Pick<Expectation, 'to' | 'cc' | 'bcc'>): string[] {
  return [...expect.to, ...expect.cc, ...expect.bcc].flatMap((address) => plain(address) ?? []);
}

async function prepareOneSend(
  context: GmailContext,
  alias: string,
  draftId: string,
  options: { as?: string | undefined },
): Promise<{ prepared: SendPreparation; replyTo: ActivityReplyTo | undefined }> {
  const requested = oneOf(options.as, IDENTITIES, IDENTITY_WORDS);
  // First: the configuration this send's epoch is read from is version 3, and an earlier release's records are retired.
  const { legacyDrain } = await ensureSendEpochConfig(context.core, { now: context.now });
  const resolved = await context.inbox(alias);
  await context.requireCapability(resolved, 'draft');
  const config = await context.config();
  const livePolicy: SendPolicy = resolved.inbox.sendPolicy ?? config.defaults.sendPolicy;
  if (livePolicy === 'never') {
    throw new CommsError('POLICY_NEVER', `sending from ${alias} is turned off (policy: never)`, {
      hint: handoffSentence(
        context.handoffs.own(['inbox', 'policy', alias, '--send', 'confirm']),
        (command) => `The draft is in Gmail; send it from there, or change the policy with ${command} in a terminal.`,
        { instead: 'The draft is in Gmail; send it from there.' },
      ),
    });
  }

  const transport = await context.transport(alias);
  const first = await readDraft(context, alias, draftId);
  if (first.refusals.length > 0) {
    throw unsendable(first.refusals, { boundary: newBoundary(), inbox: alias, id: draftId });
  }
  if (first.analysis.to.length === 0 && first.analysis.cc.length === 0 && first.analysis.bcc.length === 0) {
    throw new CommsError('BAD_DATA', 'this draft has no recipients', { hint: 'Add them and prepare the send again.' });
  }
  // What this send is to each recipient — a reply to whoever was on the message it answers, proven from the mailbox,
  // or a new message — and whether the behaviour rules allow that at every recipient (design
  // 2026-10-19-agent-behaviour-rules, B2–B4): before the draft is relabelled, and before any approval or preview exists.
  // A mailbox that cannot be asked raises TRANSIENT here, and nothing is prepared.
  const firstProof = await replyProofOf(transport, first.analysis);
  requireMailActs(context, config, resolved, placeActs(first.analysis, firstProof), first.analysis);
  // Taking messages (design 2026-10-26-taking-messages §6): a reply to a message this mailbox received needs this
  // session's take where the mailbox asks for one, and is refused while someone else has it — before the draft is
  // relabelled, and before any approval or preview exists. A follow-up to its own mail answers its thread's.
  const firstAnswered = await answeredBy(context, transport, resolved, firstProof);
  const firstTake =
    firstAnswered === undefined ? null : await requireGmailTake(context, resolved, firstAnswered, 'gmail.send.prepare');
  // Who it appears to come from, and a From that says so — rewritten, its header alone, when it does not (G2).
  const fitted = await fitFrom(context, resolved, draftId, first, requested);
  const { analysis, draftMessageId } = fitted.read;
  // The draft as it is bound, after any relabelling, checked as what it is: proven again only if what it answers moved.
  const proof = analysis.inReplyTo === first.analysis.inReplyTo ? firstProof : await replyProofOf(transport, analysis);
  const acts = placeActs(analysis, proof);
  const allowed = requireMailActs(context, config, resolved, acts, analysis);
  const answered = proof === firstProof ? firstAnswered : await answeredBy(context, transport, resolved, proof);
  const take =
    answered === firstAnswered
      ? firstTake
      : answered === undefined
        ? null
        : await requireGmailTake(context, resolved, answered, 'gmail.send.prepare');

  const {
    facts,
    flags: studied,
    correspondentHistory,
  } = config.defaults.riskEscalation
    ? await studyRecipients(context, transport, resolved, analysis)
    : { facts: [], flags: [], correspondentHistory: undefined };
  // The preflight (workspaces WS36): a session working on another workspace's message raises this to the person, by the
  // path every flag does, whether or not risk escalation is on. When they match, nothing here changes by a byte.
  const crossing = await gmailOtherWorkspace(context, resolved, config, answered);
  const flags = crossing.crossing ? [OTHER_WORKSPACE_FLAG, ...studied] : studied;
  const requiredPolicy: SendPolicy = flags.length > 0 ? 'confirm' : 'chat';
  const effectivePolicy = stricterPolicy(livePolicy, requiredPolicy);

  const record = await context.core.approvals.create({
    channel: 'gmail',
    inboxId: resolved.inbox.id,
    inboxSub: resolved.inbox.sub,
    draftId,
    draftMessageId,
    // The draft's digest, with each recipient and the act it was checked as: what the send checks again (B4).
    contentDigest: boundDigest(analysis, acts),
    sendEpoch: sendEpochOf(config, resolved.inbox.id),
    policy: livePolicy,
    requiredPolicy,
    riskFlags: flags,
    expect: expectationOf(analysis),
    ...(crossing.line === null ? {} : { otherWorkspaceLine: crossing.line }),
    // What it says, as the preview shows it: core keeps the start of it beside the line, and only there (WS36).
    body: analysis.text,
    ...preparedSessionOf(await takeCallerOf(context)),
  });

  // The take holds while this approval waits (T3): pinned now it exists. The claim asks the gate again.
  if (answered !== undefined) await pinGmailTake(context, resolved, answered, 'gmail.send.prepare', record.approvalId);

  await context.core.audit.append({
    inboxId: resolved.inbox.id,
    alias,
    operation: 'send.prepare',
    outcome: 'ok',
    surface: context.surface,
    ids: { draftIds: [draftId], messageIds: [draftMessageId], approvalIds: [record.approvalId] },
    reason: flags.length > 0 ? `escalated: ${flags.join(', ')}` : `policy ${effectivePolicy}`,
  });

  // Asked once the approval exists, until the person answers one that carried it (design 2026-10-16, U7).
  const security = await securityNotice({
    core: context.core,
    env: context.env,
    running: VERSION,
    act: 'send',
    approvalId: record.approvalId,
  });
  const prepared: SendPreparation = {
    approvalId: record.approvalId,
    inbox: alias,
    draftId,
    preview: previewFor({
      analysis,
      facts,
      record,
      alias,
      effectivePolicy,
      flags,
      rewrittenFrom: fitted.rewrittenFrom,
      security,
      allowedHere: allowedHere(config, resolved, allowed),
      checkedAs: await checkedAsLine(transport, analysis, acts, proof),
      taken: take?.line,
      otherWorkspace: crossing.line,
    }),
    identity: fitted.identity,
    fromRewritten: fitted.rewrittenFrom !== undefined,
    policy: livePolicy,
    effectivePolicy,
    riskFlags: flags,
    taint: taintOf(facts, { boundary: newBoundary(), inbox: alias, id: draftMessageId }),
    ...(correspondentHistory === undefined ? {} : { correspondentHistory }),
    expect: expectationFields(record.expect, {
      boundary: newBoundary(),
      inbox: alias,
      id: record.approvalId,
    }),
    // What the approval is bound to: the draft, and each recipient with the act it was checked as.
    digest: record.contentDigest,
    expiresAt: record.expiresAt,
    // Not in the approval's digest: the draft is. The command is this process's own, located where it is printed.
    nextStep:
      effectivePolicy === 'confirm'
        ? confirmNextStep(context, record.approvalId)
        : 'Show the preview to the user verbatim and wait for an explicit yes. Then send it with the same approval id.',
    approval: await context.core.approvals.approvalOf(record),
    ...(legacyDrain === undefined ? {} : { legacyDrain }),
  };
  return { prepared, replyTo: replyToOf(proof) };
}

/**
 * What follows a prepare that waits for a person outside the chat (design 2026-10-05 §D5): their terminal command, and
 * the wait that learns when they have used it — `gmail_send_wait` over MCP, `send wait` at the command line — so the
 * agent never asks the person to relay it, and never prepares again.
 */
function confirmNextStep(context: GmailContext, approvalId: string): string {
  return approveAndWaitSentence(
    context.handoffs,
    context.surface,
    approvalId,
    (approve, wait) => {
      const first = `Show the preview to the user, then have them run ${approve} in a terminal`;
      const last = 'or they can send it from Gmail. You cannot approve this yourself.';
      return wait === undefined ? `${first} — ${last}` : `${first}; learn when they have with ${wait} — ${last}`;
    },
    { instead: 'Show the preview to the user; they can send it from Gmail. You cannot approve this yourself.' },
  );
}

/**
 * Legacy callers may supply the canonical expectation they kept, while a caller holding the exact prepare result may
 * still hand back its display-safe form. The latter is accepted only when it is byte-for-byte the field rendering of
 * the live draft under the boundary and metadata that result carried; an invented or edited envelope mismatches.
 */
function suppliedExpectationMatches(
  supplied: Expectation,
  live: Expectation,
  envelope: Omit<FieldEnvelope, 'boundary'>,
): boolean {
  if (sameExpectation(supplied, live)) return true;
  const boundary = /^<untrusted-content boundary="([A-Za-z0-9_-]+)" field="subject"/.exec(supplied.subject)?.[1];
  if (boundary === undefined) return false;
  const displayed = expectationFields(live, { ...envelope, boundary });
  return (
    displayed.subject === supplied.subject &&
    (['to', 'cc', 'bcc'] as const).every(
      (field) =>
        displayed[field].length === supplied[field].length &&
        displayed[field].every((value, index) => value === supplied[field][index]),
    )
  );
}

export interface ApprovalPrompt {
  approvalId: string;
  preview: string;
  challenge: string;
  effectivePolicy: SendPolicy;
}

/**
 * Re-reads the draft, renders the preview a human is about to approve, and issues the challenge they must type back.
 *
 * The challenge is never returned to an agent: this is called by the terminal command, which prints it to a person.
 * Re-reading is the point — an approval must be for what is in the draft now, not for what was there at prepare.
 */
export async function beginApproval(context: GmailContext, approvalId: string): Promise<ApprovalPrompt> {
  // Before the draft is read: a send, classified for the approval under its lock — anything it cannot be approved as
  // is refused for what it is, with where it stands, and nothing of it is shown.
  const record = await sendToApprove(context, approvalId);
  const config = await context.config();
  const entry = Object.entries(config.inboxes).find(([, inbox]) => inbox.id === record.inboxId);
  if (!entry) {
    throw new CommsError('NOT_FOUND', 'the mailbox this approval belongs to is no longer connected');
  }
  const [alias, inbox] = entry;
  const livePolicy: SendPolicy = inbox.sendPolicy ?? config.defaults.sendPolicy;
  const { analysis, draftMessageId } = await readDraft(context, alias, record.draftId).catch(async (error: unknown) => {
    throw withApproval(error, await context.core.approvals.approvalOf(record));
  });
  const transport = await context.transport(alias);
  // The acts this approval was bound as, from its digest (B4): a mailbox that cannot be asked, when it has to be, is
  // TRANSIENT, and the approval is as it was.
  const binding = await bindingOf(transport, record.contentDigest, analysis).catch(async (error: unknown) => {
    throw withApproval(error, await context.core.approvals.approvalOf(record));
  });
  if (draftMessageId !== record.draftMessageId || binding === undefined) {
    const voided = await context.core.approvals.revoke(approvalId, 'the draft changed after the preview was prepared', {
      disposition: 'integrity',
      expect: { kind: 'send' },
    });
    throw new CommsError('APPROVAL_VOID', 'nothing was sent: the draft changed after the preview was prepared', {
      hint: 'Prepare the send again to see what it says now.',
      details: {
        approvalId,
        approval: voided.form === 'v2' ? await context.core.approvals.approvalOf(voided.record) : null,
      },
    });
  }
  // The rules as they are now, for the act this approval was bound as (B4): a person is never asked to approve what
  // a rule tightened since the prepare would refuse to send.
  let allowed: ActDecision;
  let checkedAs: string | undefined;
  try {
    allowed = requireMailActs(context, config, { alias, inbox }, binding.places, analysis);
    checkedAs = await checkedAsLine(transport, analysis, binding.places, binding.proof);
  } catch (error) {
    throw withApproval(error, await context.core.approvals.approvalOf(record));
  }
  const { facts, flags } = config.defaults.riskEscalation
    ? await studyRecipients(context, transport, { alias, inbox }, analysis)
    : { facts: [], flags: [] };
  const challenge = await context.core.approvals.issueChallenge(approvalId, 'send', context.platform);
  return {
    approvalId,
    preview: previewFor({
      analysis,
      facts,
      record,
      alias,
      effectivePolicy: stricterPolicy(livePolicy, record.requiredPolicy),
      flags,
      allowedHere: allowedHere(config, { alias, inbox }, allowed),
      checkedAs,
      // From the record: the person is no session, and what they read is what the prepare found (WS36).
      otherWorkspace: record.otherWorkspaceLine,
    }),
    challenge,
    effectivePolicy: stricterPolicy(livePolicy, record.requiredPolicy),
  };
}

/** Accepts the typed challenge. The draft is read once more, so an edit between the preview and the answer voids it. */
export async function finishApproval(
  context: GmailContext,
  approvalId: string,
  answer: string,
  // `app`: in the desktop app on a Mac, in a process it started (0.37.0, DA18; core's `app-approve.ts` checks that).
  via: 'terminal' | 'elicitation' | 'app' = 'terminal',
  approvedBy?: AppApprover | undefined,
): Promise<ApprovalRecord> {
  // First, as every approval does: version 3, and an earlier release's records retired.
  await ensureSendEpochConfig(context.core, { now: context.now });
  const record = await sendToApprove(context, approvalId);
  const config = await context.config();
  const entry = Object.entries(config.inboxes).find(([, inbox]) => inbox.id === record.inboxId);
  if (!entry) throw new CommsError('NOT_FOUND', 'the mailbox this approval belongs to is no longer connected');
  const [alias] = entry;
  const { analysis, draftMessageId } = await readDraft(context, alias, record.draftId).catch(async (error: unknown) => {
    throw withApproval(error, await context.core.approvals.approvalOf(record));
  });
  const binding = await bindingOf(await context.transport(alias), record.contentDigest, analysis).catch(
    async (error: unknown) => {
      throw withApproval(error, await context.core.approvals.approvalOf(record));
    },
  );
  const approved = await context.core.approvals.approve(
    approvalId,
    via,
    // The digest the approval is bound to, when the draft still reads as it did: a changed one never matches.
    { draftMessageId, contentDigest: binding?.digest ?? analysis.digest },
    answer,
    'send',
    context.platform,
    { approvedBy },
  );
  await context.core.audit.append({
    inboxId: record.inboxId,
    alias,
    operation: 'send.approve',
    outcome: 'ok',
    surface: via === 'app' ? 'app' : context.surface,
    ids: { approvalIds: [approvalId], draftIds: [record.draftId] },
    reason: `approved via ${via}`,
    ...(via === 'app' && approvedBy !== undefined ? { approvedBy } : {}),
  });
  return approved;
}

/**
 * Step three, and the only place mail leaves.
 *
 * The order matters and is the whole guarantee: claim the record (once, across processes, by O_EXCL), reserve a slot
 * against the rate caps, re-read the draft and check it against the record one final time, and only then send —
 * exactly once, never retried, because a retried send may deliver twice.
 */
export async function executeSend(
  context: GmailContext,
  alias: string,
  options: {
    /** Legacy callers may still name it; otherwise the approval supplies the bound draft. */
    draftId?: string | undefined;
    approvalId: string;
    /** Legacy callers may still restate it; otherwise the approval supplies the bound expectation. */
    expect?: Expectation | undefined;
    /** True only for the CLI marker `--expect-subject none`; MCP subjects remain ordinary strings. */
    expectSubjectNone?: boolean | undefined;
  },
): Promise<SendResult> {
  /*
   * Recorded in the activity log around the send, never inside it: the line is written once the send below has ended,
   * whichever way — the message Gmail filed (or the draft, when it named none), its subject, the recipients and the
   * approval, and the draft it sent and the thread Gmail filed it in (0.32.0 §3.6), so a reply's send is tied to its
   * reply draft. A line that cannot be written changes nothing here: the audit log is the send's record.
   */
  return recorded(
    context,
    'gmail.send.execute',
    'write',
    alias,
    () => sendApproved(context, alias, options),
    (sent) => ({
      approvalId: sent.approvalId,
      items: [itemOf(sent.sentMessageId ?? sent.draftId, sent.subject)],
      recipients: activityRecipients(sent),
      draftId: sent.draftId,
      ...(sent.threadId === undefined ? {} : { threadId: sent.threadId }),
    }),
  );
}

async function sendApproved(
  context: GmailContext,
  alias: string,
  options: {
    draftId?: string | undefined;
    approvalId: string;
    expect?: Expectation | undefined;
    expectSubjectNone?: boolean | undefined;
  },
): Promise<SendResult> {
  // First, as every claim does: version 3, and an earlier release's records retired.
  const { legacyDrain } = await ensureSendEpochConfig(context.core, { now: context.now });
  const resolved = await context.inbox(alias);
  await context.requireCapability(resolved, 'draft');
  const config = await context.config();
  const livePolicy: SendPolicy = resolved.inbox.sendPolicy ?? config.defaults.sendPolicy;
  const transport = await context.transport(alias);

  /*
   * The record first, before Google is called at all — this mailbox's send, classified under its lock as the claim
   * would classify it (design 2026-10-05 §D2). Another mailbox's, another kind's or one nobody prepared is the one
   * NOT_FOUND; a used one, an expired one, one revoked — now, because sending was turned off since — or one being sent
   * by another call is refused for what it is, with where it stands. A used approval means the draft has gone from
   * Drafts, and reading it would report a missing draft: true, but the wrong answer to "why did this not send".
   */
  const { outcome } = await context.core.approvals.inspect(
    options.approvalId,
    { kind: 'send', owner: resolved.inbox.id },
    { action: 'claim' },
  );
  if (outcome.error) throw outcome.error;
  if (outcome.record === null) throw new CommsError('UNEXPECTED', 'a claimable send approval read as no record');
  const draftId = options.draftId ?? outcome.record.draftId;

  // Read first, claim second: the claim is single-use, and burning it on a draft that has since changed would cost
  // the user a fresh approval for no reason. Refused here, the approval is as it was, and says so.
  const before = await readDraft(context, alias, draftId).catch((error: unknown) => {
    throw withApproval(error, outcome.approval);
  });
  if (before.refusals.length > 0) {
    throw withApproval(
      unsendable(before.refusals, { boundary: newBoundary(), inbox: alias, id: draftId }),
      outcome.approval,
    );
  }
  const liveSubject = before.analysis.subject;
  const liveExpect = expectationOf(before.analysis);
  const suppliedExpect = options.expect;
  const adjustedExpect =
    options.expectSubjectNone && suppliedExpect !== undefined
      ? {
          ...suppliedExpect,
          subject: ['', 'none'].includes(liveSubject.trim()) ? liveSubject : 'none',
        }
      : (suppliedExpect ?? outcome.record.expect);
  const expect =
    suppliedExpect !== undefined &&
    suppliedExpectationMatches(adjustedExpect, liveExpect, { inbox: alias, id: options.approvalId })
      ? outcome.record.expect
      : adjustedExpect;

  // The acts the approval was bound as, from its digest, and the rules as they are now for them (design
  // 2026-10-19-agent-behaviour-rules, B4) — before the claim, as Slack and Resend ask, so a rule tightened since the yes
  // refuses the send and leaves the approval usable once it is loosened again. A mailbox that cannot be asked, when it
  // has to be, is TRANSIENT. A digest no reading gives is the draft changed: the claim below refuses it as that.
  const binding = await bindingOf(transport, outcome.record.contentDigest, before.analysis).catch((error: unknown) => {
    throw withApproval(error, outcome.approval);
  });
  if (binding !== undefined) {
    try {
      requireMailActs(context, config, resolved, binding.places, before.analysis);
    } catch (error) {
      throw withApproval(error, outcome.approval);
    }
  }
  // Taking messages (design 2026-10-26-taking-messages §6), asked again before the claim: a take released, handed back
  // or taken by another session since the prepare refuses the send here, and leaves the approval as it was.
  try {
    const answered = await answeredAtClaim(context, transport, resolved, config, before.analysis, binding?.proof);
    if (answered !== undefined) await requireGmailTake(context, resolved, answered, 'gmail.send.execute');
    // The preflight, asked again (workspaces WS36): a crossing that appeared since the prepare is one nobody was shown.
    await refuseNewCrossing(context, resolved, config, outcome.record, before.analysis, answered);
  } catch (error) {
    throw withApproval(error, outcome.approval);
  }

  const {
    record: claimed,
    claimToken,
    approval: claimedApproval,
  } = await context.core.approvals.claimForSend(
    options.approvalId,
    {
      draftMessageId: before.draftMessageId,
      // The digest the approval is bound to, when the draft still reads as it did: a changed one never matches.
      contentDigest: binding?.digest ?? before.analysis.digest,
      inboxId: resolved.inbox.id,
      inboxSub: resolved.inbox.sub,
      expect,
    },
    {
      // Gmail's own words, given here because the approval store is shared and no longer speaks for any product: the
      // person's `approve`, and the wait that learns when they have used it, as this surface takes it (§D7).
      pendingHint: approveAndWaitSentence(
        context.handoffs,
        context.surface,
        options.approvalId,
        (command, wait) =>
          `Ask the user to approve it in the terminal (${command}) or in a trusted client form, or to send it from Gmail${
            wait === undefined ? '' : `; learn when they have with ${wait}`
          }.`,
        { instead: 'Ask the user to approve it in a trusted client form, or to send it from Gmail.' },
      ),
      platform: context.platform,
    },
  );
  const bookkeeping = {
    alias,
    inboxId: resolved.inbox.id,
    approvalId: options.approvalId,
    draftId,
  };
  // Claimed: from here until its outcome is recorded, the claim's lease is renewed while Gmail's work is outstanding.
  return withSendingLease(context.core.approvals, options.approvalId, claimToken, async () => {
    if (claimed.draftId !== draftId) {
      const error = new CommsError(
        'APPROVAL_VOID',
        'nothing was sent: this approval was prepared for a different draft',
        {
          hint: 'Prepare the send again for the draft you mean.',
        },
      );
      throw await recordNoSend(context, bookkeeping, claimToken, claimedApproval, error);
    }

    const caps = capsFor(config.defaults);
    try {
      await context.core.ledger.reserve(resolved.inbox.id, options.approvalId, caps);
    } catch (error) {
      throw await recordNoSend(context, bookkeeping, claimToken, claimedApproval, error);
    }

    /*
     * The last look and the fence, before every attempt (design 2026-10-08 §R3): a retry after a throttle sends only
     * the draft that was approved, and only while this claim still holds its lease. Nothing has been sent before any
     * of them — a retry follows only a refusal that proves it — so the fence always runs with `stepsStarted: 0`.
     */
    const readyToSend = async (): Promise<void> => {
      // The last look. Between the claim and here, nothing of ours can have changed the draft — `draft update` and
      // `draft delete` refuse while an approval is sending — but a person in Gmail web still can.
      let now: Awaited<ReturnType<typeof readDraft>>;
      try {
        now = await readDraft(context, alias, draftId);
      } catch (error) {
        throw await recordNoSend(context, bookkeeping, claimToken, claimedApproval, error);
      }
      // The acts recovered before the claim, held to the draft as it reads now: no mailbox is asked from here on.
      if (
        now.draftMessageId !== claimed.draftMessageId ||
        binding === undefined ||
        !stillBound(binding, claimed.contentDigest, now.analysis)
      ) {
        const error = new CommsError('APPROVAL_VOID', 'nothing was sent: the draft changed while it was being sent', {
          hint: 'Prepare the send again to see what it says now.',
        });
        throw await recordNoSend(context, bookkeeping, claimToken, claimedApproval, error);
      }
      // The rules as they are now, read afresh, for each recipient and the act that was approved (design
      // 2026-10-19-agent-behaviour-rules, B4): a rule tightened after the claim stops the send before Gmail is asked.
      try {
        requireMailActs(context, await context.config(), resolved, binding.places, now.analysis);
      } catch (error) {
        throw await recordNoSend(context, bookkeeping, claimToken, claimedApproval, error);
      }

      /*
       * The fence (design 2026-10-05 §D1): immediately before the one provider mutation, after the reservation and the
       * final read, this claim must still hold a `sending` record — its lease renewed by the look. Once another caller has
       * read it `unknown` (this call stalled past its lease), the send does not start: the record is completed `failed`,
       * `lease-lost-before-send`, and nothing was sent. A fence narrows the window and cannot close it: a call suspended
       * after it and before Gmail answers can still send, which is what `unknown` means.
       */
      const fenced = await fenceOrStop(context.core.approvals, options.approvalId, claimToken, { stepsStarted: 0 });
      if (!fenced.proceed) {
        throw await recordNoSend(
          context,
          bookkeeping,
          claimToken,
          claimedApproval,
          fenced.error ?? new CommsError('APPROVAL_VOID', 'nothing was sent: the sending lease ran out'),
          { recorded: LEASE_LOST_BEFORE_SEND },
        );
      }
    };

    // A refusal that proves nothing was sent and says "later" waits and tries again, within core's pacing (§R1, §R2).
    const pacing = context.sendPacing();
    let sent: { id: string | undefined; threadId: string | undefined };
    for (;;) {
      await readyToSend();
      try {
        sent = await transport.sendDraft(draftId);
        break;
      } catch (error) {
        const said = error instanceof Error ? error.message : String(error);
        const ids = { approvalIds: [options.approvalId], draftIds: [draftId] };
        if (sendCertainlyRefused(error)) {
          const throttle = sendThrottleOf(error, context.now().getTime());
          const delay = throttle?.limit === 'rate' ? pacing.next(throttle.waitMs) : null;
          if (delay !== null) {
            await pacing.wait(delay);
            continue;
          }
          const refusal = throttle ? throttledRefusal(throttle, pacing.retries, error) : error;
          throw await recordNoSend(context, bookkeeping, claimToken, claimedApproval, refusal, {
            sayNothingSent: true,
          });
        }

        let unaudited = '';
        try {
          await context.core.audit.append({
            inboxId: resolved.inbox.id,
            alias,
            operation: 'send.execute',
            outcome: 'failed',
            surface: context.surface,
            ids,
            reason: `outcome unknown: ${said}`,
          });
        } catch (failure) {
          unaudited = ` The audit log could not record this either (${failure instanceof Error ? failure.message : String(failure)}).`;
        }
        // Uncertain from the moment the answer is lost, and said with its own code at once: never retried, never a
        // retryable transport code an agent would follow with the same call, never "prepare again" (§D2).
        throw new CommsError('SEND_OUTCOME_UNKNOWN', `whether the email was sent is not known: ${said}`, {
          hint: `Check the Sent folder before anything else: Gmail may have sent it. This approval is not used again. Do not prepare the draft again automatically: only once the person has checked that it is not in Sent.${unaudited}`,
          details: {
            ...(error instanceof CommsError ? error.details : {}),
            approvalId: options.approvalId,
            outcome: 'unknown',
            // Still `sending`: nothing is recorded of a send whose outcome is not known.
            approval: await approvalNow(context, options.approvalId, resolved.inbox.id, claimedApproval),
          },
          cause: error,
        });
      }
    }

    /*
     * Gmail accepted it. Its id is validated before anything is built from it (§D8): a send Gmail accepted without
     * naming the message is said as exactly that — never `used`, which needs an id, and never an empty string a
     * completion, an audit line or a read-back would take for one. Nothing records it, so it reads `sending`, then
     * `unknown` at its lease boundary.
     */
    const sentMessageId = providerId(sent.id);
    const unrecorded: string[] = [];
    // `used` only once it is written; until then — and for good, if it cannot be — the record as it stands.
    let approval: ApprovalObject | null = null;
    if (sentMessageId !== undefined) {
      try {
        approval = await context.core.approvals.approvalOf(
          await context.core.approvals.complete(options.approvalId, claimToken, { sentMessageId }),
        );
      } catch (error) {
        unrecorded.push(
          `the approval could not be marked used (${error instanceof Error ? error.message : String(error)}), so it will read as unknown`,
        );
      }
    }

    // Read the sent message back: it is the only evidence that what went out is what was approved, and the only way to
    // catch a reply that Gmail filed outside the conversation it was meant for. With no id there is nothing to read.
    let verified: SendResult['verified'] = null;
    if (sentMessageId !== undefined) {
      try {
        const message = await transport.getMessageMetadata(sentMessageId);
        verified = { threadId: message.threadId ?? undefined, labelIds: message.labelIds ?? [] };
      } catch {
        // The mail has gone either way; not being able to read it back is worth reporting, not worth failing.
      }
    }

    try {
      await context.core.audit.append({
        inboxId: resolved.inbox.id,
        alias,
        operation: 'send.execute',
        outcome: 'ok',
        surface: context.surface,
        ids: {
          approvalIds: [options.approvalId],
          draftIds: [draftId],
          // Only an id Gmail gave: accepted without one, the field is left out and the reason says so.
          ...(sentMessageId === undefined ? {} : { messageIds: [sentMessageId] }),
        },
        // From the record, not from what the caller claimed: the two are checked to be equal, but the record is the
        // one a person approved, and an audit line is worth having only if it says what actually happened.
        recipients: [...claimed.expect.to, ...claimed.expect.cc, ...claimed.expect.bcc].map(canonicalAddress),
        reason: [
          ...(sentMessageId === undefined ? ['accepted-without-id'] : []),
          `digest ${claimed.contentDigest.slice(0, 12)} · policy ${livePolicy} · ${claimed.approvedVia ?? 'chat'}`,
          ...unrecorded,
        ].join(' · '),
      });
    } catch (error) {
      unrecorded.push(`the audit log could not record it (${error instanceof Error ? error.message : String(error)})`);
    }

    const result: SendResult = {
      inbox: alias,
      approvalId: options.approvalId,
      draftId,
      ...(sentMessageId === undefined ? {} : { sentMessageId }),
      said: sentMessageId === undefined ? SENT_WITHOUT_ID : `sent, message id ${sentMessageId}`,
      threadId: sent.threadId,
      ...expectationFields(claimed.expect, {
        boundary: newBoundary(),
        inbox: alias,
        id: options.approvalId,
      }),
      verified,
      ...(unrecorded.length > 0 ? { note: unrecorded.join('; ') } : {}),
      approval: approval ?? (await approvalNow(context, options.approvalId, resolved.inbox.id, claimedApproval)),
      ...(legacyDrain === undefined ? {} : { legacyDrain }),
    };
    // What went, as the draft the send read had it, for Search's `out` row (design 2026-10-26-local-search, S3):
    // registered after Gmail accepted it, beside the result and not in it, and read only by the capture that follows.
    SENT_FOR_SEARCH.set(result, {
      text: before.analysis.text,
      subject: liveSubject,
      threadId: sent.threadId ?? before.analysis.threadId,
      replyTo: binding?.proof?.messageId,
    });
    return result;
  });
}

/**
 * The approvals on this machine, for `send list` and for the doctor — every form, none skipped — each looked at under
 * its own lock and classified, as a status is (design 2026-10-05 §D8), with the mailbox it belongs to by name,
 * `(removed)` for one no longer connected, and null for a record whose owner cannot be trusted. Narrowed to a mailbox
 * (`inbox`, or a pinned server's), only that mailbox's own: a record whose owner cannot be trusted — a stub — never
 * matches. What a sender wrote goes through this package's own field helpers: an address bare only while it is a plain
 * address, a subject always wrapped, a file name decoded and wrapped. Never a challenge hash or a claim token.
 *
 * Beside them, the unsent section (design 2026-10-05 §D9, `unsentSection`): the drafts whose last preparation expired
 * in the last seven days, each worded to the records the scan read, with what Drafts says of it now.
 */
export async function listApprovals(
  context: GmailContext,
  filter: { inbox?: string | undefined } = {},
): Promise<ApprovalList> {
  const config = await context.config();
  const byId = new Map(Object.entries(config.inboxes).map(([alias, inbox]) => [inbox.id, alias]));
  const name = filter.inbox;
  const inboxId = name
    ? resolveName(config, 'inbox', name, () => new CommsError('NOT_FOUND', `there is no mailbox called "${name}"`))
        .inbox.id
    : undefined;
  const seen = await context.core.approvals.inspectAll(inboxId ? { inboxId } : {});
  const approvals = seen.map(({ stored, outcome }) => {
    const { approval, inbox } = gmailApprovalView(stored, outcome, byId);
    return {
      ...approval,
      inbox,
    };
  });
  // Then the drafts whose last preparation expired, and what the records read can say of each (design §D9).
  return { approvals, unsent: await unsentSection(context, inboxId ? { inboxId } : {}) };
}

/**
 * Cancels an approval. Anyone may cancel: refusing to send is never the dangerous direction. One an earlier release
 * prepared is retired in its own shape; a corrupt or unreadable one is refused, and nothing is written to it.
 */
export async function revokeApproval(context: GmailContext, approvalId: string): Promise<StoredApproval> {
  // Recorded in the activity log as an approval ended, by its id, against the mailbox it was for — known only once the
  // record is read, so its name is found in the configuration as it was when the call began.
  let config: Config | undefined;
  return recorded(
    context,
    'gmail.send.cancel',
    'approval',
    [],
    async () => {
      config = await context.config().catch(() => undefined);
      return cancelApproval(context, approvalId);
    },
    (stored) => {
      const owner = ownerOf(stored);
      const alias = owner === null || config === undefined ? '' : (findById(config, 'inbox', owner)?.alias ?? '');
      return { approvalId, ...(owner === null ? {} : { account: { id: owner, alias } }) };
    },
  );
}

async function cancelApproval(context: GmailContext, approvalId: string): Promise<StoredApproval> {
  const stored = await context.core.approvals.revoke(approvalId, 'cancelled', { disposition: 'person' });
  await context.core.audit.append({
    inboxId: ownerOf(stored) ?? '',
    alias: '',
    operation: 'send.revoke',
    outcome: 'ok',
    surface: context.surface,
    ids: { approvalIds: [approvalId] },
  });
  return stored;
}

/**
 * A send's approval as a person may be shown it to approve, classified under its lock for that approval (design
 * 2026-10-05 §D2): Gmail's own — another channel's id, another kind's or one nobody prepared is the one `NOT_FOUND`; a
 * corrupt or unreadable record is refused with only its stub; one an earlier release prepared by its version; one
 * expired, used, revoked — now, because its mailbox was removed or sending was turned off — or under way is refused for
 * what it is, with where it stands. Before any draft is read.
 */
async function sendToApprove(context: GmailContext, approvalId: string): Promise<ApprovalRecord> {
  const { outcome } = await context.core.approvals.inspect(
    approvalId,
    { kind: 'send', channel: 'gmail' },
    { action: 'approve' },
  );
  if (outcome.error) throw outcome.error;
  if (outcome.record === null) throw new CommsError('UNEXPECTED', 'a send approval read as no record');
  return outcome.record;
}
