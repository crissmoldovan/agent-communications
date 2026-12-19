/**
 * Review and approve… (0.33.0, design 2026-10-26-rules-that-act-0330 §3.1): what the editor's document becomes before
 * the person sees its preview. A rule carries an exact copy of each target version it names, so a target the person
 * changed, or added, becomes a version of its own first (`target update -`, `target add -`), and the rule embeds the
 * copy the event service stored. Then the rule's version (`rule create|update -`) and its activation (`rule enable`),
 * whose approval view is the preview. Nothing is approved here: only the person's press of Approve does that.
 */
import {
  changedSections,
  describeCondition,
  judgeLine,
  limitLine,
  mappedFields,
  type RulePart,
  watches,
  whatsKept,
  whereTheyGo,
} from '../events-rules.ts';
import type { JudgeRouteRow } from '../providers.ts';
import { canonical, isObject, type JsonObject, targetsIn } from './model.ts';
import { contextPart, linearView, SESSION_MODE_WORDS, sessionView, templateOf } from './targets.ts';

const plain = (text: string): RulePart => ({ text, kind: 'plain' });
const authored = (text: string): RulePart => ({ text, kind: 'untrusted' });

/** `targets list --json`: each target id's highest version. Null when it is not that answer. */
export function readTargetVersions(data: unknown): Map<string, number> | null {
  if (!Array.isArray(data)) return null;
  const versions = new Map<string, number>();
  for (const row of data) {
    if (!isObject(row) || typeof row.target_id !== 'string' || typeof row.version !== 'number') continue;
    versions.set(row.target_id, Math.max(versions.get(row.target_id) ?? 0, row.version));
  }
  return versions;
}

/** Every target version the app has a copy of, from the rules it read: `<id>@<version>` → its canonical JSON. */
export function knownTargets(documents: readonly (JsonObject | null)[]): Map<string, string> {
  const known = new Map<string, string>();
  for (const document of documents) {
    if (document === null) continue;
    for (const target of targetsIn(document))
      if (typeof target.targetId === 'string' && typeof target.version === 'number')
        known.set(`${target.targetId}@${target.version}`, canonical(target));
  }
  return known;
}

/** One target the rule needs stored first, and where it sits in the rule. */
export interface TargetStep {
  index: number;
  call: 'eventsTargetAdd' | 'eventsTargetUpdate';
  document: JsonObject;
}

/**
 * The targets to store before the rule: one the app has a copy of, unchanged, needs nothing; one changed becomes its
 * id's next version; one with an id no target has is added at its version. One the app has no copy of, at a version
 * the event service already has, is taken as written: the event service refuses it if it differs.
 */
export function targetSteps(
  document: JsonObject,
  known: ReadonlyMap<string, string>,
  versions: ReadonlyMap<string, number>,
): TargetStep[] {
  const steps: TargetStep[] = [];
  targetsIn(document).forEach((target, index) => {
    const id = typeof target.targetId === 'string' ? target.targetId : '';
    const version = typeof target.version === 'number' ? target.version : 1;
    const stored = known.get(`${id}@${version}`);
    const latest = versions.get(id);
    if (stored !== undefined) {
      if (stored === canonical(target)) return;
      steps.push({
        index,
        call: 'eventsTargetUpdate',
        document: { ...target, version: Math.max(latest ?? version, version) + 1 },
      });
      return;
    }
    if (latest === undefined) {
      steps.push({ index, call: 'eventsTargetAdd', document: { ...target } });
      return;
    }
    if (version > latest) steps.push({ index, call: 'eventsTargetUpdate', document: { ...target } });
  });
  return steps;
}

/** The rule with `stored` (what each step's command answered, its `document`) in place of the targets it stored. */
export function withStoredTargets(document: JsonObject, stored: ReadonlyMap<number, JsonObject>): JsonObject {
  return {
    ...document,
    targets: targetsIn(document).map((target, index) => stored.get(index) ?? target),
  };
}

/** What `rule enable` came back with: the approval to answer, and the digest it binds. */
export function readActivation(data: unknown): { approvalId: string; digest: string } | null {
  if (!isObject(data) || typeof data.approvalId !== 'string' || !isObject(data.binding)) return null;
  const digest = data.binding.digest;
  return typeof digest === 'string' && /^[0-9a-f]{64}$/u.test(digest) ? { approvalId: data.approvalId, digest } : null;
}

