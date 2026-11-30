import {
  type ActivityItem,
  approvalOutcome,
  asLegacy,
  asV2,
  CommsError,
  decodeHeaderWords,
  newBoundary,
  parseAddressList,
  recipientDomains,
} from '@agentcomms/core';
import { recorded } from '../activity.ts';
import type { GmailContext } from '../context.ts';
import { headerValue } from '../domain/mime.ts';
import { compileQuery } from '../domain/query.ts';
import { addressField, type FieldEnvelope, wrapField } from '../domain/untrusted-fields.ts';
import type { GmailTransport, RawMessage } from '../gmail-api/transport.ts';
import { refuseGmailHeldElsewhere } from '../takes.ts';
import { type NumberOption, numberOption } from './numbers.ts';

/**
 * Moving mail around: labels, archiving, read state, stars, the bin.
 *
 * These change the mailbox but send nothing, so they are gated by permission rather than by approval. What they do
 * need is **a way to see what would happen before it happens**, because "archive everything from this sender" is
 * easy to say and hard to undo across a thousand messages: every operation takes a dry run, reports what it would
 * touch, and returns what it did in a form that can be reversed.
 */

/** Which messages a change applies to: by id, by conversation, by a search — or any of them together. */
export interface Selection {
  /** Messages to change. Ids come from search or from reading a thread. */
  messageIds?: string[] | undefined;
  /** Whole threads to change — every message in them. */
  threadIds?: string[] | undefined;
  /**
   * A Gmail search, in the same language `gmail_search` takes: every message it matches. Never the bin or spam: Gmail
   * leaves both out unless asked (`includeSpamTrash`), and a query that asks with `in:trash`, `in:spam`,
   * `in:anywhere` or `label:` either is refused. Only taking mail out of the bin searches the bin, and it says so itself.
   *
   * Held to `limit`: a search that matches more is refused whole, never cut to the first page, because "archive
   * everything from this sender" acting on an unknown subset is worse than not acting.
   */
  query?: string | undefined;
  /** The most messages `query` may select, as given; checked against {@link SELECTION_LIMIT}. 100 when left out. */
  limit?: unknown;
}

/** How many messages one search may select. 500 is Gmail's page; more is a change to make in steps, each seen. */
export const SELECTION_MAX = 500;
export const SELECTION_DEFAULT = 100;
export const SELECTION_LIMIT: NumberOption = {
  flag: '--limit',
  arg: 'limit',
  min: 1,
  max: SELECTION_MAX,
  hint: `A search selects at most ${SELECTION_MAX} messages at once; narrow it, or work in steps.`,
};
/** How many of the selected messages a result names. The count is always the whole selection. */
export const SELECTION_SAMPLE = 25;

/** What was selected, so the person can see what a change touches before it is made. */
export interface SelectionReport {
  /** The search as sent to Gmail, when one selected messages; null otherwise. */
  query: string | null;
  /** How many messages the search matched (all of them: a search over its limit is refused). */
  matched: number;
  /**
   * Every message the change touches, by id: what a dry run selected, so the change itself can be made with these ids
   * rather than by running the search again, which may match mail that arrived since.
   */
  messageIds: string[];
  /**
   * The first messages of the selection: ids as given, then conversations, then a search's matches newest first.
   * Sender and subject are the sender's words, enveloped.
   */
  sample: SelectedMessage[];
}

export interface SelectedMessage {
  messageId: string;
  threadId: string | null;
  from: string;
  subject: string;
  date: string | null;
  labelIds: string[];
}

export interface ModifyOptions extends Selection {
  addLabels?: string[] | undefined;
  removeLabels?: string[] | undefined;
  /** Remove INBOX: the message stays, and stops being in the inbox. */
  archive?: boolean | undefined;
  /** Add INBOX back: the message returns to the inbox. */
  unarchive?: boolean | undefined;
  markRead?: boolean | undefined;
  markUnread?: boolean | undefined;
  star?: boolean | undefined;
  unstar?: boolean | undefined;
  /** Report what would change and do nothing. */
  dryRun?: boolean | undefined;
}

