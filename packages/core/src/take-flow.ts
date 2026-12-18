/**
 * Taking messages, what every channel does the same way (design 2026-10-26-taking-messages §5, §6): a channel's
 * `take` tool and command run `takeStep`, every act that answers a message asks `gateTake` at prepare and again at the
 * claim, and every read asks `takenViews` for the `taken` it adds to each message. The channel brings what only it
 * can: the message read from its provider and checked as inbound (T5), and its own words for how to take it.
 */

import type { ApprovalObject } from './approval-outcome.ts';
import type { StoredApproval } from './approval-stored.ts';
import type { ApprovalExpectation, ApprovalRecord, RevokeDisposition } from './approvals.ts';
import type { Config } from './config.ts';
import { CommsError } from './errors.ts';
import { type CliHandoffs, handoffSentence } from './handoff-text.ts';
import {
  checkedNote,
  HAND_BACK_REASONS,
  type HandBackReason,
  isHandBackReason,
  isPerson,
  isUnmatched,
  MAX_TAKEN_MESSAGES,
  TAKE_LEASE_MS,
  type TakeAct,
  type TakeCaller,
  type TakeGatePass,
  type TakeMessage,
  type TakeMessageRef,
  type TakenView,
  type TakeOutcome,
  type TakeRecord,
  type TakeStore,
  unmatchedTakesNothing,
  type WorkingOn,
  type WorkingOnSomewhere,
} from './takes.ts';
import { takingFor } from './taking.ts';
import { accountsOfTenant, tenantOfAccountId } from './tenants.ts';

/** §5: what a channel's take tool does, told apart by `step`. */
export const TAKE_STEPS: readonly ['take', 'hand-back', 'done'] = Object.freeze(['take', 'hand-back', 'done'] as const);
export type TakeStep = (typeof TAKE_STEPS)[number];

/** A step as a tool or a command hands it over, before it is checked. */
export interface TakeStepRequest {
  readonly step?: unknown;
  readonly reason?: unknown;
  readonly note?: unknown;
}

export interface CheckedTakeStep {
  readonly step: TakeStep;
  readonly reason?: HandBackReason | undefined;
  readonly note?: string | undefined;
}

/** A step checked as USAGE before anything is read: its word, a hand-back's closed reason, and a note's length. */
export function checkedTakeStep(request: TakeStepRequest): CheckedTakeStep {
  const step = request.step ?? 'take';
  if (typeof step !== 'string' || !(TAKE_STEPS as readonly string[]).includes(step)) {
    throw new CommsError('USAGE', `step is take, hand-back or done, not "${String(step).slice(0, 40)}"`);
  }
  if (step === 'hand-back') {
    if (!isHandBackReason(request.reason)) {
      throw new CommsError(
        'USAGE',
        request.reason === undefined
          ? 'a hand-back says why, in closed words'
          : `"${String(request.reason).slice(0, 40)}" is not a reason a message is handed back for`,
        { hint: `The reasons are: ${HAND_BACK_REASONS.join(', ')}. A note, for the person alone, may say more.` },
      );
    }
  } else if (request.reason !== undefined) {
    throw new CommsError('USAGE', 'a reason goes with a hand-back only');
  }
  if (step === 'take' && request.note !== undefined) {
    throw new CommsError('USAGE', 'a note goes with a hand-back or a done, for the person: a take carries none');
  }
  const note = checkedNote(request.note);
  return {
    step: step as TakeStep,
    ...(step === 'hand-back' ? { reason: request.reason as HandBackReason } : {}),
    ...(note === undefined ? {} : { note }),
  };
}

/**
 * The person at their own terminal takes nothing (T2): a take is held by an agent session, and the person is never held
 * to taking. They keep a message with core's `takes keep`.
 */
export function personTakesNothing(handoffs: CliHandoffs | undefined, account: string, message: string): CommsError {
  const instead = 'To handle the message yourself, keep it with core’s takes keep, so every session leaves it.';
  return new CommsError(
    'USAGE',
    'this command runs at your own terminal, which is never held to taking: a take is held by an agent session',
    {
      hint:
        handoffs === undefined
          ? instead
          : handoffSentence(
              handoffs.core(['takes', 'keep', account, message]),
              (command) => `To handle the message yourself, keep it with ${command}, so every session leaves it.`,
            ),
    },
  );
}

