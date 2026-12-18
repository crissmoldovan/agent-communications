/**
 * The canvas as pure functions of the workflow (workflows design W20, §11.3): the document is the one thing the
 * designer holds, and every change the canvas makes is a function from the old document to a new one — a step dropped,
 * an arrow drawn, a step deleted, an event ticked. Where the boxes sit is kept apart, by workflow id and box id: a drag
 * changes the kept positions and never a byte of the document, so moving a box makes no new version.
 *
 * A workflow with a `flow` is drawn as that flow; a straight line, which has none, as the graph `flowOf` derives,
 * without writing it (W2). Its first change that the straight line cannot say — a step dropped, an arrow drawn, an event
 * ticked — writes the flow, so that version is a workflow with a flow, approved like any other.
 *
 * Tolerant of a draft: a step with a field missing, an arrow to nothing, an empty start are drawn as they are, and
 * `checkFlow` says what is wrong; nothing here throws on a document a person is still editing.
 */
import type { Edge, Node } from '@xyflow/react';
import { fieldName, type RulePart } from '../events-rules.ts';
import { canonical, copyOf, isObject, type Json, type JsonObject, targetsIn } from '../rule-editor/model.ts';
import type { StepMark } from './compare.ts';
import { DELIVER_TITLES, FIND_TITLES, GATE_TITLES, outcomeWords, STEP_TITLES, WAIT_TITLES, wireWords } from './copy.ts';
import {
  connectionAllowed,
  cycleStep,
  describeStep,
  FLOW_BOUNDS,
  type FlowDocumentV1,
  type FlowStep,
  flowOf,
  outcomesOf,
  STEP_KINDS,
  type StepId,
  type StepKind,
} from './flow.ts';
import {
  boxHeight,
  boxWidth,
  type LayoutDirection,
  layout,
  NODE_HEIGHT,
  NODE_WIDTH,
  type Point,
  type Positions,
  titleLines,
} from './layout.ts';

export type { Point, Positions } from './layout.ts';

/** The gate's boxes, by id: never a step id, which has no `:`. */
export const GATE = {
  trigger: 'gate:trigger',
  condition: 'gate:condition',
  judge: 'gate:judge',
  keep: 'gate:keep',
} as const;
export type GatePart = keyof typeof GATE;

/** A step's handle that adds a branch to a split. */
export const BRANCHES = 'branches';

/** Where a box takes its arrows in, and where the gate's boxes send theirs out. */
export const IN = 'in';
export const OUT = 'out';

/** A tone of `NodeCard`: what starts it, what stays in Agent Comms, and what acts outside it. */
export type BoxTone = 'input' | 'processing' | 'output';

/** One of a step's outcomes, as its box draws it: wired to a step, or a "Stops" mark where nothing is. */
export interface HandleView {
  readonly id: string;
  readonly words: string;
  readonly wired: boolean;
  readonly stops: boolean;
}

export interface StepBox extends Record<string, unknown> {
  readonly role: 'step';
  readonly stepId: StepId;
  readonly kind: StepKind | null;
  readonly title: string;
  /** What the step does, in `describeStep`'s words (round 3 §1.9): the box's title, its id small beneath. */
  readonly sentence: readonly RulePart[];
  /** The author's label, their text. */
  readonly label: string | null;
  readonly tone: BoxTone;
  readonly handles: readonly HandleView[];
  /** How many events are ticked: the mark a step that emits shows. */
  readonly emits: number;
  /** How many things `checkFlow` and the designer's checks found wrong with it. */
  readonly problems: number;
  /** Whether the flow starts here. */
  readonly entry: boolean;
  /** Whether a try (`workflow test`) took this step: its box is drawn live. */
  readonly lit: boolean;
  /** What the split canvas marks on it (0.37 round 3 §1.1): new or changed, being decided, asked about, shown, its place on a case's path. */
  readonly mark: StepMark;
  /**
   * Which way the flow reads: down, the default, a box's arrow in is on its top and its outcomes sit side by side along
   * its foot, each handle under its words; across, its arrow in is on its left and each outcome is a row, its handle on
   * the right.
   */
  readonly direction?: LayoutDirection;
}

const UNMARKED: StepMark = { change: null, undecided: false, asked: false, shown: false, n: null };

export interface GateBox extends Record<string, unknown> {
  readonly role: 'gate';
  readonly part: GatePart;
  readonly title: string;
  readonly tone: BoxTone;
  /** Whether its arrow out goes anywhere: the keep box's goes to the flow's start. */
  readonly wired: boolean;
  /** Which way the flow reads: its arrows in and out on its top and bottom when down, the default; else left and right. */
  readonly direction?: LayoutDirection;
}

export type CanvasNode = Node<StepBox, 'step'> | Node<GateBox, 'gate'>;

export interface WireData extends Record<string, unknown> {
  live?: boolean;
  muted?: boolean;
  tone?: 'accent' | 'ok' | 'busy' | 'warn' | 'danger' | 'info';
}
export type CanvasEdge = Edge<WireData, 'signal'>;

