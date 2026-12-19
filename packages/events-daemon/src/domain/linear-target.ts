import { createHash } from 'node:crypto';
import { canonicalJson } from '@agentcomms/core';
import {
  type CanonicalCondition,
  type CompiledMapping,
  checkFlow,
  conditionPointers,
  describeCondition,
  FLOW_LIMIT_DEFAULTS,
  getPointer,
  type JsonValue,
} from '@agentcomms/events';
import { evaluateFlowCondition } from '../runtime/workflow/steps/condition.ts';
import { EventDomainError } from './lifecycle.ts';

/*
 * The Linear target (0.33.0 design §3.4): a match adds one issue to a team in the person's Linear workspace, with their
 * Linear API key (`provider key set linear`). The document says which team, which labels, who it is assigned to, and
 * how the title and the description are written: a text with `{{field}}` slots, each naming one of the rule's mapped
 * fields, checked when the rule is activated. Nothing else from the message reaches Linear.
 *
 * No slot's value reaches Linear's Markdown as Markdown. Linear makes a mention from a resource's plain URL (a profile
 * URL notifies that person and subscribes them; an issue URL relates that issue), links bare URLs and pasted issue ids,
 * and renders the description as Markdown (linear.app/developers/graphql and linear.app/docs/editor, read 2026-10-26).
 * So in the description every slot's value — from the message, or a constant the rule's mapping sets — is a block quote
 * labelled with who wrote it, the text inside a fenced code block, where Linear's Markdown makes no link, mention,
 * image or formatting; and in the title, which is plain text, it is flattened to one line.
 *
 * Activation also checks the target against Linear when a Linear key is kept: the team key names the team id, and each
 * label name its id (`LinearIntegration.assertActivation`), so a preview cannot name one team and send to another.
 */

/** Linear's GraphQL endpoint: the one URL a Linear target or `integration show linear` reaches. */
export const LINEAR_GRAPHQL_ENDPOINT = 'https://api.linear.app/graphql';

/** The most a title template, and the issue title it makes, may be. */
export const LINEAR_TITLE_MAX = 255;
/** The most a description template may be. */
export const LINEAR_DESCRIPTION_TEMPLATE_MAX = 10_000;
/** The most labels one target may set. */
export const LINEAR_LABELS_MAX = 20;
/** The most field slots one template may name. */
export const LINEAR_TEMPLATE_SLOTS_MAX = 20;
/** The most of one value from the message an issue's description shows. */
export const LINEAR_OUTSIDE_VALUE_MAX = 2_000;

/**
 * Linear's own six types of workflow state (design 2026-11-22-describe-linear §4.1), in the order an issue moves through
 * them. Linear also has `duplicate`, which is its own to set: no issue is made in one, and no change moves one there.
 */
export const LINEAR_STATE_TYPES: readonly ['triage', 'backlog', 'unstarted', 'started', 'completed', 'canceled'] =
  Object.freeze(['triage', 'backlog', 'unstarted', 'started', 'completed', 'canceled'] as const);
export type LinearStateType = (typeof LINEAR_STATE_TYPES)[number];

/** Whether `value` is one of Linear's six state types. */
export function isLinearStateType(value: unknown): value is LinearStateType {
  return (LINEAR_STATE_TYPES as readonly unknown[]).includes(value);
}

/** A title or description: text with `{{field}}` slots. A model-written one (`{ generate }`) comes later. */
export interface LinearTemplate {
  readonly text: string;
}

/**
 * Who an issue is assigned to: the key's own user, one user by id, or nobody. A user's `name` is the person-approved copy
 * of their Linear name (design 2026-11-22-describe-linear §8.1), for the approval and the screen only: nothing is sent
 * to Linear by it, and activation checks the id.
 */
export type LinearAssignee = 'me' | { readonly id: string; readonly name?: string } | null;

