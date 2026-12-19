/** `printRuleText`: a rule document as the rule text. */
import { canonicalJson, type JsonValue } from '../json.ts';
import { EventsError } from '../result.ts';
import { type FlowPrintHelpers, flowSectionLines } from './flow-print.ts';
import { parseRuleText } from './parse.ts';
import { sessionTargetLines } from './session.ts';
import {
  CHANNELS,
  DEFAULT_QUEUE_RETENTION,
  DEFAULT_RETENTION,
  DEFAULTED_FIELDS,
  EVENT_PHRASES,
  fieldPointer,
  formatDuration,
  formatField,
  formatName,
  formatNames,
  hasKeys,
  hasQueue,
  isCount,
  isFieldText,
  isRecord,
  isStringArray,
  LINEAR_PRIORITY_WORDS,
  pointerTokens,
  REQUIRED_SECTIONS,
  RETENTION_LINES,
} from './vocabulary.ts';

type Doc = Readonly<Record<string, JsonValue>>;

/**
 * Writes a rule document as the rule text, which `parseRuleText` reads back to the same document. Each part the
 * readable form can say is written that way; anything else — a field it has no words for, an odd shape — is written as
 * `raw` JSON in its place, so nothing is ever dropped. The same document always gives the same text.
 *
 * @throws EventsError `NOT_JSON` when `doc` is not a JSON object.
 */
export function printRuleText(doc: object): string {
  const json = canonicalJson(doc);
  const record = JSON.parse(json) as JsonValue;
  if (!isRecord(record)) throw new EventsError('NOT_JSON', 'a workflow document is a JSON object');
  const natural = writeDocument(record, true);
  if (roundTrips(natural, json)) return natural;
  // A safety net, never the plan: the readable form is checked by the tests to cover every canonical shape.
  const raw = writeDocument(record, false);
  if (roundTrips(raw, json)) return raw;
  throw new EventsError('NOT_JSON', 'the workflow document cannot be written as workflow text');
}

function roundTrips(text: string, json: string): boolean {
  const parsed = parseRuleText(text);
  return parsed.ok && canonicalJson(parsed.doc) === json;
}