export interface ModifyResult {
  inbox: string;
  dryRun: boolean;
  /** How many messages the change applies to. */
  messages: number;
  threads: number;
  addLabelIds: string[];
  removeLabelIds: string[];
  /** What the change touches: how many a search matched, and the first of them by sender and subject. */
  selection: SelectionReport;
  /**
   * What to pass to put it back, as a list of per-message changes.
   *
   * Per message, not one swap for the whole selection, because the swap is wrong whenever the selection was not
   * uniform: undoing "archive these forty threads" by adding INBOX to all of them puts back the twelve that were
   * already archived before anyone touched them, and the user has no way to tell which. Each entry here restores
   * exactly the labels that message had.
   */
  undo: { messageId: string; addLabelIds: string[]; removeLabelIds: string[] }[] | null;
}

/** Resolves a label the way a person means it: by id, by its Gmail name, or by a system name in any case. */
export async function resolveLabelIds(
  context: GmailContext,
  alias: string,
  names: readonly string[],
): Promise<string[]> {
  if (names.length === 0) return [];
  const transport = await context.transport(alias);
  const labels = await transport.listLabels();
  const byId = new Map(labels.map((label) => [label.id, label.id]));
  const byName = new Map(labels.map((label) => [label.name.toLowerCase(), label.id]));

  return names.map((name) => {
    const exact = byId.get(name);
    if (exact) return exact;
    const named = byName.get(name.toLowerCase());
    if (named) return named;
    const system = name.toUpperCase().replace(/[\s-]+/g, '_');
    if (byId.has(system)) return system;
    throw new CommsError('NOT_FOUND', `no label called "${name}"`, {
      hint: `Labels in this mailbox: ${labels
        .map((label) => label.name)
        .slice(0, 20)
        .join(', ')}.`,
    });
  });
}

/**
 * Applies an undo returned by `modify`.
 *
 * The entries differ per message, and Gmail's batch takes one pair of label lists for a whole set of ids — so the
 * entries are grouped by the change they ask for and one batch is sent per group. Two or three groups is typical;
 * a selection that was already uniform collapses to one.
 */
export async function applyUndo(
  context: GmailContext,
  alias: string,
  entries: readonly NonNullable<ModifyResult['undo']>[number][],
): Promise<{ inbox: string; messages: number; groups: number }> {
  // Recorded in the activity log by the messages it puts back, by id.
  return recorded(
    context,
    'gmail.organise.undo',
    'write',
    alias,
    () => undoChanges(context, alias, entries),
    () => ({ items: entries.map((entry) => ({ id: entry.messageId })) }),
  );
}

async function undoChanges(
  context: GmailContext,
  alias: string,
  entries: readonly NonNullable<ModifyResult['undo']>[number][],
): Promise<{ inbox: string; messages: number; groups: number }> {
  const resolved = await context.inbox(alias);
  await context.requireCapability(resolved, 'organize');
  const transport = await context.transport(alias);
  if (entries.length === 0) throw new CommsError('USAGE', 'there is nothing to put back');

  const groups = new Map<string, { add: string[]; remove: string[]; ids: string[] }>();
  for (const entry of entries) {
    const add = [...entry.addLabelIds].sort();
    const remove = [...entry.removeLabelIds].sort();
    const key = `${add.join(',')}|${remove.join(',')}`;
    const group = groups.get(key) ?? { add, remove, ids: [] };
    group.ids.push(entry.messageId);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    await transport.modifyMessages(group.ids, group.add, group.remove);
  }
  await context.core.audit.append({
    inboxId: resolved.inbox.id,
    alias,
    operation: 'modify.undo',
    outcome: 'ok',
    surface: context.surface,
    ids: { messageIds: entries.map((entry) => entry.messageId) },
    reason: `${groups.size} group(s)`,
  });
  return { inbox: alias, messages: entries.length, groups: groups.size };
}

/**
 * Refuses to touch a message that a send is standing on.
 *
 * `draft update` and `draft delete` already refuse while an approval for that draft is sending. Labelling or
 * binning the draft's *message* is the same act reached through a different operation — and it was not guarded,
 * which is the shape of bug this project keeps finding: a rule applied to one operation and not its sibling.
 *
 * The send would survive it: the final re-read compares the message id and the digest, so a changed draft aborts.
 * But it aborts with a confusing error about a draft that changed, when the truth is that another tool moved it.
 */