/** Linear's issue priority (§8.1): 0 none, 1 urgent, 2 high, 3 medium, 4 low. */
export type LinearPriority = 0 | 1 | 2 | 3 | 4;
/** Each priority's word, by its number: what the grammar and the approval say. */
export const LINEAR_PRIORITY_WORDS: readonly ['none', 'urgent', 'high', 'medium', 'low'] = Object.freeze([
  'none',
  'urgent',
  'high',
  'medium',
  'low',
] as const);
/** The most priority rules one target may have. */
export const LINEAR_PRIORITY_RULES_MAX = 4;
/** The most days after it is made an issue may be due. */
export const LINEAR_DUE_DAYS_MAX = 365;

/** One priority rule: when its condition holds on the mapped fields (`/fields/…` only), the issue gets `value`. */
export interface LinearPriorityRule {
  readonly when: CanonicalCondition;
  readonly value: LinearPriority;
}

/** Whether `value` is one of Linear's five priorities. */
export function isLinearPriority(value: unknown): value is LinearPriority {
  return Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= 4;
}

export interface LinearLabel {
  readonly id: string;
  readonly name: string;
}

/**
 * Which Linear connection a target goes through (design 2026-11-06-workspaces WS26): its id, and the Linear workspace the
 * person approved, both in the digest. A stored target has none, and keeps its bytes: it resolves by its team's id.
 */
export interface LinearTargetConnection {
  readonly id: string;
  readonly organization: string;
}

export interface LinearTargetDocument {
  readonly targetId: string;
  readonly version: number;
  readonly kind: 'linear';
  readonly team: { readonly id: string; readonly key: string };
  readonly connection?: LinearTargetConnection;
  readonly title: LinearTemplate;
  readonly description: LinearTemplate;
  /** Sorted by id, each once. */
  readonly labels: readonly LinearLabel[];
  readonly assignee: LinearAssignee;
  /** The project the issue goes in, one of the team's (design 2026-11-22-describe-linear §8.1); its name as approved. */
  readonly project?: { readonly id: string; readonly name: string };
  /** The state the issue starts in, one of the team's, by id, its name and its type as approved. */
  readonly state?: { readonly id: string; readonly name: string; readonly type: LinearStateType };
  /** The issue's priority: the first rule that holds on the mapped fields, else `otherwise`, set when it is made. */
  readonly priority?: { readonly rules: readonly LinearPriorityRule[]; readonly otherwise: LinearPriority };
  /** The issue's due date: this many days after the Mac's local date when it is made. */
  readonly due?: { readonly afterDays: number };
}

const LINEAR_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const LINEAR_CONNECTION_ID = /^lnc_[A-Za-z0-9_-]{16}$/u;
const TEAM_KEY = /^[A-Za-z0-9_]{1,32}$/u;
const FIELD_SEGMENT = '[A-Za-z0-9_-]+';
const SLOT = new RegExp(`\\{\\{\\s*(${FIELD_SEGMENT}(?:\\.${FIELD_SEGMENT})*)\\s*\\}\\}`, 'gu');
// Control characters other than a newline and a tab, and the bidirectional formatting characters.
// biome-ignore lint/suspicious/noControlCharactersInRegex: these are exactly the characters it removes.
const UNSHOWN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

