/**
 * A workflow's Runs and Versions (screens rework design 2026-11-16, board `workflows.html`), as calm rows (L4): a run by
 * when it started, its version and what it came to, and where it stands as a dot and a word; a version by its number,
 * when it ran and what changed in it. A run opens its page and a version opens in the editor's frame (L7). Show narrows
 * the runs, from the tab row's end. The ids an audit needs are behind ⋯ → Technical details…, a sheet of their own.
 */
import { Dialog, EmptyState, SegmentedControl } from '@cueplusplus/ui';
import { useId, useMemo, useState } from 'react';
import { ListItem, ListItems, RowLines, StatusMark } from '../../../components/ListItems.tsx';
import { LoadingPanelRows } from '../../../components/Loading.tsx';
import { MenuButton } from '../../../components/MenuButton.tsx';
import { UntrustedText } from '../../../components/UntrustedText.tsx';
import { COPY } from '../../../copy.ts';
import type { RuleVersionView } from '../../../events-rules.ts';
import { isRunId } from '../../../grammar.ts';
import { useCall } from '../../../hooks/use-call.ts';
import { firstLine } from '../../../messages/list.ts';
import { readMessagesPage } from '../../../messages/read.ts';
import { MESSAGES_LIMIT, MESSAGES_WINDOW_MS, messagesRead } from '../../../screen-reads.ts';
import type { RunListEntryV1 } from '../../../workflows/types.ts';
import { Problem } from '../../events/parts.tsx';
import type { WorkflowRuns } from '../Runs.tsx';
import { PAGE_WORDS, runMeta, runStateWords, runWhen } from './facts.ts';

export const PARTS_COPY = {
  runs: 'Runs',
  versions: 'Versions',
  noRuns: 'No runs yet',
  show: 'Show',
  all: 'All',
  failed: 'Failed',
  showLabel: (chosen: string) => `Show: ${chosen}`,
  technical: 'Technical details',
  close: 'Close',
  version: 'Version',
} as const;

/** How many runs the list shows: the newest. */
const SHOWN = 20;

export type RunsShown = 'all' | 'failed';

/** Show, at the tab row's end while Runs is open: All, or the failed ones, each with its count (W4). */
export function RunsShow({
  runs,
  shown,
  onShown,
}: {
  runs: WorkflowRuns;
  shown: RunsShown;
  onShown: (shown: RunsShown) => void;
}) {
  if (runs.state !== 'ready' || runs.runs.length === 0) return null;
  const failed = runs.runs.filter((run) => run.state === 'failed').length;
  const count = (each: RunsShown) => (each === 'all' ? runs.runs.length : failed);
  const words = (each: RunsShown) => (each === 'all' ? PARTS_COPY.all : PARTS_COPY.failed);
  const offered: RunsShown[] = failed > 0 || shown === 'failed' ? ['all', 'failed'] : ['all'];
  return (
    <span data-slot="runs-show" className="flex shrink-0">
      <MenuButton
        label={words(shown)}
        count={count(shown)}
        ariaLabel={PARTS_COPY.showLabel(words(shown))}
        groups={[
          {
            items: offered.map((each) => ({
              id: each,
              label: words(each),
              count: count(each),
              warn: each === 'failed' && failed > 0,
              checked: shown === each,
            })),
          },
        ]}
        align="end"
        onPick={(id) => onShown(id as RunsShown)}
      />
    </span>
  );
}

/**
 * Who sent each run's message and how it starts, by the event it is about: what the event service's messages list
 * kept of it (`kept`: the sender's name and the subject or text the workflow keeps), from the window Messages reads —
 * the same kept read, so it is usually no call at all. A message the workflow kept nothing of, or one older than the
 * window, has none, and its row says when it ran instead.
 */
function useRunMessages(): ReadonlyMap<string, { readonly name: string | null; readonly words: string | null }> {
  const now = useMemo(() => Date.now(), []);
  const read = useCall<unknown>(messagesRead(now - MESSAGES_WINDOW_MS, MESSAGES_LIMIT)).result;
  return useMemo(() => {
    const page = read.state === 'ready' ? readMessagesPage(read.value) : null;
    const byEvent = new Map<string, { name: string | null; words: string | null }>();
    for (const message of page?.messages ?? []) {
      const kept = message.kept;
      const words = kept?.subject == null ? null : firstLine(kept.subject);
      if (kept?.name != null || (words !== null && words !== ''))
        byEvent.set(message.eventId, { name: kept?.name ?? null, words: words === '' ? null : words });
    }
    return byEvent;
  }, [read]);
}

/**
 * A run's row's title: who sent its message and how it starts (board `workflows.html`), else when it ran. The sender's
 * words stand on their own, marked From outside once for the whole line (T5).
 */
