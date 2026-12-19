/**
 * A found one, opened beside Workflows' list (kept findings design 2026-11-23 §8; board `workflows-kept-findings.html`
 * `finding`, `removed`): `workflow finding show` reads it — which clears its New or Found again mark.
 *
 * - **Its head:** the title and its ⓘ, **Make it a workflow…** (the main button, words only) and **Not useful**; under
 *   it when it was found ("Found 12 Nov", "Found again today") and where ("Mail · acme/gmail").
 * - **What was seen**, in reading form: written the first time it is opened with none kept (`workflow finding writeup`),
 *   loading meanwhile; if it can't be, "Couldn't write what was seen" with Try again, and the rest of the page. How
 *   often's first line is the app's own ("7 times · last 3 days ago"), then the AI's.
 * - **Examples**, folded ("7 real messages"); opened, the first 3 and Show all.
 * - **Not useful** removes it at once, with no question: the page closes and "Removed" with Undo stands for 8 seconds at
 *   the window's foot (`Toast`, held by the list); Undo puts it back and opens it again.
 * - **Make it a workflow…** opens Describe it with the seed made from it (`seedOfKept`), once What was seen is written.
 *
 * Every text it holds is someone else's words, shown through `SenderWords` and never as markup.
 */
import { Button, useToast } from '@cueplusplus/ui';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useBridge } from '../../../bridge-context.tsx';
import { InfoPopover } from '../../../components/InfoPopover.tsx';
import { DetailHeader, DetailLoading } from '../../../components/ListItems.tsx';
import { LoadingLine } from '../../../components/Loading.tsx';
import { SenderWords } from '../../../components/OutsideText.tsx';
import type { KeptExampleV1, KeptFindingV1 } from '../../../ipc.ts';
import {
  type DiscoverSeedV1,
  type WorkflowWriteupV1,
  WRITEUP_PARTS,
  type WriteupLineV1,
} from '../../../workflows/discover-writeup-types.ts';
import { useTenantView } from '../../tenant/TenantProvider.tsx';
import { countWords, WRITEUP_LABELS } from '../conversation/writeup-words.ts';
import { keptChange, UNDO_MS } from '../discover/DiscoverWorkflows.tsx';
import { DISCOVER_MODEL_WORDS, whenWords } from '../discover/discover-workflows-model.ts';
import { LinearConnectHere } from '../LinearConnectHere.tsx';
import { FOUND_COPY } from './copy.ts';
import { readKeptShow, readKeptWriteup } from './read-kept.ts';
import { seedOfKept } from './seed-of-kept.ts';
import type { KeptRef, KeptRow } from './use-kept-findings.ts';

/** How many examples show once they are opened, before Show all. */
const FIRST_EXAMPLES = 3;

/** Where it came from on its meta line: the channel, then the account it was read in, by the name the person gave it. */
export function whereWords(
  finding: Pick<KeptFindingV1, 'source' | 'examples' | 'place'>,
  names: ReadonlyMap<string, string>,
): string {
  const account = finding.examples.map((each) => names.get(each.account)).find((name) => name !== undefined);
  return account === undefined
    ? FOUND_COPY.sources[finding.source]
    : `${FOUND_COPY.sources[finding.source]} · ${account}`;
}

type Shown =
  | { readonly state: 'loading' }
  | { readonly state: 'ready'; readonly finding: KeptFindingV1 }
  | { readonly state: 'missing' }
  | { readonly state: 'error' };

/** What was seen: kept, being written, written, or couldn't be. */
type Seen =
  | { readonly state: 'none' }
  | { readonly state: 'writing' }
  | { readonly state: 'written'; readonly writeup: WorkflowWriteupV1 }
  | { readonly state: 'failed' };

export interface FoundPageProps {
  found: KeptRef;
  /** Its row in the list, while its page is read. */
  row: KeptRow | null;
  /** It was read: its mark is gone. */
  onShown: (ref: KeptRef) => void;
  /** Not useful removed it: the page closes and the list reads again. */
  onRemoved: (ref: KeptRef) => void;
  /** Undo put it back: the list reads again and opens it. */
  onRestored: (ref: KeptRef) => void;
  /** Make it a workflow…: Describe it, in its workspace, with this seed. */
  onMake: (seed: DiscoverSeedV1, workspace: string) => void;
}

