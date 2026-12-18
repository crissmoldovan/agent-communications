import { setTimeout as sleep } from 'node:timers/promises';
import {
  type ActDecision,
  type ApprovalExpectation,
  type ApprovalObject,
  type ApprovalOutcome,
  type ApprovalRecord,
  type AttachPolicy,
  approveAndWaitSentence,
  type CanonicalChannelMessage,
  type ChannelPreview,
  type ClaimOptions,
  type CliHandoffs,
  CommsError,
  type Config,
  type CreateApprovalInput,
  canonicalJson,
  type Expectation,
  fenceOrStop,
  type Handoff,
  handoffSentence,
  handoffSentenceToFill,
  isPreparedBy,
  LEASE_LOST_BEFORE_SEND,
  messageDigest,
  OTHER_WORKSPACE_FLAG,
  type OtherWorkspaceResult,
  type OutcomeAction,
  preparedSessionOf,
  type RevokeDisposition,
  refuseCrossingAtClaim,
  type SendClaim,
  type SendOutcome,
  type SendPacing,
  type SendPolicy,
  type StoredApproval,
  sendPacing,
  sha256Hex,
  stricterPolicy,
  truncateDisplay,
  withApproval,
  withSendingLease,
} from '@agentcomms/core';
import { callSlack, certainlyRefused, type PostingMethod, type SlackCall, type SlackResponse } from '../api/call.ts';
import { spendOn, type WritePermit } from '../api/guard.ts';
import { slackFileUpload } from '../api/upload.ts';
import { type ComposedPayload, payloadOf } from '../compose/blocks.ts';
import type { SlackDraft } from '../compose/drafts.ts';
import { checkRecordedFile, rereadFile, type SlackDraftFile } from '../compose/files.ts';
import { mentionedUserIds, previewOf, urlsInWords } from '../compose/preview.ts';
import { decodeSlackText } from '../text/decode.ts';
import type { AppPostRecord } from './app-posts.ts';
import { appTokenRefusal } from './app-token.ts';
import {
  actRefusal,
  allowedHere,
  type BehaviourCheck,
  type BehaviourDeps,
  behaviourBinding,
  boundDigest,
  landingOf,
  placeNamesOf,
  postCheck,
  requireAllowed,
  rulesNamePeople,
  type SlackPreview,
} from './behaviour.ts';
import { requireConversation } from './destination.ts';
import {
  appNameOf,
  decideLabel,
  identityLine,
  type LabelDeps,
  labelBinding,
  labelledPayload,
  reactionBinding,
  reactionFlags,
  reactionLabelOf,
  reactionLine,
  requestedOf,
  requestFlags,
  type SlackIcon,
  type SlackLabel,
  unlabelled,
} from './label.ts';
import { isMessageTs } from './message.ts';
import { type Channel, channelOf, type NameBook } from './people.ts';
import {
  postOtherWorkspace,
  postTakeTarget,
  requireSlackTake,
  type SlackTakeGate,
  slackOtherWorkspace,
  type TakeTarget,
} from './take-gate.ts';

/**
 * The gate between a draft and a channel.
 *
 * The same shape as Gmail's, because it is the same problem and the Gmail one has been audited: prepare produces
 * an approval bound to exactly these bytes, the person is shown what will be posted, and posting claims the
 * approval once and spends a permit that is open for one request.
 *
 * Two things differ, and both come from Slack rather than from taste.
 *
 * **The gate has four doors, not one.** Gmail could guard sending by looking for a URL ending in `/send`. Slack
 * has four separate ways to put something in front of people, only one of which needs `chat:write` — a file share
 * carries an `initial_comment`, which is a message; a reaction notifies somebody and is attributed to them. All of
 * them are behind the permit, which is why the allowlist classifies methods rather than matching a path.
 *
 * **The reach is inside the digest.** A mail preview lists its recipients; a channel preview has to count them.
 * If the room grew between the preview and the post, the message now reaches people nobody agreed to reach, and
 * the approval is void rather than merely stale.
 */

/** What a caller restates at post time, so it cannot post something other than what it showed. */
export function expectationFor(payload: { channel: string }, notifies: { estimated: number }): Expectation {
  /*
   * Slack's shape, in the fields the approval store already has.
   *
   * `to` is where it goes and `subject` carries the reach, because those are the two facts a caller could get
   * wrong in a way that matters: the wrong room, or a far bigger room than the one it showed. Mapped rather than
   * invented so this uses the same single-claim, same-digest machinery the Gmail gate does, which has been
   * audited; a parallel implementation for chat would be a second place for the same bug to live.
   */
  return { to: [payload.channel], cc: [], bcc: [], subject: `reaches ${notifies.estimated}` };
}

/**
 * Who a prepared act will appear to come from, as its result says it (design 2026-10-15 S7): the identity, the route,
 * the phrase and icon an app post goes out with, and why an `agent` act takes the fallback. Bound in its approval.
 */
export interface LabelView {
  readonly identity: 'agent' | 'me';
  readonly route: 'app' | 'fallback' | 'person';
  readonly phrase?: string | undefined;
  readonly icon?: SlackIcon | undefined;
  readonly reason?: string | undefined;
  /** The preview's first line, exactly. */
  readonly line: string;
}

/** A label as a result reports it. */
export function labelView(label: SlackLabel, line: string): LabelView {
  return {
    identity: label.identity,
    route: label.route,
    ...(label.phrase === undefined ? {} : { phrase: label.phrase }),
    ...(label.icon === undefined ? {} : { icon: label.icon }),
    ...(label.reason === undefined ? {} : { reason: label.reason }),
    line,
  };
}

export interface PreparedPost {
  readonly approvalId: string;
  readonly draftId: string;
  /** With the `Allowed here:` line (design 2026-10-19-agent-behaviour-rules, B4): `renderSlackPreview` shows it. */
  readonly preview: SlackPreview;
  /** Who it will appear to come from (design 2026-10-15 S7). Absent only for a gate built without the label's deps. */
  readonly label?: LabelView | undefined;
  readonly expect: Expectation;
  readonly policy: SendPolicy;
  readonly requiredPolicy: SendPolicy;
  readonly riskFlags: readonly string[];
  readonly expiresAt: string;
  /** Where its approval stands (design 2026-10-05 §D8): pending, and whether a yes in the chat posts it. */
  readonly approval: ApprovalObject;
}

/**
 * Where the gate writes what it did.
 *
 * Gmail records every operation; the first version of this file recorded none, so `agentcomms audit tail` showed
 * nothing at all for a Slack workspace and there was no answer to "what did it post, and when". Optional only so
 * a unit test can leave it out; every real caller passes one.
 */
export interface AuditSink {
  append(record: {
    inboxId: string;
    alias?: string;
    operation: string;
    outcome: 'ok' | 'refused' | 'failed' | 'started';
    ids?: Record<string, string | string[]>;
    approvalId?: string;
    reason?: string;
    surface?: 'cli' | 'mcp';
  }): Promise<unknown>;
}

export interface PrepareDeps {
  readonly call: SlackCall;
  readonly audit?: AuditSink | undefined;
  readonly surface?: 'cli' | 'mcp' | undefined;
  readonly accountId: string;
  readonly workspaceId: string;
  readonly workspaceName: string;
  /**
   * The commands a refusal or a wait names — Slack's own `approve`, `draft update`, `workspace mode` — located from this
   * installation and quoted for the shell the output is for (`SlackContext.handoffs`). Never in the digest.
   */
  readonly handoffs: CliHandoffs;
  /** The user id this posts as. In the digest: two accounts in one workspace are two different people speaking. */
  readonly postingAs: string;
  readonly policy: SendPolicy;
  /**
   * The account's send epoch as the configuration holds it now (`sendEpochOf`), stored on every approval this prepares
   * and bound: a `never` set after the prepare leaves it behind for good.
   */
  readonly sendEpoch: number;
  /**
   * The configuration as it is now, read for the behaviour rules (design 2026-10-19-agent-behaviour-rules, B4) each time
   * one is asked: at prepare, and again just before an approval is claimed, so a rule tightened after the yes stops the
   * act. Required, so no gate can be built that skips them: `gateDepsFor` reads the configuration file each time.
   */
  readonly currentConfig: () => Promise<Config>;
  /**
   * What the workspace was connected as, and what Slack granted it — for a post with files, which needs both `send` and
   * `files:write`. Read from the configuration by `gateDepsFor`; a post of text alone does not look at them.
   */
  readonly mode?: string | undefined;
  readonly grantedScopes?: readonly string[] | undefined;
  /** Which local files may be sent: the attachment jail's folders, as `attachPolicyOf` reads them. */
  readonly attachPolicy?: AttachPolicy | undefined;
  readonly approvals: {
    create(input: CreateApprovalInput): Promise<ApprovalRecord>;
    /** D8's object for a record this call just wrote or finished: what its result reports. */
    approvalOf(record: ApprovalRecord): Promise<ApprovalObject>;
  };
  /**
   * What decides who an act appears to come from (design 2026-10-15): the person's label settings and the account's
   * app. `gateDepsFor` always sets it. A gate built by hand without it — a unit test of the gate's own mechanics — acts
   * as the person did before the label, and is never what a surface runs.
   */
  readonly label?: LabelDeps | undefined;
  /** This account's own record of what its app posted (S5): written after an app post, read before an app edit. */
  readonly appPosts?: AppPostRecord | undefined;
  /**
   * Taking messages (design 2026-10-26-taking-messages §6): who is acting, and the store, for the take an act that
   * answers a message needs — asked at prepare and again at the claim. `gateDepsFor` always sets it; a gate built by
   * hand without it asks nothing, as one without the label acts as before the label.
   */
  readonly take?: SlackTakeGate | undefined;
  /**
   * The line a post preview opens with when a security fix is out and this machine does not install it on its own
   * (design 2026-10-16, U7): core's `securityNotice`, asked until the person answers a post that carried it — given the
   * post's approval, whose yes is the answer. `gateDepsFor` always sets it; a gate built by hand
   * without it shows none. Display only — never in the digest.
   */
  readonly securityNotice?: ((act: 'post', approvalId: string) => Promise<string | null>) | undefined;
}

/** The channel, and how many people are in it — or why that could not be established. */
export async function roomOf(
  call: SlackCall,
  channelId: string,
): Promise<{ channel: Channel | undefined; members: number | undefined; why: string | undefined }> {
  try {
    const response = await callSlack(call, 'conversations.info', { channel: channelId, include_num_members: true });
    const channel = channelOf((response.channel as Record<string, unknown> | undefined) ?? {});
    return { channel, members: channel.memberCount, why: undefined };
  } catch (error) {
    /*
     * Never guessed.
     *
     * A count this could not read is reported as unreadable, not as zero and not as a small number. The whole
     * value of the figure is that somebody is about to agree to it, and a number nobody measured is worse than an
     * honest gap — it reads exactly like one that was measured.
     */
    return { channel: undefined, members: undefined, why: (error as Error).message };
  }
}

/**
 * Refuses a post to a room this account has not joined — issue #43.
 *
 * A post to a room this account has not joined puts the person into a conversation they are not part of, under their
 * name — an agent that picked the wrong room — and Slack cannot be relied on to refuse it first. So a room that was
 * read, and does not say it counts this account as a member, is refused.
 *
 * A direct message and a group DM are exempt by what they are, never by `is_member`: Slack leaves that field out of a
 * DM's answer, and `channelOf` reads a missing field as false, so checking the field alone would refuse every DM. A
 * room that could not be read is not refused here — nothing is known about it — and its preview says membership was
 * not checked (see `previewOf`).
 *
 * `SCOPE_MISSING`, the code Slack's own `not_in_channel` maps to in `callSlack`: the same fact, found before Slack is
 * asked to post rather than after.
 */
function requireMember(channel: Channel, channelId: string): void {
  if (channel.isIm || channel.isMpim || channel.isMember) return;
  const name = channel.name?.text;
  const named = name ? `#${truncateDisplay(name, 80)} (${channelId})` : channelId;
  throw new CommsError('SCOPE_MISSING', `nothing was sent: this account is not a member of ${named}`, {
    hint: 'Join the channel in Slack yourself, then prepare the post again: nothing here joins a channel for you.',
    details: { channel: channelId, reason: 'not-a-member' },
  });
}

/**
 * The flag on a post's approval whose reach could not be counted when it was prepared.
 *
 * Read back as well as shown. The digest binds a reach nobody measured as exactly that, and the approval screen reads
 * this to say so when it voids one — rather than quoting the `0` that stood in for the count as though it were one.
 */
export const REACH_UNKNOWN = 'reach-unknown';

/** The flag on a post's approval that carries files: what the approval screen and the audit can tell a file post by. */
export const CONTAINS_FILES = 'contains-files';

/**
 * The flag on a post with files whose words hold a link, which Slack may unfurl for the whole room — issue #44. Its
 * preview warns about it; see `unfurlWarnings`.
 */
export const LINK_MAY_UNFURL = 'link-may-unfurl';

/** Anything about this post a person should look at twice. Flags, never refusals. */
export function risksOf(
  payload: { text: string },
  notifies: { channel: boolean; here: boolean; estimated: number; unknown?: string | undefined },
  files: number,
): string[] {
  const flags: string[] = [];
  if (files > 0) flags.push(CONTAINS_FILES);
  if (notifies.channel) flags.push('notifies-channel');
  if (notifies.here) flags.push('notifies-here');
  if (notifies.unknown !== undefined) flags.push(REACH_UNKNOWN);
  if (notifies.estimated >= 50) flags.push('large-audience');
  const { references } = decodeSlackText(payload.text);
  if (references.some((reference) => reference.kind === 'link')) flags.push('contains-link');
  // Only with files: a message posts with unfurling off, and its flags are what they always were.
  if (files > 0 && urlsInWords(payload.text).length > 0) flags.push(LINK_MAY_UNFURL);
  return flags;
}

/** A post as it would go now: what a person is shown, and the digest that binds exactly that. */
export interface PostView {
  /** With the line saying what the rules allow where it lands (design 2026-10-19-agent-behaviour-rules, B4). */
  readonly preview: SlackPreview;
  /** Binds the post, and where it lands for the rules: for a DM, the person it is with (`behaviourBinding`). */
  readonly digest: string;
  /** Why the room could not be read, when it could not — so its reach is a gap, not a number. */
  readonly roomUnread: string | undefined;
  /** What the draft composes to: the payload the preview's words, reach and flags were read from. */
  readonly payload: ComposedPayload;
  /** Who it appears to come from (design 2026-10-15): undefined only for a gate built without the label's deps. */
  readonly label: SlackLabel | undefined;
  /** Exactly what goes to Slack, and with which token: the payload labelled as the route says. Bound. */
  readonly sent: SentPost;
  /** What the behaviour rules are asked of it (B2–B4): `post` or `reply`, `file` for files, where it lands. Bound. */
  readonly check: BehaviourCheck;
  /** What the rules allow there now: what its preview's line says, and what prepare refuses by. */
  readonly decision: ActDecision;
}