/** The approval view, read: the rule it would switch on. Null when it is not a ready view of a rule. */
export function readPreview(data: unknown): { rule: JsonObject; problem: null } | { rule: null; problem: string } {
  if (!isObject(data)) return { rule: null, problem: 'The preview could not be read.' };
  if (data.kind === 'STALE_APPROVAL') return { rule: null, problem: 'This approval is no longer waiting.' };
  if (data.kind === 'DIGEST_MISMATCH') return { rule: null, problem: 'The workflow changed after it was prepared.' };
  const preview = isObject(data.preview) ? data.preview : null;
  if (data.kind !== 'READY' || preview === null || preview.kind !== 'rule' || !isObject(preview.rule))
    return { rule: null, problem: 'The preview could not be read.' };
  return { rule: preview.rule, problem: null };
}

/** "What changes", line by line: each section the new version changes, as its panel says it now. */
export function whatChanges(before: JsonObject | null, after: JsonObject, alias: (id: string) => string): RulePart[][] {
  const sections: [string, () => RulePart[][]][] = [
    ['what it watches', () => [watches(after, alias).main.concat(plain(': '), watches(after, alias).detail)]],
    ['which messages', () => [describeCondition(after.condition)]],
    ['the judge', () => [judgeLine(after).main.concat(judgeDetail(after))]],
    ['where they go', () => whereTheyGo(after).map((line) => line.main.concat(detailOf(line.detail)))],
    ["what's kept", () => [whatsKept(after).main]],
    ['the limit', () => [limitLine(after).main]],
  ];
  const changed = before === null ? sections.map(([name]) => name) : changedSections(before, after);
  return sections.filter(([name]) => changed.includes(name)).flatMap(([, lines]) => lines());
}

function detailOf(detail: RulePart[]): RulePart[] {
  return detail.length === 0 ? [] : [plain(' — '), ...detail];
}

function judgeDetail(document: JsonObject): RulePart[] {
  return detailOf(judgeLine(document).detail);
}

const FIELD_WORDS: Readonly<Record<string, string>> = {
  '/from': 'the sender',
  '/from/name': "the sender's name",
  '/from/address': "the sender's address",
  '/subject': 'the subject',
  '/snippet': 'the first 300 characters',
  '/messageId': 'a link to the message',
  '/attachments': "the attachments' names",
};

function fieldList(pointers: readonly string[]): RulePart[] {
  if (pointers.length === 0) return [plain('nothing of the message')];
  return pointers.flatMap((pointer, index) => {
    const name = FIELD_WORDS[pointer];
    // A pointer the app has no words for is the author's, boxed as theirs: never set out as the app's own.
    const part = name === undefined ? authored(pointer) : plain(name);
    const between = index === 0 ? [] : [plain(index === pointers.length - 1 ? ' and ' : ', ')];
    return [...between, part];
  });
}

/** A message field as the review names it once a mapped field is traced to it. */
const SOURCE_WORDS: Readonly<Record<string, string>> = {
  '/from': "the message's sender",
  '/from/name': "the sender's name",
  '/from/address': "the sender's address",
  '/subject': "the message's subject",
  '/snippet': "the message's first 300 characters",
  '/messageId': 'a link to the message',
  '/attachments': "the message's attachments' names",
};

/**
 * What a pointer into a rule's mapped data names, traced through the mapping as the event service reads it
 * (`mappingProduces`): a field of the message a `$path` reference copies (with any path below it); the rule's own
 * constant; a part of the mapping that holds both, as written; or nothing the mapping writes.
 */
export type MappedValue =
  | { kind: 'source'; pointer: string }
  | { kind: 'constant'; value: unknown }
  | { kind: 'template'; value: unknown }
  | { kind: 'none' };

const isReference = (node: unknown): node is { $path: string } => isObject(node) && typeof node.$path === 'string';

function holdsReference(node: unknown): boolean {
  if (isReference(node)) return true;
  if (Array.isArray(node)) return node.some(holdsReference);
  return isObject(node) && Object.values(node).some(holdsReference);
}