function fail(message: string, code: EventDomainError['code'] = 'VERSION_DOCUMENT_INVALID'): never {
  throw new EventDomainError(code, message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Whether `value` is a Linear id: a lowercase UUID, as Linear's API gives one. */
export function isLinearId(value: unknown): value is string {
  return typeof value === 'string' && LINEAR_ID.test(value);
}

/** Whether `value` is a Linear connection's id: `lnc_`, then 16 characters. */
export function isLinearConnectionId(value: unknown): value is string {
  return typeof value === 'string' && LINEAR_CONNECTION_ID.test(value);
}

function exactKeys(value: Record<string, unknown>, allowed: readonly string[], name: string): void {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) fail(`${name} has no ${key} field`);
}

function linearId(value: unknown, name: string): string {
  if (!isLinearId(value)) return fail(`${name} is a Linear id, a lowercase UUID`);
  return value;
}

/** A target's connection in its one canonical form: exactly a connection's id and a Linear workspace's id. */
export function canonicalLinearTargetConnection(value: unknown): LinearTargetConnection {
  if (!isRecord(value)) return fail("a Linear target's connection is { id, organization }");
  exactKeys(value, ['id', 'organization'], "a Linear target's connection");
  if (!isLinearConnectionId(value.id)) return fail('a Linear connection is named by its lnc_ id');
  return { id: value.id, organization: linearId(value.organization, "a Linear connection's organization") };
}

/** The field names a template's slots give, in order, each once. */
export function linearTemplateSlots(template: LinearTemplate): readonly string[] {
  return [...new Set([...template.text.matchAll(SLOT)].map((match) => match[1] as string))];
}

/** A slot's field name as the JSON Pointer into the rule's mapped data: `from.address` is `/from/address`. */
export function slotPointer(name: string): string {
  return `/${name.split('.').join('/')}`;
}

function canonicalTemplate(value: unknown, name: 'title' | 'description'): LinearTemplate {
  if (!isRecord(value)) return fail(`a Linear target's ${name} is { text }`);
  if (Object.hasOwn(value, 'generate'))
    fail(
      `a model-written ${name} arrives with the session target's context; for now write the ${name} as text with {{field}} slots`,
      'TEMPLATE_GENERATE_NOT_YET',
    );
  exactKeys(value, ['text'], `a Linear target's ${name}`);
  const text = value.text;
  const max = name === 'title' ? LINEAR_TITLE_MAX : LINEAR_DESCRIPTION_TEMPLATE_MAX;
  if (typeof text !== 'string' || (name === 'title' && text.trim().length === 0) || text.length > max)
    return fail(`a Linear target's ${name} is text of ${name === 'title' ? '1' : '0'} to ${max} characters`);
  if (name === 'title' && /[\r\n]/u.test(text)) fail("a Linear target's title is one line");
  if (text.replace(UNSHOWN, '') !== text) fail(`a Linear target's ${name} has a control character`);
  // Every `{{` opens a slot and every `}}` closes one: a malformed slot is refused rather than sent as written.
  const rest = text.replace(SLOT, '');
  if (rest.includes('{{') || rest.includes('}}'))
    fail(`a Linear target's ${name} has a malformed slot; a slot names one mapped field, such as {{subject}}`);
  const template = { text };
  if (linearTemplateSlots(template).length > LINEAR_TEMPLATE_SLOTS_MAX)
    fail(`a Linear target's ${name} names at most ${LINEAR_TEMPLATE_SLOTS_MAX} fields`);
  return template;
}

function canonicalLabels(value: unknown): readonly LinearLabel[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > LINEAR_LABELS_MAX)
    return fail(`a Linear target's labels are a list of at most ${LINEAR_LABELS_MAX}`);
  const labels = value.map((entry) => {
    if (!isRecord(entry)) return fail('a Linear label is { id, name }');
    exactKeys(entry, ['id', 'name'], 'a Linear label');
    const name = entry.name;
    if (typeof name !== 'string' || name.trim().length === 0 || name.length > 80 || name.replace(UNSHOWN, '') !== name)
      return fail("a Linear label's name is 1 to 80 characters");
    return { id: linearId(entry.id, "a Linear label's id"), name };
  });
  const sorted = [...labels].sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  if (new Set(sorted.map((label) => label.id)).size !== sorted.length) fail('a Linear target names each label once');
  return sorted;
}

/** A name Linear's admins chose, as the person approved it: one line of 1 to 80 characters, nothing hidden in it. */
export function linearShownName(value: unknown, name: string): string {
  if (
    typeof value !== 'string' ||
    value.trim().length === 0 ||
    value.length > 80 ||
    value.replace(UNSHOWN, '') !== value ||
    /[\r\n\u2028\u2029]/u.test(value)
  )
    return fail(`${name} is one line of 1 to 80 characters`);
  return value;
}

/**
 * Who an issue is assigned to, in its one canonical form: `me`, `{ id }` or `{ id, name }`, or null. Shared with the
 * Linear change, whose assignee takes the same shapes.
 */
export function canonicalLinearAssignee(value: unknown): LinearAssignee {
  if (value === null) return null;
  if (value === 'me') return 'me';
  if (!isRecord(value)) return fail('a Linear assignee is "me", { id }, { id, name } or null');
  exactKeys(value, ['id', 'name'], 'a Linear assignee');
  const id = linearId(value.id, "a Linear assignee's id");
  // Left out when absent, so a stored assignee keeps its bytes.
  return value.name === undefined ? { id } : { id, name: linearShownName(value.name, "a Linear assignee's name") };
}