/**
 * A post's view before the behaviour rules are asked of it: what `viewPost` and an edit's view share, since an edit's
 * words are read as a post of them would be, and its acts are its own (`viewEdit`).
 */
export interface ComposedPost extends Omit<PostView, 'preview' | 'digest' | 'check' | 'decision'> {
  readonly preview: ChannelPreview;
  /** The post's own digest, which binds no acts. */
  readonly digest: string;
  /** Where it lands, as the rules match it (`landingOf`), and those places by the names a person knows (`placeNamesOf`). */
  readonly places: string[][];
  /** Its places whose people Slack did not say: held to every person's rule (`heldPlaces`). */
  readonly unread: string[];
  readonly names: Readonly<Record<string, string>>;
}

/**
 * What a post sends (design 2026-10-15 S3, S4): with the person's token, the payload — labelled in its words for the
 * fallback — or with the app's bot token, the payload with the phrase as its `username` and the account's icon.
 */
export interface SentPost {
  readonly via: 'person' | 'app';
  readonly payload: ComposedPayload;
  readonly username?: string | undefined;
  readonly icon?: SlackIcon | undefined;
}

/** What a label makes of a payload: the request the route sends. */
export function sentPost(payload: ComposedPayload, label: SlackLabel | undefined): SentPost {
  if (label === undefined || label.identity === 'me' || label.phrase === undefined) return { via: 'person', payload };
  if (label.route === 'app') {
    return { via: 'app', payload, username: label.phrase, ...(label.icon === undefined ? {} : { icon: label.icon }) };
  }
  return { via: 'person', payload: labelledPayload(payload, label.phrase) };
}

/**
 * The digest's payload half: the exact bytes `postPrepared` sends, so a change to any field of them counts as a change.
 * An act as the person, unlabelled, is bound exactly as every post before the label was; any other binds the request
 * its route sends and the label itself — identity, route, phrase, icon — so nothing changes them unnoticed (§L3).
 */
export function sentSha256(payload: ComposedPayload, sent: SentPost, label: SlackLabel | undefined): string {
  if (label === undefined || (label.identity === 'me' && label.route === 'person')) {
    return sha256Hex(JSON.stringify(payload));
  }
  return sha256Hex(JSON.stringify({ sent, label: labelBinding(label) }));
}

/** The kind of act a post is, for the rules (L4): a file post, a reply in a thread, or a new post. */
export function postKind(payload: ComposedPayload, files: number): 'file' | 'reply' | 'post' {
  if (files > 0) return 'file';
  return payload.thread_ts === undefined ? 'post' : 'reply';
}

/** Warnings an `agent` post's preview carries, beside its first line (S7): what the fallback puts in the message. */
function labelWarnings(label: SlackLabel | undefined): string[] {
  if (label?.identity !== 'agent' || label.route !== 'fallback' || label.phrase === undefined) return [];
  return [
    `This goes out as you, labelled in the message: its words and its notification both begin "${label.phrase}:". The app does not post it, because ${label.reason ?? 'it cannot here'}.`,
  ];
}

/**
 * What a draft posts: its text, composed again — and only if that is exactly what the draft file holds.
 *
 * The preview is read from `text`. The post sends `blocks` as well, and a client renders the blocks and notifies from
 * them, so a draft whose blocks say something its text does not would be shown as one message and posted as another —
 * approved on the strength of words nobody would see, reaching people the preview never counted. The composer cannot
 * write one; a file edited by hand can, and anything with a shell can edit it. So the payload is made again from
 * `text` by the composer that made it, and a draft that is not byte for byte that payload — blocks, flags, or a field
 * nothing here writes — is refused before anyone is shown anything. Checked here because preparing, the approval
 * screen and posting all come through `viewPost`: no surface can show or send a draft this has not passed.
 *
 * The thread is checked for being a string first, because it is the one field composed again *from* the file rather
 * than against it: a `thread_ts` the file holds as a number went back into the payload as that number, compared equal
 * to itself, and passed — to fail inside the digest as UNEXPECTED, where the gate's refusal belonged, and as `null` to
 * prepare as a message outside any thread. The composer writes a string or nothing; anything else was written by hand.
 * (`text` and `channel` are checked to be strings when the file is read — see `isDraftShaped`.)
 */
export function postedPayload(draft: SlackDraft, handoffs: CliHandoffs): ComposedPayload {
  const stored = draft.payload;
  const threadTs: unknown = stored.thread_ts;
  if (threadTs !== undefined && typeof threadTs !== 'string') throw notComposed(draft, handoffs);
  // A string that is no message ts: the composer now refuses one (`draftPayload`), so it was written before, or by hand.
  if (threadTs !== undefined && !isMessageTs(threadTs)) throw notAThread(draft, threadTs, handoffs);
  const posted = payloadOf(stored.text, stored.channel, threadTs);
  if (canonicalJson(stored) !== canonicalJson(posted)) throw notComposed(draft, handoffs);
  return posted;
}

/**
 * The gate's refusal of a draft whose thread is no message ts (review of spec 2, finding 9): Slack would post it as a
 * new message at the top of the conversation, which is not what a preview of a reply shows. Nothing can be mended in
 * it, since an update starts from what the draft posts: it is composed again.
 */
function notAThread(draft: SlackDraft, threadTs: string, handoffs: CliHandoffs): CommsError {
  return new CommsError(
    'BAD_DATA',
    `nothing was sent: draft "${draft.draftId}" replies in a thread at "${truncateDisplay(threadTs, 40)}", which is not a message timestamp`,
    {
      hint: `${recomposeSentence(draft.draftId, handoffs)} Give the thread as its first message’s ts, exactly as a read returned it, such as 1700000000.000100.`,
      details: { draftId: draft.draftId, reason: 'not-a-ts' },
    },
  );
}

/** The gate's refusal of a draft that is not what its text composes to — one wording, whichever part of it differs. */
function notComposed(draft: SlackDraft, handoffs: CliHandoffs): CommsError {
  return new CommsError(
    'BAD_DATA',
    `nothing was sent: draft "${draft.draftId}" is not what its text composes to, so its preview would not be what posts`,
    { hint: changedOutsideHint(draft.draftId, handoffs), details: { draftId: draft.draftId, reason: 'not-composed' } },
  );
}

/**
 * What to do about a draft file changed outside agent-slack: there is no mending one, only composing it again.
 *
 * One sentence for every place that finds one — the gate, and `draft show` and `slack_draft_get`, which show a draft as
 * the gate would post it — so the advice cannot differ between showing a draft and trying to post it.
 */
export function changedOutsideHint(draftId: string, handoffs: CliHandoffs): string {
  return `It was changed outside agent-communications. ${recomposeSentence(draftId, handoffs)}`;
}

/** The one way to mend a draft the gate refuses: delete it, located, and compose it again. */
function recomposeSentence(draftId: string, handoffs: CliHandoffs): string {
  return handoffSentenceToFill(
    handoffs.own(['draft', 'delete', draftId, '--workspace']),
    ['<name>'],
    (command) => `Delete it with ${command} and compose it again.`,
    { instead: 'Delete it with slack_draft_delete from a chat and compose it again.' },
  );
}

/**
 * Reads the room once and builds both halves from that one reading.
 *
 * One function for the three places that need them — preparing, the approval screen, and posting. They were two
 * copies, and the approval screen, which had neither, rendered a room of four hundred as a count it could not read:
 * the person typing the code was never shown the reach their approval bound. Built in one place, what is shown and
 * what is bound cannot drift apart between the three.
 *
 * The behaviour rules are asked here too (design 2026-10-19-agent-behaviour-rules, B4), on the configuration as it is
 * now: the post's acts where it lands, bound into its digest, and the preview's line saying what is allowed there. This
 * refuses nothing itself — preparing refuses by its decision, and posting asks again just before the claim
 * (`claimOrHandOver`).
 */
export async function viewPost(
  deps: Pick<
    PrepareDeps,
    'call' | 'workspaceId' | 'workspaceName' | 'postingAs' | 'handoffs' | 'label' | 'accountId' | 'currentConfig'
  >,
  draft: SlackDraft,
  book: NameBook,
  /** What the message asked for (L3 step 1): `as` at prepare, read back from the approval at send and approval. */
  requested?: 'agent' | 'me' | undefined,
): Promise<PostView> {
  const { places, unread, names, ...view } = await composedPost(deps, draft, book, requested);
  // `reply` only where Slack has the thread in that conversation, when the rules tell a reply from a post (finding 9).
  const check = await postCheck(
    deps,
    { channel: view.payload.channel, threadTs: view.payload.thread_ts, files: (draft.files ?? []).length },
    { places, unread, names },
  );
  const here = await allowedHere(deps, check);
  return {
    ...view,
    preview: { ...view.preview, allowedHere: here.line },
    digest: boundDigest(view.digest, check),
    check,
    decision: here.decision,
  };
}

/**
 * {@link viewPost} before the rules are asked: the room read once, the preview and the post's own digest from that one
 * reading, and where the post lands. An edit reads its words through this, and asks the rules of its own acts.
 */
export async function composedPost(
  deps: Pick<
    PrepareDeps,
    'call' | 'workspaceId' | 'workspaceName' | 'postingAs' | 'handoffs' | 'label' | 'accountId' | 'currentConfig'
  >,
  draft: SlackDraft,
  book: NameBook,
  requested?: 'agent' | 'me' | undefined,
): Promise<ComposedPost> {
  // Before Slack is asked anything: a draft that is not what its text composes to is shown to nobody.
  const payload = postedPayload(draft, deps.handoffs);
  // A draft stored before 0.12.0, or written by hand, may name a user: refused here too, before Slack is asked.
  requireConversation(payload.channel, deps.workspaceName, deps.handoffs);
  const { channel, members, why } = await roomOf(deps.call, payload.channel);
  // Here, so preparing, the approval screen and posting all refuse it — and posting before the approval is claimed.
  if (channel) requireMember(channel, payload.channel);
  if (channel) book.addChannel(channel);
  // Who it appears to come from, decided before anything is shown (design 2026-10-15 S2): the route never changes after.
  const label =
    deps.label === undefined
      ? undefined
      : await decideLabel(
          { call: deps.call, postingAs: deps.postingAs, label: deps.label },
          {
            kind: postKind(payload, (draft.files ?? []).length),
            channelId: payload.channel,
            channel,
            requested,
          },
        );
  const sent = sentPost(payload, label);
  const appName =
    label?.route === 'app' && label.botUserId !== undefined ? await appNameOf(deps.call, label.botUserId) : undefined;

  const shown = previewOf({
    // Rendered from the payload that posts, not from the file it was checked against.
    draft: { ...draft, payload },
    workspace: deps.workspaceName,
    // The first line names who it will appear to come from (S7); a gate without the label's deps names the account.
    postingAs: label === undefined ? deps.postingAs : identityLine(label, appName),
    channel,
    book,
    memberCount: members,
    countUnknown: why,
    membershipUnchecked: why,
  });
  // The body as the room reads it: with the label at its front, for the fallback (S3); otherwise the words themselves.
  const preview: ChannelPreview =
    label === undefined
      ? shown
      : {
          ...shown,
          ...(sent.payload === payload ? {} : { body: decodeSlackText(sent.payload.text, book.names()).text }),
          warnings: [...labelWarnings(label), ...(shown.warnings ?? [])],
        };

  const canonical: CanonicalChannelMessage = {
    kind: 'channel',
    workspace: deps.workspaceId,
    postingAs: deps.postingAs,
    channel: payload.channel,
    ...(channel?.name?.text ? { channelName: channel.name.text } : {}),
    ...(payload.thread_ts ? { threadTs: payload.thread_ts } : {}),
    visibleText: preview.body,
    // The exact bytes `postPrepared` sends, and with which token and label (see `sentSha256`).
    payloadSha256: sentSha256(payload, sent, label),
    notifies: {
      here: preview.notifies.here,
      channel: preview.notifies.channel,
      // Ids, not the names the preview shows — see `mentionedUserIds`.
      users: mentionedUserIds(payload.text),
      estimated: preview.notifies.estimated,
      // A reach nobody could count is bound as that, not as the `0` that stands in for it — see `roomOf`.
      unmeasured: preview.notifies.unknown !== undefined,
    },
    /*
     * Each file as it will leave — the name Slack shows, its type, its size and its hash — so a file whose bytes change
     * is a different post, and its approval is void. Empty for a post of text alone, which is the digest it always was.
     */
    attachments: (draft.files ?? []).map((file) => ({
      filename: file.name,
      mimeType: file.mimeType,
      size: file.size,
      sha256: file.sha256,
    })),
  };
  return {
    preview,
    digest: messageDigest(canonical),
    roomUnread: why,
    payload,
    label,
    sent,
    // A DM is matched by the person it is with as well as by itself (B4), and a group DM by each person in it: what
    // the room says, read above, and for a group DM who Slack says is in it, where a rule names a person.
    ...(await landingOf(deps, payload.channel, channel)),
    names: placeNamesOf(payload.channel, channel, book),
  };
}

/**
 * Refuses a post with files from a workspace that cannot send one: connected to read, or not granted `files:write`.
 *
 * Checked at prepare, so nobody is shown a preview they could never post, and again at send, because the grant can
 * narrow in between. Slack would refuse it anyway — a `read` token holds no posting scope — but only after the bytes had
 * gone to it, and in words that do not say what to do. A post of text alone never comes here.
 */
export function requireFileSending(
  deps: Pick<PrepareDeps, 'mode' | 'grantedScopes' | 'workspaceName' | 'handoffs'>,
): void {
  const alias = deps.workspaceName;
  const { handoffs } = deps;
  if (deps.mode !== 'send') {
    throw new CommsError('SCOPE_MISSING', `"${alias}" is connected to read, and cannot send files`, {
      hint: `Nothing was sent. Moving it to send takes a person: ${handoffSentence(
        handoffs.own(['workspace', 'mode', alias]),
        (command) => `${command} shows the steps, as slack_mode does from a chat.`,
        { instead: 'slack_mode shows the steps, from a chat.' },
      )}`,
      details: { mode: deps.mode ?? null },
    });
  }
  if (!(deps.grantedScopes ?? []).includes('files:write')) {
    const reauth = handoffs.own(['workspace', 'reauth', alias, '--mode', 'send']);
    // The workspace named, so the manifest is its app's: its port, and PKCE off if it signs in with its client secret.
    const manifest = handoffSentence(
      handoffs.own(['manifest', '--workspace', alias, '--mode', 'send']),
      (command) => `If the app itself does not offer files:write, update it with ${command} first.`,
      {
        instead: `If the app itself does not offer files:write, update it first: slack_manifest with workspace "${alias}" prints what it needs.`,
      },
    );
    throw new CommsError('SCOPE_MISSING', `"${alias}" was not granted files:write, which sending a file needs`, {
      hint: `Nothing was sent. ${handoffSentence(reauth, (command) => `Sign in again to grant it: ${command}.`, {
        instead: 'Sign in again to grant it, with slack_workspace_reauth from a chat.',
      })} ${manifest}`,
      details: { scope: 'files:write', command: reauth },
    });
  }
}

