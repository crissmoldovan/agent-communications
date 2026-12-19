/**
 * The issue a Linear step would make, from a real example (design 2026-11-22-describe-linear §9, board
 * `workflows-describe-linear.html` `issue`): one of the workflow's kept real examples — Discover's messages, Find real
 * examples' picks — run through the draft as it stands with the existing inline case run (`workflow cases run`,
 * `cases: [input]`, `keep: false`, `realJudges: false`), its answers the ones that lead to this step: each deciding
 * step's outcome on the way there, `yes` for a judge, the team for Which team?. Nothing is kept, judged or sent.
 *
 * What it shows is `FlowTestStepV1.issue`: its team and project, its title, its status, priority, labels, assignee and
 * due date, and its description exactly as Linear would get it, as plain text — never rendered as Markdown. ‹ › moves
 * between the examples; one its trigger wouldn't take says so instead. The example's words are its sender's, and every
 * name is Linear's admins' or the person's: all of it is shown as outside text.
 */
import { Chip, IconButton } from '@cueplusplus/ui';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import { InfoPopover } from '../../components/InfoPopover.tsx';
import { LoadingLine } from '../../components/Loading.tsx';
import { SenderWords } from '../../components/OutsideText.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { errorMessage } from '../../ipc.ts';
import { canonical, isObject, type JsonObject } from '../../rule-editor/model.ts';
import { flowOfDocument } from '../../workflows/canvas.ts';
import type { CaseResultV1, WorkflowCaseInputV1 } from '../../workflows/conversation-types.ts';
import { type FlowStep, outcomesOf } from '../../workflows/flow.ts';
import type { FlowTestIssueV1 } from '../../workflows/types.ts';
import { readCasesRun } from './conversation/read-case-run.ts';

const DUE = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

export const LINEAR_PREVIEW_COPY = {
  region: 'The issue it would make',
  from: 'From a real example',
  info: ['Made here from the message and your settings. Nothing is sent to Linear.'],
  previous: 'Previous example',
  next: 'Next example',
  of: (n: number, total: number) => `${n} of ${total}`,
  notStarted: 'This one wouldn’t start it',
  notReached: 'This one doesn’t reach it',
  couldNot: (why: string) => `It couldn’t be made here: ${why}`,
  priorities: ['No priority', 'Urgent', 'High', 'Medium', 'Low'] as const,
  /** A due date (`YYYY-MM-DD`) as the board says it: "Due Tue 24 Nov". */
  due: (date: string) => {
    const at = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(date);
    return at === null ? `Due ${date}` : `Due ${DUE.format(Date.UTC(Number(at[1]), Number(at[2]) - 1, Number(at[3])))}`;
  },
} as const;

/** The steps a case's answers decide (`workflow cases run`): the others are the message's, or act. */
const ANSWERED: ReadonlySet<string> = new Set(['judge', 'route', 'team', 'find-session', 'find-issue']);

/**
 * The answers that lead a case from the flow's start to `stepId`: each deciding step's outcome on the first way there,
 * its outcomes tried in their order (so a judge says yes where yes leads there); null when nothing leads there.
 */
export function answersTo(document: JsonObject, stepId: string): Record<string, string> | null {
  const { flow } = flowOfDocument(document);
  const steps = (isObject(flow.steps as unknown) ? flow.steps : {}) as unknown as Readonly<Record<string, FlowStep>>;
  const queue: { id: string; answers: Record<string, string> }[] = [{ id: flow.start, answers: {} }];
  const seen = new Set<string>();
  while (queue.length > 0) {
    const { id, answers } = queue.shift() as { id: string; answers: Record<string, string> };
    if (id === stepId) return answers;
    if (seen.has(id)) continue;
    seen.add(id);
    const step = steps[id];
    if (step === undefined) continue;
    if (step.kind === 'split') {
      for (const branch of step.branches) queue.push({ id: branch, answers });
      continue;
    }
    const next = (step.next ?? {}) as Readonly<Record<string, string | undefined>>;
    for (const outcome of outcomesOf(step)) {
      const to = next[outcome] ?? next.otherwise;
      if (typeof to === 'string' && to !== 'end')
        queue.push({ id: to, answers: ANSWERED.has(step.kind) ? { ...answers, [id]: outcome } : answers });
    }
  }
  return null;
}