function canonicalAssignee(value: unknown): LinearAssignee {
  return value === undefined ? null : canonicalLinearAssignee(value);
}

/**
 * A priority rule's condition (§8.1): the flow's own condition form — D5's canonical tree, as a condition step's, checked
 * by the flow's own checker so the grammar, the designer and the event service read one shape — over the mapped fields
 * only: every path is `/fields/<field>`. Which fields the workflow keeps is activation's to check.
 */
function canonicalPriorityWhen(value: unknown): CanonicalCondition {
  const checked = checkFlow(
    {
      flowVersion: 1,
      start: 'when',
      steps: { when: { kind: 'condition', when: value, next: {} } },
      limits: FLOW_LIMIT_DEFAULTS,
    },
    {},
  );
  if (!checked.ok)
    return fail(`a Linear priority condition: ${checked.problems[0]?.message ?? 'it is not a condition'}`);
  const step = checked.flow.steps.when;
  if (step?.kind !== 'condition') return fail('a Linear priority condition is a single condition');
  for (const pointer of conditionPointers(step.when))
    if (!pointer.startsWith('/fields/'))
      fail(`a Linear priority condition reads the workflow's fields only: ${pointer} is not under /fields/`);
  return step.when;
}

function canonicalPriority(value: unknown): NonNullable<LinearTargetDocument['priority']> {
  if (!isRecord(value)) return fail("a Linear target's priority is { rules, otherwise }");
  exactKeys(value, ['rules', 'otherwise'], "a Linear target's priority");
  if (!isLinearPriority(value.otherwise))
    return fail('a Linear priority is 0 (none), 1 (urgent), 2 (high), 3 (medium) or 4 (low)');
  const rules = value.rules ?? [];
  if (!Array.isArray(rules) || rules.length > LINEAR_PRIORITY_RULES_MAX)
    return fail(`a Linear target has at most ${LINEAR_PRIORITY_RULES_MAX} priority conditions`);
  return {
    rules: rules.map((rule) => {
      if (!isRecord(rule)) return fail('a Linear priority condition is { when, value }');
      exactKeys(rule, ['when', 'value'], 'a Linear priority condition');
      if (!isLinearPriority(rule.value))
        return fail('a Linear priority is 0 (none), 1 (urgent), 2 (high), 3 (medium) or 4 (low)');
      return { when: canonicalPriorityWhen(rule.when), value: rule.value };
    }),
    otherwise: value.otherwise,
  };
}

function canonicalProject(value: unknown): NonNullable<LinearTargetDocument['project']> {
  if (!isRecord(value)) return fail("a Linear target's project is { id, name }");
  exactKeys(value, ['id', 'name'], "a Linear target's project");
  return {
    id: linearId(value.id, "a Linear project's id"),
    name: linearShownName(value.name, "a Linear project's name"),
  };
}

function canonicalState(value: unknown): NonNullable<LinearTargetDocument['state']> {
  if (!isRecord(value)) return fail("a Linear target's state is { id, name, type }");
  exactKeys(value, ['id', 'name', 'type'], "a Linear target's state");
  if (!isLinearStateType(value.type)) return fail(`a Linear state's type is ${LINEAR_STATE_TYPES.join(', ')}`);
  return {
    id: linearId(value.id, "a Linear state's id"),
    name: linearShownName(value.name, "a Linear state's name"),
    type: value.type,
  };
}

function canonicalDue(value: unknown): NonNullable<LinearTargetDocument['due']> {
  if (!isRecord(value)) return fail("a Linear target's due date is { afterDays }");
  exactKeys(value, ['afterDays'], "a Linear target's due date");
  const days = value.afterDays;
  if (!Number.isSafeInteger(days) || (days as number) < 1 || (days as number) > LINEAR_DUE_DAYS_MAX)
    return fail(`a Linear issue is due 1 to ${LINEAR_DUE_DAYS_MAX} days after it is made`);
  return { afterDays: days as number };
}

