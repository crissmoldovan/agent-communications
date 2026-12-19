/**
 * The agent's reply, under its work (0.37 round 3 §1.4, §1.5; round 4, design 2026-10-30 §1.2, §3.4):
 *
 * - **its words** (`say`), plain text with paragraphs and inline code;
 * - **what the draft changed**, never the draft's text: "Drafted 5 steps", or "Added 2 steps, changed 1", each step
 *   named by `describeStep` and pressable, which selects it on the canvas; and the steps its reply is about;
 * - **what it could not fix**, in plain words naming the step — never the parser's line — and, when its draft does not
 *   read at all, that the canvas keeps the one before;
 * - **the test cases it proposes** (`ProposedCases`), offered by the conversation once the workflow is finished, and
 *   where each step came from (L7).
 *
 * Everything the model wrote is outside text. Each part sits in the turn's own flow, as its words and look-ups do: no
 * box or panel round any of it (owner feedback 2026-11-04).
 */
import { Button, Checkbox } from '@cueplusplus/ui';
import { WorkCollapse } from '@cueplusplus/ui/elements';
import { Check, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { AccountNames } from '../../../account-aliases.ts';
import { useBridge } from '../../../bridge-context.tsx';
import { OutsideText } from '../../../components/OutsideText.tsx';
import { UntrustedText } from '../../../components/UntrustedText.tsx';
import type { Bridge } from '../../../ipc.ts';
import { PlaceOr, SenderOr } from '../../../people-names.tsx';
import { canonical, type JsonObject } from '../../../rule-editor/model.ts';
import { stepSentence, stepTitle } from '../../../workflows/canvas.ts';
import type {
  CaseExpectV1,
  CaseResultV1,
  DescribeCaseV1,
  WorkflowCaseInputV1,
} from '../../../workflows/conversation-types.ts';
import { stepName } from '../../../workflows/wall-fixes.ts';
import { SenderText } from '../../events/parts.tsx';
import { DESCRIBE_COPY, quotesPerson } from '../Describe.tsx';
import { StepWords } from '../StepWords.tsx';
import { CONVERSATION_COPY, REPLY_COPY } from './copy.ts';
import { caseInput, expectFrom, type KeptCase, runCases, runnable, unmetParts } from './PlayedCase.tsx';
import type { DraftChanges, Reply } from './use-conversation.ts';
import { stepIdsOf } from './use-conversation.ts';
import { Words } from './Work.tsx';

/** A step of the draft, named in words, pressable: it selects the step on the canvas. */
function StepButton({
  id,
  document,
  names,
  onPick,
  highlight = false,
}: {
  id: string;
  document: JsonObject;
  names: AccountNames;
  onPick: (id: string) => void;
  /** One of the steps the reply is about. */
  highlight?: boolean;
}) {
  return (
    <button
      type="button"
      data-pick-step={id}
      data-highlight={highlight ? id : undefined}
      onClick={() => onPick(id)}
      className="flex min-h-control-md w-full items-center rounded-control px-(--cue-space-2) text-left text-fg hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-(--cue-focus)"
    >
      <StepWords parts={stepSentence(document, id)} names={names} />
    </button>
  );
}

/** What a draft changed, by its steps: drafted, or added, changed and taken out. */
function Changes({
  changes,
  document,
  names,
  onPick,
}: {
  changes: DraftChanges;
  document: JsonObject;
  names: AccountNames;
  onPick: (id: string) => void;
}) {
  const held = new Set(stepIdsOf(document));
  const list = (ids: readonly string[]) => (
    <ul className="flex flex-col">
      {ids.map((id) => (
        <li key={id}>
          {held.has(id) ? (
            <StepButton id={id} document={document} names={names} onPick={onPick} />
          ) : (
            <span className="px-(--cue-space-2) font-mono text-fg-muted">
              <UntrustedText text={id} />
            </span>
          )}
        </li>
      ))}
    </ul>
  );
  const nothing = changes.added.length + changes.changed.length + changes.removed.length === 0;
  return (
    <section aria-label={REPLY_COPY.changes} data-slot="draft-changes" className="flex flex-col gap-(--cue-space-1)">
      <p className="font-medium text-fg">
        {changes.first
          ? REPLY_COPY.drafted(changes.steps)
          : nothing
            ? REPLY_COPY.unchanged
            : REPLY_COPY.changed(changes)}
      </p>
      {changes.first ? (
        list(changes.added)
      ) : (
        <>
          {changes.added.length === 0 ? null : (
            <>
              <p className="text-(length:--cue-text-label) text-fg-muted">{REPLY_COPY.added}</p>
              {list(changes.added)}
            </>
          )}
          {changes.changed.length === 0 ? null : (
            <>
              <p className="text-(length:--cue-text-label) text-fg-muted">{REPLY_COPY.changedSteps}</p>
              {list(changes.changed)}
            </>
          )}
          {changes.removed.length === 0 ? null : (
            <>
              <p className="text-(length:--cue-text-label) text-fg-muted">{REPLY_COPY.removed}</p>
              {list(changes.removed)}
            </>
          )}
        </>
      )}
    </section>
  );
}

/**
 * Where each step of a draft came from: the person's words it quotes, or "Added by the model" (L7). Folded under one
 * quiet line, the same fold as the turn's "Worked for…" (board `describe.html`); opened, each step by its name — its
 * label, else what kind of step it is — never its id (W1).
 */
function Provenance({ reply, document }: { reply: Reply; document: JsonObject }) {
  const [open, setOpen] = useState(false);
  const notes = new Map(reply.result.notes.map((note) => [note.step, note.words]));
  const steps = [...new Set([...reply.result.notes.map((note) => note.step), ...reply.result.unnoted])];
  if (steps.length === 0) return null;
  const held = new Set(stepIdsOf(document));
  return (
    <section aria-label={DESCRIBE_COPY.steps} data-slot="provenance">
      <WorkCollapse label={DESCRIBE_COPY.steps} open={open} onOpenChange={setOpen}>
        <ul className="flex flex-col gap-(--cue-space-1) ps-(--cue-space-5)">
          {steps.map((step) => {
            const noted = notes.get(step);
            const said = noted !== undefined && quotesPerson(noted, reply.ownWords) ? noted : undefined;
            return (
              <li
                key={step}
                data-describe-step={step}
                className="flex flex-wrap items-baseline gap-x-(--cue-space-2) text-(length:--cue-text-label)"
              >
                <span data-slot="step-name" className="font-medium text-fg">
                  {/* A step a later draft took out has no name left to give: it is said as a step. */}
                  <UntrustedText text={held.has(step) ? stepName(document, step) : stepTitle(document, undefined)} />
                </span>
                {said === undefined ? (
                  <span className="text-warn">{DESCRIBE_COPY.added}</span>
                ) : (
                  <span className="text-fg-muted">
                    {DESCRIBE_COPY.fromWords} <SenderText text={said} />
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      </WorkCollapse>
    </section>
  );
}

/** What is left to fix, in plain words, each about its step: never the parser's line. */
function Unresolved({
  reply,
  document,
  names,
  onPick,
}: {
  reply: Reply;
  document: JsonObject;
  names: AccountNames;
  onPick: (id: string) => void;
}) {
  const { result } = reply;
  const held = new Set(stepIdsOf(document));
  const problems = result.parse.ok && result.check !== null && !result.check.ok ? result.check.problems : [];
  if (result.parse.ok && problems.length === 0) return null;
  return (
    <section aria-label={REPLY_COPY.unresolved} data-slot="unresolved" className="flex flex-col gap-(--cue-space-1)">
      <p className="font-medium text-warn">{result.parse.ok ? REPLY_COPY.unresolved : REPLY_COPY.unreadable}</p>
      {problems.length === 0 ? null : (
        <ul className="flex flex-col gap-(--cue-space-1)">
          {problems.map((problem, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the problems come in the check's order.
            <li key={index} className="flex flex-col text-fg">
              {problem.stepId !== null && held.has(problem.stepId) ? (
                <StepButton id={problem.stepId} document={document} names={names} onPick={onPick} />
              ) : (
                <span className="px-(--cue-space-2) text-(length:--cue-text-label) text-fg-muted">
                  {REPLY_COPY.theWorkflow}
                </span>
              )}
              <span className="px-(--cue-space-2) text-(length:--cue-text-label)">
                <UntrustedText text={problem.message} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The agent's reply: its words, what its draft changed, what is left to fix, and where its steps came from. */
export function Replied({
  reply,
  document,
  names,
  onTopic,
}: {
  reply: Reply;
  document: JsonObject;
  names: AccountNames;
  onTopic: (stepId: string) => void;
}) {
  const { result } = reply;
  const held = new Set(stepIdsOf(document));
  const showing = result.highlight.filter((id) => held.has(id));
  return (
    <div data-slot="agent-reply" className="flex flex-col gap-(--cue-space-2)">
      {result.say === '' ? null : (
        <div data-slot="say">
          <Words text={result.say} />
        </div>
      )}
      {result.repairs > 0 ? (
        <p data-slot="repairs" className="text-(length:--cue-text-label) text-fg-muted">
          {REPLY_COPY.repaired(result.repairs)}
        </p>
      ) : null}
      {reply.changes === null ? null : (
        <Changes changes={reply.changes} document={document} names={names} onPick={onTopic} />
      )}
      {showing.length === 0 ? null : (
        <section aria-label={CONVERSATION_COPY.showing} data-slot="showing" className="flex flex-col">
          <p className="text-(length:--cue-text-label) text-fg-muted">{CONVERSATION_COPY.showing}</p>
          <ul className="flex flex-col">
            {showing.map((id) => (
              <li key={id}>
                <StepButton id={id} document={document} names={names} onPick={onTopic} highlight />
              </li>
            ))}
          </ul>
        </section>
      )}
      {reply.proposal === true ? (
        <p role="status" data-slot="proposal-held" className="text-(length:--cue-text-label) text-fg-muted">
          {CONVERSATION_COPY.proposalHeld}
        </p>
      ) : null}
      <Unresolved reply={reply} document={document} names={names} onPick={onTopic} />
      <Provenance reply={reply} document={document} />
    </div>
  );
}

/** Runs each proposed case on `draft` and keeps it (round 4 §3.4): what became of them, in words, or null for none. */
export async function keepProposed(
  bridge: Bridge,
  draft: JsonObject,
  kases: readonly DescribeCaseV1[],
  keep: (input: WorkflowCaseInputV1) => Promise<KeptCase>,
): Promise<string | null> {
  const count = { added: 0, held: 0, failed: 0 };
  const results = await runCases(bridge, runnable(draft), kases);
  for (const [at, kase] of kases.entries()) {
    const result = results[at] ?? null;
    // Kept as the agent says it should do, even where the draft doesn't yet: that is what the case is for (owner
    // feedback 2026-11-04). One that says nothing is kept as the draft plays it out.
    const expect = kase.expect ?? (result === null ? null : expectFrom(result, null));
    // A proposed case is from the conversation; one whose message the event service finds it read is sealed as real.
    const kept = expect === null ? 'failed' : await keep(caseInput(kase, expect)).catch((): KeptCase => 'failed');
    count[kept] += 1;
  }
  const words = [
    count.added === 0 ? null : REPLY_COPY.keptProposed(count.added),
    count.held === 0 ? null : REPLY_COPY.heldProposed(count.held),
    count.failed === 0 ? null : REPLY_COPY.notKeptProposed(count.failed),
  ].filter((said) => said !== null);
  return words.length === 0 ? null : words.join(' ');
}

/** A proposed case played out on the draft: whether it starts and where it ends, and its run. */
type Outcome =
  | { readonly state: 'playing' }
  | { readonly state: 'failed' }
  | { readonly state: 'done'; readonly expect: CaseExpectV1; readonly result: CaseResultV1 };

/** Plays the proposed cases out on `document`, all in one call, inline and kept nowhere, again when the draft changes. */
function useOutcomes(kases: readonly DescribeCaseV1[], document: JsonObject): readonly Outcome[] {
  const bridge = useBridge();
  const tried = useMemo(() => runnable(document), [document]);
  const key = canonical(tried);
  const [outcomes, setOutcomes] = useState<{ key: string; each: readonly Outcome[] }>({ key: '', each: [] });
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key names the draft they are played out on.
  useEffect(() => {
    let live = true;
    setOutcomes({ key, each: kases.map(() => ({ state: 'playing' }) as const) });
    void runCases(bridge, tried, kases).then((results) => {
      const each = results.map((result): Outcome => {
        const expect = result === null ? null : expectFrom(result, null);
        return expect === null || result === null ? { state: 'failed' } : { state: 'done', expect, result };
      });
      if (live) setOutcomes({ key, each });
    });
    return () => {
      live = false;
    };
  }, [bridge, key, kases]);
  return outcomes.key === key ? outcomes.each : kases.map(() => ({ state: 'playing' }) as const);
}

/** What a case should do, in the agent's words: not start it, or end at a step named by `describeStep`. */
function ShouldWords({ expect, document, names }: { expect: CaseExpectV1; document: JsonObject; names: AccountNames }) {
  if (expect.kind === 'not-started') return <>{REPLY_COPY.notStarted}</>;
  return (
    <>
      {`${REPLY_COPY.endsAt} `}
      <StepWords parts={stepSentence(document, expect.step)} names={names} />
    </>
  );
}

/**
 * What a case that doesn't say what it should do comes to on the draft: it doesn't start, or where it ends — said as
 * what the draft does, never as what it should (owner feedback 2026-11-04).
 */
function PlayedWords({
  outcome,
  document,
  names,
}: {
  outcome: Outcome | undefined;
  document: JsonObject;
  names: AccountNames;
}) {
  if (outcome === undefined || outcome.state === 'playing') return <>{REPLY_COPY.playing}</>;
  if (outcome.state === 'failed') return <>{REPLY_COPY.notPlayed}</>;
  if (outcome.expect.kind === 'not-started') return <>{REPLY_COPY.nowNotStarted}</>;
  return (
    <>
      {`${REPLY_COPY.nowEndsAt} `}
      <StepWords parts={stepSentence(document, outcome.expect.step)} names={names} />
    </>
  );
}

/** Whether the draft does now what a case should: "It does that", or what it does instead. */
function NowWords({
  outcome,
  document,
  names,
}: {
  outcome: Outcome | undefined;
  document: JsonObject;
  names: AccountNames;
}) {
  if (outcome === undefined || outcome.state === 'playing') return <>{REPLY_COPY.playing}</>;
  if (outcome.state === 'failed') return <>{REPLY_COPY.notPlayed}</>;
  const mark = 'mr-(--cue-space-1) inline size-(--cue-icon-sm) align-middle';
  if (outcome.result.passed)
    return (
      <>
        <Check aria-hidden="true" className={`${mark} text-ok`} />
        {REPLY_COPY.doesNow}
      </>
    );
  return (
    <>
      <X aria-hidden="true" className={`${mark} text-danger`} />
      {`${REPLY_COPY.notYet} `}
      {outcome.expect.kind === 'not-started' ? (
        REPLY_COPY.itDoesNotStart
      ) : (
        <>
          {`${REPLY_COPY.itEndsAt} `}
          <StepWords parts={stepSentence(document, outcome.expect.step)} names={names} />
        </>
      )}
    </>
  );
}

/** For a case the draft doesn't start, when that isn't what it should do: what the trigger looks for, in words. */
function UnmetWords({
  kase,
  outcome,
  names,
}: {
  kase: DescribeCaseV1;
  outcome: Outcome | undefined;
  names: AccountNames;
}) {
  if (outcome?.state !== 'done' || (kase.expect != null && outcome.result.passed)) return null;
  const parts = unmetParts(outcome.result);
  if (parts === null) return null;
  return (
    <span data-slot="proposed-unmet" className="text-(length:--cue-text-label) text-fg-muted">
      {`${REPLY_COPY.triggerLooksFor} `}
      <StepWords parts={parts} names={names} />
    </span>
  );
}

/**
 * The test cases it proposes with a draft (round 4 §3.4; security review L6): "It suggests 3 test cases", each shown as
 * it would be kept — its name, what it should do on the draft (played out there, kept nowhere), and its message's sender
 * and where, as outside text — all ticked, with **Keep 3** under the list. Nothing is kept unseen: each ticked one is
 * run on the draft for where it ends and added through the workflow's case path — at once for a saved workflow, held
 * for a new one's first save. The conversation offers them only once the workflow is finished (owner feedback
 * 2026-11-03), so they are never asked beside its questions.
 */
export function ProposedCases({
  kases,
  document,
  names,
  onKeep,
}: {
  kases: readonly DescribeCaseV1[];
  document: JsonObject;
  names: AccountNames;
  onKeep: (kases: readonly DescribeCaseV1[], draft: JsonObject) => Promise<void>;
}) {
  const [left, setLeft] = useState<ReadonlySet<number>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const outcomes = useOutcomes(kases, document);
  const chosen = kases.filter((_, index) => !left.has(index));
  const noneRan =
    kases.length > 1 && outcomes.length === kases.length && outcomes.every((each) => each.state === 'failed');
  const keep = () => {
    if (chosen.length === 0 || busy) return;
    setBusy(true);
    void onKeep(chosen, document).finally(() => setBusy(false));
  };
  return (
    <section
      aria-label={REPLY_COPY.proposed(kases.length)}
      data-slot="proposed-cases"
      className="flex flex-col gap-(--cue-space-2)"
    >
      <p className="font-medium text-fg">{REPLY_COPY.proposed(kases.length)}</p>
      {/* None could be played out: the draft still has something to fix. Said once, not on every case. */}
      {noneRan ? (
        <p data-slot="proposed-none-played" className="text-(length:--cue-text-label) text-fg-muted">
          {REPLY_COPY.noneRan}
        </p>
      ) : null}
      <ul className="flex flex-col gap-(--cue-space-2)">
        {kases.map((kase, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the cases come in the answer's order and never move.
          <li key={index} data-proposed-case={index}>
            <Checkbox
              checked={!left.has(index)}
              onCheckedChange={(checked) =>
                setLeft((before) => {
                  const next = new Set(before);
                  if (checked === true) next.delete(index);
                  else next.add(index);
                  return next;
                })
              }
              label={
                <span className="flex flex-col">
                  <span className="text-fg">
                    <OutsideText text={kase.name} />
                  </span>
                  {kase.expect != null ? (
                    <>
                      <span data-slot="proposed-outcome" className="text-(length:--cue-text-label) text-fg">
                        <ShouldWords expect={kase.expect} document={document} names={names} />
                      </span>
                      {noneRan ? null : (
                        <span data-slot="proposed-now" className="text-(length:--cue-text-label) text-fg-muted">
                          <NowWords outcome={outcomes[index]} document={document} names={names} />
                        </span>
                      )}
                    </>
                  ) : noneRan ? null : (
                    <span data-slot="proposed-outcome" className="text-(length:--cue-text-label) text-fg-muted">
                      <PlayedWords outcome={outcomes[index]} document={document} names={names} />
                    </span>
                  )}
                  {noneRan ? null : <UnmetWords kase={kase} outcome={outcomes[index]} names={names} />}
                  <span data-slot="proposed-message" className="text-(length:--cue-text-label) text-fg-subtle">
                    {`${REPLY_COPY.from} `}
                    <SenderOr text={kase.message.from} render={(text) => <OutsideText text={text} />} />
                    {kase.message.where === null ? null : (
                      <>
                        {` ${REPLY_COPY.where} `}
                        <PlaceOr text={kase.message.where} render={(text) => <OutsideText text={text} />} />
                      </>
                    )}
                  </span>
                </span>
              }
            />
          </li>
        ))}
      </ul>
      <div>
        <Button size="sm" variant="primary" loading={busy} disabled={chosen.length === 0} onClick={keep}>
          {REPLY_COPY.keepSome(chosen.length)}
        </Button>
      </div>
    </section>
  );
}