type Steps = Record<StepId, JsonObject>;

const STEP_ID = /^[a-z][a-z0-9-]{0,31}$/;

/** The kinds that reach outside Agent Comms: drawn as outputs, and listed when the person approves. */
const ACTS: ReadonlySet<string> = new Set(['deliver', 'start-session', 'worktree', 'raise']);

const isKind = (value: unknown): value is StepKind => (STEP_KINDS as readonly unknown[]).includes(value);

/** The document's targets, by `<id>@<version>`, to their kind. */
export function targetKinds(document: JsonObject): Record<string, string> {
  const kinds: Record<string, string> = {};
  for (const target of targetsIn(document))
    if (typeof target.targetId === 'string' && typeof target.version === 'number' && typeof target.kind === 'string')
      Object.defineProperty(kinds, `${target.targetId}@${target.version}`, {
        value: target.kind,
        enumerable: true,
        writable: true,
        configurable: true,
      });
  return kinds;
}

/** The target a deliver step names, from the document's `targets`; null when it names none there. */
export function targetOf(document: JsonObject, step: Json | undefined): JsonObject | null {
  if (!isObject(step) || !isObject(step.target)) return null;
  const { targetId, version } = step.target;
  return targetsIn(document).find((target) => target.targetId === targetId && target.version === version) ?? null;
}

/**
 * The flow the canvas draws: the document's own (`derived: false`), or the straight line's, derived (`derived: true`).
 * Never written into the document.
 */
export function flowOfDocument(document: JsonObject): { flow: FlowDocumentV1; derived: boolean } {
  const targets = targetsIn(document).map((target) => ({
    targetId: typeof target.targetId === 'string' ? target.targetId : '',
    version: typeof target.version === 'number' ? target.version : 0,
    kind: typeof target.kind === 'string' ? target.kind : '',
  }));
  return isObject(document.flow)
    ? flowOf({ targets, flow: document.flow as unknown as FlowDocumentV1 })
    : flowOf({ targets });
}

/** A copy of the document with a flow of its own to change: its flow, or the straight line's, written out. */
function editable(document: JsonObject): { next: JsonObject; flow: JsonObject; steps: Steps } {
  const next = copyOf(document);
  const flow = isObject(next.flow)
    ? next.flow
    : (JSON.parse(JSON.stringify(flowOfDocument(document).flow)) as JsonObject);
  if (!isObject(flow.steps)) flow.steps = {};
  next.flow = flow;
  return { next, flow, steps: flow.steps as Steps };
}

/**
 * `document` as a straight line again when its flow is exactly the one `flowOf` derives for it — a step dropped and
 * deleted, an event ticked and unticked — so undoing a change on a straight line leaves its bytes as they were (W2).
 */
function settled(document: JsonObject): JsonObject {
  if (!isObject(document.flow)) return document;
  const { flow: _flow, ...line } = document;
  return canonical(flowOfDocument(line).flow) === canonical(document.flow) ? line : document;
}

const stepsOf = (flow: FlowDocumentV1): Readonly<Record<string, unknown>> =>
  isObject(flow.steps as unknown) ? (flow.steps as unknown as Record<string, unknown>) : {};

const arrowsOf = (step: JsonObject): Record<string, Json> => (isObject(step.next) ? step.next : {});

/** What a step is called on its box: its kind's name, a deliver step by its target, a find and a wait by their place. */
export function stepTitle(document: JsonObject, step: Json | undefined): string {
  if (!isObject(step) || !isKind(step.kind)) return 'A step';
  switch (step.kind) {
    case 'deliver': {
      const target = targetOf(document, step);
      const kind = typeof target?.kind === 'string' ? target.kind : '';
      if (kind === 'linear-change' && target !== null) {
        const state = isObject(target.state) ? target.state.type : null;
        if (state === 'completed' || state === 'canceled') return DELIVER_TITLES['linear-close'] as string;
        const only = Object.keys(target).filter((key) => !['targetId', 'version', 'kind', 'team'].includes(key));
        return (
          only.length === 1 && only[0] === 'comment'
            ? DELIVER_TITLES['linear-comment']
            : DELIVER_TITLES['linear-update']
        ) as string;
      }
      return DELIVER_TITLES[kind] ?? STEP_TITLES.deliver;
    }
    case 'find-session':
      if (isObject(step.in) && step.in.thread === true) return FIND_TITLES.thread;
      return step.only === 'idle' ? FIND_TITLES.idle : STEP_TITLES['find-session'];
    case 'wait': {
      const waitsFor = isObject(step.for) ? Object.keys(step.for)[0] : undefined;
      return waitsFor === 'turnEnd' || waitsFor === 'sessionIdle' || waitsFor === 'time'
        ? WAIT_TITLES[waitsFor]
        : STEP_TITLES.wait;
    }
    default:
      return STEP_TITLES[step.kind];
  }
}