async function refuseWhileSending(
  context: GmailContext,
  inboxId: string,
  messageIds: readonly string[],
): Promise<void> {
  if (messageIds.length === 0) return;
  // A send under way here, or one an earlier release has under way: either stands on the draft's message.
  const sending = await context.core.approvals.list({ inboxId, states: ['sending'] });
  const holding = (id: string) => sending.find((stored) => (asV2(stored) ?? asLegacy(stored))?.draftMessageId === id);
  const clash = messageIds.find((id) => holding(id) !== undefined);
  const send = clash === undefined ? undefined : holding(clash);
  if (clash !== undefined && send !== undefined) {
    throw new CommsError('APPROVAL_PENDING', 'that message is a draft being sent right now, so it cannot be changed', {
      hint: 'Wait for the send to finish, then look at the message in Sent.',
      details: {
        messageId: clash,
        // Where the send standing on it is: `sending`, and when its lease runs out (design 2026-10-05 §D8).
        approval: approvalOutcome(send, { action: 'inspect', live: null, now: context.now() }).approval,
      },
    });
  }
}

/**
 * The messages a selection names: ids as given, conversations expanded to their messages, and a search's matches,
 * once each. A search over its limit is refused before anything is changed or even read beyond its ids.
 */
async function selectMessages(
  context: GmailContext,
  transport: GmailTransport,
  selection: Selection,
  where: 'mailbox' | 'bin' = 'mailbox',
): Promise<{ ids: string[]; threads: number; query: string | null; matched: number }> {
  const query = selection.query?.trim() ? selection.query.trim() : undefined;
  if (query !== undefined) refuseBinOrSpam(query);
  // Checked before anything is read, so a limit out of range is refused the same way from either surface — and a
  // limit with no search to bound is a mistake worth saying rather than ignoring.
  const limit = numberOption(context, selection.limit, SELECTION_LIMIT);
  if (limit !== undefined && query === undefined) {
    throw new CommsError('USAGE', 'a limit bounds a search, and there is no search', {
      hint: 'Pass a query with it, or leave the limit out when naming messages by id.',
    });
  }
  const messageIds = selection.messageIds ?? [];
  const threadIds = selection.threadIds ?? [];
  if (messageIds.length === 0 && threadIds.length === 0 && query === undefined) {
    throw new CommsError('USAGE', 'name the messages or threads to change', {
      hint: 'Pass messageIds or threadIds — search returns both — or a query that selects them.',
    });
  }

  const expanded: string[] = [...messageIds];
  for (const threadId of threadIds) {
    const thread = await transport.getThread(threadId);
    for (const message of thread.messages ?? []) if (message.id) expanded.push(message.id);
  }

  let compiled: string | null = null;
  let matched = 0;
  if (query !== undefined) {
    const cap = limit ?? SELECTION_DEFAULT;
    const config = await context.config();
    compiled = compileQuery(query, { timezone: config.defaults.timezone }).compiled;
    // Taking mail out of the bin searches the bin, and only the bin: `includeSpamTrash` lets Gmail return binned mail
    // at all, and `in:trash` keeps spam out of it.
    if (where === 'bin') compiled = `in:trash (${compiled})`;
    const found: string[] = [];
    let pageToken: string | undefined;
    // One more than the cap is enough to know the search is over it.
    do {
      const page = await transport.listMessages({
        query: compiled,
        pageToken,
        maxResults: Math.min(500, cap + 1 - found.length),
        includeSpamTrash: where === 'bin',
      });
      for (const entry of page.ids) if (entry.id) found.push(entry.id);
      pageToken = page.nextPageToken;
    } while (pageToken && found.length <= cap);
    if (found.length > cap) {
      throw new CommsError('USAGE', `that search matches more than ${cap} messages, so nothing was changed`, {
        hint:
          cap < SELECTION_MAX
            ? `Narrow the search, or raise the limit (at most ${SELECTION_MAX}) after a dry run shows what it selects.`
            : 'Narrow the search — by sender, date or label — and make the change in steps.',
        details: { query: compiled, limit: cap },
      });
    }
    matched = found.length;
    expanded.push(...found);
  }
  return { ids: [...new Set(expanded)], threads: threadIds.length, query: compiled, matched };
}

