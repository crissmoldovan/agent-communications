/**
 * `workflow describe`'s result, version 2 (0.37 round 3 §1.5), read at the window's edge. Every string in it a model
 * wrote — the draft, its notes, `say`, the questions, their `why` and choices, a case's name and message — is outside
 * text, which the panel shows as such.
 *
 * The event service bounds an answer before it answers (spec §1.5, plan D2); the window bounds it again, so an answer
 * that parses but overreaches — a sixth question, a fifth choice, a 5,000-character `say`, a question id that is not
 * one — is trimmed or dropped here, never shown raw (Review Focus 2). A field of the wrong type is a shape the app does
 * not know, as every reader here says. A version 1 result (an event service at 0.36) reads as a version 2 one with no
 * reply, no highlight and no session, so Describe it still drafts. From round 4 the result also proposes test cases
 * (design 2026-10-30 §3.4), at most eight, each read as a question's case is; one from before proposes none.
 */
import { DESCRIBE_PROVIDERS } from '../../../ipc.ts';
import type {
  CaseExpectV1,
  CaseMessageV1,
  DescribeCaseV1,
  DescribeQuestionV2,
  WorkflowDescribeResultV2,
} from '../../../workflows/conversation-types.ts';
import { readCheck, readDescribe, UnknownShapeError } from '../../../workflows/types.ts';
import { isSessionId } from './frames.ts';

/** The bounds of spec §1.5. */
export const DESCRIBE_BOUNDS = {
  say: 600,
  questions: 5,
  question: 300,
  why: 200,
  choices: 4,
  label: 80,
  detail: 120,
  highlight: 6,
  caseName: 80,
  caseText: 8000,
  attachments: 10,
  /** The test cases proposed with a draft (round 4 §3.4). */
  cases: 8,
} as const;

const QUESTION_ID = /^[a-z][a-z0-9-]{0,31}$/;

type Fields = Record<string, unknown>;

function refuse(what: string): never {
  throw new UnknownShapeError(`${what} is not a shape the app knows`);
}

function object(value: unknown, what: string): Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Fields) : refuse(what);
}

function text(value: unknown, what: string): string {
  return typeof value === 'string' ? value : refuse(what);
}

function textOrNull(value: unknown, what: string): string | null {
  return value === null || value === undefined ? null : text(value, what);
}

function items(value: unknown, what: string): unknown[] {
  return Array.isArray(value) ? value : refuse(what);
}

/**
 * `text` at most `max` characters: cut at the last word boundary that keeps more than half of it, with "…". Counted in
 * characters, not UTF-16 units, so a cut never splits one.
 */