function writeDocument(doc: Doc, readable: boolean): string {
  const said = new Set<string>();
  const blocks: string[][] = [];
  if (readable) {
    if (typeof doc.ruleId === 'string' && isCount(doc.version)) {
      blocks.push([`workflow ${formatName(doc.ruleId)}, version ${doc.version}`]);
      said.add('ruleId').add('version');
    }
    const head: string[] = [];
    const when = whenLine(doc.source, doc.event);
    if (when !== undefined) {
      head.push(when);
      said.add('source').add('event');
    }
    if (Object.hasOwn(doc, 'condition')) {
      head.push(...conditionLines(doc.condition as JsonValue, 0, 'match '));
      said.add('condition');
    }
    if (head.length > 0) blocks.push(head);
    const ask = Object.hasOwn(doc, 'agentic') ? askLines(doc.agentic as JsonValue) : undefined;
    if (ask !== undefined) {
      blocks.push(ask);
      said.add('agentic');
    }
    // A workflow with a flow says what happens by its steps, which write its targets (workflows design §4.4).
    const flow = Object.hasOwn(doc, 'flow') ? flowSectionLines(doc, FLOW_HELPERS) : undefined;
    if (flow !== undefined) {
      blocks.push(flow.lines);
      said.add('flow');
      if (flow.targets) said.add('targets');
    } else if (Array.isArray(doc.targets) && doc.targets.length > 0) {
      blocks.push(thenLines(doc.targets));
      said.add('targets');
    }
    const subscribers = Array.isArray(doc.subscribers) ? subscriberLines(doc.subscribers) : undefined;
    if (subscribers !== undefined) {
      if (subscribers.length > 0) blocks.push(subscribers);
      said.add('subscribers');
    }
    if (Array.isArray(doc.judges) && doc.judges.length === 0) said.add('judges');
    const tail: string[] = [];
    const keep = Object.hasOwn(doc, 'mapping') ? keepLine(doc.mapping as JsonValue) : undefined;
    if (keep !== undefined) {
      tail.push(keep);
      said.add('mapping');
    }
    if (isCount(doc.deliveryRateCap)) {
      tail.push(`at most ${doc.deliveryRateCap} an hour`);
      said.add('deliveryRateCap');
    }
    if (typeof doc.cloudEventType === 'string') {
      tail.push(`cloud event type ${JSON.stringify(doc.cloudEventType)}`);
      said.add('cloudEventType');
    }
    const retention = Object.hasOwn(doc, 'retention')
      ? retentionLines(doc.retention as JsonValue, hasQueue(doc.targets))
      : undefined;
    if (retention !== undefined) {
      if (retention.length > 0) tail.push('keep for', ...retention);
      said.add('retention');
    }
    if (tail.length > 0) blocks.push(tail);
  }
  const raw = rawLines(doc, said);
  if (raw.length > 0) blocks.push(raw);
  return `${blocks.map((block) => block.join('\n')).join('\n\n')}\n`;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** `raw` lines for every field not said otherwise, and `absent` for a field the parser would otherwise expect or fill. */
function rawLines(doc: Doc, said: ReadonlySet<string>): string[] {
  const expected = [...REQUIRED_SECTIONS.flatMap((section) => section.fields), ...DEFAULTED_FIELDS];
  const fields = new Set([
    ...Object.keys(doc).filter((field) => !said.has(field)),
    ...expected.filter((field) => !Object.hasOwn(doc, field)),
  ]);
  return [...fields]
    .sort(compareText)
    .map((field) =>
      Object.hasOwn(doc, field)
        ? `raw ${fieldPointer(field)} = ${canonicalJson(doc[field] as JsonValue)}`
        : `raw ${fieldPointer(field)} absent`,
    );
}

function whenLine(source: JsonValue | undefined, event: JsonValue | undefined): string | undefined {
  if (!isRecord(event) || !hasKeys(event, ['type', 'version'])) return undefined;
  if (typeof event.type !== 'string' || !isCount(event.version)) return undefined;
  const channel = event.type.split('.')[0] as string;
  if (!CHANNELS.includes(channel)) return undefined;
  if (!isRecord(source) || !hasKeys(source, ['channel', 'accountIds', 'options'])) return undefined;
  if (source.channel !== channel || !isStringArray(source.accountIds)) return undefined;
  const options = optionClauses(channel, source.options);
  if (options === undefined) return undefined;
  const phrase = event.version === 1 ? EVENT_PHRASES.find((entry) => entry.type === event.type) : undefined;
  const what =
    phrase === undefined ? `event ${JSON.stringify(event.type)} version ${event.version}` : phrase.words.join(' ');
  return `when ${what} in ${formatNames(source.accountIds)}${options.map((clause) => `, ${clause}`).join('')}`;
}

function listed(singular: string, plural: string, values: readonly string[]): string {
  return `${values.length === 1 ? singular : plural} ${formatNames(values)}`;
}

function optionClauses(channel: string, options: JsonValue | undefined): string[] | undefined {
  if (!isRecord(options) || options.channel !== channel) return undefined;
  switch (channel) {
    case 'gmail': {
      if (!hasKeys(options, ['channel', 'labels', 'includeSpamTrash'])) return undefined;
      if (typeof options.includeSpamTrash !== 'boolean') return undefined;
      const labels = options.labels;
      const where =
        labels === 'inbox'
          ? 'in the inbox'
          : labels === 'any'
            ? 'in any label'
            : isStringArray(labels)
              ? `in ${listed('label', 'labels', labels)}`
              : undefined;
      if (where === undefined) return undefined;
      return options.includeSpamTrash ? [where, 'including spam and trash'] : [where];
    }
    case 'slack':
      if (!hasKeys(options, ['channel', 'conversations']) || !isStringArray(options.conversations)) return undefined;
      return [`in ${listed('conversation', 'conversations', options.conversations)}`];
    case 'resend':
      if (!hasKeys(options, ['channel', 'kinds']) || !isStringArray(options.kinds)) return undefined;
      return [listed('kind', 'kinds', options.kinds)];
    case 'whatsapp':
      if (!hasKeys(options, ['channel', 'chats'])) return undefined;
      if (options.chats === 'all-allowed') return ['in all allowed chats'];
      return isStringArray(options.chats) ? [`in ${listed('chat', 'chats', options.chats)}`] : undefined;
    default:
      return undefined;
  }
}

function isScalar(value: JsonValue | undefined): boolean {
  return (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  );
}

const matchingCase = (caseSensitive: boolean) => (caseSensitive ? ', matching case' : '');

const COMPARISONS: Readonly<Record<string, string>> = {
  gt: 'is more than',
  gte: 'is at least',
  lt: 'is less than',
  lte: 'is at most',
};

/** One condition's words after its field, or undefined when the readable form has none for it. */
function leafText(condition: Doc): string | undefined {
  if (!isFieldText(condition.path)) return undefined;
  const field = formatField(condition.path);
  const { op, value } = condition;
  switch (op) {
    case 'exists':
      return hasKeys(condition, ['path', 'op']) ? `${field} exists` : undefined;
    case 'equals':
    case 'notEquals':
    case 'contains': {
      if (!hasKeys(condition, ['path', 'op', 'value', 'caseSensitive'])) return undefined;
      if (!isScalar(value) || typeof condition.caseSensitive !== 'boolean') return undefined;
      const verb = op === 'equals' ? 'is' : op === 'notEquals' ? 'is not' : 'contains';
      return `${field} ${verb} ${canonicalJson(value as JsonValue)}${matchingCase(condition.caseSensitive)}`;
    }
    case 'startsWith':
    case 'endsWith': {
      if (!hasKeys(condition, ['path', 'op', 'value', 'caseSensitive'])) return undefined;
      if (typeof value !== 'string' || typeof condition.caseSensitive !== 'boolean') return undefined;
      const verb = op === 'startsWith' ? 'starts with' : 'ends with';
      return `${field} ${verb} ${JSON.stringify(value)}${matchingCase(condition.caseSensitive)}`;
    }
    case 'in': {
      const values = condition.values;
      if (!hasKeys(condition, ['path', 'op', 'values']) || !Array.isArray(values) || values.length === 0)
        return undefined;
      if (!values.every(isScalar)) return undefined;
      return `${field} is one of ${values.map((entry) => canonicalJson(entry)).join(', ')}`;
    }
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      if (!hasKeys(condition, ['path', 'op', 'value'])) return undefined;
      if (typeof value !== 'string' && !(typeof value === 'number' && Number.isFinite(value))) return undefined;
      return `${field} ${COMPARISONS[op]} ${canonicalJson(value)}`;
    }
    case 'domainIs':
      if (!hasKeys(condition, ['path', 'op', 'value', 'includeSubdomains'])) return undefined;
      if (typeof value !== 'string' || typeof condition.includeSubdomains !== 'boolean') return undefined;
      return `${field} has domain ${JSON.stringify(value)}${condition.includeSubdomains ? ' or a subdomain' : ''}`;
    default:
      return undefined;
  }
}