/** Search words that would reach into the bin or spam, which only the bin's own undo does. Negated ones are fine. */
const BIN_OR_SPAM = /(?:^|[\s({])(?:in|label|is):(?:trash|spam|anywhere|bin)(?=$|[\s)}])/i;

function refuseBinOrSpam(query: string): void {
  const found = BIN_OR_SPAM.exec(query);
  if (found) {
    throw new CommsError(
      'USAGE',
      `a search here never reaches the bin or spam, and this one asks to (${found[0].trim()})`,
      {
        hint: 'Take that part out. To take mail out of the bin, use the bin with undo, which searches the bin itself.',
      },
    );
  }
}

/** One selected message as a row a person can recognise. The sender's words travel inside the envelope. */
function selectedRow(messageId: string, message: RawMessage | undefined, envelope: FieldEnvelope): SelectedMessage {
  const headers = message?.payload?.headers ?? [];
  const fields = { ...envelope, id: messageId };
  const sender = parseAddressList(headerValue(headers, 'From'))[0];
  const subject = decodeHeaderWords(headerValue(headers, 'Subject') ?? '');
  return {
    messageId,
    threadId: message?.threadId ?? null,
    from: sender ? addressField(sender.address, 'from', fields) : '(unknown)',
    subject: subject ? wrapField(subject, 'subject', fields) : '(no subject)',
    date: message?.internalDate ? new Date(Number(message.internalDate)).toISOString() : null,
    labelIds: message?.labelIds ?? [],
  };
}

/** A search that matched nothing changes nothing, and says so as a result rather than an error. */
function emptyModify(
  alias: string,
  options: ModifyOptions,
  selected: { threads: number; query: string | null; matched: number },
  add: string[],
  remove: string[],
): ModifyResult {
  return {
    inbox: alias,
    dryRun: Boolean(options.dryRun),
    messages: 0,
    threads: selected.threads,
    addLabelIds: add,
    removeLabelIds: remove,
    selection: { query: selected.query, matched: selected.matched, messageIds: [], sample: [] },
    undo: [],
  };
}

/**
 * Changes labels, recorded in the activity log by the messages and threads named, by id, and how many messages that
 * came to. A dry run changes nothing, so it is recorded as a read.
 */
export async function modify(context: GmailContext, alias: string, options: ModifyOptions): Promise<ModifyResult> {
  return recorded(
    context,
    'gmail.organise',
    options.dryRun ? 'read' : 'write',
    alias,
    () => modifyLabels(context, alias, options),
    // A search-chosen change is recorded by every message it touched, as the bin's moves are; one named by id or
    // conversation, by what was named.
    (result) => ({
      count: result.messages,
      items: options.query?.trim() ? result.selection.messageIds.map((id) => ({ id })) : namedIds(options),
    }),
  );
}

/** The messages and threads a change names, by id, as given. */
function namedIds(options: { messageIds?: string[] | undefined; threadIds?: string[] | undefined }): ActivityItem[] {
  return [...(options.messageIds ?? []), ...(options.threadIds ?? [])].map((id) => ({ id }));
}