/** The jail's folders, which every file post needs — and which only a caller that built its deps by hand could lack. */
export function attachPolicyFor(deps: Pick<PrepareDeps, 'attachPolicy'>): AttachPolicy {
  if (deps.attachPolicy === undefined) {
    throw new CommsError('SEND_REFUSED', 'a post with files was prepared without the folders files may come from', {
      hint: 'This is a bug — please report it.',
    });
  }
  return deps.attachPolicy;
}

/**
 * The command that puts a draft's files on it again, as it is run: the draft's id and the workspace's own name, and
 * only the paths left to fill in. `draft update` takes nothing without `--workspace`, and a refusal whose one step
 * leaves it out offers a command that fails.
 */
export function refileCommand(workspace: string, draftId: string, handoffs: CliHandoffs): Handoff {
  return handoffs.own(['draft', 'update', draftId, '--workspace', workspace, '--file', '<path…>']);
}

/**
 * Reads every file of a draft again, and refuses the post if any is no longer the file the draft recorded.
 *
 * Before anyone is shown anything: the preview lists each file's hash, and a person must never be asked to approve
 * bytes other than the ones listed. The draft's record is what the digest binds, so a file that changed since is
 * refused here rather than shown as its old self.
 */
export async function filesAsRecorded(
  deps: Pick<PrepareDeps, 'attachPolicy' | 'workspaceName' | 'handoffs'>,
  draft: SlackDraft,
): Promise<void> {
  const files = draft.files ?? [];
  if (files.length === 0) return;
  const policy = attachPolicyFor(deps);
  for (const file of files) {
    const check = await checkRecordedFile(file, policy);
    if (!check.ok) {
      throw new CommsError(
        'BAD_DATA',
        `nothing was prepared: ${file.name} is not the file the draft recorded — ${check.why}`,
        {
          hint: handoffSentence(
            refileCommand(deps.workspaceName, draft.draftId, deps.handoffs),
            (command) =>
              `Put the files on the draft again with ${command} (every one: --file replaces the list) or slack_draft_update, then prepare it again.`,
            { instead: 'Put the files on the draft again with slack_draft_update, then prepare it again.' },
          ),
          details: {
            draftId: draft.draftId,
            file: file.name,
            path: file.path,
            reason: 'file-changed',
            command: refileCommand(deps.workspaceName, draft.draftId, deps.handoffs),
          },
        },
      );
    }
  }
}

/**
 * Prepares one post, and shows what it will be.
 *
 * Nothing is posted here and nothing can be: the permit stays closed, and the only Slack call made is a read of
 * the channel so the reach can be counted. A post with files is checked first — the workspace can send them, and each
 * is still the file the draft recorded — so a refusal asks Slack nothing.
 *
 * Then the behaviour rules (design 2026-10-19-agent-behaviour-rules, B4): a `post`, a `reply`, or either with `file`,
 * where the room says it lands — refused with `ACT_NOT_ALLOWED` before any approval is made or any preview returned.
 */
export async function preparePost(
  deps: PrepareDeps,
  draft: SlackDraft,
  book: NameBook,
  /** `as`: the person's word for this one message (design 2026-10-15 L3). */
  requested?: 'agent' | 'me' | undefined,
): Promise<PreparedPost> {
  if (deps.policy === 'never') {
    throw new CommsError('POLICY_NEVER', 'posting is turned off for this workspace (policy: never)', {
      hint: 'The preview below is pasteable — send it yourself in Slack, or change the policy at a terminal.',
    });
  }
  const files = draft.files ?? [];
  if (files.length > 0) {
    requireFileSending(deps);
    await filesAsRecorded(deps, draft);
  }
  const { preview, digest, payload, label, check, decision } = await viewPost(deps, draft, book, requested);
  if (!decision.allowed) throw await actRefusal(deps, decision, check);
  /*
   * Taking messages (design 2026-10-26-taking-messages §6): a post that answers a message — the newest from someone else
   * in its thread, or at the top of a DM — needs this session's take of it when the account asks for one, and is
   * refused on a message another session has whether or not it does. Before any approval is made.
   */
  const post = { channel: payload.channel, threadTs: payload.thread_ts };
  const target = await postTakeTarget(deps, post);
  const held = await requireSlackTake(deps, target, 'slack.post.prepare');
  // The preflight (workspaces WS36): a session working on another workspace's message raises this to the person.
  const crossing = await postOtherWorkspace(deps, post, target);

  // What the message asked for rides in the flags, so the send and the approval screen decide as this did.
  const riskFlags = [
    ...(crossing.crossing ? [OTHER_WORKSPACE_FLAG] : []),
    ...risksOf(payload, preview.notifies, files.length),
    ...requestFlags(requested),
  ];
  /*
   * A broadcast raises the ceremony by itself.
   *
   * Under `chat` policy an ordinary message is agreed to in the conversation. `@channel` to four hundred people
   * is not an ordinary message, and the person who would be interrupted is not in the conversation to object.
   * `@here` is a broadcast too: it reaches whoever is online, which nothing here can count, and leaving it out let one
   * to a small room go on a yes in the chat.
   *
   * So does a reach nobody could count. A user group, or any mention the preview cannot put a number on, used to go on
   * a yes in the chat with its reach shown as zero; a person approving it at a terminal is told it is not known.
   */
  const broadcast = preview.notifies.channel || preview.notifies.here;
  const requiredPolicy: SendPolicy =
    crossing.crossing || broadcast || preview.notifies.estimated >= 50 || preview.notifies.unknown !== undefined
      ? 'confirm'
      : 'chat';

  const record = await deps.approvals.create({
    channel: 'slack',
    inboxId: deps.accountId,
    inboxSub: deps.postingAs,
    draftId: draft.draftId,
    draftMessageId: draft.revision,
    contentDigest: digest,
    sendEpoch: deps.sendEpoch,
    policy: deps.policy,
    requiredPolicy,
    riskFlags,
    expect: expectationFor(payload, preview.notifies),
    ...(crossing.line === null ? {} : { otherWorkspaceLine: crossing.line }),
    // What it says, as the preview shows it: core keeps the start of it beside the line, and only there (WS36).
    body: preview.body,
    ...preparedSessionOf((await deps.take?.caller()) ?? null),
  });

  // The take pinned while this approval waits, so it does not lapse under it (T3). Best-effort: the claim asks again.
  if (held?.held === true) {
    await requireSlackTake(deps, target, 'slack.post.prepare', record.approvalId).catch(() => undefined);
  }

  await deps.audit?.append({
    inboxId: deps.accountId,
    alias: deps.workspaceName,
    operation: 'slack.post.prepare',
    outcome: 'started',
    ids: { channel: payload.channel, draftId: draft.draftId },
    approvalId: record.approvalId,
    ...(deps.surface ? { surface: deps.surface } : {}),
  });

  // Asked once the approval exists, until the person answers one that carried it (design 2026-10-16, U7).
  const security = (await deps.securityNotice?.('post', record.approvalId)) ?? null;
  return {
    approvalId: record.approvalId,
    draftId: draft.draftId,
    preview: {
      ...(security === null ? {} : { security }),
      ...preview,
      ...(held?.line ? { taken: held.line } : {}),
      ...(crossing.line === null ? {} : { otherWorkspace: crossing.line }),
      context: { ...preview.context, approvalId: record.approvalId },
      policy: describePolicy(stricterPolicy(deps.policy, requiredPolicy)),
    },
    ...(label === undefined ? {} : { label: labelView(label, preview.postingAs) }),
    expect: record.expect,
    policy: deps.policy,
    requiredPolicy,
    riskFlags,
    expiresAt: record.expiresAt,
    approval: await deps.approvals.approvalOf(record),
  };
}

function describePolicy(policy: SendPolicy): string {
  switch (policy) {
    case 'never':
      return 'nothing can be posted from this workspace';
    case 'confirm':
      return 'this needs a person to approve it at a terminal before it posts';
    default:
      return 'say yes and it posts';
  }
}

export interface PostDeps extends PrepareDeps {
  readonly permit: WritePermit;
  readonly approvals: PrepareDeps['approvals'] & {
    claimForSend(
      approvalId: string,
      live: {
        draftMessageId: string;
        contentDigest: string;
        inboxId: string;
        inboxSub?: string | undefined;
        expect: Expectation;
      },
      options?: ClaimOptions,
    ): Promise<SendClaim>;
    complete(approvalId: string, claimToken: string, outcome: SendOutcome): Promise<ApprovalRecord>;
    heartbeat(approvalId: string, claimToken: string): Promise<'renewed' | 'lost'>;
    /** The look before each provider step: `go` while this claim still holds the send, `stop` once it reads unknown. */
    fence(approvalId: string, claimToken: string): Promise<'go' | 'stop'>;
    /** A locked look at one approval, classified for what the caller is about to do (design 2026-10-05 §D2). */
    inspect(
      approvalId: string,
      expect?: ApprovalExpectation,
      options?: { action?: OutcomeAction | undefined },
    ): Promise<{ stored: StoredApproval; outcome: ApprovalOutcome }>;
    /** Voids what has been approved, or is waiting: a crossing that appeared since the prepare (workspaces WS36). */
    revoke(
      approvalId: string,
      reason: string,
      options: { disposition: RevokeDisposition; expect?: ApprovalExpectation | undefined },
    ): Promise<StoredApproval>;
  };
  /**
   * The call's cancellation: the MCP request's signal, which the SDK aborts when the client cancels the call. The
   * command line passes none — Ctrl-C ends the process. Honoured until the request that posts goes out, and never
   * after it: see {@link postPrepared}.
   */
  readonly signal?: AbortSignal | undefined;
  /** How a throttled act waits before it tries again (design 2026-10-08 §R2): core's pacing when left out. */
  readonly sendPacing?: (() => SendPacing) | undefined;
  /**
   * The standing approval this act is one use of (design 2026-10-19-standing-approvals, S9): set by `ack` alone, the one
   * caller whose approval is a standing approval's child. Every other caller leaves it out, and is refused a child —
   * so a child is sent only on the path that counts it, records its outcome and raises its notice.
   */
  readonly standingUse?: { readonly standingId: string } | undefined;
}

/** Whether `record` is one use of a standing approval: a child `ack` minted, by any of the marks only a child has. */
export function isStandingChild(record: ApprovalRecord | null | undefined): boolean {
  if (record === null || record === undefined) return false;
  return record.route === 'standing' || record.approvedVia === 'standing' || record.standingId !== undefined;
}

/**
 * Refuses an approval on the wrong path (S9): a standing child on any path but `ack`'s, and anything but the child of
 * the standing approval `ack` is using on its own. Before anything is asked of Slack and before the claim, so the
 * refusal spends nothing: a child handed to `post send` is still there for the acknowledgement it was minted for.
 */
export function requireClaimRoute(
  deps: Pick<PostDeps, 'standingUse'>,
  approvalId: string,
  record: ApprovalRecord | null | undefined,
): void {
  const wanted = deps.standingUse?.standingId;
  const child = isStandingChild(record);
  if (wanted === undefined) {
    if (!child) return;
    throw new CommsError(
      'APPROVAL_VOID',
      'nothing was sent: this approval is one use of a standing approval, and only its acknowledgement sends it',
      {
        hint: 'Prepare this act itself and show the person its preview. An acknowledgement under a standing approval is made with slack_ack, or the ack command, and nothing else.',
        details: { approvalId, reason: 'standing-child' },
      },
    );
  }
  if (record === null || record === undefined || (child && record.standingId === wanted)) return;
  throw new CommsError('UNEXPECTED', 'nothing was sent: an acknowledgement was handed an approval it did not mint', {
    hint: 'This is a bug — please report it.',
    details: { approvalId, reason: 'not-this-standing-child' },
  });
}

/**
 * The preflight at the claim (design 2026-11-06-workspaces WS36). An act prepared with the line has been shown it, and goes
 * on as it stands. One prepared without it, by a session now working on another workspace's message, was never shown it,
 * so it is refused and voided: "prepare it again", so the preview is always what the person saw. A standing child has no
 * prepare to go back to, and is told to ask the person. What can't be read, or can't be told, refuses and leaves the approval
 * as it was (`refuseCrossingAtClaim`, security review F8).
 */
async function refuseNewCrossing(
  deps: PostDeps,
  approvalId: string,
  record: ApprovalRecord | null,
  crossing: () => Promise<OtherWorkspaceResult>,
): Promise<void> {
  if (record === null || record.riskFlags.includes(OTHER_WORKSPACE_FLAG)) return;
  const found = await crossing();
  if (!found.crossing) return;
  await refuseCrossingAtClaim(deps.approvals, {
    approvalId,
    crossing: found,
    expect: { kind: 'send', owner: deps.accountId },
    // A standing child is minted by this very call, so nobody else can be claiming it.
    preparedByCaller: deps.standingUse !== undefined || isPreparedBy(record, (await deps.take?.caller()) ?? null),
    ask:
      deps.standingUse === undefined
        ? undefined
        : 'Stop, and ask the person instead. A standing approval does not cover this.',
  });
}

/** The approval as the claim will find it, read without claiming: `null` when it cannot be read, for the claim to say. */
async function recordForClaim(deps: PostDeps, approvalId: string): Promise<ApprovalRecord | null> {
  try {
    return (await deps.approvals.inspect(approvalId, { kind: 'send', owner: deps.accountId })).outcome.record ?? null;
  } catch {
    return null;
  }
}

export interface PostedMessage {
  readonly approvalId: string;
  readonly channel: string;
  /**
   * The message Slack posted. Absent — never `''` — when Slack accepted the post without saying which message it is:
   * `note` then says {@link NO_ID}, and the approval stays `sending`, to read `unknown` (design 2026-10-05 §D8).
   */
  readonly ts?: string | undefined;
  /**
   * What else is true of this post, when anything is: that Slack gave it no ts ({@link NO_ID}), that the call was
   * cancelled too late to stop it ({@link POSTED_ANYWAY}), or that a record of it could not be written afterwards
   * (`recordPosted`). Absent otherwise.
   */
  readonly note?: string | undefined;
  /**
   * Where the approval stands now that Slack has the post (design 2026-10-05 §D8): `used` — or still `sending` when
   * that could not be recorded, which later reads as `unknown`. Never a `used` invented.
   */
  readonly approval: ApprovalObject;
}

/** One file of a post, as Slack now has it: its id there, and what was sent. */
export interface PostedFile {
  readonly id: string;
  readonly name: string;
  readonly size: number;
  readonly sha256: string;
}