/** What a take step did, as a channel's tool and command return it: content-free (§5). */
export interface TakeStepResult {
  /** The provider's id of the message. */
  readonly message: string;
  /** Its thread, as the record keeps it; null when it has none or is not known. */
  readonly thread: string | null;
  readonly step: TakeStep;
  /** Where it stands now: `taken` after a take, `open` after a hand-back, `done` after a done. */
  readonly state: TakeRecord['state'];
  /** True while this session holds it. */
  readonly you: boolean;
  /** When this session's take lapses with no further act; null while an approval holds it, or when it holds none. */
  readonly leaseUntil: string | null;
  /** False when a take only renewed this session's own, or a done was already done. */
  readonly changed: boolean;
  /** Who has it, in closed words (T7). */
  readonly taken: TakenView;
}

function resultOf(step: TakeStep, outcome: TakeOutcome): TakeStepResult {
  const record = outcome.record;
  const you = outcome.view !== null && outcome.view.by === 'you';
  const leaseUntil =
    you && record.state === 'taken' && record.lastActAt !== null && record.pins.length === 0 && !isPerson(record.holder)
      ? new Date(Date.parse(record.lastActAt) + TAKE_LEASE_MS).toISOString()
      : null;
  return {
    message: record.message.id,
    thread: record.message.thread,
    step,
    state: record.state,
    you,
    leaseUntil,
    changed: outcome.changed,
    taken: outcome.view,
  };
}

/**
 * One take step for one message (§5): `take` reads the message first, through the channel (`verify`, which refuses one
 * that is missing or not inbound, T5) and takes it; `hand-back` and `done` need the record a take made, and only the
 * holder may. `caller` null — the person — is refused (`personTakesNothing`), and so is an agent's shell that is no
 * session (`unmatchedTakesNothing`, M4): a take made there could be matched to nothing it does next. A take, a hand-back
 * and a done write no activity line (T10): the record's history is the story.
 */
export async function takeStep(
  store: TakeStore,
  args: {
    readonly caller: TakeCaller;
    readonly request: CheckedTakeStep;
    readonly ref: TakeMessageRef;
    readonly act: TakeAct;
    readonly verify: () => Promise<TakeMessage>;
    readonly handoffs?: CliHandoffs | undefined;
  },
): Promise<TakeStepResult> {
  const { caller, request, ref, act } = args;
  if (caller === null) throw personTakesNothing(args.handoffs, act.account, ref.id);
  if (isUnmatched(caller)) throw unmatchedTakesNothing(caller);
  switch (request.step) {
    case 'take':
      return resultOf('take', await store.take(await args.verify(), caller));
    case 'hand-back':
      return resultOf(
        'hand-back',
        await store.handBack(ref, caller, request.reason as HandBackReason, request.note, act),
      );
    default:
      return resultOf('done', await store.finish(ref, caller, request.note, act));
  }
}

/**
 * §6: an act that answers a message, asked at prepare and again at the claim. Whether a take is required is read from
 * the configuration as it is now, for the account by its id, failing closed (`takingFor`). The person passes; a session
 * passes when it holds the message — renewing its lease, and pinning it under `approvalId` while that approval waits —
 * and is refused otherwise: `TAKEN_ELSEWHERE` when anyone else has it, `TAKE_REQUIRED` when a take is required and it
 * has none.
 */
export async function gateTake(
  store: TakeStore,
  config: Config,
  args: {
    readonly ref: TakeMessageRef;
    readonly caller: TakeCaller;
    readonly act: TakeAct;
    readonly approvalId?: string | undefined;
  },
): Promise<TakeGatePass> {
  const required = takingFor(config, args.ref.accountId).required;
  return store.gate(args.ref, args.caller, args.act, {
    required,
    ...(args.approvalId === undefined ? {} : { approvalId: args.approvalId }),
  });
}

/**
 * The risk flag a send from another workspace carries (design 2026-11-06-workspaces WS36): it raises the send to `confirm`
 * by the path every other flag does, so an agent cannot claim it under `chat`, and a person says yes at their terminal.
 */
export const OTHER_WORKSPACE_FLAG = 'other-workspace';

/**
 * What `otherWorkspaceCheck` found: whether this send needs the person's yes, the preview's first line saying why, and
 * which of the reasons it is: a session seen working on another workspace's message, a caller that cannot be told from a
 * session that is, or something that could not be read.
 */
export interface OtherWorkspaceResult {
  readonly crossing: boolean;
  readonly line: string | null;
  readonly why: 'working-elsewhere' | 'cannot-tell' | 'not-read' | 'no-workspace' | null;
}

const NO_CROSSING: OtherWorkspaceResult = { crossing: false, line: null, why: null };

/**
 * Review Focus 4, and security review F8: said when a record of what a session is working on cannot be read, so the send
 * goes up to the person. It says what went wrong: no message arrived, and the record may not even be this session's.
 */