export function FoundPage({ found, row, onShown, onRemoved, onRestored, onMake }: FoundPageProps) {
  const bridge = useBridge();
  const toast = useToast();
  const { tenants } = useTenantView();
  const [shown, setShown] = useState<Shown>({ state: 'loading' });
  const [seen, setSeen] = useState<Seen>({ state: 'none' });
  const [making, setMaking] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [examplesOpen, setExamplesOpen] = useState(false);
  const [allExamples, setAllExamples] = useState(false);
  const alive = useRef(true);
  const calls = useRef({ onShown, onRemoved, onRestored, onMake });
  calls.current = { onShown, onRemoved, onRestored, onMake };
  // What was seen, while it is written: Make it a workflow… waits for it.
  const writing = useRef<Promise<WorkflowWriteupV1 | null> | null>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  /** Writes What was seen, once: kept by the event service, so it is not asked again. */
  const write = (again = false): Promise<WorkflowWriteupV1 | null> => {
    const asked = (async () => {
      // Try again keeps its line, its button spinning; the first time, What was seen shows as loading.
      if (!again) setSeen({ state: 'writing' });
      let written: WorkflowWriteupV1 | null = null;
      try {
        const result = await bridge.cli({ kind: 'workflowFindingWriteup', workspace: found.workspace, id: found.id });
        const read = result.status === 'ok' ? readKeptWriteup(result.data) : null;
        written = read?.kind === 'writeup' ? read.writeup : null;
      } catch {
        written = null;
      }
      if (alive.current) setSeen(written === null ? { state: 'failed' } : { state: 'written', writeup: written });
      return written;
    })();
    writing.current = asked;
    return asked;
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: read once for the finding the page opened.
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const result = await bridge.cli({ kind: 'workflowFindingShow', workspace: found.workspace, id: found.id });
        if (!live) return;
        const read = result.status === 'ok' ? readKeptShow(result.data) : null;
        if (read === null) setShown({ state: 'error' });
        else if (read.kind === 'missing') setShown({ state: 'missing' });
        else {
          setShown({ state: 'ready', finding: read.finding });
          calls.current.onShown(found);
          if (read.finding.writeup === null) void write();
          else setSeen({ state: 'written', writeup: read.finding.writeup });
        }
      } catch {
        if (live) setShown({ state: 'error' });
      }
    })();
    return () => {
      live = false;
    };
  }, [bridge, found]);

  const accounts = tenants.flatMap((tenant) => tenant.accounts);
  const names = new Map(accounts.map((account) => [account.id, account.name] as const));
  const finding = shown.state === 'ready' ? shown.finding : null;
  const title = finding?.title ?? row?.title ?? '';

  /** Make it a workflow…: once What was seen is written (or couldn't be), Describe it opens with the seed. */
  const make = async () => {
    if (finding === null || making) return;
    setMaking(true);
    const writeup = seen.state === 'written' ? seen.writeup : writing.current === null ? null : await writing.current;
    if (!alive.current) return;
    setMaking(false);
    calls.current.onMake(seedOfKept(finding, writeup, accounts), found.workspace);
  };

  /** Not useful (§6): removed at once, no question; Removed, with Undo for 8 seconds. */
  const notUseful = async () => {
    if (removing) return;
    setRemoving(true);
    setProblem(null);
    const said = await keptChange(bridge, { kind: 'workflowFindingRemove', workspace: found.workspace, id: found.id });
    if (!alive.current) return;
    setRemoving(false);
    if (said !== null) {
      setProblem(said);
      return;
    }
    const ref = found;
    const { onRemoved: removed, onRestored: restored } = calls.current;
    removed(ref);
    toast.add({
      title: FOUND_COPY.removed,
      tone: 'ok',
      timeout: UNDO_MS,
      actionProps: {
        children: FOUND_COPY.undo,
        onClick: () => {
          void (async () => {
            const back = await keptChange(bridge, {
              kind: 'workflowFindingRestore',
              workspace: ref.workspace,
              id: ref.id,
            });
            if (back !== null) {
              toast.add({ title: back, tone: 'danger' });
              return;
            }
            restored(ref);
          })();
        },
      },
    });
  };

  const retry = async () => {
    if (retrying) return;
    setRetrying(true);
    await write(true);
    if (alive.current) setRetrying(false);
  };

  return (
    <section aria-label={FOUND_COPY.group} data-slot="found-page" className="flex min-w-0 flex-col gap-(--cue-space-4)">
      <DetailHeader
        title={<SenderWords text={title} />}
        beside={<InfoPopover term={FOUND_COPY.group} label={FOUND_COPY.aboutThis} sentences={FOUND_COPY.info} />}
        actions={
          finding === null ? null : (
            <>
              <Button size="sm" variant="primary" data-slot="found-make" loading={making} onClick={() => void make()}>
                {FOUND_COPY.make}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                data-slot="found-not-useful"
                loading={removing}
                onClick={() => void notUseful()}
              >
                {FOUND_COPY.notUseful}
              </Button>
            </>
          )
        }
        meta={finding === null ? (row === null ? null : FOUND_COPY.foundWhen(row)) : FOUND_COPY.foundWhen(finding)}
        facts={finding === null ? undefined : [whereWords(finding, names)]}
      />
      {problem === null ? null : (
        <p role="alert" data-slot="found-problem" className="m-0 text-(length:--cue-text-ui) text-danger">
          <SenderWords text={problem} />
        </p>
      )}
      {/* Its steps make a Linear issue, and its workspace has no Linear yet: connected here, in place (G5). */}
      {finding?.steps.includes('linear-issue') ? <LinearConnectHere tenant={found.workspace} /> : null}
      {shown.state === 'loading' ? (
        <DetailLoading />
      ) : shown.state === 'missing' ? (
        <p className="m-0 text-(length:--cue-text-ui) text-fg-muted">{FOUND_COPY.gone}</p>
      ) : shown.state === 'error' ? (
        <p role="alert" className="m-0 text-(length:--cue-text-ui) text-fg-muted">
          {FOUND_COPY.unreadable}
        </p>
      ) : (
        <ReadingForm
          finding={shown.finding}
          seen={seen}
          onRetry={() => void retry()}
          retrying={retrying}
          examplesOpen={examplesOpen}
          onExamples={() => setExamplesOpen((now) => !now)}
          allExamples={allExamples}
          onAllExamples={() => setAllExamples(true)}
        />
      )}
    </section>
  );
}

