import type { JsonObject, JsonValue } from '../json.ts';

/*
 * A workflow copied to another workspace, as an unsaved draft (design 2026-11-06-workspaces WS23). A workflow never moves:
 * its workspace is its trigger account's, and its approved version binds accounts, conversations, teams, folders and targets
 * by value. So a copy keeps the steps and the words, and leaves out everything that named the first workspace. Pure, no I/O,
 * and JSON in and out, as the app holds a draft: the event service stores nothing until the person saves it, with an account
 * of the workspace it is for. Cases from real messages stay behind, as they are sealed content of the first workspace.
 */

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Why a value was blanked: an id of the first workspace's, sitting in a condition or a mapping. */
export type CopyLeftOutKind = 'account' | 'slack-conversation' | 'slack-person' | 'whatsapp-chat';

/** One value a copy blanked: where it was in the draft, as a JSON pointer, and what kind of id. Never the id itself. */
export interface CopyLeftOutV1 {
  readonly at: string;
  readonly kind: CopyLeftOutKind;
}

/** A copy, and what it had to blank for the person to fill in: the draft says so, as a blank value says nothing by itself. */
export interface TenantCopyV1 {
  readonly draft: JsonObject;
  readonly leftOut: readonly CopyLeftOutV1[];
}

/**
 * What a whole value has to look like to be an id here. An id inside a sentence is the person's words, as a mail domain, a base
 * branch and an address are: WS23 keeps the words, and leaves out what names the first workspace's accounts and conversations.
 * A Slack id has a digit in it, so an upper-case word doesn't read as one; a word that does is listed, and the person restores it.
 */
const ID_PATTERNS: readonly (readonly [CopyLeftOutKind, RegExp])[] = [
  ['account', /^(?:ibx|acc)_[A-Z0-9]{16}$/u],
  ['slack-conversation', /^[CDG](?=[A-Z0-9]*[0-9])[A-Z0-9]{8,}$/u],
  ['slack-person', /^[UW](?=[A-Z0-9]*[0-9])[A-Z0-9]{8,}$/u],
  ['whatsapp-chat', /^[0-9-]+@(?:s\.whatsapp\.net|g\.us|lid)$/u],
];

/** `value`, every string in it that is a whole id blanked, each one noted under its pointer. */
function withoutIds(value: JsonValue, at: string, leftOut: CopyLeftOutV1[]): JsonValue {
  if (typeof value === 'string') {
    const found = ID_PATTERNS.find(([, pattern]) => pattern.test(value));
    if (found === undefined) return value;
    leftOut.push({ at, kind: found[0] });
    return '';
  }
  if (Array.isArray(value)) return value.map((each, index) => withoutIds(each, `${at}/${index}`, leftOut));
  if (!isObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, each]) => [
      key,
      withoutIds(each as JsonValue, `${at}/${key.replaceAll('~', '~0').replaceAll('/', '~1')}`, leftOut),
    ]),
  );
}

/** A source's options with nothing of the first workspace's: no conversations or chats, and no mailbox's own labels. */
function sourceWithoutAccount(source: JsonValue | undefined): JsonObject {
  const channel = isObject(source) && typeof source.channel === 'string' ? source.channel : 'gmail';
  const options = isObject(source) && isObject(source.options) ? source.options : {};
  const kept: JsonObject =
    channel === 'gmail'
      ? {
          channel,
          labels: options.labels === 'any' ? 'any' : 'inbox',
          includeSpamTrash: options.includeSpamTrash === true,
        }
      : channel === 'slack'
        ? { channel, conversations: [] }
        : channel === 'whatsapp'
          ? { channel, chats: 'all-allowed' }
          : channel === 'resend'
            ? { channel, kinds: options.kinds ?? ['received'] }
            : { channel };
  return { channel, accountIds: [], options: kept };
}

/** A find or start step's place with nothing of the first workspace's: a step's own route and worktree still mean it. */
function placeWithoutFolders(place: JsonValue | undefined): JsonObject {
  if (isObject(place) && (Object.hasOwn(place, 'project') || Object.hasOwn(place, 'worktree') || place.thread === true))
    return place;
  return { folder: '' };
}

function stepWithoutAccount(step: JsonValue, at: string, leftOut: CopyLeftOutV1[]): JsonValue {
  if (!isObject(step)) return step;
  switch (step.kind) {
    case 'condition':
      return step.when === undefined ? step : { ...step, when: withoutIds(step.when, `${at}/when`, leftOut) };
    case 'route':
      return { ...step, candidates: [] };
    // A Linear connection and team are the first workspace's: picked again in the other (design 2026-11-22-describe-linear §6.3).
    case 'team':
      return { ...step, candidates: [] };
    case 'find-issue':
      return { ...step, in: { connection: { id: '', organization: '' }, team: { id: '', key: '' } } };
    case 'find-session':
    case 'start-session':
      return { ...step, in: placeWithoutFolders(step.in) };
    case 'deliver': {
      const { target: _target, to: _to, ...rest } = step;
      return { ...rest, target: { targetId: '', version: 1 } };
    }
    default:
      return step;
  }
}

function flowWithoutAccount(flow: JsonObject, ruleId: string, leftOut: CopyLeftOutV1[]): JsonObject {
  // A chain names another workflow of the first workspace, so it stays behind with the rest.
  const { on: _on, ...rest } = flow;
  const steps = isObject(flow.steps) ? flow.steps : {};
  const events = isObject(flow.events) ? flow.events : undefined;
  return {
    ...rest,
    steps: Object.fromEntries(
      Object.entries(steps).map(([id, step]) => [
        id,
        stepWithoutAccount(step as JsonValue, `/flow/steps/${id}`, leftOut),
      ]),
    ),
    // An event name says the organisation and the workflow: the person names them again in the other workspace.
    ...(events === undefined ? {} : { events: { ...events, namespace: '', workflow: ruleId } }),
  };
}

/**
 * A draft of `rule` under the new id `ruleId`, version 1, for another workspace: its steps, words, conditions, mapping,
 * judges and limits, and no trigger account, conversation, Linear connection, team or label, project candidate, lane, folder,
 * target or case. A judge stays: judges are this Mac's, and whether its AI account may be used is checked at approval. A value in
 * a condition or a mapping that is an id of the first workspace's is blanked, and `leftOut` says where, for the draft to show.
 */
export function copyForTenant(rule: JsonObject, ruleId: string): TenantCopyV1 {
  const { flow, retention, cases: _cases, condition, mapping, ...rest } = rule;
  const { queueMs: _queueMs, ...keptRetention } = isObject(retention) ? retention : {};
  const leftOut: CopyLeftOutV1[] = [];
  const draft: JsonObject = {
    ...rest,
    ruleId,
    version: 1,
    source: sourceWithoutAccount(rule.source),
    targets: [],
    subscribers: [],
    judges: [],
    retention: keptRetention,
    ...(condition === undefined ? {} : { condition: withoutIds(condition, '/condition', leftOut) }),
    ...(mapping === undefined ? {} : { mapping: withoutIds(mapping, '/mapping', leftOut) }),
    ...(isObject(flow) ? { flow: flowWithoutAccount(flow, ruleId, leftOut) } : {}),
  };
  return { draft, leftOut };
}

/** The draft alone (WS23), for a caller with nowhere to show `leftOut` yet. */
export function draftCopyForTenant(rule: JsonObject, ruleId: string): JsonObject {
  return copyForTenant(rule, ruleId).draft;
}