/**
 * A post with files, once posted.
 *
 * `ts` is the message the files were posted in, when Slack had attached them to one by the time it was asked — and
 * `null` otherwise, with `note` saying so. Never a guess: `files.completeUploadExternal` returns no message at all, and
 * a ts made up to fill the gap would send whoever replies to it to the wrong message. The file ids are always here.
 * `note` also carries what a post of words alone says in its own (see {@link PostedMessage}).
 */
export interface PostedFiles {
  readonly approvalId: string;
  readonly channel: string;
  readonly ts: string | null;
  readonly files: readonly PostedFile[];
  readonly note?: string | undefined;
  /** Where the approval stands now that the files are shared, as for a message ({@link PostedMessage}). */
  readonly approval: ApprovalObject;
}

/**
 * The command a person runs to approve at their own terminal, located: the same whichever surface asked. With no
 * command here, the sentence saying why — never a bare `approve` nobody's PATH has.
 */
export function approveCommand(approvalId: string, handoffs: CliHandoffs): Handoff {
  return handoffs.own(['approve', approvalId]);
}

/**
 * What the caller is told while an approval waits for a person, in the words of the surface it is using.
 *
 * The person's step is the same from either surface: `agent-slack approve` is a terminal command, and under
 * `confirm` that is the point of it. The agent's next step is not. A CLI caller runs its command again, and an MCP
 * caller calls its tool — telling an agent in a chat to run `agent-slack post send` would send it looking for a shell
 * it may not have, to take a step its own tool takes. No input is echoed: the emoji and the channel are the caller's
 * own, and this may be printed at a terminal.
 */
export function waitingHint(
  kind: 'post' | 'reaction' | 'edit' | 'delete',
  surface: 'cli' | 'mcp' | undefined,
  approvalId: string,
  handoffs: CliHandoffs,
): string {
  const show =
    kind === 'reaction' ? 'Tell the user which emoji and which message, then' : 'Show the user the preview, then';
  // An edit and a deletion are sent as a post is: the same call, made again (design 2026-10-06 §E9).
  const sendTool = { post: 'slack_post_send', edit: 'slack_edit_send', delete: 'slack_delete_send' } as const;
  const sendCommand = { post: 'post send', edit: 'edit send', delete: 'delete send' } as const;
  const again =
    surface === 'mcp'
      ? kind === 'reaction'
        ? `call \`slack_react_send\` with approvalId ${approvalId} and the same channel, ts and emoji`
        : `call \`${sendTool[kind]}\` again with the same arguments`
      : kind === 'reaction'
        ? `run the same react command again with \`--approval ${approvalId}\` added`
        : `run the same ${sendCommand[kind]} command again`;
  // Terminal-only under `confirm`: with no command here, the sentence saying why, and no other way to approve it. With
  // one, the wait that learns when they have used it, as this surface takes it (design 2026-10-05 §D7).
  const ask = approveAndWaitSentence(handoffs, surface ?? 'cli', approvalId, (command, wait) =>
    wait === undefined
      ? `${show} ask them to run ${command} in their own terminal. When they have, ${again}.`
      : `${show} ask them to run ${command} in their own terminal; learn when they have with ${wait}, then ${again}.`,
  );
  return `${ask} You cannot approve this yourself.`;
}

/**
 * A post whose call was cancelled before Slack had it: nothing was posted.
 *
 * `USAGE` and `cancelled:`, the words every cancellation in this repository is reported in, with `details.reason` saying
 * so for a caller that branches on it. The hint says what became of the approval, which depends on when it came.
 */
function cancelledPost(hint: string): CommsError {
  return new CommsError('USAGE', 'cancelled: nothing was posted', { hint, details: { reason: 'cancelled' } });
}

/** Whether a failure is {@link cancelledPost}'s, so a file post's report keeps its words. */
function isCancelledPost(error: unknown): boolean {
  return error instanceof CommsError && error.details?.reason === 'cancelled';
}

/** What a refusal said of its approval (decision 8), to carry on to the refusal that replaces it. */
function approvalOfError(error: unknown): ApprovalObject | null {
  return error instanceof CommsError ? ((error.details?.approval as ApprovalObject | null | undefined) ?? null) : null;
}

/**
 * Where a claimed post's approval stands now, read under its lock — or, when that read fails, what `fallback` said: a
 * report never turns into a failure of the post it reports on.
 */
export async function approvalNow(
  deps: PostDeps,
  approvalId: string,
  fallback: ApprovalObject,
): Promise<ApprovalObject> {
  try {
    return (await deps.approvals.inspect(approvalId, { kind: 'send', owner: deps.accountId })).outcome.approval;
  } catch {
    return fallback;
  }
}

/** `error`, saying where its approval stands now that it is settled — whatever it said of it before. */
export function settledWith(error: unknown, approval: ApprovalObject): unknown {
  if (!(error instanceof CommsError)) return error;
  return new CommsError(error.code, error.message, {
    ...(error.hint === undefined ? {} : { hint: error.hint }),
    details: { ...error.details, approval },
    ...(error.cause === undefined ? {} : { cause: error.cause }),
  });
}

/** Before the claim has changed the record, a cancellation spends nothing. */
const NOT_USED = 'The approval was not used: it can still post this draft until it expires.';

/** After the claim, a cancellation spends the approval: a claim is single use, and cannot be put back. */
const SPENT_BY_CANCEL =
  'The approval was used up by the attempt. If it should still be posted, prepare the draft again and approve the new preview.';

/**
 * What a post says when its call was cancelled after the request that posts it had gone out: that it is posted.
 *
 * In the result and in the audit record, because the result alone may reach nobody — the SDK sends a cancelled call no
 * answer — and the audit log is where the person can still find out that what they tried to stop happened.
 */
const POSTED_ANYWAY =
  'the call was cancelled too late to stop it: Slack accepted the post, and a post cannot be taken back';

/**
 * What a result says of a post or reaction Slack accepted without an id to record it by (design 2026-10-05 §D8):
 * exactly this, never an id made up and never `used`. The approval stays `sending`, and reads `unknown` once its lease
 * runs out.
 */
export const NO_ID = 'sent; the provider returned no id';

/** What its audit record says in place of the id it omits. */
export const ACCEPTED_WITHOUT_ID =
  'accepted without an id: the approval is not marked used, and reads unknown once its lease runs out';

