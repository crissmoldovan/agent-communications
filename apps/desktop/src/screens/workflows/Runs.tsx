/**
 * A workflow's runs (workflows design §11.2: "A workflow: its designer, its Runs, and its versions"): `runs list
 * --workflow <id>`, newest first, each with where it stands, when it started, the version it ran, and what it waits for.
 * A run opens its view. Everything shown is read; nothing here changes a run.
 *
 * Since the sub-navigation design (board `Workflow`) the runs are a part of the workflow's page: `useWorkflowRuns` reads
 * them once, for the part and for its count in the rail, and Show narrows the part to the failed ones.
 */
import { Chip, EmptyState, Panel, Row, SegmentedControl } from '@cueplusplus/ui';
import { ChevronRight } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import { LoadingPanelRows } from '../../components/Loading.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { isRunId } from '../../grammar.ts';
import { useCall } from '../../hooks/use-call.ts';
import { useReloadOnServiceTurn } from '../../hooks/use-reload-on-return.ts';
import { RUN_STATE_WORDS, runTone, summaryWords } from '../../workflows/runs.ts';
import { type RunListEntryV1, readRunsList } from '../../workflows/types.ts';
import { FactsLine, Problem, Short } from '../events/parts.tsx';

export const RUNS_COPY = {
  title: 'Runs',
  empty: 'No runs yet. A run starts when a message passes its trigger and its judge.',
  unreadable: 'Its runs could not be read.',
  version: (version: number) => `version ${version}`,
  startedAt: 'Started',
  shadow: 'shadow',
  waitingFor: {
    'turn-end': 'waiting for a turn to end',
    'session-idle': 'waiting for a session to be free',
    time: 'waiting for a time',
    limit: 'held by a limit',
  },
  needsYou: 'needs you in claude-stream',
  /** Over a list cut short: how many it shows. How many there are is the rail's count, said there once. */
  more: (shown: number) => `The newest ${shown}`,
  show: 'Show',
  all: 'All',
  failed: 'Failed',
} as const;

/** How many runs the list shows: the newest. */
const SHOWN = 20;

/** One run, as the board's rows say it: when it started, then what else is known; where it stands; and it opens. */
function RunLine({ run, onOpen }: { run: RunListEntryV1; onOpen: () => void }) {
  const openable = isRunId(run.runId);
  const body = (
    <>
      <span className="flex min-w-0 flex-1 basis-60 flex-col">
        <span className="font-medium text-fg">
          {RUNS_COPY.startedAt} <Short at={run.startedAt} />
        </span>
        <FactsLine
          facts={[
            RUNS_COPY.version(run.ruleVersion),
            run.shadow ? RUNS_COPY.shadow : null,
            run.waiting === null ? null : RUNS_COPY.waitingFor[run.waiting.kind],
            run.waiting?.needsYouInClaudeStream === true ? RUNS_COPY.needsYou : null,
            ...summaryWords(run.summary).map((word) => (
              <span key={word} data-slot="run-summary">
                <UntrustedText text={word} />
              </span>
            )),
          ]}
        />
      </span>
      <Chip tone={runTone(run.state)} data-slot="run-state">
        {RUN_STATE_WORDS[run.state]}
      </Chip>
      {openable ? <ChevronRight aria-hidden="true" className="size-(--cue-icon-sm) shrink-0 text-fg-subtle" /> : null}
    </>
  );
  const layout = 'flex-wrap items-center gap-x-(--cue-space-3) gap-y-(--cue-space-1) text-left';
  return openable ? (
    <Row interactive data-run={run.runId} onClick={onOpen} className={layout}>
      {body}
    </Row>
  ) : (
    <Row data-run={run.runId} className={layout}>
      {body}
    </Row>
  );
}

/** A workflow's runs, as `useWorkflowRuns` reads them. */
export type WorkflowRuns =
  | { state: 'loading' }
  | { state: 'error'; message: string }
  | { state: 'ready'; runs: RunListEntryV1[] };

/** The runs of workflow `ruleId`, newest first; none asked for while `ruleId` is null (no workflows here). */
export function useWorkflowRuns(ruleId: string | null): WorkflowRuns {
  const call = useCall<unknown>(ruleId === null ? null : { kind: 'eventsRunsList', ruleId });
  useReloadOnServiceTurn(call.reload);
  return useMemo((): WorkflowRuns => {
    if (call.result.state === 'loading') return { state: 'loading' };
    if (call.result.state === 'error') return { state: 'error', message: call.result.message };
    try {
      return { state: 'ready', runs: readRunsList(call.result.value).runs.filter((run) => run.ruleId === ruleId) };
    } catch {
      return { state: 'error', message: RUNS_COPY.unreadable };
    }
  }, [call.result, ruleId]);
}

type Shown = 'all' | 'failed';

/**
 * The Runs part: its heading, how many it shows when the list is cut short, Show (All, Failed) while a run failed, and
 * the newest; a row opens the run. How many runs there are is the rail's count (screen text T4): All does not say it again.
 */
export function Runs({ runs, onOpen }: { runs: WorkflowRuns; onOpen: (runId: string) => void }) {
  const id = useId();
  const [shown, setShown] = useState<Shown>('all');
  const all = runs.state === 'ready' ? runs.runs : [];
  const failed = all.filter((run) => run.state === 'failed');
  const listed = (shown === 'failed' ? failed : all).slice(0, SHOWN);
  return (
    <section aria-labelledby={id} className="flex flex-col gap-(--cue-space-3)">
      <div className="flex min-h-(--cue-control-md) flex-wrap items-center gap-x-(--cue-space-3) gap-y-(--cue-space-2)">
        <h3 id={id} className="font-semibold text-(length:--cue-text-emphasis) text-fg">
          {RUNS_COPY.title}
        </h3>
        <span className="min-w-0 flex-1 text-(length:--cue-text-label) text-fg-muted">
          {all.length > SHOWN ? RUNS_COPY.more(SHOWN) : null}
        </span>
        {failed.length === 0 && shown === 'all' ? null : (
          <SegmentedControl
            indicator
            size="sm"
            aria-label={RUNS_COPY.show}
            items={[
              { value: 'all', label: RUNS_COPY.all },
              { value: 'failed', label: `${RUNS_COPY.failed} ${failed.length}` },
            ]}
            value={shown}
            onValueChange={(value) => setShown(value as Shown)}
          />
        )}
      </div>
      {runs.state === 'loading' ? (
        // The runs' rows while they are read: when each started, its facts under it, and its state.
        <Panel>
          <LoadingPanelRows rows={3} detail />
        </Panel>
      ) : runs.state === 'error' ? (
        <Problem message={runs.message} />
      ) : all.length === 0 ? (
        <Panel>
          <EmptyState title={RUNS_COPY.empty} />
        </Panel>
      ) : (
        <Panel className="flex flex-col">
          {listed.map((run) => (
            <RunLine key={run.runId} run={run} onOpen={() => onOpen(run.runId)} />
          ))}
        </Panel>
      )}
    </section>
  );
}
