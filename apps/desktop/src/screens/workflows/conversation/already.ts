/**
 * Describe it says "You already have this" (board `describe-already.html`, the owner 2026-12-04): a workflow the person
 * already has, close to what they are writing, offered as one card on the start page. This file holds what the card and
 * Is it the same? read of a workflow, and how close words are when there is no local model to say it by meaning.
 *
 * - **By meaning** is `workflow find`'s `near`, as for a kept finding (`use-suggestion.ts`).
 * - **By words**, the owner's fallback with a high bar (2026-12-04), when find answers by words — no local model, or one
 *   not running — or can't be asked: the person's own words of three letters or more, less a few that say nothing
 *   ("the", "when", "with"…), each matched when the workflow's words hold it, or one starts the other and the shorter is
 *   four letters or more ("invoice" and "invoices"). Close means at least `WORDS_LEAST` of them match and they are at
 *   least `WORDS_NEAR` of all the person wrote. A workflow said in other words is missed: that is the price of the bar.
 */
import type { AccountNames } from '../../../account-aliases.ts';
import { productLabel } from '../../../components/ApprovalCard.tsx';
import {
  accountIdsOf,
  channelOf,
  currentVersion,
  type RulePart,
  type RuleRow,
  type RuleStatus,
  type RuleVersionView,
} from '../../../events-rules.ts';
import { isObject, type JsonObject } from '../../../rule-editor/model.ts';
import { flowOfDocument, stepSentence, stepTitle } from '../../../workflows/canvas.ts';
import { runFacts } from '../../../workflows/runs.ts';
import type { RunListEntryV1 } from '../../../workflows/types.ts';
import { statusOf } from '../../events/parts.tsx';
import { plainOf } from '../discover/discover-workflows-model.ts';

/** How much of what the person wrote a workflow's words must hold, without a local model. */
export const WORDS_NEAR = 0.8;
/** The fewest of the person's words that must match, without a local model. */
export const WORDS_LEAST = 4;

/** Words that say nothing about what a workflow does. */
const QUIET = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'into',
  'onto',
  'that',
  'this',
  'these',
  'those',
  'then',
  'than',
  'when',
  'whenever',
  'what',
  'where',
  'which',
  'who',
  'whom',
  'whose',
  'will',
  'would',
  'should',
  'could',
  'can',
  'are',
  'was',
  'were',
  'been',
  'being',
  'has',
  'have',
  'had',
  'any',
  'all',
  'its',
  'our',
  'ours',
  'your',
  'yours',
  'their',
  'theirs',
  'them',
  'they',
  'she',
  'him',
  'her',
  'his',
  'not',
  'but',
  'also',
  'just',
  'only',
  'each',
  'every',
  'some',
  'there',
  'here',
  'about',
  'after',
  'before',
  'over',
  'under',
  'out',
  'off',
  'via',
  'per',
  'one',
  'get',
  'gets',
  'put',
  'puts',
  'make',
  'makes',
  'let',
  'please',
  'mine',
  'yes',
  'such',
]);

/** A text's words that say something: NFKC, lower case, runs of letters and digits, three or more, each once. */
export function sayingWords(text: string): string[] {
  const words = text
    .normalize('NFKC')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => [...word].length >= 3 && !QUIET.has(word));
  return [...new Set(words)];
}

/** Whether two words are the same word: equal, or one starts the other and the shorter is four letters or more. */
function sameWord(one: string, other: string): boolean {
  if (one === other) return true;
  const [short, long] = one.length <= other.length ? [one, other] : [other, one];
  return [...short].length >= 4 && long.startsWith(short);
}

/**
 * How close `words` are to `text` by words alone: the share of the person's saying words that `text` holds, or 0 when
 * fewer than `WORDS_LEAST` match. Close at `WORDS_NEAR` or more.
 */
export function wordsNear(words: string, text: string): number {
  const asked = sayingWords(words);
  if (asked.length === 0) return 0;
  const held = sayingWords(text);
  const matched = asked.filter((word) => held.some((each) => sameWord(word, each))).length;
  return matched < WORDS_LEAST ? 0 : matched / asked.length;
}

/** One step of a workflow, as Is it the same? lists it. */
export interface HaveStep {
  readonly id: string;
  readonly title: string;
  readonly sentence: readonly RulePart[];
}