/** A condition at `level`, after `lead` (`match `, `not `, or nothing), with any group's members indented below it. */
function conditionLines(condition: JsonValue, level: number, lead: string): string[] {
  const indent = '  '.repeat(level);
  if (isRecord(condition)) {
    for (const group of ['any', 'all'] as const) {
      const members = condition[group];
      if (hasKeys(condition, [group]) && Array.isArray(members) && members.length > 0)
        return [`${indent}${lead}${group}`, ...members.flatMap((member) => conditionLines(member, level + 1, ''))];
    }
    if (hasKeys(condition, ['not'])) return conditionLines(condition.not as JsonValue, level, `${lead}not `);
    const leaf = leafText(condition);
    if (leaf !== undefined) return [`${indent}${lead}${leaf}`];
  }
  return [`${indent}${lead}raw ${canonicalJson(condition)}`];
}

function thenLines(targets: readonly JsonValue[]): string[] {
  return ['then', ...targets.flatMap((target, index) => [...(index > 0 ? [''] : []), ...targetLines(target)])];
}

const keep = (retentionMs: JsonValue | undefined) =>
  retentionMs === undefined ? '' : `, keep ${formatDuration(retentionMs as number)}`;

const isRepresentation = (value: JsonValue | undefined) =>
  value === undefined || value === 'plain' || value === 'enveloped';

const times = (count: number) => `${count} ${count === 1 ? 'time' : 'times'}`;

function webhookUrl(url: JsonValue | undefined): string | undefined {
  if (!isRecord(url)) return undefined;
  if (url.kind === 'plain' && hasKeys(url, ['kind', 'value']) && typeof url.value === 'string')
    return `to ${formatName(url.value)}`;
  if (url.kind === 'secret' && hasKeys(url, ['kind', 'scheme', 'host', 'port', 'sha256'])) {
    const { scheme, host, port, sha256 } = url;
    if (typeof scheme !== 'string' || typeof host !== 'string' || !isCount(port) || typeof sha256 !== 'string')
      return undefined;
    return `to secret ${formatName(scheme)} URL on ${formatName(host)} port ${port}, fingerprint ${formatName(sha256)}`;
  }
  return undefined;
}

/** What the flow section's printer (`flow-print.ts`) borrows from this one. */
const FLOW_HELPERS: FlowPrintHelpers = { conditionLines, askLines, targetLines, connectionLines };

/**
 * One target's lines at level 1, its options indented at level 2; a target the readable form cannot say is `raw`. On
 * a workflow's step (`inStep`), a session target may be the one the flow chose.
 */