/** The canonical immutable Linear target: exact keys, labels sorted by id, and no labels and nobody written out. */
export function canonicalLinearTarget(value: Record<string, unknown>): LinearTargetDocument {
  exactKeys(
    value,
    [
      'targetId',
      'version',
      'kind',
      'team',
      'connection',
      'title',
      'description',
      'labels',
      'assignee',
      'project',
      'state',
      'priority',
      'due',
    ],
    'a Linear target',
  );
  if (value.kind !== 'linear') return fail('a Linear target document has kind linear');
  if (typeof value.targetId !== 'string' || value.targetId.length === 0)
    return fail('a target id is a non-empty string');
  if (!Number.isSafeInteger(value.version) || (value.version as number) < 1)
    return fail('a target version is a positive safe integer');
  if (!isRecord(value.team)) return fail("a Linear target's team is { id, key }");
  exactKeys(value.team, ['id', 'key'], "a Linear target's team");
  const key = value.team.key;
  if (typeof key !== 'string' || !TEAM_KEY.test(key)) return fail("a Linear team's key is 1 to 32 letters and digits");
  return {
    targetId: value.targetId,
    version: value.version as number,
    kind: 'linear',
    team: { id: linearId(value.team.id, "a Linear team's id"), key },
    // Left out when absent, so a stored target keeps its bytes and its digest.
    ...(value.connection === undefined ? {} : { connection: canonicalLinearTargetConnection(value.connection) }),
    title: canonicalTemplate(value.title, 'title'),
    description: canonicalTemplate(value.description ?? { text: '' }, 'description'),
    labels: canonicalLabels(value.labels),
    assignee: canonicalAssignee(value.assignee),
    // Each left out when absent, so a stored target keeps its bytes and its digest (design 2026-11-22-describe-linear §8).
    ...(value.project === undefined ? {} : { project: canonicalProject(value.project) }),
    ...(value.state === undefined ? {} : { state: canonicalState(value.state) }),
    ...(value.priority === undefined ? {} : { priority: canonicalPriority(value.priority) }),
    ...(value.due === undefined ? {} : { due: canonicalDue(value.due) }),
  };
}

/**
 * The issue's priority (§8.1), from the approved target and the mapped data at prepare: the first rule whose condition
 * holds on `{ fields: data }`, with that rule's index, else `otherwise` with no rule; null when the target sets none.
 */
export function linearPriorityOf(
  target: LinearTargetDocument,
  data: JsonValue,
): { readonly value: LinearPriority; readonly rule: number | null } | null {
  if (target.priority === undefined) return null;
  const values = { fields: data } as JsonValue;
  const rule = target.priority.rules.findIndex((each) => evaluateFlowCondition(each.when, values));
  return rule === -1
    ? { value: target.priority.otherwise, rule: null }
    : { value: (target.priority.rules[rule] as LinearPriorityRule).value, rule };
}

/** The Mac's own time zone, whose local date a due date counts from. */
export function localTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/**
 * The issue's due date (§8.1): the local date at `now` in `timeZone` — the Mac's, at prepare — plus `afterDays`, as
 * Linear's `dueDate` takes it (`YYYY-MM-DD`).
 */
export function linearDueDate(afterDays: number, now: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(now));
  const part = (type: 'year' | 'month' | 'day') => Number(parts.find((each) => each.type === type)?.value);
  const due = new Date(Date.UTC(part('year'), part('month') - 1, part('day') + afterDays));
  return due.toISOString().slice(0, 10);
}

/** Where one mapped field comes from: the message (`source`) or the rule's own words (`constant`). */
export type MappedFieldOrigin = 'source' | 'constant';

/**
 * The fields a slot may name: every leaf of the rule's mapping, by its dotted name, with where its value comes from. A
 * leaf below a key a dotted name cannot say (a dot, a space) has none, and so cannot be named.
 */