/** A provider id, or absence: `undefined`, `null`, `''` and anything not a string are no id at all — never `''`. */
export function providerId(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/**
 * Claims an approval, and when it is waiting for a person, says so with the command they run as data.
 *
 * The hint is prose for whoever reads it. An agent relaying the step to a person should not have to dig a command out
 * of a sentence, so the wait carries it in `details.command` too — from both surfaces, because both come through here.
 *
 * The call's signal goes to the store, which asks it under the record's lock just before the claim changes anything. A
 * look here, before the call, would miss a cancellation that came while the claim waited for the lock — another
 * process's claim or completion holding it — and that claim then went through and spent the approval, which the post
 * then had to record as failed. The store's cancellation goes out in a post's words, with the same hint as one
 * caught before the claim, because it is the same outcome: nothing was posted, and the approval is unused.
 *
 * Everything else the claim throws goes out exactly as the store threw it.
 *
 * `unclaimed` is what a cancellation before the claim says, in the words of the act: a post's, unless an edit or a
 * deletion gives its own (design 2026-10-06), so nobody is told "nothing was posted" about a message they asked to
 * delete.
 *
 * Before any of it, the behaviour rules are asked again (design 2026-10-19-agent-behaviour-rules, B4) — here, because
 * this is the one point a post, a reaction, an edit and a deletion all pass on their way to Slack. `check` is the act's
 * acts and places as its view decided them now, and the digest the claim compares binds everything they are decided
 * from (`behaviourBinding`): so what is asked is exactly what the person said yes to. Asked on the configuration as it is now, so a rule tightened after the yes
 * refuses with `ACT_NOT_ALLOWED`, before the claim: the approval is unused, and Slack is asked nothing.
 */
export async function claimOrHandOver(
  deps: PostDeps,
  approvalId: string,
  live: Parameters<PostDeps['approvals']['claimForSend']>[1],
  check: BehaviourCheck,
  pendingHint: string,
  unclaimed: () => CommsError = () => cancelledPost(NOT_USED),
  /**
   * Taking messages (design 2026-10-26-taking-messages §6): the take an act that answers a message needs, asked again
   * here, so a take released or taken elsewhere since the prepare stops it before the claim — the approval unused, and
   * Slack asked nothing more. Edits and deletions answer no message, and pass none.
   */
  take?: (() => Promise<unknown>) | undefined,
  /**
   * The preflight (workspaces WS36), asked again here for the message this act answers: edits and deletions answer none,
   * and take the default.
   */
  crossing: () => Promise<OtherWorkspaceResult> = () => slackOtherWorkspace(deps, null),
): Promise<{ claimToken: string; claimed: ApprovalObject }> {
  // A standing child only on `ack`'s path, and nothing else there (S9): every act comes through here to be claimed.
  const look = await recordForClaim(deps, approvalId);
  requireClaimRoute(deps, approvalId, look);
  await requireAllowed(deps, check);
  await take?.();
  await refuseNewCrossing(deps, approvalId, look, crossing);
  let claim: SendClaim;
  try {
    claim = await deps.approvals.claimForSend(approvalId, live, {
      pendingHint,
      signal: deps.signal,
      platform: deps.handoffs.platform,
    });
  } catch (error) {
    if (isCancelledPost(error)) throw withApproval(unclaimed(), approvalOfError(error));
    if (!(error instanceof CommsError) || error.code !== 'APPROVAL_PENDING') throw error;
    // Another call's send under way is not waiting for a person: no approve command for it.
    if (error.details?.state === 'sending') throw error;
    // A reaction made in one step has shown nobody its preview yet: what waits for the person says why (workspaces WS36).
    const why = look?.otherWorkspaceLine;
    const hint = [why, error.hint].filter((part) => part !== undefined).join(' ');
    throw new CommsError(error.code, error.message, {
      ...(hint === '' ? {} : { hint }),
      details: {
        ...error.details,
        command: approveCommand(approvalId, deps.handoffs),
        ...(why === undefined ? {} : { otherWorkspace: why }),
      },
    });
  }
  /*
   * The record as the claim took it, held to the same rule: a record that was not what the look before the claim read
   * — written over in between — is not sent on this path either. Claimed, it cannot be put back, so it is recorded as
   * failed: nothing was sent.
   */
  try {
    requireClaimRoute(deps, approvalId, claim.record);
  } catch (refused) {
    try {
      await deps.approvals.complete(approvalId, claim.claimToken, { error: messageOf(refused) });
    } catch {
      // Left sending, it reads unknown once its lease runs out: never sent either way.
    }
    throw refused;
  }
  return { claimToken: claim.claimToken, claimed: claim.approval };
}

/**
 * Posts one prepared message, once.
 *
 * Everything that could refuse it has refused before Slack is reached: the approval is claimed under a lock with
 * an `O_EXCL` marker that makes the claim single-use across processes, the digest is recomputed from the draft as
 * it is *now*, and the permit is opened around exactly one request and closed in a `finally` — so a write that
 * throws halfway leaves no door open behind it.
 *
 * A cancelled call (`deps.signal`, CUE-305) is honoured up to the request that posts, in three stretches. Before the
 * claim has changed the approval — while it waits for the store's lock, too — it posts nothing and spends nothing: the
 * approval is as it was, as though the call had never been made. After the claim and before Slack has the post it posts
 * nothing, and the approval is recorded as failed, saying it was cancelled — the outcome of any attempt that posted
 * nothing, since a claim cannot be put back. Once the request that posts has gone out it is never abandoned: Slack may
 * already have acted on it, and abandoning it would record as failed a post that is in the channel. So it is waited
 * for, the approval is recorded as used, and the result and the audit record say the call was cancelled too late.
 *
 * Claimed, every request to Slack starts only after a fence: the claim's lease is renewed while Slack's work is
 * outstanding, and once another caller has found it run out and recorded `unknown`, no further request starts (design
 * 2026-10-05 §D1).
 *
 * Once that request has gone out, what is recorded is only what is known. A refusal posted nothing, and is a failed
 * post. An answer lost on the way back may be a post, and is recorded as neither (`recordMaybePosted`). And a post
 * Slack accepted is a post, whatever the writes after it do (`recordPosted`): the dispatch and the bookkeeping are kept
 * apart, so a record that fails to be written can never turn into a failure of the post it records. A post accepted
 * with no ts is a post too, said to be one with no id ({@link NO_ID}), and never recorded `used`.
 */
export async function postPrepared(
  deps: PostDeps,
  draft: SlackDraft,
  approvalId: string,
  expectChannel: string,
  book: NameBook,
): Promise<PostedMessage | PostedFiles> {
  /*
   * The approval first, before Slack is asked anything — this workspace's post, classified under its lock as the claim
   * would classify it (design 2026-10-05 §D2). Another workspace's, another kind's or one nobody prepared is the one
   * NOT_FOUND; a used, expired or revoked one — now, because posting was turned off since — or one being posted by
   * another call is refused for what it is, with where it stands. Until the claim, a refusal says where it stands too.
   */
  const { outcome } = await deps.approvals.inspect(
    approvalId,
    { kind: 'send', owner: deps.accountId },
    { action: 'claim' },
  );
  if (outcome.error) throw outcome.error;
  try {
    // A standing child goes only through `ack`, and `ack` only with its own (S9): refused before Slack is asked.
    requireClaimRoute(deps, approvalId, outcome.record);
    return await postClassified(deps, draft, approvalId, expectChannel, book, requestedOf(outcome.record?.riskFlags));
  } catch (error) {
    throw withApproval(error, outcome.approval);
  }
}

/** {@link postPrepared}, once its approval is classified: everything from the draft's checks to its outcome. */
async function postClassified(
  deps: PostDeps,
  draft: SlackDraft,
  approvalId: string,
  expectChannel: string,
  book: NameBook,
  requested: 'agent' | 'me' | undefined,
): Promise<PostedMessage | PostedFiles> {
  /*
   * The caller restates the destination; this builds the rest.
   *
   * It used to take the whole `Expectation`, which meant the CLI had to reconstruct a value `preparePost` had
   * composed — and it reconstructed it wrongly, with an empty subject against the stored `reaches N`. The command
   * therefore refused every post it was given, and no test saw it because the tests called this function directly
   * with the value `preparePost` had returned. A caller can honestly say which channel it believes it is posting
   * to; it cannot honestly restate a reach it did not measure, so it no longer pretends to.
   */
  if (expectChannel !== draft.payload.channel) {
    throw new CommsError(
      'APPROVAL_VOID',
      `nothing was sent: this draft posts to ${draft.payload.channel}, not ${expectChannel}`,
      {
        hint: 'Check the channel in the preview, then pass that one.',
      },
    );
  }
  /*
   * A post with files, asked again whether this workspace may send one: the grant can narrow between prepare and send.
   * Before the claim, so a refusal here spends nothing, and the approval is there to use once the grant is mended.
   */
  const files = draft.files ?? [];
  const policy = files.length > 0 ? attachPolicyFor(deps) : undefined;
  if (files.length > 0) requireFileSending(deps);
  // The payload sent below is this one: checked against the file, previewed, and the one the digest is taken over.
  // Decided again, as prepare decided it: a label or route that differs now is a different post, and is refused.
  const { preview, digest, payload, sent, check } = await viewPost(deps, draft, book, requested);
  // The call that posts it: the app's, for an app post, opened before the claim so nothing is spent on a token that
  // cannot be read (design 2026-10-15 S4). It was opened to decide the route, so this asks nothing more of the store.
  const poster = sent.via === 'app' ? await appCall(deps) : deps.call;

  // Cancelled while the room was looked up: the claim is next, and is not made. The store asks again as it claims.
  if (deps.signal?.aborted) throw cancelledPost(NOT_USED);
  const post = { channel: payload.channel, threadTs: payload.thread_ts };
  let answers: TakeTarget | null = null;
  const { claimToken, claimed } = await claimOrHandOver(
    deps,
    approvalId,
    {
      draftMessageId: draft.revision,
      contentDigest: digest,
      inboxId: deps.accountId,
      inboxSub: deps.postingAs,
      // Built from the live values, the same way `preparePost` built the stored one — one source, so they agree.
      expect: expectationFor(payload, preview.notifies),
    },
    check,
    waitingHint('post', deps.surface, approvalId, deps.handoffs),
    undefined,
    // The message it answers, read again now, and this session's take of it asked again (§6).
    async () => {
      answers = await postTakeTarget(deps, post);
      return requireSlackTake(deps, answers, deps.standingUse === undefined ? 'slack.post.send' : 'slack.ack');
    },
    () => postOtherWorkspace(deps, post, answers),
  );
  // Claimed: from here until its outcome is recorded, the claim's lease is renewed while Slack's work is outstanding.
  return withSendingLease(deps.approvals, approvalId, claimToken, async () => {
    if (policy !== undefined) {
      // Files always go out as the person, labelled in their words when the post is an agent's (S2, S3).
      return postFiles(deps, approvalId, { claimToken, claimed }, draft.draftId, sent.payload, files, policy);
    }

    const where = { channel: payload.channel };
    // Claimed, and nothing sent yet: the approval is spent on a post that did not happen, and recorded as failed.
    if (deps.signal?.aborted)
      throw await recordNotPosted(deps, approvalId, { claimToken, claimed }, where, cancelledPost(SPENT_BY_CANCEL));
    const attempted = await throttledRequest(
      deps,
      'chat.postMessage',
      'posted',
      // The fence (design 2026-10-05 §D1): the post starts only while this claim still holds the send — before every
      // attempt, a retry after a throttle included (design 2026-10-08 §R3).
      () => fenceFirstStep(deps, approvalId, { claimToken, claimed }, 'slack.post', where),
      // Without the signal, deliberately: this is the request that posts, and it is never abandoned once it is out.
      () =>
        spendOn(deps.permit, approvalId, 'chat.postMessage', () =>
          callSlack({ ...poster, permit: deps.permit }, 'chat.postMessage', postParams(sent)),
        ),
    );
    if (!attempted.ok) {
      const { error } = attempted;
      if (certainlyRefused(error, 'chat.postMessage')) {
        // The app's token refused by Slack is forgotten here, and the refusal says so (CUE-493): never a second post.
        const refused = sent.via === 'app' ? await appTokenRefusal(deps, 'post', error) : error;
        throw await recordNotPosted(deps, approvalId, { claimToken, claimed }, where, refused);
      }
      throw await recordMaybePosted(deps, approvalId, claimed, where, error, 'it was posted');
    }
    const response: SlackResponse = attempted.value;

    // Posted. Nothing from here records the approval as failed, or throws: see `recordPosted`.
    const ts = providerId(response.ts);
    const { late, unrecorded, approval } = await recordPosted(deps, approvalId, { claimToken, claimed }, ts, {
      channel: payload.channel,
      ...(ts === undefined ? {} : { ts }),
    });
    // An app post goes in this account's own record, which is what lets it be edited or deleted from here (S5).
    const unheld = sent.via === 'app' ? await recordAppPost(deps, approvalId, payload.channel, ts) : undefined;
    const note = noteOf([ts === undefined ? NO_ID : undefined, late, ...unrecorded, unheld]);
    return {
      approvalId,
      channel: payload.channel,
      ...(ts === undefined ? {} : { ts }),
      ...(note === undefined ? {} : { note }),
      approval,
    };
  });
}

/**
 * The call carrying the app's bot token, for an act the gate routed to the app (design 2026-10-15 S4). A gate with no
 * app never routes one there; reaching this without one is a bug, refused rather than posted as the person.
 */
export async function appCall(deps: Pick<PrepareDeps, 'label'>): Promise<SlackCall> {
  const app = deps.label?.app;
  if (app === undefined) {
    throw new CommsError(
      'SEND_REFUSED',
      'nothing was sent: this act was routed to an app this workspace does not have',
      {
        hint: 'This is a bug — please report it.',
      },
    );
  }
  return app.call();
}

/**
 * What `chat.postMessage` is sent (S3, S4): the composer's payload as the route labels it, and for an app post the
 * phrase as its `username` and one icon — `icon_emoji` for the account's agent emoji, else `icon_url` for its photo.
 * Never both: Slack lets the emoji win, and the approval binds the one that shows.
 */
export function postParams(sent: SentPost): Record<string, string | boolean | undefined> {
  const { payload } = sent;
  return {
    channel: payload.channel,
    text: payload.text,
    blocks: JSON.stringify(payload.blocks),
    thread_ts: payload.thread_ts,
    unfurl_links: payload.unfurl_links,
    unfurl_media: payload.unfurl_media,
    ...(sent.via === 'app' && sent.username !== undefined ? { username: sent.username } : {}),
    ...(sent.via === 'app' && sent.icon !== undefined
      ? 'emoji' in sent.icon
        ? { icon_emoji: sent.icon.emoji }
        : { icon_url: sent.icon.url }
      : {}),
  };
}

/** Records an app post in this account's own record (S5), returning what its result should say when that fails. */
async function recordAppPost(
  deps: PostDeps,
  approvalId: string,
  channel: string,
  ts: string | undefined,
): Promise<string | undefined> {
  if (ts === undefined) return 'Slack gave the app’s post no ts, so it cannot be edited or deleted from here';
  if (deps.appPosts === undefined) return undefined;
  try {
    await deps.appPosts.add({ channel, ts, approvalId, at: new Date().toISOString() });
    return undefined;
  } catch (error) {
    return `the app’s post could not be recorded (${messageOf(error)}), so it cannot be edited or deleted from here`;
  }
}

/**
 * Whether Slack refused a posting request with a rate limit before acting (design 2026-10-08 §R1): a 429 with or
 * without `Retry-After`, or `ratelimited` in an answer — both in `certainlyRefused`'s allowlist, so nothing happened.
 */
export function rateLimitedBeforeActing(error: unknown, method: PostingMethod): error is CommsError {
  if (!(error instanceof CommsError) || !certainlyRefused(error, method)) return false;
  const details = error.details ?? {};
  return details.slackError === 'ratelimited' || 'retryAfterSeconds' in details;
}

/** Slack's own wait, in milliseconds, when it gave one. */
function slackWaitMs(error: CommsError): number | undefined {
  const seconds = error.details?.retryAfterSeconds;
  return typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined;
}

/**
 * The refusal a throttled act ends with once it stops (design 2026-10-08 §R5): nothing happened, try after this. It
 * keeps Slack's details, so it is still a certain refusal for whoever records it.
 */
function slackThrottled(error: CommsError, retries: number, waitMs: number | undefined, done: string): CommsError {
  const retryAt = waitMs === undefined ? undefined : new Date(Date.now() + waitMs).toISOString();
  return new CommsError(
    'TRANSIENT',
    `Slack is rate-limiting this workspace${retries === 0 ? '' : ` (tried ${retries + 1} times)`}`,
    {
      hint: `Nothing was ${done}. ${retryAt ? `Prepare it again after ${retryAt}.` : 'Prepare it again in a minute.'}`,
      details: { ...error.details, limit: 'rate', retries, ...(retryAt ? { retryAt } : {}) },
      cause: error,
    },
  );
}

/** How a throttled request ended: Slack's answer, or the failure its caller records, as it always did. */
export type Attempted<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: unknown };

/**
 * One posting request, tried again while Slack refuses it with a rate limit before acting (design 2026-10-08 §R1–§R3).
 *
 * `ready` is everything that stands before the request — its fence, and for an edit or a deletion its last look — and
 * runs before every attempt, so a retry acts only on what was approved, and only while the claim still holds. What
 * `ready` throws is thrown as it came: those stops record themselves, exactly as they did before the request. The
 * request's own failure is returned, never thrown, so the caller records it as it always did — a throttle that outlasts
 * the pacing as a certain refusal that says when to try again. `attempt` opens its own permit each time: the guard spends
 * one on every write. `first` is a refusal already in hand, when the first attempt had to be made inside another permit
 * (a file post's, whose uploads ride inside it).
 */
export async function throttledRequest<T>(
  deps: Pick<PostDeps, 'sendPacing'>,
  method: PostingMethod,
  /** What did not happen, when it stops: `posted`, `edited`, `deleted`, `changed`. */
  done: string,
  ready: () => Promise<void>,
  attempt: () => Promise<T>,
  first?: CommsError,
): Promise<Attempted<T>> {
  const pacing = (deps.sendPacing ?? (() => sendPacing()))();
  let refused = first;
  for (;;) {
    if (refused !== undefined) {
      const waitMs = slackWaitMs(refused);
      const delay = pacing.next(waitMs);
      if (delay === null) return { ok: false, error: slackThrottled(refused, pacing.retries, waitMs, done) };
      await pacing.wait(delay);
    }
    await ready();
    try {
      return { ok: true, value: await attempt() };
    } catch (error) {
      if (!rateLimitedBeforeActing(error, method)) return { ok: false, error };
      refused = error;
    }
  }
}

/** A failure's message, whatever was thrown. */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** What a result's note says: each thing worth saying, in order, or nothing at all. */
export function noteOf(said: readonly (string | undefined)[]): string | undefined {
  return said.filter((one) => one !== undefined).join('; ') || undefined;
}

/**
 * The fence before a flow's first provider step — a post, a reaction, or a file post's first upload URL (design
 * 2026-10-05 §D1). While this claim still holds the send, it goes on. Once another caller has found the lease run out
 * and recorded `unknown`, nothing has been asked of Slack: `fenceOrStop` records the approval `failed`
 * (`lease-lost-before-send`), and this audits it and throws the refusal saying nothing was sent, with where the
 * approval stands.
 */
export async function fenceFirstStep(
  deps: PostDeps,
  approvalId: string,
  claim: { claimToken: string; claimed: ApprovalObject },
  operation: string,
  ids: Record<string, string | string[]>,
): Promise<void> {
  const verdict = await fenceOrStop(deps.approvals, approvalId, claim.claimToken, { stepsStarted: 0 });
  if (verdict.proceed) return;
  throw await recordLeaseLost(deps, approvalId, claim.claimed, operation, ids, verdict.error);
}

/** Audits a send whose lease ran out before its first step — `fenceOrStop` recorded it — and returns what to throw. */
async function recordLeaseLost(
  deps: PostDeps,
  approvalId: string,
  claimed: ApprovalObject,
  operation: string,
  ids: Record<string, string | string[]>,
  error: CommsError | null,
): Promise<CommsError> {
  const refusal =
    error ??
    new CommsError('APPROVAL_VOID', 'nothing was sent: the sending lease ran out before anything was sent', {
      details: { approvalId, reason: LEASE_LOST_BEFORE_SEND },
    });
  let unaudited: string | undefined;
  try {
    await deps.audit?.append({
      inboxId: deps.accountId,
      alias: deps.workspaceName,
      operation,
      outcome: 'failed',
      ids,
      approvalId,
      reason: LEASE_LOST_BEFORE_SEND,
      ...(deps.surface ? { surface: deps.surface } : {}),
    });
  } catch (failure) {
    unaudited = `The audit log could not record this (${messageOf(failure)}).`;
  }
  const said = unaudited === undefined ? refusal : refusalWithBookkeeping(refusal, [unaudited]);
  return settledWith(said, await approvalNow(deps, approvalId, claimed)) as CommsError;
}

/**
 * Records a post that did not happen — a refusal, or a cancellation before the request that posts — and returns the
 * failure, for the caller to throw.
 *
 * Recorded before it is rethrown: an approval left in `sending` is one whose outcome nobody knows, and this one's is
 * known. Only for what certainly posted nothing (`certainlyRefused`); see `recordMaybePosted` for the rest.
 */
async function recordNotPosted(
  deps: PostDeps,
  approvalId: string,
  claim: { claimToken: string; claimed: ApprovalObject },
  ids: Record<string, string | string[]>,
  error: unknown,
  outcome: 'failed' | 'refused' = 'failed',
): Promise<unknown> {
  const reason = messageOf(error);
  const failed = await deps.approvals.complete(approvalId, claim.claimToken, { error: reason });
  await deps.audit?.append({
    inboxId: deps.accountId,
    alias: deps.workspaceName,
    operation: 'slack.post',
    outcome,
    ids,
    approvalId,
    reason,
    ...(deps.surface ? { surface: deps.surface } : {}),
  });
  return settledWith(error, await deps.approvals.approvalOf(failed));
}

/**
 * Records a request that posts which went out and came back as neither a success nor a refusal, and returns what to
 * throw: that whether it posted is not known.
 *
 * A connection that dropped, a 5xx, an answer that could not be read, Slack's own "some of it may have succeeded" —
 * after any of them the post may be in the channel. Recording it as failed would say something nobody knows, in the one
 * direction that invites the post again. So the approval's outcome is not recorded at all: it stays in `sending`, which
 * the store reads as `unknown` once the attempt is plainly over (`SENDING_LEASE_MS`) — the state it has for exactly
 * this, and the one a send whose process died mid-request is left in. It is not used again either way.
 *
 * The audit record says so in its reason, as Resend's does for the same case; and the error says it in its message and
 * its own code, `SEND_OUTCOME_UNKNOWN` (design 2026-10-05 §D2) — never retryable, as the provider's own `TRANSIENT`
 * was, since a retry of a post that happened is a second post — keeping the details of what went wrong. Should the
 * audit record fail to be written, the error says that too rather than being replaced by it: what happened to the post
 * is the one thing the caller has to hear.
 */