function targetLines(target: JsonValue, inStep = false): string[] {
  const raw = [`  raw ${canonicalJson(target)}`];
  if (!isRecord(target) || typeof target.targetId !== 'string' || !isCount(target.version)) return raw;
  const head = `${formatName(target.targetId)}, version ${target.version}`;
  const { retentionMs } = target;
  if (retentionMs !== undefined && !isCount(retentionMs)) return raw;
  switch (target.kind) {
    case 'dry-run':
      if (!hasKeys(target, ['targetId', 'version', 'kind'], ['retentionMs'])) return raw;
      return [`  dry run ${head}${keep(retentionMs)}`];
    case 'queue': {
      if (!hasKeys(target, ['targetId', 'version', 'kind', 'show'], ['retentionMs', 'lane'])) return raw;
      const { show, lane } = target;
      if (typeof show !== 'string') return raw;
      if (lane !== undefined && !(isRecord(lane) && hasKeys(lane, ['name']) && typeof lane.name === 'string'))
        return raw;
      const inLane = lane === undefined ? '' : `, in lane ${formatName(lane.name as string)}`;
      const shown = show === 'summary' ? '' : `, show ${formatName(show)}`;
      return [`  queue ${head}${inLane}${keep(retentionMs)}${shown}`];
    }
    case 'webhook': {
      const optional = ['url', 'approvedAddressSet', 'retryLimit', 'representation'];
      if (!hasKeys(target, ['targetId', 'version', 'kind', 'signing', 'ordering'], optional)) return raw;
      const { url, approvedAddressSet, retryLimit, representation, signing, ordering } = target;
      if (typeof signing !== 'string' || typeof ordering !== 'string' || !isRepresentation(representation)) return raw;
      if (retryLimit !== undefined && !isCount(retryLimit)) return raw;
      if (approvedAddressSet !== undefined && !isStringArray(approvedAddressSet)) return raw;
      const to = url === undefined ? undefined : webhookUrl(url);
      if (url !== undefined && to === undefined) return raw;
      return [
        `  webhook ${head}${representation === undefined ? '' : `, ${representation}`}${
          retryLimit === undefined ? '' : `, retrying up to ${times(retryLimit)}`
        }`,
        ...(to === undefined ? [] : [`    ${to}`]),
        ...(approvedAddressSet === undefined
          ? []
          : [
              `    approved ${approvedAddressSet.length === 1 ? 'address' : 'addresses'} ${formatNames(approvedAddressSet)}`,
            ]),
        ...(signing === 'standard-webhooks' ? [] : [`    signed ${formatName(signing)}`]),
        ...(ordering === 'strict' ? [] : [`    ordering ${formatName(ordering)}`]),
      ];
    }
    case 'sse': {
      if (!hasKeys(target, ['targetId', 'version', 'kind'], ['subscriberId', 'subscriberVersion', 'representation']))
        return raw;
      const { subscriberId, subscriberVersion, representation } = target;
      if (!isRepresentation(representation)) return raw;
      if ((subscriberId === undefined) !== (subscriberVersion === undefined)) return raw;
      if (subscriberId !== undefined && (typeof subscriberId !== 'string' || !isCount(subscriberVersion))) return raw;
      const to =
        subscriberId === undefined ? '' : `, to subscriber ${formatName(subscriberId)} version ${subscriberVersion}`;
      return [`  stream ${head}${to}${representation === undefined ? '' : `, ${representation}`}`];
    }
    case 'session':
      return sessionTargetLines(target, inStep) ?? raw;
    case 'linear':
      return linearLines(target, head) ?? raw;
    case 'linear-change':
      return linearChangeLines(target, head) ?? raw;
    default:
      return raw;
  }
}

/** A title or description template's text, null when the document has none, or undefined when it cannot be said. */
function templateText(value: JsonValue | undefined): string | null | undefined {
  if (value === undefined) return null;
  return isRecord(value) && hasKeys(value, ['text']) && typeof value.text === 'string' ? value.text : undefined;
}

/**
 * The line that says which Linear connection a target goes through (workspaces design WS26): both ids, as the document
 * holds them; none when it has none, and undefined when it is anything else, which leaves the target to `raw`.
 */
function connectionLines(connection: JsonValue | undefined): string[] | undefined {
  if (connection === undefined) return [];
  if (!isRecord(connection) || !hasKeys(connection, ['id', 'organization'])) return undefined;
  const { id, organization } = connection;
  if (typeof id !== 'string' || typeof organization !== 'string') return undefined;
  return [`    connection ${formatName(id)}, in Linear workspace ${formatName(organization)}`];
}

/**
 * A condition on one line that goes on after it (a priority rule's, design 2026-11-22-describe-linear §8.1): a field's,
 * or `not` one, on a field the workflow keeps (`/fields/…`); undefined for any other, which the parser would refuse.
 */
function inlineCondition(condition: JsonValue): string | undefined {
  if (!isRecord(condition)) return undefined;
  if (hasKeys(condition, ['not'])) {
    const inner = inlineCondition(condition.not as JsonValue);
    return inner === undefined ? undefined : `not ${inner}`;
  }
  if (typeof condition.path !== 'string' || !condition.path.startsWith('/fields/')) return undefined;
  return leafText(condition);
}

/** A priority's word, or undefined when it is not one of Linear's five. */
function priorityWord(value: JsonValue | undefined): string | undefined {
  return Number.isInteger(value) ? LINEAR_PRIORITY_WORDS[value as number] : undefined;
}