export function mappedFields(mapping: CompiledMapping): ReadonlyMap<string, MappedFieldOrigin> {
  const fields = new Map<string, MappedFieldOrigin>();
  const segment = new RegExp(`^${FIELD_SEGMENT}$`, 'u');
  const walk = (node: CompiledMapping['root'], path: readonly string[]): void => {
    if (node.kind === 'object') {
      for (const property of node.properties)
        if (segment.test(property.key)) walk(property.node, [...path, property.key]);
      return;
    }
    if (path.length === 0 || node.kind === 'array') return;
    fields.set(path.join('.'), node.kind === 'reference' ? 'source' : 'constant');
  };
  walk(mapping.root, []);
  return fields;
}

/**
 * Where a slot's value comes from: the mapped field it names, or the field from the message it lies within (`from.address`
 * within a mapped `from`); undefined when the rule keeps no such field.
 */
export function slotOrigin(
  fields: ReadonlyMap<string, MappedFieldOrigin>,
  slot: string,
): MappedFieldOrigin | undefined {
  const exact = fields.get(slot);
  if (exact !== undefined) return exact;
  const segments = slot.split('.');
  for (let length = segments.length - 1; length > 0; length -= 1)
    if (fields.get(segments.slice(0, length).join('.')) === 'source') return 'source';
  return undefined;
}

/**
 * At activation: every slot of a Linear target names one of the rule's mapped fields, or the rule is refused. In a
 * workflow's flow a slot may instead name the run's own values (`isClosed`), which the flow's checks hold.
 */
export function assertLinearSlotsMapped(
  target: Pick<LinearTargetDocument, 'targetId'> &
    Partial<Pick<LinearTargetDocument, 'title' | 'description' | 'priority'>>,
  mapping: CompiledMapping,
  isClosed?: (slot: string) => boolean,
): void {
  const fields = mappedFields(mapping);
  // A priority rule reads the mapped fields (design 2026-11-22-describe-linear §8.1): each one it names is kept, as a
  // slot's is, or the workflow is refused.
  for (const [index, rule] of (target.priority?.rules ?? []).entries())
    for (const pointer of conditionPointers(rule.when)) {
      const field = pointer
        .split('/')
        .slice(2)
        .map((token) => token.replaceAll('~1', '/').replaceAll('~0', '~'))
        .join('.');
      if (slotOrigin(fields, field) !== undefined) continue;
      const known = [...fields.keys()];
      fail(
        `Linear target ${target.targetId}'s priority condition ${index + 1} reads fields.${field}, which the workflow does not keep; ${
          known.length === 0 ? 'the workflow keeps no field' : `it keeps ${known.join(', ')}`
        }`,
        'TEMPLATE_FIELD_NOT_MAPPED',
      );
    }
  for (const part of ['title', 'description'] as const) {
    const template = target[part];
    if (template === undefined) continue;
    for (const slot of linearTemplateSlots(template)) {
      if (slotOrigin(fields, slot) !== undefined || isClosed?.(slot) === true) continue;
      const known = [...fields.keys()];
      fail(
        `Linear target ${target.targetId}'s ${part} names {{${slot}}}, which the workflow does not keep; ${
          known.length === 0 ? 'the workflow keeps no field' : `it keeps ${known.join(', ')}`
        }`,
        'TEMPLATE_FIELD_NOT_MAPPED',
      );
    }
  }
}

/**
 * The issue's own id, chosen from the delivery's id: every try of one delivery creates, or finds, the same issue, so a
 * retry after a lost answer cannot add a second one. A UUID in v4 form, as Linear's `issueCreate` takes it.
 */
export function linearIssueId(deliveryId: string): string {
  const bytes = createHash('sha256').update(`agentcomms-linear-issue:v1:${deliveryId}`).digest().subarray(0, 16);
  bytes[6] = ((bytes[6] as number) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] as number) & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** A value as text: a string as it is, anything else as JSON; nothing for a field the message did not have. */
function valueText(value: JsonValue | undefined): string {
  if (value === undefined || value === null) return '';
  return typeof value === 'string' ? value : canonicalJson(value);
}

