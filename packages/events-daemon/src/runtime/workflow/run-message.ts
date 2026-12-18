import { TAKE_ID_PATTERN } from '@agentcomms/core';
import type { FlowDocumentV1 } from '@agentcomms/events';
import type { CanonicalFullRuleDocument } from '../../domain/activation-documents.ts';
import type { RunMessage } from './contracts.ts';

/**
 * The message a run is about, kept for "find the session that took this conversation" (workflows design W36) and for the
 * thread's issue (design 2026-11-22-describe-linear §7.3): only for a flow that needs it (`keepsMessage`), and only the
 * channel's own ids — the message's id as a take names it, and its thread. The rule's projection keeps the thread's id
 * for such a flow (`threadPointers`), the evaluator seals the result into the run's record (`runMessageOf`), and the
 * find-session step, a Linear issue's prepare and the find-issue step read it there. A sender's words never enter it:
 * Gmail's thread id and Slack's `threadTs` are the provider's ids.
 */

const MESSAGE_TS = /^[0-9]{1,16}\.[0-9]{1,16}$/u;

/**
 * Whether a workflow's flow keeps the message its run is about (§7.3): one that looks for the session that took the
 * conversation, makes a Linear issue (its record keeps the conversation's hash, for a later message to find), or finds
 * the issue the thread's first message made. A workflow without a flow keeps none.
 */
export function keepsMessage(rule: CanonicalFullRuleDocument): boolean {
  const flow = (rule as { readonly flow?: FlowDocumentV1 }).flow;
  if (flow === undefined) return false;
  return Object.values(flow.steps).some(
    (step) =>
      (step.kind === 'find-session' && 'thread' in step.in) ||
      step.kind === 'find-issue' ||
      (step.kind === 'deliver' &&
        rule.targets.some(
          (target) =>
            target.kind === 'linear' &&
            target.targetId === step.target.targetId &&
            target.version === step.target.version,
        )),
  );
}

/** Whether a workflow's flow starts or finds a session (native sessions design 2026-11-21 §5.2): it needs the sender. */
export function knowsSender(rule: CanonicalFullRuleDocument): boolean {
  const flow = (rule as { readonly flow?: FlowDocumentV1 }).flow;
  if (flow === undefined) return false;
  return Object.values(flow.steps).some((step) => step.kind === 'find-session' || step.kind === 'start-session');
}

/**
 * Whether a workflow without a flow has a session target that starts its own sessions, natively (native sessions design
 * 2026-11-21 §5.1: `find: { folder }` with `ifNone: start`): like a flow that starts one, it needs the thread and the
 * sender, for whether a session it started may take the match (§5.2) and for the limit from one sender (§7.7).
 */
export function startsFromTarget(rule: CanonicalFullRuleDocument): boolean {
  if ((rule as { readonly flow?: FlowDocumentV1 }).flow !== undefined) return false;
  return rule.targets.some(
    (target) => target.kind === 'session' && 'folder' in target.find && target.ifNone === 'start',
  );
}

/**
 * The event fields a projection keeps, besides its rule's own, so the run knows its thread (W36, §7.3) and, for a flow that
 * starts or finds a session — or a session target that starts one outside a flow — its sender and whether the channel
 * vouches for them (§5.2): for such workflows only.
 */
export function threadPointers(rule: CanonicalFullRuleDocument): readonly string[] {
  const sender = knowsSender(rule) || startsFromTarget(rule);
  const thread = keepsMessage(rule) || sender;
  if (!thread) return [];
  switch (rule.event.type) {
    case 'gmail.message.received':
    case 'gmail.message.sent':
      return [
        '/threadId',
        ...(sender
          ? ['/from/address', '/authentication/evaluatedBy', '/authentication/dmarc', '/authentication/aligned']
          : []),
      ];
    case 'slack.message.posted':
      return ['/threadTs', ...(sender ? ['/author/userId', '/author/external'] : [])];
    case 'resend.email.received':
      return sender ? ['/from/address'] : [];
    default:
      return [];
  }
}