async function modifyLabels(context: GmailContext, alias: string, options: ModifyOptions): Promise<ModifyResult> {
  const resolved = await context.inbox(alias);
  await context.requireCapability(resolved, 'organize');
  const transport = await context.transport(alias);

  const add = new Set(await resolveLabelIds(context, alias, options.addLabels ?? []));
  const remove = new Set(await resolveLabelIds(context, alias, options.removeLabels ?? []));
  if (options.archive && options.unarchive) {
    throw new CommsError('USAGE', 'archive and unarchive at once', { hint: 'Ask for one or the other.' });
  }
  if (options.archive) remove.add('INBOX');
  if (options.unarchive) add.add('INBOX');
  if (options.markRead) remove.add('UNREAD');
  if (options.markUnread) add.add('UNREAD');
  if (options.star) add.add('STARRED');
  if (options.unstar) remove.add('STARRED');

  const overlap = [...add].filter((label) => remove.has(label));
  if (overlap.length > 0) {
    throw new CommsError('USAGE', `${overlap.join(', ')} would be both added and removed`, {
      hint: 'Ask for one or the other.',
    });
  }
  if (add.size === 0 && remove.size === 0) {
    throw new CommsError('USAGE', 'nothing to change', {
      hint: 'Pass labels to add or remove, or one of --archive, --unarchive, --read, --unread, --star, --unstar.',
    });
  }

  // Threads are expanded to their messages, so the count reported is the number of messages that will change.
  const selected = await selectMessages(context, transport, options);
  const unique = selected.ids;
  if (unique.length === 0) return emptyModify(alias, options, selected, [...add], [...remove]);
  await refuseWhileSending(context, resolved.inbox.id, unique);
  // Housekeeping needs no take, but leaves a message someone else has alone (design 2026-10-26-taking-messages T6).
  if (!options.dryRun) await refuseGmailHeldElsewhere(context, resolved, unique);

  // What each message carries now, so the undo can restore exactly that. One metadata read per message, which is
  // the price of an undo that is actually an undo; a dry run pays it too, so the user can see the reverse before
  // agreeing to the change.
  const undo: NonNullable<ModifyResult['undo']> = [];
  const envelope: FieldEnvelope = { boundary: newBoundary(), inbox: alias };
  const sample: SelectedMessage[] = [];
  for (const messageId of unique) {
    let current: string[] = [];
    try {
      const metadata = await transport.getMessageMetadata(messageId);
      current = metadata.labelIds ?? [];
      if (sample.length < SELECTION_SAMPLE) sample.push(selectedRow(messageId, metadata, envelope));
    } catch {
      // A message we cannot read is one we cannot promise to restore. It is still changed — Gmail's batch does not
      // take exceptions — so the undo simply does not claim it.
      continue;
    }
    const held = new Set(current);
    undo.push({
      messageId,
      // Put back only what this message actually had, and take away only what it actually lacked.
      addLabelIds: [...remove].filter((label) => held.has(label)),
      removeLabelIds: [...add].filter((label) => !held.has(label)),
    });
  }

  const result: ModifyResult = {
    inbox: alias,
    dryRun: Boolean(options.dryRun),
    messages: unique.length,
    threads: selected.threads,
    addLabelIds: [...add],
    removeLabelIds: [...remove],
    selection: { query: selected.query, matched: selected.matched, messageIds: unique, sample },
    undo: undo.filter((entry) => entry.addLabelIds.length > 0 || entry.removeLabelIds.length > 0),
  };
  if (options.dryRun) return result;

  await transport.modifyMessages(unique, [...add], [...remove]);
  await context.core.audit.append({
    inboxId: resolved.inbox.id,
    alias,
    operation: 'modify',
    outcome: 'ok',
    surface: context.surface,
    ids: { messageIds: unique },
    reason: `+${[...add].join(',') || 'none'} -${[...remove].join(',') || 'none'}`,
  });
  return result;
}

export interface TrashResult {
  inbox: string;
  dryRun: boolean;
  messages: string[];
  action: 'trash' | 'untrash';
  /** What the move touches: how many a search matched, and the first of them by sender and subject. */
  selection: SelectionReport;
}

/**
 * Moves messages to the bin, or takes them out again. Nothing is deleted outright: Gmail keeps a binned message for
 * thirty days, so this is reversible, and permanent deletion is not offered at all.
 */
export async function trash(
  context: GmailContext,
  alias: string,
  options: Selection & {
    undo?: boolean | undefined;
    dryRun?: boolean | undefined;
  },
): Promise<TrashResult> {
  // Recorded in the activity log by each message moved, by id; a dry run moves nothing, so it is recorded as a read.
  return recorded(
    context,
    'gmail.trash',
    options.dryRun ? 'read' : 'write',
    alias,
    () => moveToBin(context, alias, options),
    (result) => ({ items: result.messages.map((id) => ({ id })) }),
  );
}