type Shown =
  | { readonly state: 'running' }
  | { readonly state: 'issue'; readonly issue: FlowTestIssueV1 }
  | { readonly state: 'not-started' }
  | { readonly state: 'not-reached' }
  | { readonly state: 'failed'; readonly why: string };

/** What a case's run says of the step: the issue it would make, or why there is none. */
function shownOf(result: CaseResultV1 | undefined, stepId: string): Shown {
  if (result === undefined) return { state: 'failed', why: 'its answer could not be read' };
  if (result.error !== null) return { state: 'failed', why: result.error };
  if (!result.started) return { state: 'not-started' };
  const issue = result.steps.find((step) => step.stepId === stepId)?.issue;
  return issue === undefined ? { state: 'not-reached' } : { state: 'issue', issue };
}

/** How long the draft is let settle after an edit before an example is run on it again. */
const SETTLE_MS = 300;

/** The issue it would make, from one of `examples` at a time. Nothing while none is kept. */
export function LinearPreview({
  document,
  stepId,
  examples,
}: {
  document: JsonObject;
  stepId: string;
  /** The workflow's kept real examples, as their cases are given. */
  examples: readonly WorkflowCaseInputV1[];
}) {
  const bridge = useBridge();
  const [at, setAt] = useState(0);
  const [shown, setShown] = useState<ReadonlyMap<string, Shown>>(new Map());
  const index = examples.length === 0 ? 0 : Math.min(at, examples.length - 1);
  const example = examples[index];
  const drawn = useMemo(() => canonical(document), [document]);
  const key = example === undefined ? null : `${index}\u0000${example.name}\u0000${drawn}`;
  const answers = useMemo(() => answersTo(document, stepId), [document, stepId]);

  // A run is asked for each example on each draft once: `shown` holds what came back, and is no reason to ask again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key names the example and the draft it is for.
  useEffect(() => {
    if (key === null || example === undefined || shown.has(key)) return;
    let live = true;
    const timer = setTimeout(() => {
      setShown((before) => new Map(before).set(key, { state: 'running' }));
      const input: WorkflowCaseInputV1 = {
        ...example,
        answers: { ...example.answers, ...(answers ?? {}) },
        realJudges: false,
      };
      void bridge
        .cli({
          kind: 'eventsWorkflowCasesRun',
          ruleId: null,
          request: { document, caseIds: null, cases: [input], realJudges: false, keep: false },
        })
        .then((reply) => {
          if (!live) return;
          if (reply.status !== 'ok') {
            const why = reply.status === 'failed' ? reply.message : 'its answer could not be read';
            setShown((before) => new Map(before).set(key, { state: 'failed', why }));
            return;
          }
          let result: CaseResultV1 | undefined;
          try {
            result = readCasesRun(reply.data).results[0];
          } catch {
            result = undefined;
          }
          setShown((before) => new Map(before).set(key, shownOf(result, stepId)));
        })
        .catch((error: unknown) => {
          if (live) setShown((before) => new Map(before).set(key, { state: 'failed', why: errorMessage(error) }));
        });
    }, SETTLE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [key]);

  if (example === undefined) return null;
  const now = key === null ? undefined : shown.get(key);
  const move = (by: number) => setAt((index + by + examples.length) % examples.length);
  const issue = now?.state === 'issue' ? now.issue : null;
  const priority = issue?.priority == null ? null : LINEAR_PREVIEW_COPY.priorities[issue.priority.value];
  return (
    <section
      aria-label={LINEAR_PREVIEW_COPY.region}
      data-slot="linear-preview"
      className="flex flex-col gap-(--cue-space-2) rounded-surface border border-border bg-bg p-(--cue-space-3)"
    >
      <div className="flex items-center gap-(--cue-space-1) text-(length:--cue-text-label) text-fg-muted">
        <span>{LINEAR_PREVIEW_COPY.from}</span>
        <InfoPopover term={LINEAR_PREVIEW_COPY.from} sentences={LINEAR_PREVIEW_COPY.info} />
        <span className="ml-auto flex items-center gap-(--cue-space-1)">
          <IconButton
            size="sm"
            variant="ghost"
            icon={ChevronLeft}
            aria-label={LINEAR_PREVIEW_COPY.previous}
            title={LINEAR_PREVIEW_COPY.previous}
            disabled={examples.length < 2}
            onClick={() => move(-1)}
          />
          <span className="tabular-nums">{LINEAR_PREVIEW_COPY.of(index + 1, examples.length)}</span>
          <IconButton
            size="sm"
            variant="ghost"
            icon={ChevronRight}
            aria-label={LINEAR_PREVIEW_COPY.next}
            title={LINEAR_PREVIEW_COPY.next}
            disabled={examples.length < 2}
            onClick={() => move(1)}
          />
        </span>
      </div>
      <div
        data-slot="preview-example"
        className="flex flex-col gap-(--cue-space-1) rounded-control border border-border bg-surface-1 px-(--cue-space-3) py-(--cue-space-2) text-(length:--cue-text-label)"
      >
        <span className="text-fg-muted">
          <UntrustedText
            text={[example.message.from, example.message.where].filter((part): part is string => !!part).join(' · ')}
          />
        </span>
        <span className="text-fg">
          <SenderWords text={example.message.text} />
        </span>
      </div>
      {now === undefined || now.state === 'running' ? (
        <LoadingLine wide />
      ) : now.state === 'not-started' ? (
        <p data-slot="preview-not-started" className="m-0 text-fg-muted">
          {LINEAR_PREVIEW_COPY.notStarted}
        </p>
      ) : now.state === 'not-reached' ? (
        <p data-slot="preview-not-reached" className="m-0 text-fg-muted">
          {LINEAR_PREVIEW_COPY.notReached}
        </p>
      ) : now.state === 'failed' ? (
        <p role="alert" className="m-0 text-danger">
          <UntrustedText text={LINEAR_PREVIEW_COPY.couldNot(now.why)} />
        </p>
      ) : issue === null ? null : (
        <>
          {issue.team === undefined ? null : (
            <span data-slot="preview-where" className="text-(length:--cue-text-label) text-fg-muted tabular-nums">
              <UntrustedText text={[issue.team, issue.project].filter((part): part is string => !!part).join(' · ')} />
            </span>
          )}
          <span data-slot="preview-title" className="font-semibold text-fg">
            <UntrustedText text={issue.title} />
          </span>
          <span data-slot="preview-meta" className="flex flex-wrap gap-(--cue-space-1)">
            {[
              issue.state ?? null,
              priority,
              ...(issue.labels ?? []),
              issue.assignee ?? null,
              issue.due == null ? null : LINEAR_PREVIEW_COPY.due(issue.due),
            ]
              .filter((part): part is string => part !== null && part !== '')
              .map((part, n) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: the parts come in the issue's own order.
                <Chip key={n} tone="neutral" variant="tag">
                  <UntrustedText text={part} />
                </Chip>
              ))}
          </span>
          {/* Exactly as Linear would get it, as plain text: never rendered as Markdown. */}
          <div
            data-slot="preview-description"
            className="rounded-control border border-border bg-surface-1 px-(--cue-space-3) py-(--cue-space-2) font-mono text-(length:--cue-text-label) text-fg"
          >
            <UntrustedText text={issue.description} />
          </div>
        </>
      )}
    </section>
  );
}