/**
 * One step in plain words (0.37 round 3 §1.9): `describeStep`'s sentence — the event service's own words for the step,
 * as its approval says it — so the canvas, Describe it's questions and the test cases name a step alike. A draft
 * the person or a model is still writing can hold a step `describeStep` cannot say yet (a judge with no question, a
 * condition half typed): it is then its kind's name, and a step the flow does not hold is its id.
 */
export function stepSentence(document: JsonObject, stepId: string): RulePart[] {
  const { flow } = flowOfDocument(document);
  const step = stepsOf(flow)[stepId];
  if (!isObject(step)) return [{ text: stepId, kind: 'value' }];
  try {
    const rule = { ...document, targets: targetsIn(document), flow } as unknown as Parameters<typeof describeStep>[0];
    const parts = describeStep(rule, stepId);
    // A field the draft leaves out comes out as no text, or as "undefined" or "NaN" in the module's own words: the
    // kind's name says more than that.
    const unsaid = (part: RulePart) =>
      typeof part.text !== 'string' || (part.kind === 'plain' && /\b(?:undefined|NaN)\b/.test(part.text));
    if (parts.some(unsaid)) throw new Error('unsaid');
    // A field the event catalogue gives no label comes out as its pointer ("check whether /author/userId is …"): the
    // fields messages most often carry are named in words here, as the workflow's page names them (owner feedback
    // 2026-10-30).
    return inWords(
      document,
      parts.map((part) => {
        const name = part.kind === 'plain' ? null : fieldName(part.text);
        return name === null ? part : { text: name, kind: 'plain' };
      }),
    );
  } catch {
    return [{ text: stepTitle(document, step as JsonObject), kind: 'plain' }];
  }
}

/** A template's field of a step's output, in words: what `{{steps.<id>.<field>}}` stands for. */
const OUTPUT_WORDS: Readonly<Record<string, string>> = {
  project: 'the project',
  projectName: 'the project',
  identifier: 'the issue',
  url: 'the issue’s link',
  summary: 'the session’s summary',
  branch: 'the branch',
  path: 'the worktree',
  teamKey: 'the team',
};

/** The pointer a mapping's key path names (`author.name` → `/author/name`), or null where the mapping has none. */
function mappedPointer(document: JsonObject, path: string): string | null {
  let at: Json | undefined = document.mapping;
  for (const key of path.split('.')) at = isObject(at) ? at[key] : undefined;
  return isObject(at) && typeof at.$path === 'string' ? at.$path : null;
}

/** One part of a template held in its slot's own words: the slot's words in a sentence, and its name on a chip. */
interface SlotWords {
  /** In a sentence: "the author's name", "the project from Which project?". */
  readonly words: string;
  /** On a chip: "Author's name", "Project". */
  readonly name: string;
}

const capital = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);
const bare = (words: string) => capital(words.replace(/^the /u, ''));

/** A template's slot (`author.name`, `steps.route.project`, `run`) in words; null for one the app cannot read. */
function slotWords(document: JsonObject, inner: string): SlotWords | null {
  if (inner === 'run') return { words: 'the run', name: 'The run' };
  const output = /^steps\.([^.]+)\.([^.]+)$/u.exec(inner);
  if (output !== null) {
    const [, stepId = '', field = ''] = output;
    const step = stepsOf(flowOfDocument(document).flow)[stepId];
    if (!isObject(step as Json)) return null;
    const what = OUTPUT_WORDS[field] ?? field;
    return { words: `${what} from ${stepTitle(document, step as JsonObject)}`, name: bare(what) };
  }
  const pointer = mappedPointer(document, inner);
  const name = pointer === null ? null : fieldName(pointer);
  return name === null ? null : { words: name, name: bare(name) };
}

/** A template's slot syntax: `{{ … }}`, as the event service reads it. */
const SLOT = /\{\{\s*([^{}]+?)\s*\}\}/gu;

/** One part of a template: text as its author wrote it, or a slot as written, with its words. */
export type TemplatePart =
  | { readonly kind: 'text'; readonly text: string }
  | {
      readonly kind: 'slot';
      /** The slot exactly as the template holds it, `{{…}}` and all: what is written back. */
      readonly raw: string;
      /** Its name on a chip (W1: never its `{{…}}`); the slot's own words where the app cannot name it. */
      readonly name: string;
      /** Its words in a sentence, for a tooltip; null where the app cannot say them. */
      readonly words: string | null;
    };

/**
 * A template in parts (screens rework, W1, board `designer.html`: "Sender's name asks about Project"): its text, and each
 * slot as a part of its own with its name, so a field can show it as a chip and write the template back unchanged.
 */