/** A Linear issue's priority line: its rules in order, then `otherwise`; its word alone when it has no rules (§8.1). */
function priorityLine(priority: JsonValue | undefined): string | undefined {
  if (!isRecord(priority) || !hasKeys(priority, ['rules', 'otherwise']) || !Array.isArray(priority.rules))
    return undefined;
  const otherwise = priorityWord(priority.otherwise);
  if (otherwise === undefined) return undefined;
  if (priority.rules.length === 0) return `    priority ${otherwise}`;
  const rules: string[] = [];
  for (const rule of priority.rules) {
    if (!isRecord(rule) || !hasKeys(rule, ['when', 'value'])) return undefined;
    const word = priorityWord(rule.value);
    const when = inlineCondition(rule.when as JsonValue);
    if (word === undefined || when === undefined) return undefined;
    rules.push(`${word} if ${when}`);
  }
  return `    priority ${rules.join(', ')}, otherwise ${otherwise}`;
}

/**
 * A state's lines: its name with the kind of state after it, and its id below. `an` goes before a kind that starts
 * with a vowel when `article` says so (a Linear issue's `unstarted`); a change's line keeps `a`, as it has.
 */
function stateLines(state: JsonValue | undefined, article: 'a' | 'a or an'): string[] | undefined {
  if (state === undefined) return [];
  if (!isRecord(state) || !hasKeys(state, ['name'], ['id', 'type'])) return undefined;
  const { name, id, type } = state;
  if (typeof name !== 'string' || (id !== undefined && typeof id !== 'string')) return undefined;
  if (type !== undefined && typeof type !== 'string') return undefined;
  const an = article === 'a or an' && type !== undefined && /^[aeiou]/u.test(type) ? 'an' : 'a';
  return [
    `    state ${name === 'id' ? JSON.stringify(name) : formatName(name)}${type === undefined ? '' : `, ${an} ${formatName(type)} state`}`,
    ...(id === undefined ? [] : [`    state id ${formatName(id)}`]),
  ];
}

/**
 * A Linear issue target (0.33.0 design §3.4): its line names the team by key, the labels by name and who it is
 * assigned to; its indented lines give the connection, the team's and the labels' ids, the project, the state it
 * starts in, its priority and due date (design 2026-11-22-describe-linear §8.1), and the title and description
 * templates. No labels and nobody, which the parser fills, are not written; nor is a slot the document leaves out.
 */
function linearLines(target: Doc, head: string): string[] | undefined {
  if (
    !hasKeys(
      target,
      ['targetId', 'version', 'kind', 'labels', 'assignee'],
      ['team', 'connection', 'title', 'description', 'project', 'state', 'priority', 'due'],
    )
  )
    return undefined;
  const { team, labels, assignee, project, priority, due } = target;
  const connection = connectionLines(target.connection);
  if (connection === undefined) return undefined;
  if (team !== undefined) {
    if (!isRecord(team) || Object.keys(team).length === 0 || !hasKeys(team, [], ['id', 'key'])) return undefined;
    if (
      (team.id !== undefined && typeof team.id !== 'string') ||
      (team.key !== undefined && typeof team.key !== 'string')
    )
      return undefined;
  }
  const title = templateText(target.title);
  const description = templateText(target.description);
  if (title === undefined || description === undefined) return undefined;
  if (!Array.isArray(labels)) return undefined;
  const named = labels.filter(
    (label): label is Doc =>
      isRecord(label) &&
      hasKeys(label, ['name'], ['id']) &&
      typeof label.name === 'string' &&
      (label.id === undefined || typeof label.id === 'string'),
  );
  const withIds = named.filter((label) => label.id !== undefined).length;
  if (named.length !== labels.length || (withIds !== 0 && withIds !== named.length)) return undefined;
  const assigned = assignee === null ? '' : assignedText(assignee);
  if (assigned === undefined) return undefined;
  let projectLines: string[] = [];
  if (project !== undefined) {
    if (!isRecord(project) || !hasKeys(project, ['name'], ['id'])) return undefined;
    if (typeof project.name !== 'string' || (project.id !== undefined && typeof project.id !== 'string'))
      return undefined;
    projectLines = [
      `    project ${formatName(project.name)}${project.id === undefined ? '' : `, id ${formatName(project.id)}`}`,
    ];
  }
  const starts = stateLines(target.state, 'a or an');
  if (starts === undefined) return undefined;
  const priorityLines = priority === undefined ? [] : [priorityLine(priority)];
  if (priorityLines.includes(undefined)) return undefined;
  let dueLines: string[] = [];
  if (due !== undefined) {
    if (!isRecord(due) || !hasKeys(due, ['afterDays']) || !isCount(due.afterDays)) return undefined;
    dueLines = [`    due ${due.afterDays} ${due.afterDays === 1 ? 'day' : 'days'} after it's made`];
  }
  const key = isRecord(team) && typeof team.key === 'string' ? team.key : undefined;
  const id = isRecord(team) && typeof team.id === 'string' ? team.id : undefined;
  const names = named.map((label) => label.name as string);
  const one = named.length === 1;
  return [
    `  linear issue ${head}${key === undefined ? '' : `, in team ${formatName(key)}`}${
      named.length === 0 ? '' : `, ${one ? 'label' : 'labels'} ${formatNames(names)}`
    }${assigned}`,
    ...connection,
    ...(id === undefined ? [] : [`    team id ${formatName(id)}`]),
    ...(withIds === 0
      ? []
      : [`    ${one ? 'label id' : 'label ids'} ${formatNames(named.map((label) => label.id as string))}`]),
    ...projectLines,
    ...starts,
    ...(priorityLines as string[]),
    ...dueLines,
    ...(title === null ? [] : [`    title ${JSON.stringify(title)}`]),
    ...(description === null ? [] : [`    description ${JSON.stringify(description)}`]),
  ];
}