async function moveToBin(
  context: GmailContext,
  alias: string,
  options: Selection & {
    undo?: boolean | undefined;
    dryRun?: boolean | undefined;
  },
): Promise<TrashResult> {
  const resolved = await context.inbox(alias);
  await context.requireCapability(resolved, 'organize');
  const transport = await context.transport(alias);

  const action = options.undo ? 'untrash' : 'trash';
  // Taking mail out of the bin by search has to search the bin: Gmail leaves it out of every other search.
  const selected = await selectMessages(context, transport, options, action === 'untrash' ? 'bin' : 'mailbox');
  const unique = selected.ids;
  if (unique.length === 0 && selected.query === null) {
    throw new CommsError('USAGE', 'name the messages or threads to move', { hint: 'Pass messageIds or threadIds.' });
  }
  await refuseWhileSending(context, resolved.inbox.id, unique);
  // Housekeeping needs no take, but leaves a message someone else has alone (design 2026-10-26-taking-messages T6).
  if (!options.dryRun) await refuseGmailHeldElsewhere(context, resolved, unique);

  // The first messages by sender and subject, so a move chosen by a search can be seen before it is made.
  const envelope: FieldEnvelope = { boundary: newBoundary(), inbox: alias };
  const sample: SelectedMessage[] = [];
  for (const messageId of unique.slice(0, SELECTION_SAMPLE)) {
    const metadata = await transport.getMessageMetadata(messageId).catch(() => undefined);
    sample.push(selectedRow(messageId, metadata, envelope));
  }
  const report: SelectionReport = { query: selected.query, matched: selected.matched, messageIds: unique, sample };
  if (options.dryRun || unique.length === 0) {
    return { inbox: alias, dryRun: Boolean(options.dryRun), messages: unique, action, selection: report };
  }

  // One call per message. If one fails, the ones before it have moved: say which, so the move can be put back.
  const moved: string[] = [];
  for (const messageId of unique) {
    try {
      if (action === 'trash') await transport.trashMessage(messageId);
      else await transport.untrashMessage(messageId);
    } catch (error) {
      if (moved.length === 0) throw error;
      const cause = error instanceof CommsError ? error : undefined;
      throw new CommsError(
        cause?.code ?? 'TRANSIENT',
        `${moved.length} of ${unique.length} message(s) were ${action === 'trash' ? 'moved to' : 'taken out of'} the bin before this failed: ${cause?.message ?? String(error)}`,
        {
          hint: `The ones that moved are in details.moved. Pass them back as messageIds${action === 'trash' ? ' with undo' : ''} to put them back, or retry the rest.`,
          details: { moved, notMoved: unique.slice(moved.length) },
        },
      );
    }
    moved.push(messageId);
  }
  await context.core.audit.append({
    inboxId: resolved.inbox.id,
    alias,
    operation: action,
    outcome: 'ok',
    surface: context.surface,
    ids: { messageIds: unique },
  });
  return { inbox: alias, dryRun: false, messages: unique, action, selection: report };
}

export interface CreatedLabel {
  id: string;
  name: string;
  existed: boolean;
}

/**
 * Creates a label, or returns the one already there: asking twice should not be an error. Recorded in the activity log
 * by the label's id.
 */
export async function createLabel(context: GmailContext, alias: string, name: string): Promise<CreatedLabel> {
  return recorded(
    context,
    'gmail.label.create',
    'write',
    alias,
    () => labelNamed(context, alias, name),
    (label) => ({ items: [{ id: label.id }] }),
  );
}

async function labelNamed(context: GmailContext, alias: string, name: string): Promise<CreatedLabel> {
  const resolved = await context.inbox(alias);
  await context.requireCapability(resolved, 'organize');
  const transport = await context.transport(alias);

  const trimmed = name.trim();
  if (!trimmed) throw new CommsError('USAGE', 'a label needs a name');
  const existing = (await transport.listLabels()).find((label) => label.name.toLowerCase() === trimmed.toLowerCase());
  if (existing) return { id: existing.id, name: existing.name, existed: true };

  const created = await transport.createLabel(trimmed);
  await context.core.audit.append({
    inboxId: resolved.inbox.id,
    alias,
    operation: 'label.create',
    outcome: 'ok',
    surface: context.surface,
    ids: { labelIds: [created.id] },
    reason: trimmed,
  });
  return { id: created.id, name: created.name, existed: false };
}

/** Exported for the audit line of a bulk change: domains only, never the addresses. */
export { recipientDomains };