const ROW =
  'grid min-w-0 grid-cols-[8rem_minmax(0,1fr)] gap-x-(--cue-space-4) gap-y-(--cue-space-1) border-border border-t py-(--cue-space-2) first:border-t-0';
const LABEL = 'pt-px text-(length:--cue-text-ui) text-fg-subtle';

/** One of What was seen's lines: the AI's words someone else's, the app's its own; its count at the right. */
function SeenLine({ line, app = false }: { line: WriteupLineV1; app?: boolean }) {
  return (
    <li data-slot="found-line" className="flex min-w-0 items-baseline gap-(--cue-space-2)">
      <span className="min-w-0 text-(length:--cue-text-body) text-fg">
        {app ? line.text : <SenderWords text={line.text} />}
      </span>
      {line.count === null ? null : (
        <span className="ml-auto shrink-0 whitespace-nowrap ps-(--cue-space-3) text-(length:--cue-text-label) text-fg-subtle tabular-nums">
          {countWords(line.count)}
        </span>
      )}
    </li>
  );
}

/** What was seen and the examples, a part a row, as the board's reading form draws them. */
function ReadingForm({
  finding,
  seen,
  onRetry,
  retrying,
  examplesOpen,
  onExamples,
  allExamples,
  onAllExamples,
}: {
  finding: KeptFindingV1;
  seen: Seen;
  onRetry: () => void;
  retrying: boolean;
  examplesOpen: boolean;
  onExamples: () => void;
  allExamples: boolean;
  onAllExamples: () => void;
}) {
  const often: WriteupLineV1 = { text: FOUND_COPY.often(finding.count, finding.last), count: null };
  const writeup = seen.state === 'written' ? seen.writeup : null;
  const Chevron = examplesOpen ? ChevronUp : ChevronDown;
  const examples = allExamples ? finding.examples : finding.examples.slice(0, FIRST_EXAMPLES);
  return (
    <div data-slot="found-read" className="flex w-full max-w-170 flex-col">
      {seen.state === 'writing' ? (
        <div role="status" aria-label={FOUND_COPY.writing} data-slot="found-writing" className={ROW}>
          <span className={LABEL}>{WRITEUP_LABELS.starts}</span>
          <span className="flex flex-col gap-(--cue-space-2)">
            <LoadingLine label={FOUND_COPY.writing} wide />
            <LoadingLine label={FOUND_COPY.writing} />
          </span>
        </div>
      ) : null}
      {seen.state === 'failed' ? (
        <p
          role="alert"
          data-slot="found-writeup-failed"
          className="m-0 flex flex-wrap items-center gap-(--cue-space-2) py-(--cue-space-2) text-(length:--cue-text-ui) text-fg-muted"
        >
          {FOUND_COPY.couldntWrite}
          <Button size="sm" variant="ghost" className="text-accent" loading={retrying} onClick={onRetry}>
            {FOUND_COPY.tryAgain}
          </Button>
        </p>
      ) : null}
      {WRITEUP_PARTS.map((part) => {
        const lines: readonly WriteupLineV1[] = writeup === null ? [] : writeup.parts[part];
        // How often is the app's line first, written or not; another part only once What was seen has lines for it.
        if (part !== 'often' && lines.length === 0) return null;
        return (
          <div key={part} data-slot="found-part" data-part={part} className={ROW}>
            <span className={LABEL}>{WRITEUP_LABELS[part]}</span>
            <ul className="m-0 flex min-w-0 list-none flex-col gap-(--cue-space-1) p-0">
              {part === 'often' ? <SeenLine line={often} app /> : null}
              {lines.map((line, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a part's lines come in the write-up's order and never move.
                <SeenLine key={index} line={line} />
              ))}
            </ul>
          </div>
        );
      })}
      <div data-slot="found-part" data-part="examples" className={ROW}>
        <span className={LABEL}>{FOUND_COPY.examples}</span>
        <div className="min-w-0">
          <button
            type="button"
            data-slot="found-examples-toggle"
            aria-expanded={examplesOpen}
            onClick={onExamples}
            className="inline-flex cursor-pointer items-center gap-(--cue-space-1) rounded-control border-0 bg-transparent px-(--cue-space-1) py-px text-(length:--cue-text-ui) text-fg-muted hover:bg-surface-2 hover:text-fg"
          >
            {FOUND_COPY.realMessages(finding.examples.length)}
            <Chevron aria-hidden="true" className="size-3.5 text-fg-subtle" />
          </button>
          {!examplesOpen ? null : (
            <div
              data-slot="found-examples"
              className="mt-(--cue-space-1) rounded-control bg-surface-2 px-(--cue-space-3) text-(length:--cue-text-ui)"
            >
              <ul className="m-0 flex list-none flex-col p-0">
                {examples.map((example, index) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: the examples come newest first and never move.
                  <ExampleRow key={index} example={example} />
                ))}
              </ul>
              {allExamples || finding.examples.length <= FIRST_EXAMPLES ? null : (
                <div className="flex items-center gap-(--cue-space-3) border-border border-t py-(--cue-space-2) text-(length:--cue-text-label) text-fg-subtle">
                  <span>{FOUND_COPY.more(finding.examples.length - FIRST_EXAMPLES)}</span>
                  <Button size="sm" variant="ghost" className="ml-auto text-accent" onClick={onAllExamples}>
                    {FOUND_COPY.showAll(finding.examples.length)}
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** One example: who · where and when, what they wrote, and what you did. */
function ExampleRow({ example }: { example: KeptExampleV1 }) {
  return (
    <li
      data-slot="found-example"
      className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-x-(--cue-space-3) gap-y-px border-border border-t py-(--cue-space-2) first:border-t-0"
    >
      <span className="min-w-0 truncate font-medium text-fg">
        <SenderWords text={example.author ?? DISCOVER_MODEL_WORDS.someone} />
        <span className="font-normal text-fg-muted">{' · '}</span>
        <span className="font-normal text-fg-muted">
          <SenderWords text={example.place} />
        </span>
      </span>
      <span className="text-(length:--cue-text-label) text-fg-subtle tabular-nums">{whenWords(example.at)}</span>
      {example.answered === null ? null : (
        <span className="col-span-2 min-w-0 truncate text-fg-muted">
          <SenderWords text={example.answered} />
        </span>
      )}
      <span className="col-span-2 min-w-0 truncate text-(length:--cue-text-label) text-fg-subtle">
        <SenderWords text={example.did} />
      </span>
    </li>
  );
}