export function resolveMapped(mapping: unknown, pointer: string): MappedValue {
  if (!pointer.startsWith('/')) return { kind: 'none' };
  const tokens = pointer
    .slice(1)
    .split('/')
    .map((token) => token.replaceAll('~1', '/').replaceAll('~0', '~'));
  let at: unknown = mapping;
  for (const [index, token] of tokens.entries()) {
    if (isReference(at)) {
      const below = tokens
        .slice(index)
        .map((each) => each.replaceAll('~', '~0').replaceAll('/', '~1'))
        .join('/');
      return { kind: 'source', pointer: `${at.$path}/${below}` };
    }
    if (Array.isArray(at)) {
      if (!/^(?:0|[1-9][0-9]*)$/u.test(token) || Number(token) >= at.length) return { kind: 'none' };
      at = at[Number(token)];
    } else if (isObject(at)) {
      if (!Object.hasOwn(at, token)) return { kind: 'none' };
      at = at[token];
    } else return { kind: 'none' };
  }
  if (isReference(at)) return { kind: 'source', pointer: at.$path };
  return holdsReference(at) ? { kind: 'template', value: at } : { kind: 'constant', value: at };
}

/**
 * One mapped field, said by where its value comes from: "the message's subject" for a field the message gives; for the
 * rule's own constant, its text, boxed as the author's — what the mapping's key is called never stands in for it.
 */
function mappedRef(mapping: unknown, pointer: string): RulePart[] {
  const found = resolveMapped(mapping, pointer);
  switch (found.kind) {
    case 'source': {
      const words = SOURCE_WORDS[found.pointer];
      return words === undefined ? [plain("the message's "), authored(found.pointer)] : [plain(words)];
    }
    case 'constant':
      return [plain('the workflow’s own text '), authored(written(found.value))];
    case 'template':
      return [plain('the workflow’s mapping '), authored(written(found.value))];
    case 'none':
      return [authored(pointer), plain(', which the workflow does not map')];
  }
}

function mappedList(mapping: unknown, pointers: readonly string[]): RulePart[] {
  if (pointers.length === 0) return [plain('nothing of the message')];
  return pointers.flatMap((pointer, index) => [
    ...(index === 0 ? [] : [plain(index === pointers.length - 1 ? ' and ' : '; ')]),
    ...mappedRef(mapping, pointer),
  ]);
}

/** Every constant a mapping writes, as its author wrote it, in the mapping's order: each goes wherever the whole record does. */
function constantsOf(node: unknown): unknown[] {
  if (isReference(node)) return [];
  if (Array.isArray(node)) return node.flatMap(constantsOf);
  if (isObject(node)) return Object.values(node).flatMap(constantsOf);
  return [node];
}

/** The whole mapped record, as a webhook or the live stream gets it: the message's fields and the rule's own text. */
function wholeRecord(mapping: unknown, fields: RulePart[]): RulePart[] {
  const constants = constantsOf(isObject(mapping) ? mapping : {});
  if (constants.length === 0) return fields;
  return [
    ...fields,
    plain(constants.length === 1 ? ', with the workflow’s own text ' : ', with the workflow’s own texts '),
    ...constants.flatMap((constant, index) => [...(index === 0 ? [] : [plain(', ')]), authored(written(constant))]),
    plain(','),
  ];
}