export function bounded(value: string, max: number): string {
  const chars = [...value];
  if (chars.length <= max) return value;
  const cut = chars.slice(0, max - 1).join('');
  const space = cut.search(/\s\S*$/u);
  return `${(space > cut.length / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** A case's message, or null when any field is not what a case holds: the question then has no case. */
function readCaseMessage(value: unknown): CaseMessageV1 | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const fields = value as Fields;
  const optional = (field: unknown) => (field === null || field === undefined ? null : field);
  const where = optional(fields.where);
  const subject = optional(fields.subject);
  const account = optional(fields.account);
  if (
    typeof fields.type !== 'string' ||
    typeof fields.from !== 'string' ||
    typeof fields.text !== 'string' ||
    !(where === null || typeof where === 'string') ||
    !(subject === null || typeof subject === 'string') ||
    !(account === null || typeof account === 'string') ||
    !Array.isArray(fields.attachments) ||
    !fields.attachments.every((name) => typeof name === 'string')
  )
    return null;
  return {
    type: fields.type,
    from: fields.from,
    where,
    subject,
    text: bounded(fields.text, DESCRIBE_BOUNDS.caseText),
    attachments: (fields.attachments as string[]).slice(0, DESCRIBE_BOUNDS.attachments),
    account,
  };
}

/** A question's case, or null: a case that is not one is dropped, and the question is asked without it. */
function readCase(value: unknown): DescribeCaseV1 | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const fields = value as Fields;
  const message = readCaseMessage(fields.message);
  const answers = fields.answers;
  if (typeof fields.name !== 'string' || message === null) return null;
  if (typeof answers !== 'object' || answers === null || Array.isArray(answers)) return null;
  const read: Record<string, string> = {};
  for (const [step, outcome] of Object.entries(answers as Fields)) {
    if (typeof outcome !== 'string') return null;
    // Own properties only, whatever the step is called: a `__proto__` key is a key like any other here.
    Object.defineProperty(read, step, { value: outcome, enumerable: true, writable: true, configurable: true });
  }
  return {
    name: bounded(fields.name, DESCRIBE_BOUNDS.caseName),
    message,
    answers: read,
    expect: readExpect(fields.expect),
  };
}

/** What a case says it should do (owner feedback 2026-11-04): not start, or end at a step; anything else says nothing. */
function readExpect(value: unknown): CaseExpectV1 | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const fields = value as Fields;
  if (fields.kind === 'not-started') return { kind: 'not-started' };
  if (fields.kind !== 'ends-at' || typeof fields.step !== 'string') return null;
  const through = Array.isArray(fields.through) ? fields.through : [];
  if (!through.every((step) => typeof step === 'string')) return null;
  return { kind: 'ends-at', step: fields.step, through: (through as string[]).slice(0, 32) };
}

/** The marks a question may carry (design 2026-11-22-describe-linear §5.3). */
const PICKS = ['linear-teams'] as const;

/**
 * The questions, bounded: at most five, each id one a question may have and given once, each string cut to fit. A
 * question marked `pick` is the answer's one pick (§5.3): a mark the app does not know, or a second pick, is asked as a
 * plain question, and an answer kept from before the mark reads as having none.
 */
function readQuestions(value: unknown): DescribeQuestionV2[] {
  const seen = new Set<string>();
  const questions: DescribeQuestionV2[] = [];
  let picked = false;
  items(value, 'workflow describe.questions').forEach((item, index) => {
    const what = `workflow describe.questions[${index}]`;
    const fields = object(item, what);
    const id = text(fields.id, `${what}.id`);
    if (!QUESTION_ID.test(id) || seen.has(id) || questions.length >= DESCRIBE_BOUNDS.questions) return;
    seen.add(id);
    const choices = items(fields.choices, `${what}.choices`)
      .slice(0, DESCRIBE_BOUNDS.choices)
      .map((choice, at) => {
        const each = object(choice, `${what}.choices[${at}]`);
        return {
          label: bounded(text(each.label, `${what}.choices[${at}].label`), DESCRIBE_BOUNDS.label),
          detail: bounded(text(each.detail ?? '', `${what}.choices[${at}].detail`), DESCRIBE_BOUNDS.detail),
        };
      });
    const pick =
      !picked && (PICKS as readonly unknown[]).includes(fields.pick) ? (fields.pick as 'linear-teams') : null;
    if (pick !== null) picked = true;
    questions.push({
      id,
      step: textOrNull(fields.step, `${what}.step`),
      question: bounded(text(fields.question, `${what}.question`), DESCRIBE_BOUNDS.question),
      why: bounded(text(fields.why ?? '', `${what}.why`), DESCRIBE_BOUNDS.why),
      choices,
      case: readCase(fields.case),
      pick,
    });
  });
  return questions;
}

/** A version 1 result, as a version 2 one: its questions numbered, each choice with no detail. */
function fromV1(data: unknown): WorkflowDescribeResultV2 {
  const v1 = readDescribe(data);
  return {
    v: 2,
    text: v1.text,
    notes: v1.notes,
    unnoted: v1.unnoted,
    say: '',
    questions: v1.questions.slice(0, DESCRIBE_BOUNDS.questions).map((question, index) => ({
      id: `q${index + 1}`,
      step: question.step,
      question: bounded(question.question, DESCRIBE_BOUNDS.question),
      why: '',
      choices: question.choices
        .slice(0, DESCRIBE_BOUNDS.choices)
        .map((label) => ({ label: bounded(label, DESCRIBE_BOUNDS.label), detail: '' })),
      case: null,
      pick: null,
    })),
    highlight: [],
    parse: v1.parse,
    check: v1.check,
    model: v1.model,
    session: null,
    repairs: 0,
    cases: [],
  };
}

/** `workflow describe --json`'s result, version 2 (or 1), bounded as spec §1.5 says. */
export function readDescribeV2(data: unknown): WorkflowDescribeResultV2 {
  const fields = object(data, 'workflow describe');
  if (fields.v === undefined) return fromV1(data);
  if (fields.v !== 2) refuse('workflow describe.v');
  const parse = object(fields.parse, 'workflow describe.parse');
  const model = object(fields.model, 'workflow describe.model');
  const provider = text(model.provider, 'workflow describe.model.provider');
  if (!(DESCRIBE_PROVIDERS as readonly string[]).includes(provider)) refuse('workflow describe.model.provider');
  const session = fields.session === null || fields.session === undefined ? null : object(fields.session, 'session');
  const repairs = fields.repairs ?? 0;
  if (typeof repairs !== 'number' || !Number.isSafeInteger(repairs) || repairs < 0) refuse('workflow describe.repairs');
  return {
    v: 2,
    text: text(fields.text, 'workflow describe.text'),
    notes: items(fields.notes, 'workflow describe.notes').map((item, index) => {
      const note = object(item, `workflow describe.notes[${index}]`);
      return { step: text(note.step, 'note.step'), words: text(note.words, 'note.words') };
    }),
    unnoted: items(fields.unnoted, 'workflow describe.unnoted').map((item) => text(item, 'workflow describe.unnoted')),
    say: bounded(text(fields.say ?? '', 'workflow describe.say'), DESCRIBE_BOUNDS.say),
    questions: readQuestions(fields.questions ?? []),
    highlight: [
      ...new Set(items(fields.highlight ?? [], 'workflow describe.highlight').map((id) => text(id, 'highlight'))),
    ].slice(0, DESCRIBE_BOUNDS.highlight),
    parse: {
      ok: typeof parse.ok === 'boolean' ? parse.ok : refuse('workflow describe.parse.ok'),
      errors: items(parse.errors, 'workflow describe.parse.errors').map((item, index) => {
        const error = object(item, `workflow describe.parse.errors[${index}]`);
        const line = error.line;
        const column = error.column;
        if (typeof line !== 'number' || typeof column !== 'number') refuse('workflow describe.parse.errors');
        return { line, column, message: text(error.message, 'parse error.message') };
      }),
    },
    check: fields.check === null || fields.check === undefined ? null : readCheck(fields.check),
    model: {
      provider: provider as WorkflowDescribeResultV2['model']['provider'],
      model: textOrNull(model.model, 'workflow describe.model.model'),
    },
    // The session is resumed by id and opened by a command built from it (L7): an id that is not a UUID is refused.
    session:
      session === null
        ? null
        : {
            id: isSessionId(session.id) ? session.id : refuse('workflow describe.session.id'),
            folder: text(session.folder, 'session.folder'),
          },
    repairs,
    // The test cases it proposes (round 4 §3.4): at most eight, a case that is not one dropped. A result from before
    // round 4 proposes none.
    cases: items(fields.cases ?? [], 'workflow describe.cases')
      .map(readCase)
      .filter((kase): kase is DescribeCaseV1 => kase !== null)
      .slice(0, DESCRIBE_BOUNDS.cases),
  };
}

/**
 * The result with every step id it names checked against the draft's (spec §1.5): an id the draft does not hold is
 * dropped from `highlight`, and a question about one is about the whole workflow.
 */
export function withStepsOf(result: WorkflowDescribeResultV2, stepIds: readonly string[]): WorkflowDescribeResultV2 {
  const held = new Set(stepIds);
  return {
    ...result,
    highlight: result.highlight.filter((id) => held.has(id)),
    questions: result.questions.map((question) =>
      question.step === null || held.has(question.step) ? question : { ...question, step: null },
    ),
  };
}