export function templateParts(document: JsonObject, text: string): TemplatePart[] {
  const parts: TemplatePart[] = [];
  let at = 0;
  for (const found of text.matchAll(SLOT)) {
    const start = found.index ?? 0;
    if (start > at) parts.push({ kind: 'text', text: text.slice(at, start) });
    const inner = found[1] ?? '';
    const said = slotWords(document, inner);
    parts.push({ kind: 'slot', raw: found[0], name: said?.name ?? inner, words: said?.words ?? null });
    at = start + found[0].length;
  }
  if (at < text.length) parts.push({ kind: 'text', text: text.slice(at) });
  return parts;
}

/**
 * A template written into a step (a title, a notice, a branch) in words (screens rework, W1: no `{{templates}}`): a
 * mapped field by its name ("the author's name"), a step's output by what it is and the step's title ("the project
 * Which project? chose"), the run as "the run". One the app cannot read is left as the author wrote it.
 */
export function templateWords(document: JsonObject, text: string): string {
  return text.replace(SLOT, (whole, inner: string) => slotWords(document, inner)?.words ?? whole);
}

/** The outputs a template may name, by the kind of step that gives them (`{{steps.<id>.<field>}}`). */
const OUTPUTS_OF: Readonly<Record<string, readonly string[]>> = {
  route: ['project'],
  // Which team?'s team, by its key (§6.1): never a Linear name.
  team: ['teamKey'],
  'linear-issue': ['identifier', 'url'],
  turnEnd: ['summary'],
  worktree: ['branch', 'path'],
};

/** The mapping's key paths that name a field (`author.name`), in the mapping's order. */
function mappedKeys(document: JsonObject): string[] {
  const found: string[] = [];
  const walk = (node: Json | undefined, path: readonly string[]) => {
    if (!isObject(node)) return;
    if (typeof node.$path === 'string') {
      found.push(path.join('.'));
      return;
    }
    for (const [key, child] of Object.entries(node)) walk(child, [...path, key]);
  };
  walk(document.mapping, []);
  return found;
}

/**
 * What + Insert offers a template (board `designer.html`): each field the workflow keeps, by its name, and each output a
 * step of it gives — the project Which project? chose, the issue a Linear step made, a session's summary, a worktree's
 * branch — named and told apart by the step's title. Each is the slot it writes, `{{…}}`, and its words.
 */
export function templateSlots(
  document: JsonObject,
): { readonly raw: string; readonly name: string; readonly words: string }[] {
  const fields = mappedKeys(document).flatMap((key) => {
    const said = slotWords(document, key);
    return said === null ? [] : [{ raw: `{{${key}}}`, name: said.name, words: said.words }];
  });
  // A straight line has no steps of its own to name: only the fields it keeps.
  if (!isObject(document.flow)) return fields;
  const steps = stepsOf(flowOfDocument(document).flow);
  const outputs = Object.entries(steps).flatMap(([id, step]) => {
    if (!isObject(step as Json)) return [];
    const each = step as JsonObject;
    const kind =
      each.kind === 'route'
        ? 'route'
        : each.kind === 'team'
          ? 'team'
          : each.kind === 'worktree'
            ? 'worktree'
            : each.kind === 'wait' && isObject(each.for) && typeof each.for.turnEnd === 'string'
              ? 'turnEnd'
              : each.kind === 'deliver' && targetOf(document, each)?.kind === 'linear'
                ? 'linear-issue'
                : null;
    return (kind === null ? [] : (OUTPUTS_OF[kind] ?? [])).flatMap((field) => {
      const said = slotWords(document, `steps.${id}.${field}`);
      return said === null ? [] : [{ raw: `{{steps.${id}.${field}}}`, name: said.name, words: said.words }];
    });
  });
  return [...fields, ...outputs];
}

/**
 * A sentence in the person's words (screens rework, W1): a step named by its id is named by its title, and a template
 * it quotes is said in words (`templateWords`). What the author wrote stays theirs, still marked as theirs.
 */
export function inWords(document: JsonObject, parts: readonly RulePart[]): RulePart[] {
  const steps = stepsOf(flowOfDocument(document).flow);
  return parts.map((part) => {
    if (part.kind === 'value' && Object.hasOwn(steps, part.text))
      return { text: stepTitle(document, steps[part.text] as JsonObject), kind: 'value' };
    return part.text.includes('{{') ? { ...part, text: templateWords(document, part.text) } : part;
  });
}

/** A sentence's parts as one string: for a name a control reads aloud, or an option of a list. */
export function partsText(parts: readonly RulePart[]): string {
  return parts.map((part) => part.text).join('');
}

/**
 * An outcome as its wire says it: a Which team? step's team by its key (design 2026-11-22-describe-linear §6.1, board
 * `team`: "ACME", "CLI"), any other in its words.
 */
export function stepOutcomeWords(step: Json | undefined, outcome: string): string {
  if (isObject(step) && step.kind === 'team' && Array.isArray(step.candidates)) {
    const candidate = step.candidates.find((each) => isObject(each) && each.outcome === outcome);
    if (isObject(candidate) && isObject(candidate.team) && typeof candidate.team.key === 'string')
      return candidate.team.key;
  }
  return wireWords(outcome);
}

