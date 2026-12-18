/**
 * What a workflow's versions say that needs its flow read (screens rework design 2026-11-16, board `workflows.html`),
 * pure: what changed in a version, by each step's title, and an older version's steps that differ from the one that is
 * on. It loads with the designer's code, as the Versions tab and an older version's page do. Never a step's id (W1).
 */
import { changedSections } from '../../../events-rules.ts';
import { canonical, isObject, type JsonObject } from '../../../rule-editor/model.ts';
import { flowOfDocument, stepTitle } from '../../../workflows/canvas.ts';
import { PAGE_WORDS } from './facts.ts';

type Steps = Readonly<Record<string, JsonObject>>;

function stepsOf(document: JsonObject | null): Steps {
  const steps = (flowOfDocument(document ?? {}).flow as unknown as { steps?: unknown }).steps;
  return isObject(steps as never) ? (steps as Steps) : {};
}

/** What changed in a version from the one before, in words: each step by its title, then each part of the gate. */
export function versionChange(before: JsonObject | null, after: JsonObject | null): string {
  if (before === null) return PAGE_WORDS.firstVersion;
  if (after === null) return PAGE_WORDS.nothingChanged;
  const was = stepsOf(before);
  const now = stepsOf(after);
  const steps = [...new Set([...Object.keys(now), ...Object.keys(was)])]
    .filter((id) => canonical(was[id] ?? null) !== canonical(now[id] ?? null))
    .map((id) => stepTitle(Object.hasOwn(now, id) ? after : before, now[id] ?? was[id]));
  const gate = changedSections(before, after).filter((section) => section !== 'where they go');
  const all = [...new Set([...steps, ...gate.map((section) => section.charAt(0).toUpperCase() + section.slice(1))])];
  return all.length === 0 ? PAGE_WORDS.nothingChanged : PAGE_WORDS.changed(all.join(', '));
}

/** One step of an older version that differs from the one on: its id, its title, and what about it differs. */
export interface StepDiffers {
  readonly stepId: string;
  readonly title: string;
  readonly what: string;
}

/** Which part of a step differs, in words: its question, its words, where it goes on to, or its settings. */
function differsIn(old: JsonObject | undefined, now: JsonObject | undefined): string {
  if (old === undefined) return PAGE_WORDS.its.added;
  if (now === undefined) return PAGE_WORDS.its.removed;
  const keys = [...new Set([...Object.keys(old), ...Object.keys(now)])].filter(
    (key) => canonical((old[key] ?? null) as JsonObject) !== canonical((now[key] ?? null) as JsonObject),
  );
  if (keys.length === 1) {
    const [only] = keys;
    if (only === 'question' || (only === 'judge' && old.kind === 'judge')) return PAGE_WORDS.its.question;
    if (only === 'text') return PAGE_WORDS.its.text;
    if (only === 'next') return PAGE_WORDS.its.next;
    if (only === 'target') return PAGE_WORDS.its.target;
    if (only === 'emit') return PAGE_WORDS.its.events;
  }
  return PAGE_WORDS.its.settings;
}

/** The steps of `old` that differ from `now`'s, in the old version's order: added, removed or changed. */
export function stepsThatDiffer(old: JsonObject, now: JsonObject): StepDiffers[] {
  const was = stepsOf(old);
  const is = stepsOf(now);
  const ids = [...Object.keys(was), ...Object.keys(is).filter((id) => !Object.hasOwn(was, id))];
  return ids
    .filter((id) => canonical(was[id] ?? null) !== canonical(is[id] ?? null))
    .map((id) => ({
      stepId: id,
      title: stepTitle(Object.hasOwn(was, id) ? old : now, was[id] ?? is[id]),
      what: differsIn(was[id], is[id]),
    }));
}