/**
 * Who a Linear issue or change assigns the issue to, after its line (nobody included), or undefined when it cannot be
 * said: by the name the person approved, with the id, when the document holds one (§8.1).
 */
function assignedText(assignee: JsonValue | undefined): string | undefined {
  if (assignee === null) return ', assigned to nobody';
  if (assignee === 'me') return ', assigned to me';
  if (!isRecord(assignee) || typeof assignee.id !== 'string') return undefined;
  if (hasKeys(assignee, ['id'])) return `, assigned to user ${formatName(assignee.id)}`;
  if (hasKeys(assignee, ['id', 'name']) && typeof assignee.name === 'string')
    return `, assigned to ${JSON.stringify(assignee.name)}, id ${formatName(assignee.id)}`;
  return undefined;
}

/** A label's name in a list after `add label`: `id` and `ids` are quoted, which the line's next word could be. */
const labelName = (name: string) => (name === 'id' || name === 'ids' ? JSON.stringify(name) : formatName(name));

/** One side of a Linear change's labels: its names line and ids line, or undefined when it cannot be said. */
function labelSide(verb: 'add' | 'remove', labels: JsonValue | undefined): string[] | undefined {
  if (!Array.isArray(labels)) return undefined;
  if (labels.length === 0) return [];
  const named = labels.filter(
    (label): label is Doc =>
      isRecord(label) &&
      hasKeys(label, ['name'], ['id']) &&
      typeof label.name === 'string' &&
      (label.id === undefined || typeof label.id === 'string'),
  );
  const withIds = named.filter((label) => label.id !== undefined).length;
  if (named.length !== labels.length || (withIds !== 0 && withIds !== named.length)) return undefined;
  const one = named.length === 1;
  return [
    `    ${verb} ${one ? 'label' : 'labels'} ${named.map((label) => labelName(label.name as string)).join(' and ')}`,
    ...(withIds === 0
      ? []
      : [`    ${verb} ${one ? 'label id' : 'label ids'} ${formatNames(named.map((label) => label.id as string))}`]),
  ];
}

/**
 * A Linear change target (workflows design §4.2): its line names the team by key and who it assigns the issue to; its
 * indented lines give the connection, the team's id, the comment, the state it moves the issue to by name with its id,
 * the priority it sets (design 2026-11-22-describe-linear §8.2), and the labels it adds and removes. Each is written
 * only when the document has it.
 */
function linearChangeLines(target: Doc, head: string): string[] | undefined {
  if (
    !hasKeys(
      target,
      ['targetId', 'version', 'kind'],
      ['team', 'connection', 'comment', 'state', 'labels', 'assignee', 'priority'],
    )
  )
    return undefined;
  const { team, comment, labels, assignee, priority } = target;
  const connection = connectionLines(target.connection);
  if (connection === undefined) return undefined;
  if (team !== undefined) {
    if (!isRecord(team) || Object.keys(team).length === 0 || !hasKeys(team, [], ['id', 'key'])) return undefined;
    if (
      (team.id !== undefined && typeof team.id !== 'string') ||
      (team.key !== undefined && typeof team.key !== 'string')
    )
      return undefined;
  }
  const commentText = templateText(comment);
  if (commentText === undefined) return undefined;
  const moves = stateLines(target.state, 'a');
  if (moves === undefined) return undefined;
  const sets = priority === undefined ? '' : priorityWord(priority);
  if (sets === undefined) return undefined;
  let labelLines: string[] = [];
  if (labels !== undefined) {
    if (!isRecord(labels) || !hasKeys(labels, ['add', 'remove'])) return undefined;
    const add = labelSide('add', labels.add);
    const remove = labelSide('remove', labels.remove);
    if (add === undefined || remove === undefined || add.length + remove.length === 0) return undefined;
    labelLines = [...add, ...remove];
  }
  const assigned = assignee === undefined ? '' : assignedText(assignee);
  if (assigned === undefined) return undefined;
  const key = isRecord(team) && typeof team.key === 'string' ? team.key : undefined;
  const id = isRecord(team) && typeof team.id === 'string' ? team.id : undefined;
  return [
    `  linear change ${head}${key === undefined ? '' : `, in team ${formatName(key)}`}${assigned}`,
    ...connection,
    ...(id === undefined ? [] : [`    team id ${formatName(id)}`]),
    ...(commentText === null ? [] : [`    comment ${JSON.stringify(commentText)}`]),
    ...moves,
    ...(sets === '' ? [] : [`    priority ${sets}`]),
    ...labelLines,
  ];
}