/** A workflow the person has, as the card and Is it the same? read it. */
export interface HaveWorkflow {
  readonly id: string;
  readonly status: RuleStatus;
  /** The version shown and copied: the one that is on, else the newest (Duplicate's rule). */
  readonly version: number;
  readonly document: JsonObject;
  /** The event service's own sentence of that version, when it gives one. */
  readonly summary: readonly RulePart[] | null;
  /** When its newest run started, or null. */
  readonly lastRun: number | null;
  readonly steps: readonly HaveStep[];
}

/** A flow's steps in the order they run: from its start, each step's arrows in turn; any left over after. */
export function stepsInOrder(document: JsonObject): HaveStep[] {
  const { flow } = flowOfDocument(document);
  const steps = (isObject(flow.steps as unknown) ? flow.steps : {}) as unknown as Readonly<Record<string, unknown>>;
  const order: string[] = [];
  const queue = typeof flow.start === 'string' && flow.start !== '' ? [flow.start] : [];
  for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
    if (order.includes(id) || !Object.hasOwn(steps, id)) continue;
    order.push(id);
    const step = steps[id];
    const next = isObject(step as never) && isObject((step as JsonObject).next) ? (step as JsonObject).next : {};
    for (const to of Object.values(next as JsonObject)) if (typeof to === 'string' && to !== 'end') queue.push(to);
  }
  for (const id of Object.keys(steps)) if (!order.includes(id)) order.push(id);
  return order.map((id) => ({
    id,
    title: stepTitle(document, steps[id] as never),
    sentence: stepSentence(document, id),
  }));
}

/** The workflows the person has, from the Workflows list's readings: each openable one whose versions were read. */
export function haveWorkflows(input: {
  readonly rules: readonly RuleRow[];
  readonly versions: ReadonlyMap<string, { readonly state: string; readonly value?: unknown }>;
  readonly runs: readonly RunListEntryV1[];
  readonly now?: number;
}): HaveWorkflow[] {
  const now = input.now ?? Date.now();
  return input.rules.flatMap((rule) => {
    const read = input.versions.get(rule.id);
    if (!rule.openable || read?.state !== 'ready') return [];
    const versions = read.value as readonly RuleVersionView[];
    const shown = currentVersion(versions);
    if (shown === null || !isObject(shown.document as never)) return [];
    const document = shown.document as JsonObject;
    return [
      {
        id: rule.id,
        status: statusOf(rule.status, versions) ?? rule.status,
        version: shown.version,
        document,
        summary: shown.summary,
        lastRun: runFacts(input.runs, rule.id, now).last,
        steps: stepsInOrder(document),
      },
    ];
  });
}

/** Where a workflow listens, as a row of Workflows says it: "Gmail · acme/gmail"; an account no list names is left out. */
export function listensWords(document: JsonObject, names: AccountNames): string {
  const channel = channelOf(document);
  const named = accountIdsOf(document)
    .map((id) => names.get(id)?.alias ?? null)
    .filter((name): name is string => name !== null);
  return [channel === null ? null : productLabel(channel), named.length === 0 ? null : named.join(', ')]
    .filter((part): part is string => part !== null)
    .join(' · ');
}

/** A workflow's words for matching: its name, its sentence, and each step's title and sentence; ids said by names. */
export function haveText(workflow: HaveWorkflow, names?: AccountNames): string {
  const said = (parts: readonly RulePart[]) =>
    parts.map((part) => (part.kind === 'value' ? (names?.get(part.text)?.alias ?? part.text) : part.text)).join('');
  return [
    workflow.id.replace(/[-_]+/gu, ' '),
    said(workflow.summary ?? []),
    ...workflow.steps.flatMap((step) => [step.title, plainOf(said(step.sentence))]),
  ].join(' ');
}

/** The most characters a workflow's name has (`grammar.json`'s `ruleId`). */
const NAME_MOST = 128;

/**
 * The variation's stand-in name: `<id>-variation`, then `-variation-2` and on, never one already taken; a long name is
 * cut so the whole stays a name.
 */
export function variationId(id: string, taken: ReadonlySet<string>): string {
  const named = (suffix: string) => `${id.slice(0, NAME_MOST - suffix.length)}${suffix}`;
  if (!taken.has(named('-variation'))) return named('-variation');
  for (let n = 2; ; n += 1) if (!taken.has(named(`-variation-${n}`))) return named(`-variation-${n}`);
}