/** A step's handles: one per outcome it can have and `otherwise`, or a split's one for its branches. */
function handlesOf(step: JsonObject, steps: Readonly<Record<string, unknown>>): HandleView[] {
  const reaches = (to: Json | undefined) => typeof to === 'string' && to !== 'end' && Object.hasOwn(steps, to);
  if (step.kind === 'split') {
    const branches = Array.isArray(step.branches) ? step.branches : [];
    return [{ id: BRANCHES, words: outcomeWords(BRANCHES), wired: branches.some(reaches), stops: false }];
  }
  const arrows = arrowsOf(step);
  const covered = reaches(arrows.otherwise);
  const outcomes = isKind(step.kind) ? outcomesOf(step as unknown as FlowStep) : [];
  const handles: HandleView[] = outcomes.map((outcome) => {
    const own = Object.hasOwn(arrows, outcome) ? arrows[outcome] : undefined;
    const wired = reaches(own);
    return { id: outcome, words: stepOutcomeWords(step, outcome), wired, stops: !wired && (own === 'end' || !covered) };
  });
  handles.push({ id: 'otherwise', words: outcomeWords('otherwise'), wired: covered, stops: false });
  return handles;
}

/** The gate's boxes the document has: its trigger, its condition, its judge when it asks one, and what it keeps. */
export function gateParts(document: JsonObject): GatePart[] {
  return ['trigger', 'condition', ...(isObject(document.agentic) ? (['judge'] as const) : []), 'keep'];
}

/** A try's path (`workflow test`): the steps it took, in order, and the outcome each answered. */
export interface Lit {
  readonly path: readonly string[];
  readonly taken: Readonly<Record<string, string>>;
}

/** Whether a try took the wire from `from`'s `outcome` (`otherwise` for one with no arrow of its own) to `to`. */
function wireTaken(step: JsonObject, from: string, outcome: string, to: string, lit: Lit): boolean {
  if (!lit.path.includes(from) || !lit.path.includes(to)) return false;
  if (step.kind === 'split') return true;
  const answered = lit.taken[from];
  if (answered === undefined) return false;
  const arrows = arrowsOf(step);
  return outcome === answered || (outcome === 'otherwise' && !Object.hasOwn(arrows, answered));
}

/**
 * The canvas: a box per gate part and per step, each where `positions` kept it or where `layout` puts it, a wire per
 * arrow, and the gate's last box wired to the flow's start. `problems` counts what is wrong with each step; `lit` is a
 * try's path, whose boxes and wires are drawn live; `marks` is what the split canvas says of each step.
 */