/** Each subscriber's lines, `[]` for none, or undefined when one of them has a shape the readable form cannot say. */
function subscriberLines(subscribers: readonly JsonValue[]): string[] | undefined {
  const lines: string[] = [];
  for (const subscriber of subscribers) {
    if (!isRecord(subscriber) || subscriber.kind !== 'sse') return undefined;
    if (!hasKeys(subscriber, ['subscriberId', 'version', 'kind'], ['authority', 'origins', 'retentionMs']))
      return undefined;
    const { subscriberId, version, authority, origins, retentionMs } = subscriber;
    if (typeof subscriberId !== 'string' || !isCount(version)) return undefined;
    if (retentionMs !== undefined && !isCount(retentionMs)) return undefined;
    if (origins !== undefined && !isStringArray(origins)) return undefined;
    if (authority !== undefined) {
      if (!isRecord(authority) || !hasKeys(authority, ['host', 'port'])) return undefined;
      if (typeof authority.host !== 'string' || !isCount(authority.port)) return undefined;
    }
    const on = authority === undefined ? '' : `, on ${formatName(authority.host as string)} port ${authority.port}`;
    lines.push(`subscriber ${formatName(subscriberId)}, version ${version}${on}${keep(retentionMs)}`);
    if (origins !== undefined) lines.push(`  ${origins.length === 1 ? 'origin' : 'origins'} ${formatNames(origins)}`);
  }
  return lines;
}

const AGENTIC_FIELDS = [
  'judge',
  'question',
  'inputs',
  'threshold',
  'onUncertain',
  'callsPerRollingHour',
  'inputTokensPerRolling30Days',
  'concurrency',
  'maxInputTokens',
  'maxOutputTokens',
];
const JUDGE_TEXT = ['kind', 'provider', 'model', 'endpoint', 'promptTemplate', 'protocol'];
const UNSURE: Readonly<Record<string, string>> = { 'no-match': 'drop', hold: 'hold' };

const counted = (count: number, singular: string, plural: string) => `${count} ${count === 1 ? singular : plural}`;

/** The judge's document under `judge`, or undefined when it has a field or a value the readable form cannot say. */
function judgeLines(judge: Doc): string[] | undefined {
  if (!hasKeys(judge, ['judgeId', 'version'], [...JUDGE_TEXT, 'approvedAddressSet', 'scorePointer'])) return undefined;
  if (typeof judge.judgeId !== 'string' || !isCount(judge.version)) return undefined;
  if (JUDGE_TEXT.some((field) => judge[field] !== undefined && typeof judge[field] !== 'string')) return undefined;
  const { kind, model, endpoint, approvedAddressSet, promptTemplate, protocol, scorePointer } = judge;
  if (approvedAddressSet !== undefined && !isStringArray(approvedAddressSet)) return undefined;
  if (scorePointer !== undefined && !isFieldText(scorePointer)) return undefined;
  const block = [
    ...(endpoint === undefined ? [] : [`    endpoint ${formatName(endpoint as string)}`]),
    ...(approvedAddressSet === undefined
      ? []
      : [
          `    approved ${approvedAddressSet.length === 1 ? 'address' : 'addresses'} ${formatNames(approvedAddressSet)}`,
        ]),
    ...(promptTemplate === undefined ? [] : [`    prompt template ${formatName(promptTemplate as string)}`]),
    ...(protocol === undefined ? [] : [`    protocol ${formatName(protocol as string)}`]),
    ...(scorePointer === undefined ? [] : [`    score at ${formatField(scorePointer)}`]),
  ];
  if (kind === undefined && model === undefined && block.length === 0) return [];
  return [
    `  judge${kind === undefined ? '' : ` ${formatName(kind as string)}`}${model === undefined ? '' : `, model ${formatName(model as string)}`}`,
    ...block,
  ];
}