/** Markdown's backslash escape for every ASCII punctuation character it could read as markup. */
export function escapeMarkdown(text: string): string {
  return text.replace(/[\\`*_{}[\]()#+\-.!|<>~:@&=]/gu, '\\$&');
}

/**
 * Who wrote a slot's value: the message's sender; the workflow's mapping, as a constant; Agent Comms, for a workflow
 * run's own closed values (a step's output, the run's id); or an agent, for a session's summary (workflows §6.7).
 */
export type SlotAuthor = 'sender' | 'rule' | 'agent-comms' | 'agent';

/** Each block's label, as the issue says it. */
const BLOCK_LABELS: Readonly<Record<SlotAuthor, string>> = Object.freeze({
  sender: 'From outside: written by the sender, not checked',
  rule: "From the workflow's mapping: a fixed value, shown as text",
  'agent-comms': "From Agent Comms: this workflow run's own value",
  agent: 'Written by an agent, not checked',
});

/**
 * A slot's value, as the description shows it: a block quote labelled with who wrote it, holding the text in a fenced
 * code block longer than any run of backticks in it. Linear's Markdown makes no link, mention or formatting inside it,
 * so a URL, an `@name`, an issue id or markup is shown, never followed. Every slot's value is shown so — what the sender
 * wrote, and a constant the rule's mapping sets, which an agent may have written into the rule (second look of 0.33.0):
 * neither may mention a person or link an issue.
 */
export function outsideBlock(field: string, value: string, author: SlotAuthor = 'sender'): string {
  let text = value.replace(/\r\n?|[\u2028\u2029]/gu, '\n').replace(UNSHOWN, '');
  const shortened = text.length > LINEAR_OUTSIDE_VALUE_MAX;
  if (shortened) text = text.slice(0, LINEAR_OUTSIDE_VALUE_MAX);
  const longestRun = Math.max(0, ...[...text.matchAll(/`+/gu)].map((match) => match[0].length));
  const fence = '`'.repeat(Math.max(3, longestRun + 1));
  const lines = text.split('\n');
  return [
    `> **${BLOCK_LABELS[author]}** (\`${field}\`)`,
    '>',
    `> ${fence}text`,
    ...lines.map((line) => (line.length === 0 ? '>' : `> ${line}`)),
    `> ${fence}`,
    ...(shortened ? ['>', `> _Shortened to its first ${LINEAR_OUTSIDE_VALUE_MAX} characters._`] : []),
  ].join('\n');
}

/** A value in the title: one line, without control characters. The title is plain text in Linear, never Markdown. */
function titleText(value: string): string {
  return value.replace(UNSHOWN, ' ').replace(/\s+/gu, ' ');
}

export interface RenderedLinearIssue {
  readonly title: string;
  readonly description: string;
}

/**
 * The issue a match makes, from the approved target and the rule's mapped data: the title and description templates
 * with each slot filled. In the title every slot's value is flattened to one line of plain text; in the description
 * every slot's value is a quoted code block, labelled as the sender's or the rule's — never Markdown, so no slot can
 * mention a person or link an issue. The template's own text is the approved document's, written as it is. The
 * description ends with a line saying which rule and delivery added it.
 */
export function renderLinearIssue(input: {
  readonly target: LinearTargetDocument;
  readonly ruleId: string;
  readonly ruleVersion: number;
  readonly deliveryId: string;
  readonly data: JsonValue;
  readonly fields: ReadonlyMap<string, MappedFieldOrigin>;
  /**
   * In a workflow's flow, a slot that names the run's own values (`{{steps.route.project}}`, `{{run}}`): its text, from
   * the one slot resolver, shown as Agent Comms' own; undefined for every other slot (workflows §4.1).
   */
  readonly closed?: ((slot: string) => string | undefined) | undefined;
}): RenderedLinearIssue {
  const lookup = (name: string): { readonly text: string; readonly author: SlotAuthor } => {
    const closed = input.closed?.(name);
    if (closed !== undefined) return { text: closed, author: 'agent-comms' };
    const found = getPointer(input.data, slotPointer(name));
    return {
      text: valueText(found.found ? found.value : undefined),
      // A field the activation check did not see is treated as the message's.
      author: slotOrigin(input.fields, name) === 'constant' ? 'rule' : 'sender',
    };
  };
  const filledTitle = input.target.title.text.replace(SLOT, (_slot, name: string) => titleText(lookup(name).text));
  let title = titleText(filledTitle).trim();
  if (title.length > LINEAR_TITLE_MAX) title = `${title.slice(0, LINEAR_TITLE_MAX - 1).trimEnd()}…`;
  if (title.length === 0) title = `Agent Comms: workflow ${input.ruleId}`.slice(0, LINEAR_TITLE_MAX);
  const body = input.target.description.text.replace(SLOT, (_slot, name: string) => {
    const { text, author } = lookup(name);
    return `\n\n${outsideBlock(name, text, author)}\n\n`;
  });
  const footer = `_Added by Agent Comms: workflow ${escapeMarkdown(input.ruleId)}, version ${input.ruleVersion}; delivery ${escapeMarkdown(input.deliveryId)}._`;
  const description = `${body.replace(/\n{3,}/gu, '\n\n').trim()}${body.trim().length === 0 ? '' : '\n\n'}${footer}`;
  return { title, description };
}