const NOT_READ: OtherWorkspaceResult = {
  crossing: true,
  why: 'not-read',
  line: "Agent Comms couldn't read a record of what sessions on this computer are working on, so this send needs your yes. Agent Comms doctor names the record and says how to clear it.",
};

/** Said when a held message or the send is in an account this file does not have, whose workspace nobody can say. */
const NO_WORKSPACE: OtherWorkspaceResult = {
  crossing: true,
  why: 'no-workspace',
  line: "Agent Comms couldn't tell which workspace this send or this session's message belongs to, so this send needs your yes.",
};

/**
 * Security review F2: said when this may be the session a message of another workspace was handed to, and nothing here can
 * say. It names nothing of that workspace: all an agent in another session should learn is that it has to ask.
 */
const CANNOT_TELL: OtherWorkspaceResult = {
  crossing: true,
  why: 'cannot-tell',
  line: "Agent Comms can't tell which session this is, and a message of another workspace was handed to a session on this computer, so this send needs your yes.",
};

function isAnswered(message: WorkingOn, answers: TakeMessageRef): boolean {
  return message.accountId === answers.accountId && message.id === answers.id;
}

/** Words as a sentence lists them: `acme`, `acme and zeta`, `acme, northwind and zeta`. */
function listed(words: readonly string[]): string {
  if (words.length < 2) return words.join('');
  return `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
}

/**
 * The preflight's one check (WS36): is this session, working on a message of one workspace, about to send from an account
 * of another? Asked by every channel at prepare and again at the claim, beside `gateTake`.
 *
 * | The session holds | The send | Result |
 * |---|---|---|
 * | Nothing | Anything | nothing changes |
 * | Only in the send's workspace | Anything | nothing changes |
 * | Only in another, one or several | Anything | a crossing, naming them |
 * | In the send's workspace and another | Answers a message it holds, from that message's account | nothing changes |
 * | In the send's workspace and another | Anything else | a crossing, naming both |
 *
 * "Holds" is `workingOn`: taken, offered or handed. The person holds nothing, and nothing is read for them.
 *
 * A caller that can't be matched to a hand-off still isn't let through on that: an agent's shell that is no session, a
 * session with no id of its own, or any caller while an entry waits to learn whose it is. When it may be the session of a
 * live hand-off in another workspace (`handOffsItMayBe`), that is a crossing too, saying it can't tell. With none
 * elsewhere, nothing changes.
 *
 * What cannot be read is a crossing too, saying why: never waved through, and never thrown. So is a held message or a send
 * in an account this file does not have, whose workspace nobody can say. The line is ours: workspace words and an account's
 * name, which the name grammar closes. It never holds a label, nor a sender's word.
 */
export async function otherWorkspaceCheck(
  store: TakeStore,
  config: Config,
  input: { readonly caller: TakeCaller; readonly sendAccountId: string; readonly answers: TakeMessageRef | null },
): Promise<OtherWorkspaceResult> {
  const { caller, sendAccountId, answers } = input;
  if (caller === null) return NO_CROSSING;
  let held: readonly WorkingOn[];
  let unsure: readonly WorkingOnSomewhere[];
  try {
    held = await store.workingOn(caller);
    unsure = await store.handOffsItMayBe(caller);
  } catch {
    return NOT_READ;
  }
  if (held.length === 0 && unsure.length === 0) return NO_CROSSING;
  const sendsIn = tenantOfAccountId(config, sendAccountId);
  const workspaces = new Set(held.map((message) => tenantOfAccountId(config, message.accountId)));
  if (sendsIn === null || workspaces.has(null)) return NO_WORKSPACE;
  // It answers a message it holds, from that message's account: the send says which one it is working on.
  const answering = answers?.accountId === sendAccountId && held.some((message) => isAnswered(message, answers));
  if (!answering && [...workspaces].some((word) => word !== sendsIn)) {
    const account = accountsOfTenant(config, sendsIn).find((entry) => entry.id === sendAccountId);
    if (account === undefined) return NO_WORKSPACE;
    const named = listed([...workspaces].sort() as string[]);
    return {
      crossing: true,
      why: 'working-elsewhere',
      line: `This session is working on ${held.length === 1 ? 'a message' : 'messages'} in ${named}. This would send from ${account.name}, in ${sendsIn}.`,
    };
  }
  return unsure.some((message) => tenantOfAccountId(config, message.accountId) !== sendsIn) ? CANNOT_TELL : NO_CROSSING;
}

/** §6: whether a take is required in an account, as the gates read it. Never throws. */
export function takeRequiredIn(config: Config, accountId: string): boolean {
  return takingFor(config, accountId).required;
}

/** The messages a `taken` asks about, checked: at most fifty, each once. */
export function checkedTakenIds(ids: readonly unknown[] | undefined): string[] | undefined {
  if (ids === undefined) return undefined;
  if (!Array.isArray(ids)) throw new CommsError('USAGE', 'messages is a list of message ids');
  if (ids.length > MAX_TAKEN_MESSAGES) {
    throw new CommsError('USAGE', `taken asks about at most ${MAX_TAKEN_MESSAGES} messages at once, not ${ids.length}`);
  }
  const strings = ids.map((id) => {
    if (typeof id !== 'string' || id === '') throw new CommsError('USAGE', 'a message id is text');
    return id;
  });
  return [...new Set(strings)];
}

/**
 * Who has each of these messages (T7), for a read's `taken`: one file look per message, nothing written, and never a
 * reason to fail the read — a look that fails is `null`, as a message nobody has taken is.
 */
export async function takenViews(
  store: TakeStore,
  refs: readonly TakeMessageRef[],
  caller: TakeCaller,
): Promise<Map<string, TakenView>> {
  try {
    return await store.views(refs, caller);
  } catch {
    return new Map(refs.map((ref) => [ref.id, null]));
  }
}

/** What a claim needs of the approvals, as the store and Slack's narrower port both give it. */
export interface ClaimApprovals {
  revoke(
    approvalId: string,
    reason: string,
    options: { disposition: RevokeDisposition; expect?: ApprovalExpectation | undefined },
  ): Promise<StoredApproval>;
  approvalOf(record: ApprovalRecord): Promise<ApprovalObject>;
}

/**
 * The preflight at the claim (WS36), for an act prepared without its line. A real crossing was never shown to the person,
 * so the approval is voided: "prepare it again", so the preview is always what they saw.
 *
 * Anything short of that refuses and leaves the approval as it was (security review F8): a record that can't be read may
 * be a brief read error, and doesn't burn a yes the person already gave. So does a caller that can't be told from another
 * session, or a workspace nobody can name. The next prepare carries the line, so none of them is a dead end.
 *
 * What is judged is the caller, so only the session that prepared the approval can void it (security review F10). Any
 * other is refused for itself, and the session that prepared it, which may be working on nothing else, can still send.
 *
 * `ask` replaces what the agent is told to do next, for a standing child, which has no prepare to go back to.
 */
export async function refuseCrossingAtClaim(
  approvals: ClaimApprovals,
  input: {
    readonly approvalId: string;
    readonly crossing: OtherWorkspaceResult;
    readonly expect: ApprovalExpectation;
    /** Whether the caller is the session that prepared this approval: `isPreparedBy`, or a standing child's own. */
    readonly preparedByCaller: boolean;
    readonly ask?: string | undefined;
  },
): Promise<void> {
  const { approvalId, crossing, expect, preparedByCaller, ask } = input;
  if (!crossing.crossing) return;
  if (crossing.why === 'not-read') {
    throw new CommsError(
      'TRANSIENT',
      'nothing was sent: a record of what sessions here are working on could not be read, and the approval is as it was',
      {
        hint:
          ask ??
          'Try again. If it keeps happening, the doctor names the record and says how to clear it; or prepare it again, and the person is asked, with a line that says why.',
        details: { approvalId, reason: 'not-read' },
      },
    );
  }
  if (crossing.why !== 'working-elsewhere') {
    throw new CommsError(
      'APPROVAL_REQUIRED',
      crossing.why === 'cannot-tell'
        ? "nothing was sent: this may be a session working on another workspace's message, and the approval is as it was"
        : "nothing was sent: which workspace this send or this session's message belongs to is not known, and the approval is as it was",
      {
        hint: ask ?? 'Prepare it again, so the person is asked, with a line that says why.',
        details: { approvalId, reason: crossing.why ?? 'other-workspace' },
      },
    );
  }
  if (!preparedByCaller) {
    throw new CommsError(
      'APPROVAL_REQUIRED',
      "nothing was sent: this session is working on another workspace's message and did not prepare this send, and the approval is as it was",
      {
        hint: ask ?? 'Prepare it from this session, so the person is asked, with a line that says why.',
        details: { approvalId, reason: 'not-the-preparer' },
      },
    );
  }
  const said = 'this session started working on another workspace’s message after the preview was prepared';
  const voided = await approvals.revoke(approvalId, said, { disposition: 'lifecycle', expect });
  throw new CommsError('APPROVAL_VOID', `nothing was sent: ${said}`, {
    hint: ask ?? 'Prepare it again, so the person sees what it would do now.',
    details: {
      approvalId,
      approval: voided.form === 'v2' ? await approvals.approvalOf(voided.record) : null,
    },
  });
}