const SLACK_USER = /^[UW][A-Z0-9]{2,20}$/u;
const ADDRESS = /^[^\s@<>"]{1,64}@[^\s@<>"]{1,253}$/u;

/** The sender of a projected event, as §5.2 reads it: the channel's id for them, and whether it vouches for them. */
export function senderOf(
  rule: CanonicalFullRuleDocument,
  event: Readonly<Record<string, unknown>>,
): { readonly id: string; readonly verified: boolean } | null {
  const record = (value: unknown) =>
    typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  switch (rule.event.type) {
    case 'gmail.message.received':
    case 'gmail.message.sent':
    case 'resend.email.received': {
      const address = record(event.from)?.address;
      if (typeof address !== 'string' || !ADDRESS.test(address)) return null;
      const auth = record(event.authentication);
      const verified =
        rule.event.type !== 'resend.email.received' &&
        auth?.evaluatedBy === 'mx.google.com' &&
        auth.dmarc === 'pass' &&
        auth.aligned === true;
      return { id: address.toLowerCase(), verified };
    }
    case 'slack.message.posted': {
      // A member of the workspace the connection belongs to: Slack vouches for them. A Slack Connect guest from another
      // organisation (`external`) has a user id too, but is not one of this workspace's own, so is not verified.
      const author = record(event.author);
      const user = author?.userId;
      if (typeof user !== 'string' || !SLACK_USER.test(user)) return null;
      return { id: user, verified: author?.external === false };
    }
    default:
      return null;
  }
}

function id(value: unknown): string | null {
  return typeof value === 'string' && TAKE_ID_PATTERN.test(value) ? value : null;
}

/**
 * The message and thread of a projected event, as core's take store names them — for a flow that keeps its message or
 * knows its sender; undefined otherwise, and for an event no take is about.
 */
export function runMessageOf(
  rule: CanonicalFullRuleDocument,
  event: Readonly<Record<string, unknown>>,
): RunMessage | undefined {
  if (!keepsMessage(rule) && !knowsSender(rule)) return undefined;
  const message = messageOf(rule, event);
  if (message === undefined || !knowsSender(rule)) return message;
  return { ...message, sender: senderOf(rule, event) };
}

/**
 * The message, thread and sender of a projected event, for a session target that starts its own sessions outside a flow
 * (`startsFromTarget`): sealed in the delivery's own record, as a run's is in the run's, and gone with it. Undefined for
 * any other workflow, and for an event no take is about.
 */
export function targetMessageOf(
  rule: CanonicalFullRuleDocument,
  event: Readonly<Record<string, unknown>>,
): RunMessage | undefined {
  if (!startsFromTarget(rule)) return undefined;
  const message = messageOf(rule, event);
  return message === undefined ? undefined : { ...message, sender: senderOf(rule, event) };
}

function messageOf(rule: CanonicalFullRuleDocument, event: Readonly<Record<string, unknown>>): RunMessage | undefined {
  switch (rule.event.type) {
    case 'gmail.message.received':
    case 'gmail.message.sent': {
      const message = id(event.messageId);
      return message === null ? undefined : { id: message, thread: id(event.threadId) };
    }
    case 'slack.message.posted': {
      const channel = (event.channel as { readonly id?: unknown } | null | undefined)?.id;
      const ts = event.ts;
      if (typeof channel !== 'string' || typeof ts !== 'string' || !MESSAGE_TS.test(ts)) return undefined;
      const message = id(`${channel}/${ts}`);
      const parent = event.threadTs;
      const thread = typeof parent === 'string' && MESSAGE_TS.test(parent) ? id(`${channel}/${parent}`) : null;
      return message === null ? undefined : { id: message, thread };
    }
    case 'resend.email.received': {
      const message = id(event.emailId);
      return message === null ? undefined : { id: message, thread: null };
    }
    default:
      return undefined;
  }
}
