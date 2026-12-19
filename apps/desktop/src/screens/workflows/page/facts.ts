/**
 * What a workflow's page says in its quiet lines (screens rework design 2026-11-16, board `workflows.html`), pure: the
 * strip over its canvas — who decides, its limit, its week — a run's row and its state, and a version's time and state.
 * Every word is the app's own or a name the person gave; never an id (W1). Nothing here reads a flow, so the page loads
 * none of the designer's code until its canvas is drawn (`words.ts` holds what does).
 */

import type { MarkTone } from '../../../components/ListItems.tsx';
import { judgeName, type RuleCounts, type RuleVersionView, weekCounts } from '../../../events-rules.ts';
import { isObject, type JsonObject } from '../../../rule-editor/model.ts';
import { RUN_STATE_WORDS } from '../../../workflows/runs.ts';
import type { RunListEntryV1 } from '../../../workflows/types.ts';

export const PAGE_WORDS = {
  noJudge: 'No judge',
  decides: (judge: string) => `${judge} decides`,
  runsAnHour: (count: number) => `At most ${count} runs an hour`,
  anHour: (count: number) => `At most ${count} an hour`,
  noRunsYet: 'No runs yet',
  done: 'Done',
  week: (matched: number, delivered: number) => `Last 7 days: ${matched} matched · ${delivered} delivered`,
  problems: (count: number) => (count === 1 ? '1 problem' : `${count} problems`),
  runOf: (when: string) => `Run of ${when}`,
  version: (version: number) => `version ${version}`,
  versionTitle: (version: number) => `Version ${version}`,
  firstVersion: 'The first version',
  changed: (what: string) => `Changed: ${what}`,
  nothingChanged: 'Nothing changed',
  since: (day: string) => `since ${day}`,
  saved: (when: string) => `saved ${when}`,
  versionSaved: (version: number, when: string) => `version ${version}, saved ${when}`,
  yesterday: 'yesterday',
  waiting: {
    'session-idle': 'Waiting for a free session',
    'turn-end': 'Waiting for its turn to end',
    time: 'Waiting for its time',
    limit: 'Held by a limit',
  },
  versionState: { active: 'On', superseded: 'Replaced', revoked: 'Off', none: 'Not switched on' },
  differ: (count: number, version: number) =>
    count === 1 ? `1 step differs from version ${version}` : `${count} steps differ from version ${version}`,
  sameAs: (version: number) => `The same steps as version ${version}`,
  its: {
    question: 'Its question',
    text: 'Its words',
    next: 'Where it goes on to',
    target: 'What it makes',
    events: 'The events it raises',
    settings: 'Its settings',
    added: 'Not in it',
    removed: 'Only in it',
  },
} as const;

/** A day as the page writes it: "12 Nov". */
export function dayWords(at: number): string {
  return new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

/** The local day `at` falls on, as a moment: its midnight. */
const dayStart = (at: number): number => {
  const date = new Date(at);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
};

/**
 * When a version was saved, as the board says it (`workflows.html`, "saved Mon"): the time when it was today, yesterday,
 * the day of the week within the last week, else the day — each in the person's own time zone.
 */
export function savedWhen(at: number, now: number = Date.now()): string {
  const days = Math.round((dayStart(now) - dayStart(at)) / 86_400_000);
  if (days <= 0) return new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (days === 1) return PAGE_WORDS.yesterday;
  if (days < 7) return new Date(at).toLocaleDateString(undefined, { weekday: 'short' });
  return dayWords(at);
}

/** A moment as a run's title writes it: "15 Nov, 22:17". */
export function runWhen(at: number): string {
  const date = new Date(at);
  return `${dayWords(at)}, ${date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`;
}

/** Who decides, in the strip: the judge's name, or no judge. */
export function judgeWords(document: JsonObject | null): string {
  const agentic = isObject(document?.agentic) ? document.agentic : null;
  if (agentic === null) return PAGE_WORDS.noJudge;
  const judge = isObject(agentic.judge) ? agentic.judge : {};
  return PAGE_WORDS.decides(judgeName(judge.kind));
}

/** Its limit, in the strip: the runs an hour of a workflow with steps, the deliveries an hour of a straight line. */
export function limitWords(document: JsonObject | null): string | null {
  const flow = isObject(document?.flow) ? document.flow : null;
  const limits = flow !== null && isObject(flow.limits) ? flow.limits : null;
  const runs = limits?.runsPerHour;
  if (typeof runs === 'number' && Number.isSafeInteger(runs)) return PAGE_WORDS.runsAnHour(runs);
  const cap = document?.deliveryRateCap;
  return typeof cap === 'number' && Number.isSafeInteger(cap) ? PAGE_WORDS.anHour(cap) : null;
}

/** Its week, in the strip: what matched and was delivered, and how many problems; null when nothing is counted. */
export function weekWords(
  versions: readonly RuleVersionView[],
  counted: boolean,
): { line: string; problems: number } | null {
  if (!counted) return null;
  const counts: RuleCounts | null = weekCounts(versions);
  if (counts === null) return null;
  return { line: PAGE_WORDS.week(counts.matched, counts.delivered), problems: counts.failed };
}

/** A run's state as its row's dot and word: what it waits for, while it waits. */
export function runStateWords(run: Pick<RunListEntryV1, 'state' | 'waiting'>): { tone: MarkTone; words: string } {
  if (run.state === 'waiting' && run.waiting !== null)
    return { tone: 'warn', words: PAGE_WORDS.waiting[run.waiting.kind] };
  const tone: MarkTone =
    run.state === 'done'
      ? 'ok'
      : run.state === 'failed' || run.state === 'expired'
        ? 'danger'
        : run.state === 'running' || run.state === 'waiting' || run.state === 'held'
          ? 'warn'
          : 'neutral';
  return { tone, words: run.state === 'done' ? PAGE_WORDS.done : RUN_STATE_WORDS[run.state] };
}

/** A run's row's quiet line: its version, then the project and the issue it came to. */
export function runMeta(run: Pick<RunListEntryV1, 'ruleVersion' | 'summary'>): string {
  return [PAGE_WORDS.version(run.ruleVersion), run.summary?.project ?? null, run.summary?.issue ?? null]
    .filter((part): part is string => part !== null && part !== '')
    .join(' · ');
}

/**
 * When a version ran, as its row's time: since when it is on, from when to when; for one never on, when it was saved, or
 * nothing where the event service did not keep that.
 */
export function versionWhen(version: RuleVersionView, now: number = Date.now()): string | null {
  const { activatedAt, supersededAt, revokedAt, state, savedAt } = version;
  if (activatedAt === null) return savedAt === null ? null : PAGE_WORDS.saved(savedWhen(savedAt, now));
  if (state === 'active') return PAGE_WORDS.since(dayWords(activatedAt));
  const until = supersededAt ?? revokedAt;
  if (until === null) return dayWords(activatedAt);
  const from = dayWords(activatedAt);
  const to = dayWords(until);
  return from === to ? from : `${from}–${to}`;
}

/** A version's state as its row's dot and word. */
export function versionState(version: Pick<RuleVersionView, 'state'>): { tone: MarkTone; words: string } {
  if (version.state === 'active') return { tone: 'ok', words: PAGE_WORDS.versionState.active };
  if (version.state === null) return { tone: 'warn', words: PAGE_WORDS.versionState.none };
  return { tone: 'neutral', words: PAGE_WORDS.versionState[version.state === 'superseded' ? 'superseded' : 'revoked'] };
}