export function toGraph(
  document: JsonObject,
  positions: Positions,
  options: {
    problems?: ReadonlyMap<string, number>;
    selected?: string | null;
    lit?: Lit | null;
    marks?: ReadonlyMap<string, StepMark> | null;
    /** Which way the flow reads: top to bottom, the default since the owner's word of 2026-11-03, or left to right. */
    direction?: LayoutDirection;
  } = {},
): { nodes: CanvasNode[]; edges: CanvasEdge[] } {
  const direction = options.direction ?? 'down';
  const lit = options.lit ?? null;
  const live = (on: boolean): WireData => (on ? { live: true } : {});
  const { flow } = flowOfDocument(document);
  const steps = stepsOf(flow);
  const ids = Object.keys(steps);
  const gates = gateParts(document);
  const handles = new Map<string, HandleView[]>();
  for (const id of ids) {
    const raw = steps[id];
    handles.set(id, handlesOf(isObject(raw) ? (raw as JsonObject) : {}, steps));
  }
  // A step's box is its title, what it does on up to three lines, a row for its id and label, then its outcomes: read
  // across, a row each; read down, side by side along its foot, a row for their words and one for "Stops" when one
  // of them stops there.
  const outcomeRows = (id: string) => {
    const own = handles.get(id) ?? [];
    if (direction !== 'down') return own.length;
    return own.length === 0 ? 0 : own.some((handle) => handle.stops) ? 2 : 1;
  };
  const heightOf = (id: string) =>
    handles.has(id) ? boxHeight(1 + outcomeRows(id), titleLines(partsText(stepSentence(document, id)))) : NODE_HEIGHT;
  const widthOf = (id: string) => (handles.has(id) ? boxWidth(handles.get(id)?.length ?? 0, direction) : NODE_WIDTH);
  const placed = layout(
    flow,
    positions,
    gates.map((part) => GATE[part]),
    heightOf,
    direction,
    widthOf,
  );
  const where = (id: string): Point => placed[id] ?? { x: 0, y: 0 };
  const start = typeof flow.start === 'string' && Object.hasOwn(steps, flow.start) ? flow.start : null;
  const nodes: CanvasNode[] = gates.map((part, index) => ({
    id: GATE[part],
    type: 'gate',
    position: where(GATE[part]),
    width: NODE_WIDTH,
    height: NODE_HEIGHT,
    deletable: false,
    selected: options.selected === GATE[part],
    data: {
      role: 'gate',
      part,
      title: GATE_TITLES[part],
      tone: part === 'trigger' ? 'input' : 'processing',
      wired: index < gates.length - 1 || start !== null,
      direction,
    },
  }));
  const edges: CanvasEdge[] = [];
  gates.forEach((part, index) => {
    const following = gates[index + 1];
    const to = following === undefined ? start : GATE[following];
    if (to === null) return;
    edges.push({
      id: `${GATE[part]}->${to}`,
      source: GATE[part],
      sourceHandle: OUT,
      target: to,
      targetHandle: IN,
      type: 'signal',
      deletable: false,
      data: live(lit !== null && lit.path.length > 0),
      ...(part === 'condition' ? { label: 'matches' } : part === 'judge' ? { label: outcomeWords('yes') } : {}),
    });
  });
  for (const id of ids) {
    const raw = steps[id];
    const step: JsonObject = isObject(raw) ? (raw as JsonObject) : {};
    const kind = isKind(step.kind) ? step.kind : null;
    const emit = Array.isArray(step.emit) ? step.emit.length : 0;
    nodes.push({
      id,
      type: 'step',
      position: where(id),
      width: widthOf(id),
      height: heightOf(id),
      selected: options.selected === id,
      data: {
        role: 'step',
        stepId: id,
        kind,
        title: stepTitle(document, step),
        sentence: stepSentence(document, id),
        label: typeof step.label === 'string' ? step.label : null,
        tone: kind !== null && ACTS.has(kind) ? 'output' : 'processing',
        handles: handles.get(id) ?? [],
        emits: emit,
        problems: options.problems?.get(id) ?? 0,
        entry: id === start,
        lit: lit?.path.includes(id) ?? false,
        mark: options.marks?.get(id) ?? UNMARKED,
        direction,
      },
    });
    if (kind === 'split') {
      const branches = Array.isArray(step.branches) ? step.branches : [];
      for (const branch of branches)
        if (typeof branch === 'string' && Object.hasOwn(steps, branch))
          edges.push({
            id: `${id}:${BRANCHES}->${branch}`,
            source: id,
            sourceHandle: BRANCHES,
            target: branch,
            targetHandle: IN,
            type: 'signal',
            data: live(lit !== null && wireTaken(step, id, BRANCHES, branch, lit)),
          });
      continue;
    }
    for (const [outcome, to] of Object.entries(arrowsOf(step)))
      if (typeof to === 'string' && to !== 'end' && Object.hasOwn(steps, to))
        edges.push({
          id: `${id}:${outcome}->${to}`,
          source: id,
          sourceHandle: outcome,
          target: to,
          targetHandle: IN,
          type: 'signal',
          label: stepOutcomeWords(step, outcome),
          data:
            lit !== null && wireTaken(step, id, outcome, to, lit)
              ? { live: true }
              : outcome === 'otherwise'
                ? { muted: true }
                : {},
        });
  }
  return { nodes, edges };
}

/** `positions` with box `id` at `point`, rounded to whole units: the document is not touched. */
export function moveNode(positions: Positions, id: string, point: Point): Positions {
  return { ...positions, [id]: { x: Math.round(point.x), y: Math.round(point.y) } };
}

/** A step id no step has yet: `<kind>-1`, `<kind>-2`… */
export function freshStepId(document: JsonObject, kind: StepKind): StepId {
  const steps = stepsOf(flowOfDocument(document).flow);
  for (let n = 1; ; n += 1) if (!Object.hasOwn(steps, `${kind}-${n}`)) return `${kind}-${n}`;
}

/** A kind's step as a drop makes it: the prototype's defaults, and no arrows. What needs a choice is left to make. */
export function stepDefaults(kind: StepKind): FlowStep {
  const ask = {
    question: '',
    inputs: [],
    threshold: 0.7,
    onUncertain: 'no-match',
    callsPerRollingHour: 60,
    inputTokensPerRolling30Days: 1_000_000,
    concurrency: 1,
    maxInputTokens: 2000,
    maxOutputTokens: 64,
  };
  const steps: Record<StepKind, unknown> = {
    condition: {
      kind,
      when: { path: '/fields/subject', op: 'contains', value: '', caseSensitive: false },
      next: {},
    },
    judge: { kind, ask, next: {} },
    route: { kind, candidates: [], by: ['hints'], inputs: [], next: {} },
    // Which team? and Find the thread's issue (design 2026-11-22-describe-linear §6): their teams are picked in settings;
    // a team's judge is asked of each team's own words, so it starts with that question.
    team: { kind, candidates: [], judge: { ...ask, question: 'Is this message for this team?' }, inputs: [], next: {} },
    'find-session': { kind, in: { folder: '' }, provider: 'claude', next: {} },
    'find-issue': {
      kind,
      in: { connection: { id: '', organization: '' }, team: { id: '', key: '' } },
      withinDays: 90,
      next: {},
    },
    'start-session': { kind, in: { folder: '' }, provider: 'claude', mode: 'manual', next: {} },
    worktree: { kind, project: '', base: 'default', branch: 'ac/{{run}}', cleanup: 'keep', next: {} },
    deliver: { kind, target: { targetId: '', version: 1 }, next: {} },
    wait: { kind, for: { time: { afterMs: 3_600_000 } }, timeoutMs: 3_600_000, next: {} },
    notify: { kind, text: '', next: {} },
    split: { kind, branches: [] },
    raise: { kind, name: '', next: {} },
  };
  return steps[kind] as FlowStep;
}