function RunTitle({
  run,
  said,
}: {
  run: RunListEntryV1;
  said: { name: string | null; words: string | null } | undefined;
}) {
  if (said === undefined) return <>{PAGE_WORDS.runOf(runWhen(run.startedAt))}</>;
  const name = said.name === null ? null : firstLine(said.name);
  const words = said.words === '' ? null : said.words;
  // As `SenderWords` marks them: one From outside for the line, the words as plain text; the name in the row's weight,
  // what it says quieter (board `workflows.html`).
  return (
    <span data-slot="sender-words" title={COPY.fromOutside}>
      <span className="sr-only">{`${COPY.fromOutside}: `}</span>
      {name === null ? null : <span>{name}</span>}
      {name !== null && words !== null ? ' · ' : null}
      {words === null ? null : <span className="font-normal">{words}</span>}
    </span>
  );
}

/** A workflow's runs, newest first, as rows; a row opens the run's page. */
export function RunRows({
  runs,
  shown,
  onOpen,
}: {
  runs: WorkflowRuns;
  shown: RunsShown;
  onOpen: (runId: string) => void;
}) {
  const id = useId();
  const all: readonly RunListEntryV1[] = runs.state === 'ready' ? runs.runs : [];
  const said = useRunMessages();
  const listed = (shown === 'failed' ? all.filter((run) => run.state === 'failed') : all).slice(0, SHOWN);
  return (
    <section aria-labelledby={id} data-slot="workflow-runs" className="flex flex-col">
      <h3 id={id} className="sr-only">
        {PARTS_COPY.runs}
      </h3>
      {runs.state === 'loading' ? (
        <LoadingPanelRows rows={3} detail />
      ) : runs.state === 'error' ? (
        <Problem message={runs.message} />
      ) : all.length === 0 ? (
        <EmptyState title={PARTS_COPY.noRuns} />
      ) : (
        <ListItems label={PARTS_COPY.runs}>
          {listed.map((run) => {
            const state = runStateWords(run);
            return (
              <ListItem
                key={run.runId}
                current={false}
                disabled={!isRunId(run.runId)}
                onOpen={() => onOpen(run.runId)}
                data-run={run.runId}
              >
                <RowLines
                  title={<RunTitle run={run} said={said.get(run.eventId)} />}
                  {...(said.has(run.eventId) ? { when: runWhen(run.startedAt) } : {})}
                  meta={<UntrustedText text={runMeta(run)} />}
                  status={
                    <span data-slot="run-state" data-state={run.state}>
                      <StatusMark tone={state.tone}>{state.words}</StatusMark>
                    </span>
                  }
                />
              </ListItem>
            );
          })}
        </ListItems>
      )}
    </section>
  );
}

/** One id of the technical details: what it is, and the value as it is. */
function Technical({ name, value }: { name: string; value: string | null }) {
  return (
    <>
      <dt className="text-(length:--cue-text-label) text-fg-muted">{name}</dt>
      <dd className="m-0 min-w-0 break-all font-mono text-(length:--cue-text-label) text-fg">
        <UntrustedText text={value ?? '-'} />
      </dd>
    </>
  );
}

/** ⋯ → Technical details…: the ids an audit needs, one version at a time, newest first, in a sheet of their own. */
export function TechnicalSheet({
  open,
  onOpenChange,
  ruleId,
  versions,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  ruleId: string;
  versions: readonly RuleVersionView[];
}) {
  const newest = versions.at(-1)?.version ?? 0;
  const [chosen, setChosen] = useState(newest);
  const version = versions.find((each) => each.version === chosen) ?? versions.at(-1);
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content width="md">
        <Dialog.Title>{PARTS_COPY.technical}</Dialog.Title>
        <div data-slot="technical-details" className="flex flex-col gap-(--cue-space-3)">
          {versions.length < 2 ? null : (
            <SegmentedControl
              indicator
              size="sm"
              aria-label={PARTS_COPY.version}
              items={[...versions].reverse().map((each) => ({
                value: String(each.version),
                label: PAGE_WORDS.versionTitle(each.version),
              }))}
              value={String(version?.version ?? newest)}
              onValueChange={(value) => setChosen(Number(value))}
            />
          )}
          {version === undefined ? null : (
            <dl
              data-version={version.version}
              className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-(--cue-space-6) gap-y-(--cue-space-3)"
            >
              <Technical name="Workflow id" value={ruleId} />
              <Technical name="State" value={version.state ?? 'none'} />
              <Technical name="Fingerprint" value={version.digest} />
              <Technical name="Approval" value={version.approvalId} />
              <Technical name="Activation" value={version.activationId} />
            </dl>
          )}
        </div>
      </Dialog.Content>
    </Dialog.Root>
  );
}