/** A Linear slot's mapped field, as the event service reads it (`slotPointer`): `from.address` is `/from/address`. */
const SLOT = /\{\{\s*([A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)\s*\}\}/gu;

/** Where a model part's provider sends its fields (`ANALYSE_ROUTES`): the two a context part may name. */
const MODEL_ROUTES: Readonly<Record<string, string>> = {
  openrouter: 'OpenRouter (openrouter.ai)',
  anthropic: 'Anthropic (api.anthropic.com)',
};

/** Who a hosted judge's provider is, and its host: the judge's document binds both (J1). */
const HOSTED_ROUTES: Readonly<Record<string, string>> = {
  openrouter: 'OpenRouter (openrouter.ai)',
  typesafe: 'TypeSafe (api.typesafe.ai)',
  vercel: 'Vercel AI Gateway (ai-gateway.vercel.sh)',
  openai: 'OpenAI (api.openai.com)',
  // The person's own subscriptions (owner decision 2026-11-18): the program on this Mac, and whose plan it uses.
  claude: 'Anthropic, through Claude Code on this Mac, on your Claude plan',
  codex: 'OpenAI, through Codex on this Mac, on your ChatGPT plan',
};

/** The company a gateway passes a model's request to, read from the model's own id. */
const MODEL_MAKERS: Readonly<Record<string, string>> = { perplexity: 'Perplexity', upstage: 'Upstage' };

/** Where a hosted judge sends its fields, in words: its provider, and the company a gateway passes them to. */
function hostedRoute(judge: JsonObject): string {
  const route = HOSTED_ROUTES[String(judge.provider)];
  if (route === undefined) return 'the judge’s provider';
  if (judge.provider === judge.kind) return route;
  const maker = judge.kind === 'typesafe' ? 'TypeSafe' : MODEL_MAKERS[String(judge.model).split('/')[0] ?? ''];
  return maker === undefined ? route : `${route}, which passes it to ${maker}`;
}

/** A judge a workflow asks, and every field it is given, wherever in the workflow it is asked. */
interface AskedJudge {
  readonly judge: JsonObject;
  readonly inputs: readonly string[];
}

const textsIn = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((each): each is string => typeof each === 'string') : [];

/**
 * Every judge a workflow asks, each once: the gate's own in `agentic`, then each judge step's and route step's in its
 * flow, as `flowJudgeDocuments` lists them for the event service.
 */
export function judgesAsked(rule: JsonObject): readonly AskedJudge[] {
  const found: { judge: unknown; inputs: unknown }[] = [];
  if (isObject(rule.agentic)) found.push({ judge: rule.agentic.judge, inputs: rule.agentic.inputs });
  const steps = isObject(rule.flow) && isObject(rule.flow.steps) ? rule.flow.steps : {};
  for (const id of Object.keys(steps).sort()) {
    const step = steps[id];
    if (!isObject(step)) continue;
    if (step.kind === 'judge' && isObject(step.ask)) found.push({ judge: step.ask.judge, inputs: step.ask.inputs });
    if (step.kind === 'route' && isObject(step.judge))
      found.push({ judge: step.judge.judge, inputs: step.judge.inputs ?? step.inputs });
  }
  const asked = new Map<string, { judge: JsonObject; inputs: string[] }>();
  for (const { judge, inputs } of found) {
    if (!isObject(judge)) continue;
    const key = `${String(judge.judgeId)}@${String(judge.version)}`;
    const entry = asked.get(key) ?? { judge, inputs: [] };
    entry.inputs = [...new Set([...entry.inputs, ...textsIn(inputs)])];
    asked.set(key, entry);
  }
  return [...asked.values()];
}

/** The kinds of judge that run on this Mac: all a workflow's judges may be and have nothing leave it. */
const STAYS_HERE: ReadonlySet<unknown> = new Set(['local-endpoint', 'laya']);

/** Whether a workflow asks a judge that sends anything off this Mac. */
export function asksHostedJudge(rule: JsonObject): boolean {
  return judgesAsked(rule).some(({ judge }) => !STAYS_HERE.has(judge.kind));
}

/**
 * What one judge's asking takes off this Mac: the fields and where they go, then what is kept there, from the event
 * service's own `judge routes`. Without that list the lines still say where the fields go, and that the rest is unread.
 */
function judgeLines({ judge, inputs }: AskedJudge, routes: readonly JudgeRouteRow[] | null): RulePart[][] {
  if (judge.kind !== 'typesafe' && judge.kind !== 'decision-model')
    return [[plain('A judge the app cannot describe, as written: '), authored(written(judge))]];
  const row = routes?.find((each) => each.provider === judge.provider && each.model === judge.model);
  const keeps = row === undefined ? [] : row.keeps;
  return [
    [plain('To judge them: '), ...fieldList(inputs), plain(` of matching mail go to ${hostedRoute(judge)}.`)],
    ...(row === undefined
      ? [[plain('What is kept there could not be read. That company’s own terms apply.')]]
      : keeps.map((line) => [plain(line)])),
  ];
}

/**
 * "What leaves this Mac": each place a match's fields go, with which fields; or that nothing leaves it. Read from the
 * activation's own preview, so it says what the approval binds, not what the editor meant. As the terminal's preview
 * does (`renderB3ApprovalPreviewV1`), it says all a session target is given — whether one is started, what happens
 * while it is busy, every context part and the instruction it is told last — and all a Linear issue carries: its team,
 * title and description, labels and assignee. Whatever an author wrote is author text; a part the app cannot read is
 * shown as written, never left out. It names every judge the workflow asks, in `agentic` and in its flow, so "Nothing
 * leaves" is said only when nothing does.
 */
export function whatLeaves(rule: JsonObject, routes: readonly JudgeRouteRow[] | null = null): RulePart[][] {
  const lines: RulePart[][] = [];
  const kept = mappedFields(rule.mapping);
  for (const asked of judgesAsked(rule))
    if (!STAYS_HERE.has(asked.judge.kind)) lines.push(...judgeLines(asked, routes));
  for (const target of targetsIn(rule)) {
    const fields = fieldList(kept);
    switch (target.kind) {
      case 'dry-run':
      case 'queue':
        break;
      case 'webhook':
        lines.push(...webhookLines(target, wholeRecord(rule.mapping, fields)));
        break;
      case 'sse':
        lines.push([...wholeRecord(rule.mapping, fields), plain(' go to the apps that subscribe to the live stream.')]);
        break;
      case 'linear':
        lines.push(...linearLines(target, rule.mapping));
        break;
      case 'session':
        lines.push(...sessionLines(target, fields, rule.mapping));
        break;
      default:
        lines.push([plain('A target the app cannot describe, as written: '), authored(written(target))]);
        break;
    }
  }
  return lines.length === 0 ? [[plain('Nothing leaves this Mac.')]] : lines;
}

/** A value as its author wrote it: a string itself, anything else its JSON. */
function written(value: unknown): string {
  return typeof value === 'string' ? value : (JSON.stringify(value) ?? String(value));
}

/** The fields of a target the review has words for; any other is shown as written. */
const SESSION_FIELDS = [
  'targetId',
  'version',
  'kind',
  'find',
  'ifNone',
  'provider',
  'mode',
  'ifBusy',
  'context',
  'instruction',
];
const LINEAR_FIELDS = ['targetId', 'version', 'kind', 'team', 'title', 'description', 'labels', 'assignee'];

function otherFields(target: JsonObject, known: readonly string[]): RulePart[][] {
  const others = Object.keys(target).filter((key) => !known.includes(key));
  return others.map((key) => [plain(`It also carries ${key}, as written: `), authored(written(target[key]))]);
}

/** What a model writes for a part, asked by its author, from which fields, through which provider. */
function generated(
  mapping: unknown,
  part: { provider: string; model: string; instruction: string; from: string[] },
): RulePart[] {
  return [
    plain('what '),
    authored(part.model || 'a model'),
    plain(' writes, asked '),
    authored(part.instruction),
    plain(' — it is sent '),
    ...mappedList(mapping, part.from),
    plain(' through '),
    ...(MODEL_ROUTES[part.provider] === undefined
      ? [authored(part.provider || '(no provider)')]
      : [plain(MODEL_ROUTES[part.provider] as string)]),
    plain(', on your own key'),
  ];
}

/**
 * What the session's own conversation keeps, as the terminal's preview says it (`sessionDisclosure`; native sessions
 * design 2026-11-21 §2): outside Agent Comms' retention.
 */
function kept(provider: 'claude' | 'codex'): string {
  const name = provider === 'codex' ? 'Codex' : 'Claude Code';
  return `${name} keeps what the session is given, the sender's words included, in the session's own conversation on this Mac, until you delete it or ${name}'s own cleanup removes it; Agent Comms' retention does not reach it.`;
}

/** What a session Agent Comms starts for a folder target may do (native sessions design 2026-11-21 §7.1). */
const NATIVE_MODE_WORDS: Readonly<Record<'manual' | 'acceptEdits' | 'plan', string>> = {
  plan: 'it only reads, and changes nothing',
  manual: 'it only reads: whatever it would ask you first is refused, and listed when its turn ends',
  acceptEdits: 'it may change files in that worktree',
};

/**
 * A workflow's session target, the session its steps found or started (`find: { flow: true }`), now a native session
 * (design 2026-11-21 §9.2, board `native-sessions.html` `#approve`): Claude Code's row, on this Mac, given its context
 * through Agent Comms. Claude Stream's journal is not used, and the steps, not the target, decide when one starts; what
 * the session it starts may do is the approval view's own part, The session it starts.
 */
function flowSessionLines(target: JsonObject, mapping: unknown): RulePart[][] {
  const session = sessionView(target);
  if (session === null) return [];
  const lines: RulePart[][] = [
    [
      plain(
        `${session.provider === 'codex' ? 'Codex' : 'Claude Code'} on this Mac: the context below, read through Agent Comms, in the session the steps found or started.`,
      ),
    ],
    [
      plain(
        session.ifBusy === 'queue'
          ? 'While the session is busy, the match waits for it, and goes when its turn ends.'
          : 'While the session is busy, the match waits for you.',
      ),
    ],
  ];
  lines.push(...contextLines(target, mapping));
  if (session.instruction !== null) lines.push([plain('It is told last: '), authored(session.instruction)]);
  lines.push(...otherFields(target, SESSION_FIELDS));
  return lines;
}

/** A session target's context parts, each in words: what it is given. */
function contextLines(target: JsonObject, mapping: unknown): RulePart[][] {
  const lines: RulePart[][] = [];
  const parts = Array.isArray(target.context) ? target.context : [];
  parts.forEach((raw, index) => {
    const label = plain(`Context part ${index + 1}: `);
    const part = contextPart(raw);
    if (part === null) lines.push([label, plain('as written, '), authored(written(raw))]);
    else if (part.kind === 'fields') lines.push([label, ...mappedList(mapping, part.fields), plain('.')]);
    else if (part.kind === 'text') lines.push([label, plain('the fixed text '), authored(part.text)]);
    else if (part.kind === 'file')
      lines.push([
        label,
        plain('the file '),
        authored(part.path),
        plain(', read when the match is passed on (at most 64 KB).'),
      ]);
    else lines.push([label, ...generated(mapping, part), plain('.')]);
  });
  return lines;
}

function sessionLines(target: JsonObject, fields: RulePart[], mapping: unknown): RulePart[][] {
  if (isObject(target.find) && target.find.flow === true) return flowSessionLines(target, mapping);
  const session = sessionView(target);
  if (session === null) return [];
  if (session.windowOnly)
    return [
      [
        ...fields,
        plain(' wake the agent session bound to lane '),
        authored(session.where),
        plain(', which reads them.'),
      ],
      [plain(kept(session.provider))],
    ];
  const who = session.provider === 'codex' ? 'a Codex session' : 'a Claude Code session';
  // A folder target that starts one is a native session's (design 2026-11-21 §5.1): in a fresh worktree of its project.
  const native = session.findBy === 'folder' && session.ifNone === 'start';
  const lines: RulePart[][] = [
    native
      ? [
          ...fields,
          plain(` and the context below go to ${who} in a fresh worktree of the project `),
          authored(session.where),
          plain(` is in, on this Mac: ${NATIVE_MODE_WORDS[session.mode]}.`),
        ]
      : [
          ...fields,
          plain(` and the context below go to ${who} `),
          ...(session.findBy === 'lane'
            ? [plain('bound to lane '), authored(session.where)]
            : [plain('in '), authored(session.where)]),
          plain(`, a coding agent there, which may act: ${SESSION_MODE_WORDS[session.mode]}.`),
        ],
    [plain(kept(session.provider))],
    [
      plain(
        native
          ? 'A session it started takes a later match of the same thread from the same verified sender; any other match starts a new one.'
          : session.findBy === 'lane'
            ? 'The match is a lane item in that lane, which the session bound to it reads.'
            : 'If there is no such session, the match is left in the Queue.',
      ),
    ],
    [
      plain(
        session.ifBusy === 'queue'
          ? `While the session is busy, the match waits for it, and goes when its ${native ? 'turn' : 'run'} ends.`
          : native
            ? 'While the session is busy, the match waits for you.'
            : 'While the session is busy, the match is left in the Queue.',
      ),
    ],
  ];
  lines.push(...contextLines(target, mapping));
  if (session.instruction !== null) lines.push([plain('It is told last: '), authored(session.instruction)]);
  lines.push(...otherFields(target, SESSION_FIELDS));
  return lines;
}

/**
 * A Linear title or description, as its author wrote it, and what fills each slot. In the description every slot's
 * value — the message's, and a constant the rule maps — is quoted as text in a code block, never Markdown, so none can
 * link or mention anything (`renderLinearIssue`, `outsideBlock`); in the title each is one line of plain text.
 */
function templateLine(name: string, raw: unknown, mapping: unknown, description: boolean): RulePart[] {
  const template = templateOf(raw);
  if (template === null) return [plain(`${name}, as written: `), authored(written(raw))];
  if (template.kind !== 'text') return [plain(`${name} is `), ...generated(mapping, template), plain('.')];
  const slots = [
    ...new Set([...template.text.matchAll(SLOT)].flatMap((match) => (match[1] === undefined ? [] : [match[1]]))),
  ];
  return [
    plain(`${name}: `),
    authored(template.text),
    ...slots.flatMap((slot, index) => {
      const ref = mappedRef(mapping, `/${slot.split('.').join('/')}`);
      return [
        plain(index === 0 ? ', where ' : '; '),
        authored(`{{${slot}}}`),
        plain(' is '),
        ...ref,
        ...(description ? [plain(', quoted in the issue as text, never as Markdown')] : []),
      ];
    }),
  ];
}

function linearLines(target: JsonObject, mapping: unknown): RulePart[][] {
  const linear = linearView(target);
  if (linear === null) return [];
  const lines: RulePart[][] = [
    [
      // The issue is made in the team the id names; the key is the author's too, and nothing checks the two agree.
      plain('An issue is added in Linear (api.linear.app), with your Linear key, in team '),
      authored(linear.teamKey || '(no key)'),
      plain(', id '),
      authored(linear.teamId || '(no id)'),
      plain('.'),
    ],
    templateLine('Its title', target.title, mapping, false),
    templateLine('Its description', target.description ?? { text: '' }, mapping, true),
  ];
  const labels = linear.labels;
  if (labels === null) lines.push([plain('Its labels, as written: '), authored(written(target.labels))]);
  else if (labels.length === 0) lines.push([plain('It has no labels.')]);
  else
    lines.push([
      plain(labels.length === 1 ? 'Its label: ' : 'Its labels: '),
      ...labels.flatMap((label, index) => [
        ...(index === 0 ? [] : [plain('; ')]),
        authored(label.name),
        plain(', id '),
        authored(label.id),
      ]),
    ]);
  const assignee = target.assignee;
  if (assignee === null) lines.push([plain('It is assigned to nobody.')]);
  else if (assignee === 'me') lines.push([plain("It is assigned to the Linear key's own user.")]);
  else if (isObject(assignee) && typeof assignee.id === 'string' && Object.keys(assignee).length === 1)
    lines.push([plain('It is assigned to the Linear user '), authored(assignee.id), plain('.')]);
  else lines.push([plain('Its assignee, as written: '), authored(written(assignee))]);
  lines.push(...otherFields(target, LINEAR_FIELDS));
  return lines;
}

const WEBHOOK_FIELDS = [
  'targetId',
  'version',
  'kind',
  'url',
  'approvedAddressSet',
  'signing',
  'ordering',
  'retryLimit',
  'representation',
];

/**
 * A webhook target (`webhook-target.ts`): its whole address — scheme, host, port and path, as the author wrote it; for
 * a secret one, the part that is not secret and its fingerprint — the addresses it may reach, and whether the sender's
 * words go inside the untrusted-content envelope or, in the plain format, as they are.
 */
function webhookLines(target: JsonObject, record: RulePart[]): RulePart[][] {
  const url = isObject(target.url) ? target.url : null;
  const lines: RulePart[][] = [];
  if (url?.kind === 'plain' && typeof url.value === 'string')
    lines.push([...record, plain(' go to the webhook at '), authored(url.value), plain('.')]);
  else if (
    url?.kind === 'secret' &&
    typeof url.scheme === 'string' &&
    typeof url.host === 'string' &&
    typeof url.port === 'number'
  ) {
    const host = url.host.includes(':') ? `[${url.host}]` : url.host;
    lines.push([
      ...record,
      plain(' go to the webhook at '),
      authored(`${url.scheme}://${host}:${url.port}`),
      plain(', the rest of its address kept secret, its fingerprint '),
      authored(typeof url.sha256 === 'string' ? url.sha256 : '(none)'),
      plain('.'),
    ]);
  } else
    lines.push([...record, plain(' go to a webhook whose address is, as written: '), authored(written(target.url))]);
  if (Array.isArray(target.approvedAddressSet) && target.approvedAddressSet.length > 0)
    lines.push([
      plain('It may reach only '),
      ...target.approvedAddressSet.flatMap((address, index) => [
        ...(index === 0 ? [] : [plain(', ')]),
        authored(written(address)),
      ]),
      plain('.'),
    ]);
  if (target.representation === 'plain')
    lines.push([
      plain(
        "The webhook's format is plain: the sender's words go as they are, without the untrusted-content envelope that marks them as the sender's.",
      ),
    ]);
  else if (target.representation === 'enveloped')
    lines.push([
      plain("The webhook gets the sender's words inside the untrusted-content envelope, marked as the sender's."),
    ]);
  else lines.push([plain("The webhook's format, as written: "), authored(written(target.representation))]);
  lines.push(...otherFields(target, WEBHOOK_FIELDS));
  return lines;
}