async function recordMaybePosted(
  deps: PostDeps,
  approvalId: string,
  claimed: ApprovalObject,
  ids: Record<string, string | string[]>,
  error: unknown,
  what: string,
  details: Record<string, unknown> = {},
): Promise<CommsError> {
  const said = messageOf(error);
  let unaudited = '';
  try {
    await deps.audit?.append({
      inboxId: deps.accountId,
      alias: deps.workspaceName,
      operation: 'slack.post',
      outcome: 'failed',
      ids,
      approvalId,
      reason: `outcome unknown: ${said}`,
      ...(deps.surface ? { surface: deps.surface } : {}),
    });
  } catch (failure) {
    unaudited = ` The audit log could not record this either (${messageOf(failure)}).`;
  }
  return new CommsError('SEND_OUTCOME_UNKNOWN', `whether ${what} is not known: ${said}`, {
    cause: error,
    hint: `Look in the channel before anything else: Slack may have posted it. Prepare the draft again only if it is not there — this approval is not used again.${unaudited}`,
    details: {
      ...(error instanceof CommsError ? error.details : {}),
      ...details,
      approvalId,
      outcome: 'unknown',
      // Still `sending`: nothing is recorded of a post whose outcome is not known.
      approval: await approvalNow(deps, approvalId, claimed),
    },
  });
}

/**
 * Records a post Slack accepted, and returns what else its result should say.
 *
 * Nothing here records the approval as failed, and nothing here throws: the post is in the channel, and a record — or an
 * error — saying otherwise is wrong in the one direction that gets a post made twice. It was all one `try` with the
 * request, so a completion that timed out on the store's lock, or an audit record that could not be written, fell into
 * the failure path, which recorded the approval as failed and threw. Now each write may fail on its own, and a failure
 * is said beside the post it is about: in the result's note, and — for the approval — in the audit record. An approval
 * that could not be marked used stays in `sending`, read as `unknown` later: true of the record, if not of the post, and
 * the audit record says which post it was all the same.
 *
 * Whether the call was cancelled too late ({@link POSTED_ANYWAY}) is decided here too, after the approval is written and
 * immediately before the audit record — not as the answer arrives. The completion can wait, on the store's lock, and a
 * cancellation during that wait was decided too early to count: the result and the audit record left it out, although
 * the audit record is the one place a person can still learn that what they tried to stop was posted. `aborted` never
 * goes back once set, so this one look sees a cancellation that came at any moment from the request going out until
 * now: it latches every abort over the stretch without a listener to add and take away.
 */
async function recordPosted(
  deps: PostDeps,
  approvalId: string,
  claim: { claimToken: string; claimed: ApprovalObject },
  sentMessageId: string | undefined,
  ids: Record<string, string | string[]>,
): Promise<{ late: string | undefined; unrecorded: string[]; approval: ApprovalObject }> {
  const unrecorded: string[] = [];
  // `used` only once it is written; until then — and for good, if it cannot be — the record as it stands.
  let approval: ApprovalObject | null = null;
  // No id, no completion: `used` is never written without one, and the record stays `sending` (design §D8).
  if (sentMessageId !== undefined) {
    try {
      approval = await deps.approvals.approvalOf(
        await deps.approvals.complete(approvalId, claim.claimToken, { sentMessageId }),
      );
    } catch (error) {
      unrecorded.push(`the approval could not be marked used (${messageOf(error)}), so it will read as unknown`);
    }
  }
  const late = deps.signal?.aborted ? POSTED_ANYWAY : undefined;
  const reason = noteOf([sentMessageId === undefined ? ACCEPTED_WITHOUT_ID : undefined, late, ...unrecorded]);
  try {
    await deps.audit?.append({
      inboxId: deps.accountId,
      alias: deps.workspaceName,
      operation: 'slack.post',
      outcome: 'ok',
      /*
       * Whom it was posted for, by their Slack user id and team (design 2026-10-19-standing-approvals, the lead's call
       * after review): what a standing approval reads to know a message was this product's, not the person's own —
       * past the account id, which a workspace removed and added again does not keep.
       */
      ids: { ...ids, user: deps.postingAs, team: deps.workspaceId },
      approvalId,
      ...(reason === undefined ? {} : { reason }),
      ...(deps.surface ? { surface: deps.surface } : {}),
    });
  } catch (error) {
    unrecorded.push(`the audit log could not record it (${messageOf(error)})`);
  }
  return { late, unrecorded, approval: approval ?? (await approvalNow(deps, approvalId, claim.claimed)) };
}

/** The call that makes uploaded files visible, and so the one a file post's permit is opened for. */
const PUBLISH_FILES = 'files.completeUploadExternal';

/**
 * How long to wait, before each look, for Slack to attach the posted files to a message: four looks over three seconds.
 *
 * Bounded because the post has already happened and the person is waiting on an answer that is only a courtesy. Slack
 * attaches the message a moment after the call that shares the files returns, and until it has there is no ts to give.
 */
const SHARE_WAITS_MS: readonly number[] = [0, 250, 750, 2000];

/** Who uploaded what, in words: for a failure after some files had gone up and before any was shared. */
export function discarded(uploaded: readonly { name: string }[]): string {
  if (uploaded.length === 0) return '';
  const names = uploaded.map((file) => truncateDisplay(file.name, 60));
  return uploaded.length === 1
    ? `${names[0]} was uploaded and never shared; Slack discards it.`
    : `${names.join(', ')} were uploaded and never shared; Slack discards them.`;
}

/**
 * A file whose bytes went out and whose answer did not come back as success, in words: a 500 after the body was read,
 * or a connection dropped. Whether Slack kept them is not known, so it is said to be possible, never either way.
 */
export function perhapsDiscarded(possible: readonly { name: string }[]): string {
  if (possible.length === 0) return '';
  const names = possible.map((file) => truncateDisplay(file.name, 60)).join(', ');
  return `${names} may have been uploaded before the failure; nothing shared it, so if Slack has it, Slack discards it.`;
}

/**
 * A file post whose lease ran out after it had started: another call found it `unknown`, so no further step started —
 * and the files, never shared, are in no channel. Nothing was posted; what went up is named, as any failure before the
 * share names it. Never mid-upload: the fence is asked between steps, so no file is in flight when it stops.
 */
function leaseRanOut(uploaded: readonly { id: string; name: string }[]): CommsError {
  return new CommsError('APPROVAL_VOID', 'nothing was posted: the sending lease ran out before the files were shared', {
    hint: [
      discarded(uploaded),
      'No step started once its lease had run out, and nothing was shared. Prepare the draft again and show the new preview to the user.',
    ]
      .filter(Boolean)
      .join(' '),
    details: { reason: 'lease-lost', stage: 'upload', uploaded: [...uploaded] },
  });
}

/** The refusal for a file that is not the one approved: nothing more is sent, and the approval is spent. */
function notApproved(
  file: SlackDraftFile,
  why: string,
  uploaded: readonly { id: string; name: string }[],
  command: Handoff,
): CommsError {
  return new CommsError(
    'APPROVAL_VOID',
    `${uploaded.length === 0 ? 'nothing was sent' : 'nothing was posted'}: ${file.name} is not the file that was approved — ${why}`,
    {
      hint: [
        discarded(uploaded),
        handoffSentence(
          command,
          (refile) =>
            `Put the files on the draft again with ${refile} or slack_draft_update, prepare it, and approve the new preview.`,
          {
            instead:
              'Put the files on the draft again with slack_draft_update, prepare it, and approve the new preview.',
          },
        ),
      ]
        .filter(Boolean)
        .join(' '),
      details: { file: file.name, path: file.path, reason: 'file-changed', uploaded: [...uploaded], command },
    },
  );
}

/** The ts of the message a posted file is in, in this channel, from `files.info`'s shares — or undefined. */
function shareTs(file: unknown, channel: string): string | undefined {
  const shares = (file as { shares?: Record<string, unknown> } | null | undefined)?.shares;
  for (const kind of ['public', 'private']) {
    const entries = (shares?.[kind] as Record<string, unknown> | undefined)?.[channel];
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      const ts = (entry as { ts?: unknown } | null)?.ts;
      if (typeof ts === 'string' && /^\d+\.\d+$/.test(ts)) return ts;
    }
  }
  return undefined;
}

/**
 * The message a file post landed in, if Slack will say: a few looks at the first file's shares, and then an honest gap.
 *
 * A read, after the post, with no permit: nothing here can post again. A failure to ask is reported as the gap it is,
 * not as a failed post — the files are posted either way.
 */
async function messageTsOf(
  call: SlackCall,
  fileId: string,
  channel: string,
): Promise<{ ts: string | null; note?: string }> {
  let why = 'Slack had not attached the files to a message yet';
  for (const wait of SHARE_WAITS_MS) {
    if (wait > 0) await sleep(wait);
    try {
      const ts = shareTs((await callSlack(call, 'files.info', { file: fileId })).file, channel);
      if (ts !== undefined) return { ts };
    } catch (error) {
      why = `Slack could not be asked which message holds them (${(error as Error).message})`;
    }
  }
  return { ts: null, note: `${why}, so the message's ts is not known; the files are posted, and their ids are below` };
}

/**
 * Posts the files of one prepared post, once — after the approval has been claimed.
 *
 * Inside one permit, for the one call that shares the files, and in this order:
 *
 * 1. Every file is read again and matched to what was approved — not a link, a regular file, its own real path, still
 *    admitted by the jail, the approved size and hash — all of them before anything is uploaded. One that is not voids
 *    the approval, and nothing at all has left the machine.
 * 2. Then file by file: Slack is asked where to put it, the file is read and hashed again, and the bytes just hashed go
 *    to that URL. Never bytes kept from an earlier reading: what is hashed is what is sent.
 * 3. Then one call names the channel, the thread and the words, and makes every file visible as one post.
 *
 * Each of those requests — every upload URL, every upload, the share — starts only after a fence says this claim still
 * holds the send (design 2026-10-05 §D1), and one lease, renewed while they run, covers them all.
 *
 * A failure before the last step posts nothing, and says which files had been uploaded — Slack discards a file that
 * is never shared. So does a refusal at it, and a lease that ran out between steps; an answer lost at it may be a post,
 * and is `SEND_OUTCOME_UNKNOWN` (`recordMaybePosted`). Afterwards, a few looks at `files.info` for the message's ts.
 *
 * A cancelled call stops an upload on its way and is asked once more before the last step: either way nothing is
 * shared, and the approval is recorded as failed. The last step itself is the request that posts, and is never
 * abandoned — see {@link postPrepared}.
 */
async function postFiles(
  deps: PostDeps,
  approvalId: string,
  claim: { claimToken: string; claimed: ApprovalObject },
  draftId: string,
  payload: ComposedPayload,
  files: readonly SlackDraftFile[],
  policy: AttachPolicy,
): Promise<PostedFiles> {
  const uploaded: { id: string; name: string }[] = [];
  /*
   * The file whose bytes are on their way, from the moment the POST starts until its answer says they arrived. If the
   * upload fails in between, they may have reached Slack or may not — so the failure names it as possibly uploaded.
   */
  let inFlight: { id: string; name: string } | undefined;
  const posted: PostedFile[] = [];
  const call: SlackCall = { ...deps.call, permit: deps.permit };
  /*
   * The uploads, and only the uploads, carry the signal. On `call` it would reach `callSlack` too, which uses a call's
   * signal in place of its thirty-second limit — and one of those calls is the one that shares the files.
   */
  const transfer: SlackCall = deps.signal === undefined ? call : { ...call, signal: deps.signal };
  const refile = refileCommand(deps.workspaceName, draftId, deps.handoffs);
  // Widened, not narrowed to its first value: it moves on inside the permit's callback, which no narrowing follows.
  let stage = 'check' as 'check' | 'upload' | 'complete';
  /*
   * The fence before each step (design 2026-10-05 §D1): an upload URL, each upload, the share. One lease covers them
   * all — renewed while they run, however long an upload takes — and a step starts only while this claim still holds
   * it. Stopped before the first, nothing was asked of Slack, and that is recorded here (`stoppedFirst`), not again
   * below; stopped after, the failure below says what had gone up. Each step counts as started once its fence said go.
   */
  let stepsStarted = 0;
  let stoppedFirst: CommsError | undefined;
  const fence = async (): Promise<void> => {
    if (stepsStarted === 0) {
      try {
        await fenceFirstStep(deps, approvalId, claim, 'slack.post', { channel: payload.channel });
      } catch (error) {
        stoppedFirst = error as CommsError;
        throw error;
      }
    } else {
      const verdict = await fenceOrStop(deps.approvals, approvalId, claim.claimToken, { stepsStarted });
      if (!verdict.proceed) throw leaseRanOut(uploaded);
    }
  };
  // The call that shares the files: in the permit the uploads rode in, and — after a throttle — in one of its own.
  const share = () =>
    callSlack(call, PUBLISH_FILES, {
      files: JSON.stringify(posted.map((file) => ({ id: file.id, title: file.name }))),
      channel_id: payload.channel,
      // The words, when there are any, as the files' own message: one post, not a message and then some files.
      initial_comment: payload.text === '' ? undefined : payload.text,
      thread_ts: payload.thread_ts,
    });
  // Every attempt at it stands after its own fence, the files up and unshared (design 2026-10-08 §R3).
  const readyToShare = async () => {
    stage = 'upload';
    await fence();
    stepsStarted += 1;
    stage = 'complete';
  };
  try {
    await spendOn(deps.permit, approvalId, PUBLISH_FILES, async () => {
      for (const file of files) {
        const check = await checkRecordedFile(file, policy);
        if (!check.ok) throw notApproved(file, check.why, uploaded, refile);
      }
      stage = 'upload';
      for (const file of files) {
        await fence();
        stepsStarted += 1;
        const place = await callSlack(call, 'files.getUploadURLExternal', { filename: file.name, length: file.size });
        // An empty URL or id is none: a file Slack named `''` could be shared, and recorded, by nothing.
        const url = providerId(place.upload_url);
        const fileId = providerId(place.file_id);
        if (url === undefined || fileId === undefined) {
          throw new CommsError('PROVIDER_UNAVAILABLE', 'Slack’s answer held no upload URL or file id for the file', {
            hint: 'Try again shortly.',
          });
        }
        const read = await rereadFile(file, policy);
        if (!read.ok) throw notApproved(file, read.why, uploaded, refile);
        await fence();
        stepsStarted += 1;
        inFlight = { id: fileId, name: file.name };
        try {
          await slackFileUpload(transfer, { url, bytes: read.bytes });
        } catch (error) {
          // A cancelled upload fails as a lost connection does; it is reported as what it was. `inFlight` is kept, so
          // the record says this file's bytes may have reached Slack — they had begun to go.
          if (deps.signal?.aborted) throw cancelledPost(SPENT_BY_CANCEL);
          throw error;
        }
        inFlight = undefined;
        uploaded.push({ id: fileId, name: file.name });
        posted.push({ id: fileId, name: file.name, size: file.size, sha256: file.sha256 });
      }
      // Every file is up and none is shared: the last moment a cancellation keeps the post from happening.
      if (deps.signal?.aborted) throw cancelledPost(SPENT_BY_CANCEL);
      // Before the stage moves on: a lease run out here shared nothing, and is no post that may have happened.
      await readyToShare();
      await share();
    });
  } catch (thrown) {
    // Stopped before the first step: recorded and audited already, and nothing had been asked of Slack.
    if (thrown === stoppedFirst) throw thrown;
    let error = thrown;
    let shared = false;
    if (stage === 'complete' && rateLimitedBeforeActing(thrown, PUBLISH_FILES)) {
      // The sharing call was throttled: nothing is shared, and the files are up. Share them again, each attempt in a
      // permit of its own (design 2026-10-08 §R1–§R3); a stop at its fence is recorded below, as any other.
      try {
        const attempted = await throttledRequest(
          deps,
          PUBLISH_FILES,
          'posted',
          readyToShare,
          () => spendOn(deps.permit, approvalId, PUBLISH_FILES, share),
          thrown,
        );
        if (attempted.ok) shared = true;
        else error = attempted.error;
      } catch (stop) {
        error = stop;
      }
    }
    if (!shared) {
      const possiblyUploaded = inFlight === undefined ? [] : [inFlight];
      // Which files went up, and which may have: by id and name, never by what is in them.
      const ids = {
        channel: payload.channel,
        ...(uploaded.length > 0
          ? { files: uploaded.map((file) => file.id), fileNames: uploaded.map((file) => file.name) }
          : {}),
        ...(possiblyUploaded.length > 0
          ? {
              possiblyUploaded: possiblyUploaded.map((file) => file.id),
              possiblyUploadedNames: possiblyUploaded.map((file) => file.name),
            }
          : {}),
      };
      // The call that shares the files went out and came back as neither a success nor a refusal: they may be posted.
      if (stage === 'complete' && !certainlyRefused(error, PUBLISH_FILES)) {
        throw await recordMaybePosted(deps, approvalId, claim.claimed, ids, error, 'the files were posted', {
          stage,
          uploaded: [...uploaded],
        });
      }
      const reported = reportFailure(error, stage, uploaded, possiblyUploaded);
      throw await recordNotPosted(deps, approvalId, claim, ids, reported, stage === 'check' ? 'refused' : 'failed');
    }
  }

  // Posted. Nothing from here records the approval as failed, or throws: see `recordPosted`.
  const first = posted[0]?.id;
  // Read back only by an id Slack gave: every posted file has one (above), and there is always a first.
  const { ts, note: unshared } =
    first === undefined
      ? { ts: null, note: 'Slack did not say which message holds them' }
      : await messageTsOf(deps.call, first, payload.channel);
  // The looks above are not cut short by a cancellation: the post has happened, and its ts is part of the record.
  const { late, unrecorded, approval } = await recordPosted(
    deps,
    approvalId,
    claim,
    ts ?? providerId(posted.map((file) => file.id).join(',')),
    // What was posted, by what it is: ids, names, sizes and hashes. Never a byte of it.
    {
      channel: payload.channel,
      ...(ts === null ? {} : { ts }),
      files: posted.map((file) => file.id),
      fileNames: posted.map((file) => file.name),
      fileSizes: posted.map((file) => String(file.size)),
      fileSha256: posted.map((file) => file.sha256),
    },
  );
  const note = noteOf([unshared, late, ...unrecorded]);
  return {
    approvalId,
    channel: payload.channel,
    ts,
    files: posted,
    ...(note === undefined ? {} : { note }),
    approval,
  };
}

