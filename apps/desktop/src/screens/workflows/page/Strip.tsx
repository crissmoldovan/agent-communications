/**
 * A workflow's strip (screens rework design 2026-11-16, board `workflows.html`): one quiet line over its canvas — who
 * decides, its limit, its last 7 days with its problems as a link to them in Deliveries — or, never switched on, no runs
 * yet. Plain words, each a fact; no explanation (W2).
 */
import { Link } from '@cueplusplus/ui';
import type { RuleVersionView } from '../../../events-rules.ts';
import type { JsonObject } from '../../../rule-editor/model.ts';
import { judgeWords, limitWords, PAGE_WORDS, weekWords } from './facts.ts';

export const STRIP_COPY = {
  strip: 'About this workflow',
} as const;

/** The strip over the canvas: who decides, its limit, its week (a link to its problems), or no runs yet. */
export function OverviewStrip({
  document,
  versions,
  counted,
  onProblems,
}: {
  document: JsonObject | null;
  versions: readonly RuleVersionView[];
  /** Whether it ran to be counted: one never switched on has no week. */
  counted: boolean;
  onProblems: () => void;
}) {
  const limit = limitWords(document);
  const week = weekWords(versions, counted);
  return (
    <ul
      aria-label={STRIP_COPY.strip}
      data-slot="workflow-strip"
      className="m-0 flex min-w-0 list-none flex-wrap items-center gap-x-(--cue-space-4) gap-y-(--cue-space-1) p-0 text-(length:--cue-text-ui) text-fg-muted"
    >
      <li data-strip="judge">{judgeWords(document)}</li>
      {limit === null ? null : <li data-strip="limit">{limit}</li>}
      {!counted ? (
        <li data-strip="week">{PAGE_WORDS.noRunsYet}</li>
      ) : week === null ? null : (
        <li data-strip="week">
          {week.line}
          {week.problems === 0 ? null : (
            <>
              {' · '}
              <span data-slot="strip-problems-link">
                <Link render={<button type="button" />} className="text-warn" onClick={onProblems}>
                  {`${PAGE_WORDS.problems(week.problems)} ›`}
                </Link>
              </span>
            </>
          )}
        </li>
      )}
    </ul>
  );
}
