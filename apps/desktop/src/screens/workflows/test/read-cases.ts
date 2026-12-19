/**
 * A workflow's test cases as the event service keeps them (0.37 round 3 §2.1, §2.4), read at the window's edge:
 * `workflow cases list`'s `{ ruleId, cases }`, and one case as `cases show`, `add` and `update` give it. A field of the
 * wrong type, or a word the app has not heard of, is a shape it does not know. A case's message is a sender's, the
 * person's or a model's words: read as strings, and shown only as text.
 */
import type {
  CaseExpectV1,
  CaseMessageV1,
  CaseSourceV1,
  WorkflowCaseV1,
} from '../../../workflows/conversation-types.ts';
import { UnknownShapeError } from '../../../workflows/types.ts';
import { readCaseResult } from '../conversation/read-case-run.ts';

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

function texts(value: unknown, what: string): string[] {
  return Array.isArray(value) ? value.map((each) => text(each, what)) : refuse(what);
}

/** A case's message (§2.1). */
export function readCaseMessage(value: unknown, what = 'case message'): CaseMessageV1 {
  const fields = object(value, what);
  return {
    type: text(fields.type, `${what}.type`),
    from: text(fields.from, `${what}.from`),
    where: textOrNull(fields.where, `${what}.where`),
    subject: textOrNull(fields.subject, `${what}.subject`),
    text: text(fields.text, `${what}.text`),
    attachments: texts(fields.attachments, `${what}.attachments`),
    account: textOrNull(fields.account, `${what}.account`),
  };
}

/**
 * An optional field that is only ever one word (hand-over §6): absent, or exactly `only`. Kept only when it is there, so
 * a case without it reads as it did before.
 */
function onlyWord<K extends string, T extends string | true>(
  fields: Fields,
  key: K,
  only: T,
  what: string,
): { [P in K]?: T } {
  if (!Object.hasOwn(fields, key)) return {};
  return fields[key] === only ? ({ [key]: only } as { [P in K]?: T }) : refuse(`${what}.${key}`);
}

function readExpect(value: unknown, what: string): CaseExpectV1 {
  const fields = object(value, what);
  const proposed = onlyWord(fields, 'proposed', true as const, what);
  if (fields.kind === 'not-started') return { kind: 'not-started', ...proposed };
  if (fields.kind === 'ends-at')
    return {
      kind: 'ends-at',
      step: text(fields.step, `${what}.step`),
      through: texts(fields.through ?? [], `${what}.through`),
      ...proposed,
    };
  return refuse(`${what}.kind`);
}

function readSource(value: unknown, what: string): CaseSourceV1 {
  const fields = object(value, what);
  if (fields.kind === 'written' || fields.kind === 'conversation') return { kind: fields.kind };
  if (fields.kind !== 'real') return refuse(`${what}.kind`);
  if (fields.channel !== 'gmail' && fields.channel !== 'slack') return refuse(`${what}.channel`);
  return {
    kind: 'real',
    channel: fields.channel,
    account: text(fields.account, `${what}.account`),
    sourceId: text(fields.sourceId, `${what}.sourceId`),
    at: text(fields.at, `${what}.at`),
    ...onlyWord(fields, 'from', 'discover' as const, what),
  };
}

function readAnswers(value: unknown, what: string): Readonly<Record<string, string>> {
  const fields = object(value, what);
  const answers: Record<string, string> = {};
  // Defined, not assigned: a step id is never a prototype's own key here.
  for (const [step, outcome] of Object.entries(fields))
    Object.defineProperty(answers, step, { value: text(outcome, `${what}.${step}`), enumerable: true });
  return answers;
}

/** One kept case. */
export function readCase(value: unknown, what = 'test case'): WorkflowCaseV1 {
  const fields = object(value, what);
  if (typeof fields.realJudges !== 'boolean') return refuse(`${what}.realJudges`);
  return {
    id: text(fields.id, `${what}.id`),
    ruleId: text(fields.ruleId, `${what}.ruleId`),
    name: text(fields.name, `${what}.name`),
    message: readCaseMessage(fields.message, `${what}.message`),
    answers: readAnswers(fields.answers ?? {}, `${what}.answers`),
    realJudges: fields.realJudges,
    expect: readExpect(fields.expect, `${what}.expect`),
    source: readSource(fields.source, `${what}.source`),
    createdAt: text(fields.createdAt, `${what}.createdAt`),
    updatedAt: text(fields.updatedAt, `${what}.updatedAt`),
    last: fields.last === null || fields.last === undefined ? null : readCaseResult(fields.last, `${what}.last`),
  };
}

/** `workflow cases list <workflow> --json`: the cases, oldest first, as the event service keeps them. */
export function readCasesList(data: unknown): WorkflowCaseV1[] {
  const fields = object(data, 'workflow cases list');
  const cases = fields.cases;
  return Array.isArray(cases)
    ? cases.map((each, at) => readCase(each, `workflow cases list.cases[${at}]`))
    : refuse('workflow cases list.cases');
}

/** `workflow cases forget-real --json`: how many real cases went. */
export function readForgotten(data: unknown): number {
  const forgotten = object(data, 'workflow cases forget-real').forgotten;
  return typeof forgotten === 'number' && Number.isSafeInteger(forgotten) && forgotten >= 0
    ? forgotten
    : refuse('workflow cases forget-real.forgotten');
}