/**
 * The document with a step of `kind` added as `id` (a fresh `<kind>-<n>` when none is given): `step` in place of the
 * kind's defaults when the palette knows more, and `target` added to `targets` for a deliver step that needs a new
 * one. It has no arrows; an empty flow starts at it.
 */
export function applyNodeDrop(
  document: JsonObject,
  kind: StepKind,
  id?: StepId,
  options: { step?: JsonObject; target?: JsonObject } = {},
): JsonObject {
  const stepId = id ?? freshStepId(document, kind);
  const { next, flow, steps } = editable(document);
  const empty = Object.keys(steps).length === 0;
  Object.defineProperty(steps, stepId, {
    value: copyOf((options.step ?? stepDefaults(kind)) as unknown as JsonObject),
    enumerable: true,
    writable: true,
    configurable: true,
  });
  if (empty || typeof flow.start !== 'string' || flow.start === '') flow.start = stepId;
  if (options.target !== undefined) next.targets = [...targetsIn(next), copyOf(options.target)];
  return settled(next);
}

/** Why an arrow may not be drawn, in a word: what `connectRefusal` says, in `CONNECT_COPY`'s words. */
export type ConnectRefusal =
  | 'self'
  | 'no-step'
  | 'gate'
  | 'no-outcome'
  | 'taken'
  | 'branch-twice'
  | 'branch-max'
  | 'cycle'
  | 'meet';

/**
 * The arrow from `from`'s `outcome` to `to`: the document with it, or why it may not be drawn — an outcome the step does
 * not have, a second arrow from one outcome, a cycle, two branches of one split meeting (`connectionAllowed`, the event
 * service's own check), a split's ninth branch, or the gate wired twice. From the gate's last box, the arrow is the
 * flow's start. The canvas's drag and the properties' "Goes to" both ask this, so each refuses what the other would.
 */
function connect(
  document: JsonObject,
  from: string,
  outcome: string,
  to: string,
): { ok: true; document: JsonObject } | { ok: false; why: ConnectRefusal } {
  const refuse = (why: ConnectRefusal) => ({ ok: false as const, why });
  const { flow } = flowOfDocument(document);
  const steps = stepsOf(flow);
  if (to === from) return refuse('self');
  if (!Object.hasOwn(steps, to)) return refuse('no-step');
  if (from === GATE.keep || from === GATE.judge || from === GATE.condition) {
    const last = GATE[gateParts(document).at(-1) ?? 'keep'];
    if (from !== last || (typeof flow.start === 'string' && Object.hasOwn(steps, flow.start))) return refuse('gate');
    const { next, flow: written } = editable(document);
    written.start = to;
    return { ok: true, document: settled(next) };
  }
  const step = steps[from];
  if (!isObject(step)) return refuse('no-step');
  if (step.kind === 'split') {
    const branches = Array.isArray(step.branches) ? step.branches : [];
    if (outcome !== BRANCHES) return refuse('no-outcome');
    if (branches.includes(to)) return refuse('branch-twice');
    if (branches.length >= FLOW_BOUNDS.splitMax) return refuse('branch-max');
  } else {
    const outcomes = isKind(step.kind) ? outcomesOf(step as unknown as FlowStep) : [];
    if (outcome !== 'otherwise' && !outcomes.includes(outcome)) return refuse('no-outcome');
    const own = arrowsOf(step)[outcome];
    if (own !== undefined && own !== 'end') return refuse('taken');
  }
  if (!connectionAllowed(flow, { stepId: from, outcome }, to)) {
    // Which of the event service's two refusals it is: the arrow drawn, a cycle, or else branches that meet.
    const changed: JsonObject =
      step.kind === 'split'
        ? { ...step, branches: [...(Array.isArray(step.branches) ? step.branches : []), to] }
        : { ...step, next: { ...arrowsOf(step), [outcome]: to } };
    const after = { ...steps, [from]: changed } as unknown as Parameters<typeof cycleStep>[0];
    return refuse(cycleStep(after) !== null ? 'cycle' : 'meet');
  }
  const { next, steps: written } = editable(document);
  const changed = written[from] as JsonObject;
  if (changed.kind === 'split') changed.branches = [...(Array.isArray(changed.branches) ? changed.branches : []), to];
  else changed.next = { ...arrowsOf(changed), [outcome]: to };
  return { ok: true, document: settled(next) };
}