/** The `ask` section, or undefined when the agentic part has a shape the readable form cannot say. */
function askLines(agentic: JsonValue): string[] | undefined {
  if (!isRecord(agentic) || !hasKeys(agentic, ['judge'], AGENTIC_FIELDS)) return undefined;
  const { judge, question, inputs, threshold, onUncertain } = agentic;
  if (!isRecord(judge)) return undefined;
  const judged = judgeLines(judge);
  if (judged === undefined) return undefined;
  if (question !== undefined && typeof question !== 'string') return undefined;
  if (inputs !== undefined && !(Array.isArray(inputs) && inputs.every(isFieldText))) return undefined;
  if (threshold !== undefined && !(typeof threshold === 'number' && Number.isFinite(threshold))) return undefined;
  if (onUncertain !== undefined && (typeof onUncertain !== 'string' || !Object.hasOwn(UNSURE, onUncertain)))
    return undefined;
  const limits = [
    'callsPerRollingHour',
    'inputTokensPerRolling30Days',
    'concurrency',
    'maxInputTokens',
    'maxOutputTokens',
  ];
  if (limits.some((field) => agentic[field] !== undefined && !isCount(agentic[field]))) return undefined;
  const count = (field: string) => agentic[field] as number | undefined;
  const calls = count('callsPerRollingHour');
  const tokens = count('inputTokensPerRolling30Days');
  const concurrency = count('concurrency');
  const most = [
    ...(calls === undefined ? [] : [`${counted(calls, 'call', 'calls')} an hour`]),
    ...(tokens === undefined ? [] : [`${counted(tokens, 'input token', 'input tokens')} in 30 days`]),
    ...(concurrency === undefined ? [] : [`${concurrency} at a time`]),
  ];
  const tokensIn = count('maxInputTokens');
  const tokensOut = count('maxOutputTokens');
  const each = [
    ...(tokensIn === undefined ? [] : [`${counted(tokensIn, 'token', 'tokens')} in`]),
    ...(tokensOut === undefined ? [] : [`${counted(tokensOut, 'token', 'tokens')} out`]),
  ];
  const unsure = onUncertain === undefined ? undefined : `if unsure ${UNSURE[onUncertain as string]}`;
  const bar =
    threshold === undefined
      ? unsure === undefined
        ? []
        : [`  ${unsure}`]
      : [`  yes at ${canonicalJson(threshold)}${unsure === undefined ? '' : `, ${unsure}`}`];
  return [
    `ask ${formatName(judge.judgeId as string)}, version ${judge.version}${
      judge.provider === undefined ? '' : `, via ${formatName(judge.provider as string)}`
    }`,
    ...(question === undefined ? [] : [`  question ${JSON.stringify(question)}`]),
    ...(inputs === undefined
      ? []
      : [
          `  looking at ${inputs.length === 0 ? 'nothing' : inputs.map((input) => formatField(input as string)).join(', ')}`,
        ]),
    ...bar,
    ...(most.length === 0 ? [] : [`  at most ${most.join(', ')}`]),
    ...(each.length === 0 ? [] : [`  each call up to ${each.join(' and ')}`]),
    ...judged,
  ];
}

const SEGMENT = /^[A-Za-z0-9_-]+$/;

/** Where a mapping keeps a value: keys joined by dots, each bare or quoted. */
function formatPath(path: readonly string[]): string {
  return path.map((key) => (SEGMENT.test(key) ? key : JSON.stringify(key))).join('.');
}

/** Whether a template member is a reference the readable form can say: `{ $path }`, and `missing` when it has one. */
function isReference(value: JsonValue): value is Doc {
  return (
    isRecord(value) &&
    hasKeys(value, ['$path'], ['missing']) &&
    isFieldText(value.$path) &&
    (value.missing === undefined || typeof value.missing === 'string')
  );
}

function keepItems(template: Doc, path: readonly string[]): string[] {
  return Object.keys(template).flatMap((key) => {
    const value = template[key] as JsonValue;
    const at = [...path, key];
    if (isReference(value)) {
      const pointer = value.$path as string;
      const tokens = pointerTokens(pointer);
      const same = tokens.length === at.length && tokens.every((token, index) => token === at[index]);
      const missing = value.missing === undefined ? '' : ` if missing ${formatName(value.missing as string)}`;
      return [`${formatField(pointer)}${same ? '' : ` as ${formatPath(at)}`}${missing}`];
    }
    if (isRecord(value) && !Object.hasOwn(value, '$path') && Object.keys(value).length > 0) return keepItems(value, at);
    return [`${formatPath(at)} = ${canonicalJson(value)}`];
  });
}

/** The `keep` line for a mapping that is an object of fields; anything else (a bare reference, a constant) is raw. */
function keepLine(mapping: JsonValue): string | undefined {
  if (!isRecord(mapping) || Object.hasOwn(mapping, '$path')) return undefined;
  const items = keepItems(mapping, []);
  return `keep ${items.length === 0 ? 'nothing' : items.join(', ')}`;
}

/** The `keep for` lines that differ from the defaults, or undefined when retention has a shape they cannot say. */
function retentionLines(retention: JsonValue, queued: boolean): string[] | undefined {
  if (!isRecord(retention)) return undefined;
  const fields = RETENTION_LINES.map(([, field]) => field);
  if (!hasKeys(retention, Object.keys(DEFAULT_RETENTION), ['queueMs'])) return undefined;
  if (fields.some((field) => retention[field] !== undefined && !isCount(retention[field]))) return undefined;
  if (queued && retention.queueMs === undefined) return undefined;
  const lines: string[] = [];
  for (const [words, field] of RETENTION_LINES) {
    const value = retention[field];
    if (value === undefined) continue;
    const fallback = field === 'queueMs' ? (queued ? DEFAULT_QUEUE_RETENTION : undefined) : DEFAULT_RETENTION[field];
    if (value !== fallback) lines.push(`  ${words.join(' ')} ${formatDuration(value as number)}`);
  }
  return lines;
}