/**
 * A file post's failure, in words that say what did and did not happen.
 *
 * A refusal of a changed file, and a lease that ran out between steps, are already worded for themselves. Anything else
 * before the files were shared posts nothing, and names the files that had gone up, and the one that may have — its
 * bytes sent, its answer failed. So does a refusal at the call that shares them (design 2026-10-05 §D2): Slack refused
 * it before acting, so nothing was posted; one that may have posted never comes here (`recordMaybePosted`). A
 * cancellation keeps its own words, which already say nothing was posted.
 */
function reportFailure(
  error: unknown,
  stage: 'check' | 'upload' | 'complete',
  uploaded: readonly { id: string; name: string }[],
  possiblyUploaded: readonly { id: string; name: string }[],
): unknown {
  if (!(error instanceof CommsError) || error.code === 'APPROVAL_VOID') return error;
  const which = {
    uploaded: [...uploaded],
    ...(possiblyUploaded.length > 0 ? { possiblyUploaded: [...possiblyUploaded] } : {}),
  };
  if (isCancelledPost(error)) {
    return new CommsError(error.code, error.message, {
      hint: [discarded(uploaded), perhapsDiscarded(possiblyUploaded), error.hint].filter(Boolean).join(' '),
      details: { ...error.details, stage, ...which },
    });
  }
  // At the share too: Slack refused it before acting (anything else is `recordMaybePosted`'s), so nothing is posted.
  return new CommsError(error.code, `nothing was posted: ${error.message}`, {
    hint: [discarded(uploaded), perhapsDiscarded(possiblyUploaded), error.hint].filter(Boolean).join(' '),
    details: { ...error.details, stage, ...which },
  });
}

/**
 * A reaction, at lower ceremony — D6.
 *
 * Adding one notifies a person and is attributed to them, so it is a post and goes through the same approval
 * machinery as a message: an approval bound to this emoji, on this message, claimed once. What is *lower* about
 * the ceremony is the preview, not the gate — a reaction is one line rather than a rendered message, and putting
 * it through the full preview-and-approve flow would train people to approve without reading, which costs more
 * safety than it buys.
 *
 * An earlier version took an `approvalId` and never created or claimed one, so any string opened the door. The
 * distinction D6 draws between `chat` and `confirm` was not implemented either: both simply went.
 */
export interface PreparedReaction {
  readonly approvalId: string;
  readonly channel: string;
  readonly ts: string;
  readonly name: string;
  readonly remove: boolean;
  readonly requiredPolicy: SendPolicy;
  readonly expect: Expectation;
  /** Who it comes from (design 2026-10-15 S6): the app, or the person — unlabelled, which it says. */
  readonly label?: LabelView | undefined;
  /** What the rules allow where it lands (design 2026-10-19-agent-behaviour-rules, B4): `Allowed here: …`. */
  readonly allowedHere: string;
  /** "Taken by this session at 11:02." — when this session holds the message (design 2026-10-26-taking-messages §6). */
  readonly taken?: string | undefined;
  /** The preflight's line (workspaces WS36): this session is working on another workspace's message. */
  readonly otherWorkspace?: string | undefined;
  /** Where its approval stands (design 2026-10-05 §D8): pending, and whether a yes in the chat makes it. */
  readonly approval: ApprovalObject;
}

/**
 * What a reaction's approval is bound to: this emoji, on this message, in this workspace, as this account — who
 * reacts, the app or the person, for any reaction but one the person makes as before the label (design 2026-10-15 S6)
 * — and what the behaviour rules are asked of it, a `reaction` where it lands (design 2026-10-19, B4).
 */
function reactionDigest(
  deps: { workspaceId: string; postingAs: string },
  options: ReactionOptions,
  label: SlackLabel | undefined,
  check: BehaviourCheck,
): string {
  return sha256Hex(
    JSON.stringify({
      kind: 'reaction',
      workspace: deps.workspaceId,
      postingAs: deps.postingAs,
      channel: options.channel,
      ts: options.ts,
      name: options.name,
      remove: options.remove === true,
      ...(unlabelled(label) ? {} : { label: reactionBinding(label as SlackLabel) }),
      // Where it lands, for the rules (B4): for a DM, the person it is with — the channel is bound above.
      ...behaviourBinding(check),
    }),
  );
}

/**
 * The flag on a reaction's approval in a DM, naming the person the DM is with: part of where it lands (B4), bound in its
 * digest, and read back by the approval screen, which asks Slack nothing. A reaction in a group DM whose members were
 * read carries one for each of them, read back the same way and bound by nothing: they are read again at the claim.
 */
export const REACTS_IN_DM_WITH = 'dm-with:';

/**
 * The flag on a reaction's approval in a room whose people Slack did not say — a group DM's members, unread — so the
 * approval screen holds it to every person's rule, as the claim does. Display only: never bound.
 */
export const REACTS_WITH_PEOPLE_UNREAD = 'people-unread';

/** The room of one reaction, read at most once however many ask: the label, the rules, the names they show. */
type RoomOnce = () => ReturnType<typeof roomOf>;

function roomOnce(call: SlackCall, channelId: string): RoomOnce {
  let read: ReturnType<typeof roomOf> | undefined;
  return () => {
    read ??= roomOf(call, channelId);
    return read;
  };
}

/**
 * Where a reaction lands, as the rules match it (`placesOf`). A DM's room is read for the person it is with; a `G…`
 * room, for whether it is a group DM and who is in it — only while a rule names a person (`landingOf`), and otherwise
 * held, which adds nothing until one does. Any other room is read only when a refusal or the preview's line names it, so
 * a reaction where no rule speaks asks Slack nothing more.
 */
async function reactionCheckOf(
  deps: BehaviourDeps & { readonly call: SlackCall; readonly postingAs: string },
  options: ReactionOptions,
  room: RoomOnce,
): Promise<BehaviourCheck> {
  const id = options.channel;
  if (id.startsWith('D') || (id.startsWith('G') && (await rulesNamePeople(deps)))) {
    const { channel } = await room();
    return { acts: ['reaction'], ...(await landingOf(deps, id, channel)), names: placeNamesOf(id, channel) };
  }
  return {
    acts: ['reaction'],
    places: [[id]],
    unread: id.startsWith('G') ? [id] : [],
    names: async () => placeNamesOf(id, (await room()).channel),
  };
}

/** A reaction's check as its approval records it: its channel, and the people there from its flags. */
function recordedReactionCheck(record: ApprovalRecord, options: ReactionOptions): BehaviourCheck {
  const id = options.channel;
  const people = record.riskFlags
    .filter((flag) => flag.startsWith(REACTS_IN_DM_WITH))
    .map((flag) => flag.slice(REACTS_IN_DM_WITH.length))
    .filter((person) => person !== '');
  const unread = record.riskFlags.includes(REACTS_WITH_PEOPLE_UNREAD) ? [id] : [];
  if (people.length === 0) return { acts: ['reaction'], places: [[id]], unread };
  // A DM's one person shares its place; each of a group DM's people is a place of its own, with the room.
  if (id.startsWith('D')) return { acts: ['reaction'], places: [[id, people[0] as string]] };
  return { acts: ['reaction'], places: people.map((person) => [id, person]) };
}

/** The flags naming the people where a reaction lands, and whether they were unread: see `recordedReactionCheck`. */
function reactionPlaceFlags(check: BehaviourCheck): string[] {
  const people = check.places.flatMap((aliases) => (aliases.length > 1 ? aliases.slice(1) : []));
  return [
    ...people.map((person) => `${REACTS_IN_DM_WITH}${person}`),
    ...((check.unread ?? []).length > 0 ? [REACTS_WITH_PEOPLE_UNREAD] : []),
  ];
}

/**
 * What the rules allow where an approved reaction lands, for the approval screen: read from the approval, so the screen
 * asks Slack nothing, and named by ids.
 */
export async function reactionAllowedHere(
  deps: Pick<PrepareDeps, 'currentConfig' | 'accountId' | 'workspaceName' | 'handoffs'>,
  record: ApprovalRecord,
  options: ReactionOptions,
): Promise<string> {
  return (await allowedHere(deps, recordedReactionCheck(record, options))).line;
}

/**
 * Who a reaction comes from, decided as a post's identity is (design 2026-10-15 S6): `agent` reacts as the app where
 * the app can post, and as the person elsewhere. The room is read only when that depends on it.
 */
async function reactionLabel(
  deps: Pick<PrepareDeps, 'call' | 'postingAs' | 'label'>,
  options: ReactionOptions,
  requested: 'agent' | 'me' | undefined,
  room: RoomOnce,
): Promise<SlackLabel | undefined> {
  if (deps.label === undefined) return undefined;
  return decideLabel(
    { call: deps.call, postingAs: deps.postingAs, label: deps.label },
    {
      kind: 'reaction',
      channelId: options.channel,
      room: async () => (await room()).channel,
      requested,
    },
  );
}

export interface ReactionOptions {
  readonly channel: string;
  readonly ts: string;
  readonly name: string;
  readonly remove?: boolean | undefined;
}

export interface ReactionResult {
  readonly approvalId: string;
  /** Who reacted (design 2026-10-15 S6): the app, or the person — unlabelled, which it says. */
  readonly label?: LabelView | undefined;
  readonly note?: string | undefined;
  /** Where the approval stands now (design 2026-10-05 §D8): `used`, or still `sending` when that was not recorded. */
  readonly approval: ApprovalObject;
}

function reactionExpectation(options: ReactionOptions): Expectation {
  return { to: [options.channel], cc: [], bcc: [], subject: `:${options.name}: on ${options.ts}` };
}

/** Where a reaction's approval says what it is for, in place of the draft a post has. */
function reactionDraftId(options: ReactionOptions): string {
  return `reaction:${options.channel}:${options.ts}`;
}

/**
 * What a reaction's approval is bound to, for one minted rather than prepared — a standing approval's child (design
 * 2026-10-19-standing-approvals, S9): the fields `prepareReaction` gives its record, from the same functions, so the
 * claim `reactPrepared` makes of it compares exactly what it compares of any reaction. With the check the rules are
 * asked of it, which its digest binds.
 */
export async function reactionApprovalFields(
  deps: Pick<PrepareDeps, 'call' | 'workspaceId' | 'postingAs'> & BehaviourDeps,
  options: ReactionOptions,
  label: SlackLabel | undefined,
): Promise<{
  draftId: string;
  draftMessageId: string;
  contentDigest: string;
  expect: Expectation;
  check: BehaviourCheck;
}> {
  const check = await reactionCheckOf(deps, options, roomOnce(deps.call, options.channel));
  const digest = reactionDigest(deps, options, label, check);
  return {
    draftId: reactionDraftId(options),
    draftMessageId: digest,
    contentDigest: digest,
    expect: reactionExpectation(options),
    check,
  };
}

/**
 * The reaction an approval was prepared for, read back from the record — or `undefined` when it is a post's.
 *
 * A reaction has no draft file: what it is lives in the record itself, spread over fields the approval store
 * already has — the message in the draft id, the emoji in the expectation, a removal in the risk flags. Approving
 * one used to read `draftId` as a draft, which it is not, so every reaction under `confirm` was refused at the
 * approval screen and could never be made.
 *
 * What comes back is only believed once it reproduces the record's own digest. That is what makes the one line a
 * person reads the act the approval permits, rather than a reading of some fields that happen to sit near it.
 */