/** The document with an arrow from `from`'s `outcome` to `to`, or null when the arrow may not be drawn (`connect`). */
export function applyConnect(document: JsonObject, from: string, outcome: string, to: string): JsonObject | null {
  const made = connect(document, from, outcome, to);
  return made.ok ? made.document : null;
}

/** Why the arrow from `from`'s `outcome` to `to` may not be drawn, or null when it may: what `applyConnect` refuses. */
export function connectRefusal(document: JsonObject, from: string, outcome: string, to: string): ConnectRefusal | null {
  const made = connect(document, from, outcome, to);
  return made.ok ? null : made.why;
}

/**
 * The document without the wire from `from`'s `outcome` to `to`: the arrow is gone, so the outcome follows `otherwise`
 * or stops there; a split loses that branch. The gate's wire to the start is not one a person removes.
 */
export function applyDisconnect(document: JsonObject, from: string, outcome: string, to: string): JsonObject {
  if (!Object.hasOwn(stepsOf(flowOfDocument(document).flow), from)) return document;
  const { next, steps } = editable(document);
  const step = steps[from] as JsonObject;
  if (step.kind === 'split') {
    if (Array.isArray(step.branches)) step.branches = step.branches.filter((branch) => branch !== to);
  } else {
    const arrows = arrowsOf(step);
    if (arrows[outcome] === to) delete arrows[outcome];
    step.next = arrows;
  }
  return settled(next);
}

/** Whether `from`'s `outcome` may be wired to `to`: what `isValidConnection` asks. */
export function connectable(document: JsonObject, from: string, outcome: string, to: string): boolean {
  return applyConnect(document, from, outcome, to) !== null;
}

/**
 * The document without step `stepId`: each arrow into it now ends there (`end`), a split's branch to it is gone, and
 * its target leaves `targets` when no other step delivers to it. A flow that started there has no start until the
 * person wires one.
 */
export function applyDelete(document: JsonObject, stepId: StepId): JsonObject {
  if (!Object.hasOwn(stepsOf(flowOfDocument(document).flow), stepId)) return document;
  const { next, flow, steps } = editable(document);
  const removed = steps[stepId] as JsonObject;
  delete steps[stepId];
  for (const step of Object.values(steps)) {
    if (!isObject(step)) continue;
    if (step.kind === 'split') {
      if (Array.isArray(step.branches)) step.branches = step.branches.filter((branch) => branch !== stepId);
      continue;
    }
    const arrows = arrowsOf(step);
    for (const [outcome, to] of Object.entries(arrows)) if (to === stepId) arrows[outcome] = 'end';
  }
  if (flow.start === stepId) flow.start = '';
  const target = isObject(removed.target) ? removed.target : null;
  if (removed.kind === 'deliver' && target !== null) {
    const used = Object.values(steps).some(
      (step) =>
        isObject(step) &&
        step.kind === 'deliver' &&
        isObject(step.target) &&
        step.target.targetId === target.targetId &&
        step.target.version === target.version,
    );
    if (!used)
      next.targets = targetsIn(next).filter(
        (each) => !(each.targetId === target.targetId && each.version === target.version),
      );
  }
  return settled(next);
}

/** The document with event `word` ticked (`on`) or not on step `stepId`: `emit` sorted, and gone when empty (W23). */
export function applyEmit(document: JsonObject, stepId: StepId, word: string, on: boolean): JsonObject {
  if (!Object.hasOwn(stepsOf(flowOfDocument(document).flow), stepId)) return document;
  const { next, steps } = editable(document);
  const step = steps[stepId] as JsonObject;
  const ticked = new Set(Array.isArray(step.emit) ? step.emit.filter((each) => typeof each === 'string') : []);
  if (on) ticked.add(word);
  else ticked.delete(word);
  if (ticked.size === 0) delete step.emit;
  else step.emit = [...ticked].sort();
  return settled(next);
}

/** The document with step `stepId` as `change` makes it: the settings' one way in. */
export function applyStep(document: JsonObject, stepId: StepId, change: (step: JsonObject) => JsonObject): JsonObject {
  if (!Object.hasOwn(stepsOf(flowOfDocument(document).flow), stepId)) return document;
  const { next, steps } = editable(document);
  Object.defineProperty(steps, stepId, {
    value: change(copyOf(steps[stepId] as JsonObject)),
    enumerable: true,
    writable: true,
    configurable: true,
  });
  return settled(next);
}

/** The document with its flow as `change` makes it (limits, events, chain, shadow): written out for a straight line. */
export function applyFlow(document: JsonObject, change: (flow: JsonObject) => JsonObject): JsonObject {
  const { next, flow } = editable(document);
  next.flow = change(flow);
  return settled(next);
}

/** Whether `id` is one a step may take: what a box's id is checked against before it is kept. */
export function isStepId(id: string): boolean {
  return STEP_ID.test(id) && !['run', 'trigger', 'end', 'otherwise'].includes(id);
}