/** Whose key a target's approval says it uses. A target with no connection says what it always said. */
export function linearKeyWords(target: { readonly connection?: LinearTargetConnection }): string {
  return target.connection === undefined ? 'your Linear key' : `the key of Linear connection ${target.connection.id}`;
}

/** What the approval preview says a Linear target does, in plain words: where, how it is labelled, and from what. */
/** A user assignee as the approval says it: by the approved name, when there is one, and always by id. */
export function linearUserWords(assignee: { readonly id: string; readonly name?: string }): string {
  return assignee.name === undefined
    ? `the Linear user ${assignee.id}`
    : `${JSON.stringify(assignee.name)}, the Linear user ${assignee.id}`;
}

/** A target's priority as the approval says it: each rule's word and condition, in order, then the otherwise. */
function priorityWords(priority: NonNullable<LinearTargetDocument['priority']>): string {
  const rules = priority.rules.map((rule) => `${LINEAR_PRIORITY_WORDS[rule.value]} if ${describeCondition(rule.when)}`);
  const otherwise = LINEAR_PRIORITY_WORDS[priority.otherwise];
  return rules.length === 0 ? otherwise : `${rules.join(', ')}, otherwise ${otherwise}`;
}

/**
 * What the approval preview says a Linear target does, in plain words: where, how it is labelled, and from what; and
 * every new slot it sets (design 2026-11-22-describe-linear §8.4) — the project, the starting state, the priority rules
 * and their otherwise, the due date — each said only when set, so a target without them reads as it always did.
 */
export function linearTargetDisclosure(target: LinearTargetDocument): string {
  const labels =
    target.labels.length === 0
      ? 'no labels'
      : `${target.labels.length === 1 ? 'label' : 'labels'} ${target.labels.map((label) => JSON.stringify(label.name)).join(', ')}`;
  const assignee =
    target.assignee === null
      ? 'assigned to nobody'
      : target.assignee === 'me'
        ? "assigned to the Linear key's own user"
        : `assigned to ${linearUserWords(target.assignee)}`;
  const from = (template: LinearTemplate) => {
    const slots = linearTemplateSlots(template);
    return slots.length === 0 ? 'no field' : slots.join(', ');
  };
  const slots = [
    ...(target.project === undefined
      ? []
      : [`in project ${JSON.stringify(target.project.name)} (${target.project.id})`]),
    ...(target.state === undefined
      ? []
      : [`starting in the state ${JSON.stringify(target.state.name)} (${target.state.type}, ${target.state.id})`]),
    ...(target.priority === undefined ? [] : [`priority ${priorityWords(target.priority)}`]),
    ...(target.due === undefined
      ? []
      : [`due ${target.due.afterDays} ${target.due.afterDays === 1 ? 'day' : 'days'} after it is made`]),
  ];
  const more = slots.map((slot) => `; ${slot}`).join('');
  return `Linear issue ${target.targetId}@${target.version}: adds an issue in team ${target.team.key} (${target.team.id}) through Linear's API (api.linear.app), with ${linearKeyWords(target)}; ${labels}; ${assignee}${more}. Its title is filled from ${from(target.title)}; its description from ${from(target.description)}, each value quoted as text, never as links or mentions.`;
}