export function reactionOfApproval(
  record: ApprovalRecord,
  workspaceId: string,
  /** The bot user this account's app reacts as, for a reaction its approval says the app makes (S6). */
  botUserId?: string | undefined,
): ReactionOptions | undefined {
  const where = /^reaction:([^:]+):(.+)$/.exec(record.draftId);
  if (!where) return undefined;
  const what = /^:(.+): on (.+)$/.exec(record.expect.subject);
  const options: ReactionOptions = {
    channel: where[1] ?? '',
    ts: where[2] ?? '',
    name: what?.[1] ?? '',
    remove: record.riskFlags.includes('removes-reaction'),
  };
  const label = reactionLabelOf(record.riskFlags, botUserId);
  if (
    !what ||
    reactionDigest(
      { workspaceId, postingAs: record.inboxSub ?? '' },
      options,
      label,
      recordedReactionCheck(record, options),
    ) !== record.contentDigest
  ) {
    throw new CommsError('BAD_DATA', 'this approval does not describe the reaction it is bound to', {
      hint: 'Nothing was approved. Ask for the reaction again, for a new approval.',
      details: { approvalId: record.approvalId },
    });
  }
  return options;
}

export async function prepareReaction(
  deps: PrepareDeps,
  options: ReactionOptions,
  /** `as`: the person's word for this one reaction (design 2026-10-15 L3). */
  requested?: 'agent' | 'me' | undefined,
): Promise<PreparedReaction> {
  if (deps.policy === 'never') {
    throw new CommsError('POLICY_NEVER', 'posting is turned off for this workspace (policy: never)');
  }
  // A conversation by its id, never by its name: a name would be held to no rule (review of spec 2, finding 8).
  requireConversation(options.channel, deps.workspaceName, deps.handoffs);
  const room = roomOnce(deps.call, options.channel);
  // The behaviour rules first (design 2026-10-19, B4): a reaction they do not allow here makes no approval.
  const check = await reactionCheckOf(deps, options, room);
  const here = await allowedHere(deps, check);
  if (!here.decision.allowed) throw await actRefusal(deps, here.decision, check);
  // Taking messages (§6): a reaction answers the message it is on — this session's take of it, before any approval.
  const target = { channel: options.channel, ts: options.ts };
  const held = await requireSlackTake(deps, target, 'slack.react');
  // The preflight (workspaces WS36): a reaction reaches someone too, and it answers the message it is on.
  const crossing = await slackOtherWorkspace(deps, target);
  const requiredPolicy: SendPolicy = crossing.crossing ? 'confirm' : 'chat';
  const label = await reactionLabel(deps, options, requested, room);
  const digest = reactionDigest(deps, options, label, check);
  const record = await deps.approvals.create({
    channel: 'slack',
    inboxId: deps.accountId,
    inboxSub: deps.postingAs,
    draftId: reactionDraftId(options),
    // No draft to edit, so the reaction's own digest stands in: the same value means the same act.
    draftMessageId: digest,
    contentDigest: digest,
    sendEpoch: deps.sendEpoch,
    policy: deps.policy,
    /*
     * A reaction never raises its own ceremony.
     *
     * A message can, because a broadcast reaches a room. A reaction reaches the one person who wrote the
     * message, so the workspace's own policy decides: `chat` is a yes in the conversation, `confirm` is the same
     * typed approval a message needs.
     */
    requiredPolicy,
    riskFlags: [
      ...(crossing.crossing ? [OTHER_WORKSPACE_FLAG] : []),
      ...(options.remove ? ['removes-reaction'] : []),
      ...reactionFlags(label),
      ...requestFlags(requested),
      ...reactionPlaceFlags(check),
    ],
    expect: reactionExpectation(options),
    ...(crossing.line === null ? {} : { otherWorkspaceLine: crossing.line }),
    ...preparedSessionOf((await deps.take?.caller()) ?? null),
  });
  // The take pinned while this approval waits (T3). Best-effort: the claim asks again.
  if (held?.held === true)
    await requireSlackTake(deps, target, 'slack.react', record.approvalId).catch(() => undefined);
  return {
    approvalId: record.approvalId,
    channel: options.channel,
    ts: options.ts,
    name: options.name,
    remove: options.remove === true,
    requiredPolicy,
    expect: record.expect,
    ...(label === undefined ? {} : { label: labelView(label, reactionLine(label)) }),
    allowedHere: here.line,
    ...(held?.line ? { taken: held.line } : {}),
    ...(crossing.line === null ? {} : { otherWorkspace: crossing.line }),
    approval: await deps.approvals.approvalOf(record),
  };
}

function reactionOperation(options: ReactionOptions): 'slack.reaction.add' | 'slack.reaction.remove' {
  return options.remove ? 'slack.reaction.remove' : 'slack.reaction.add';
}

/** What a reaction is audited by: the message, and the emoji. An empty value is none, and is left out — never `''`. */
function reactionIds(options: ReactionOptions): Record<string, string> {
  const ids: Record<string, string> = {};
  for (const [key, value] of [
    ['channel', options.channel],
    ['ts', options.ts],
    ['emoji', options.name],
  ] as const) {
    if (value !== '') ids[key] = value;
  }
  return ids;
}

/** Keeps Slack's refusal as the error, adding only what failed while this tried to record it. */
export function refusalWithBookkeeping(error: CommsError, unrecorded: readonly string[]): CommsError {
  if (unrecorded.length === 0) return error;
  const said = unrecorded.join('; ');
  const sentence = `${said.slice(0, 1).toUpperCase()}${said.slice(1)}.`;
  return new CommsError(error.code, error.message, {
    hint: [error.hint, sentence].filter((part) => part !== undefined).join(' '),
    ...(error.details === undefined ? {} : { details: error.details }),
    cause: error,
  });
}

/** Records a reaction Slack certainly refused, without letting either record replace Slack's refusal. */
async function recordReactionRefused(
  deps: PostDeps,
  approvalId: string,
  claim: { claimToken: string; claimed: ApprovalObject },
  options: ReactionOptions,
  error: CommsError,
): Promise<CommsError> {
  const unrecorded: string[] = [];
  const reason = messageOf(error);
  let settled = claim.claimed;
  try {
    settled = await deps.approvals.approvalOf(
      await deps.approvals.complete(approvalId, claim.claimToken, { error: reason }),
    );
  } catch (failure) {
    unrecorded.push(`the approval could not be marked failed (${messageOf(failure)})`);
  }
  try {
    await deps.audit?.append({
      inboxId: deps.accountId,
      alias: deps.workspaceName,
      operation: reactionOperation(options),
      outcome: 'failed',
      ids: reactionIds(options),
      approvalId,
      reason: [reason, ...unrecorded].join('; '),
      ...(deps.surface ? { surface: deps.surface } : {}),
    });
  } catch (failure) {
    unrecorded.push(`the audit log could not record the refusal (${messageOf(failure)})`);
  }
  return settledWith(refusalWithBookkeeping(error, unrecorded), settled) as CommsError;
}

/**
 * Records a reaction request whose answer does not say whether Slack acted, and returns what to throw: as a post's
 * (`recordMaybePosted`), `SEND_OUTCOME_UNKNOWN`, with the approval left `sending`.
 */
async function recordReactionUnknown(
  deps: PostDeps,
  approvalId: string,
  claimed: ApprovalObject,
  options: ReactionOptions,
  error: unknown,
): Promise<CommsError> {
  const said = messageOf(error);
  let unaudited = '';
  try {
    await deps.audit?.append({
      inboxId: deps.accountId,
      alias: deps.workspaceName,
      operation: reactionOperation(options),
      outcome: 'failed',
      ids: reactionIds(options),
      approvalId,
      reason: `outcome unknown: ${said}`,
      ...(deps.surface ? { surface: deps.surface } : {}),
    });
  } catch (failure) {
    unaudited = ` The audit log could not record this either (${messageOf(failure)}).`;
  }
  const act = options.remove ? 'removed' : 'added';
  return new CommsError('SEND_OUTCOME_UNKNOWN', `whether the reaction was ${act} is not known: ${said}`, {
    cause: error,
    hint: `Look at the message before anything else: Slack may have ${act} the reaction. Try again only if its state is not what the person asked for — this approval is not used again.${unaudited}`,
    details: {
      ...(error instanceof CommsError ? error.details : {}),
      approvalId,
      outcome: 'unknown',
      // Still `sending`: nothing is recorded of a reaction whose outcome is not known.
      approval: await approvalNow(deps, approvalId, claimed),
    },
  });
}

/** Records a reaction whose requested state is known to hold, without letting bookkeeping rewrite that success. */
async function recordReactionChanged(
  deps: PostDeps,
  approvalId: string,
  claim: { claimToken: string; claimed: ApprovalObject },
  options: ReactionOptions,
  known?: string | undefined,
): Promise<ReactionResult> {
  const unrecorded: string[] = [];
  let approval: ApprovalObject | null = null;
  // What a reaction is recorded by is the message it is on. With none, it is never `used` by an empty id (§D8).
  const sentMessageId = providerId(options.ts);
  if (sentMessageId !== undefined) {
    try {
      approval = await deps.approvals.approvalOf(
        await deps.approvals.complete(approvalId, claim.claimToken, { sentMessageId }),
      );
    } catch (error) {
      unrecorded.push(`the approval could not be marked used (${messageOf(error)}), so it will read as unknown`);
    }
  }
  const unidentified = sentMessageId === undefined;
  const reason = noteOf([unidentified ? ACCEPTED_WITHOUT_ID : undefined, known, ...unrecorded]);
  try {
    await deps.audit?.append({
      inboxId: deps.accountId,
      alias: deps.workspaceName,
      operation: reactionOperation(options),
      outcome: 'ok',
      ids: reactionIds(options),
      approvalId,
      ...(reason === undefined ? {} : { reason }),
      ...(deps.surface ? { surface: deps.surface } : {}),
    });
  } catch (error) {
    unrecorded.push(`the audit log could not record it (${messageOf(error)})`);
  }
  const note = noteOf([unidentified ? NO_ID : undefined, known, ...unrecorded]);
  return {
    approvalId,
    ...(note === undefined ? {} : { note }),
    approval: approval ?? (await approvalNow(deps, approvalId, claim.claimed)),
  };
}

/** Applies one prepared reaction, once, through the permit. */
export async function reactPrepared(
  deps: PostDeps,
  approvalId: string,
  options: ReactionOptions,
): Promise<ReactionResult> {
  // Refused as at prepare, before Slack is asked anything: an approval made before the check cannot carry a name past it.
  requireConversation(options.channel, deps.workspaceName, deps.handoffs);
  /*
   * The approval, read without claiming, so the claim that follows refuses exactly as it always did: what the message
   * asked for, which nothing here believes on its own — the digest decides — and whether it is a standing child, which
   * only `ack` sends (S9), refused before Slack is asked anything.
   */
  const record = await recordForClaim(deps, approvalId);
  requireClaimRoute(deps, approvalId, record);
  const room = roomOnce(deps.call, options.channel);
  // Where it lands, decided again as it was prepared, and bound: a DM read as with someone else is a different act.
  const check = await reactionCheckOf(deps, options, room);
  // Who reacts, decided again as it was prepared: a reaction the app can no longer make is a different act, refused.
  const label =
    deps.label === undefined ? undefined : await reactionLabel(deps, options, requestedOf(record?.riskFlags), room);
  const digest = reactionDigest(deps, options, label, check);
  // The app's call for a reaction the app makes, opened before the claim (S6); the person's otherwise.
  const reactor = label?.route === 'app' ? await appCall(deps) : deps.call;
  const claim = await claimOrHandOver(
    deps,
    approvalId,
    {
      draftMessageId: digest,
      contentDigest: digest,
      inboxId: deps.accountId,
      inboxSub: deps.postingAs,
      expect: reactionExpectation(options),
    },
    check,
    waitingHint('reaction', deps.surface, approvalId, deps.handoffs),
    undefined,
    // This session's take of the message, asked again now (§6): released since, and nothing is sent.
    () =>
      requireSlackTake(
        deps,
        { channel: options.channel, ts: options.ts },
        deps.standingUse === undefined ? 'slack.react.send' : 'slack.ack',
      ),
    () => slackOtherWorkspace(deps, { channel: options.channel, ts: options.ts }),
  );
  // Claimed: the lease is renewed while Slack's answer is outstanding.
  const done = await withSendingLease(deps.approvals, approvalId, claim.claimToken, async () => {
    const method: PostingMethod = options.remove ? 'reactions.remove' : 'reactions.add';
    const attempted = await throttledRequest(
      deps,
      method,
      'changed',
      // The fence (design 2026-10-05 §D1): the reaction starts only while this claim still holds the send — before
      // every attempt (design 2026-10-08 §R3).
      () => fenceFirstStep(deps, approvalId, claim, reactionOperation(options), reactionIds(options)),
      () =>
        spendOn(deps.permit, approvalId, method, () =>
          callSlack({ ...reactor, permit: deps.permit }, method, {
            channel: options.channel,
            timestamp: options.ts,
            name: options.name,
          }),
        ),
    );
    if (!attempted.ok) {
      const { error } = attempted;
      /*
       * `already_reacted` means the state this approval asked for already holds. Recording it as failed would tell a
       * caller to try the same outward act again, so it is used and audited as success, with Slack's answer in the note.
       */
      if (
        method === 'reactions.add' &&
        error instanceof CommsError &&
        error.details?.slackError === 'already_reacted'
      ) {
        return recordReactionChanged(
          deps,
          approvalId,
          claim,
          options,
          'Slack says this account had already added the reaction',
        );
      }
      /*
       * `no_reaction` means this account already has the state the removal asked for. Other people's reactions remain,
       * which the result says explicitly so success cannot be mistaken for removing the emoji from the message.
       */
      if (method === 'reactions.remove' && error instanceof CommsError && error.details?.slackError === 'no_reaction') {
        return recordReactionChanged(
          deps,
          approvalId,
          claim,
          options,
          'Slack says this account had no such reaction on the message, so there was nothing of yours to remove; reactions other people added are not affected.',
        );
      }
      if (error instanceof CommsError && certainlyRefused(error, method)) {
        const refused = label?.route === 'app' ? await appTokenRefusal(deps, 'reaction', error) : error;
        throw await recordReactionRefused(deps, approvalId, claim, options, refused as CommsError);
      }
      throw await recordReactionUnknown(deps, approvalId, claim.claimed, options, error);
    }
    return recordReactionChanged(deps, approvalId, claim, options);
  });
  // Said for an agent's reaction — the app's, or the person's with nothing on it to say so; one as the person is the
  // reaction it always was.
  return label?.identity === 'agent' ? { ...done, label: labelView(label, reactionLine(label)) } : done;
}
