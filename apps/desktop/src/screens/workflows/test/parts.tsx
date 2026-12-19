/**
 * What the Test panel, the New case form and Find real examples show of a case (0.37 round 3 §2.5, §3.3): its message,
 * what it should do and what its run came to, in words, and the path it took. A case's message is a sender's, a
 * model's or the person's words: what came from outside is shown as outside text, marked, and never as markup.
 */
import { Chip } from '@cueplusplus/ui';
import { FlaskConical } from 'lucide-react';
import type { ReactNode } from 'react';
import type { AccountNames } from '../../../account-aliases.ts';
import { aliasOf } from '../../../account-aliases.ts';
import { UntrustedText } from '../../../components/UntrustedText.tsx';
import { PlaceOr, SenderOr } from '../../../people-names.tsx';
import type { JsonObject } from '../../../rule-editor/model.ts';
import { partsText, stepSentence } from '../../../workflows/canvas.ts';
import type { CaseMessageV1, CaseResultV1, WorkflowCaseInputV1 } from '../../../workflows/conversation-types.ts';
import { outcomeWords } from '../../../workflows/copy.ts';
import { FromOutsideMark, SenderText, Sentence } from '../../events/parts.tsx';
import { StepWords } from '../StepWords.tsx';
import { TEST_COPY as COPY } from './copy.ts';
import { resultSaid, type Said, verdictOf } from './model.ts';

/** What the canvas shows of a case: its number in the list, what it should do, and its run on the draft. */
export interface ShownCase {
  readonly n: number | null;
  readonly input: WorkflowCaseInputV1;
  readonly result: CaseResultV1 | null;
  readonly busy: boolean;
}

/** A sentence about a case, its steps said as their boxes say them. */
export function SaidWords({
  said,
  document,
  names,
}: {
  said: readonly Said[];
  document: JsonObject;
  names: AccountNames;
}) {
  return (
    <>
      {said.map((part, index) =>
        'step' in part ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: a sentence's parts come in their order and never move.
          <StepWords key={index} parts={stepSentence(document, part.step)} names={names} />
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: a sentence's parts come in their order and never move.
          <UntrustedText key={index} text={part.text} />
        ),
      )}
    </>
  );
}

/** A sentence about a case as one string: what Describe it is told, in the steps' own words. */
export function saidText(said: readonly Said[], document: JsonObject): string {
  return said.map((part) => ('step' in part ? partsText(stepSentence(document, part.step)) : part.text)).join('');
}

/** What a message's sender wrote, as text: outside text, boxed and marked, for a case from outside; plain otherwise. */
export function Words({ text, outside }: { text: string; outside: boolean }) {
  return outside ? <SenderText text={text} /> : <UntrustedText text={text} />;
}

/** One field of a case's message: who and where in words (`people-names.tsx`), the rest as `render` draws it. */
export function CaseField({
  field,
  text,
  render,
}: {
  field: 'from' | 'where' | null;
  text: string;
  render: (text: string) => ReactNode;
}) {
  if (field === 'from') return <SenderOr text={text} render={render} />;
  if (field === 'where') return <PlaceOr text={text} render={render} />;
  return <>{render(text)}</>;
}

/** A case's message (§2.1): who, where, the subject, the attachments and the text, as text. */
export function CaseMessageView({
  message,
  outside,
  names,
  label = COPY.message,
}: {
  message: CaseMessageV1;
  outside: boolean;
  names: AccountNames;
  label?: string;
}) {
  const rows: [string, string, boolean][] = [
    ...(message.from === '' ? [] : [[COPY.from, message.from, outside] as [string, string, boolean]]),
    ...(message.where === null ? [] : [[COPY.where, message.where, outside] as [string, string, boolean]]),
    ...(message.subject === null ? [] : [[COPY.subject, message.subject, outside] as [string, string, boolean]]),
    ...(message.attachments.length === 0
      ? []
      : [[COPY.attachments, message.attachments.join(', '), outside] as [string, string, boolean]]),
    ...(message.account === null
      ? []
      : [[COPY.account, aliasOf(names, message.account), false] as [string, string, boolean]]),
  ];
  return (
    <section
      aria-label={label}
      data-slot="case-message"
      className="flex flex-col gap-(--cue-space-1) rounded-control bg-surface-2 p-(--cue-space-2) text-(length:--cue-text-label)"
    >
      <h5 className="flex flex-wrap items-center gap-(--cue-space-2) font-medium text-fg">
        {label}
        {outside ? <FromOutsideMark /> : null}
      </h5>
      {rows.length === 0 ? null : (
        <dl className="grid grid-cols-[auto_1fr] gap-x-(--cue-space-2) gap-y-(--cue-space-1)">
          {rows.map(([term, value, theirs]) => (
            <div key={term} className="contents">
              <dt className="text-fg-muted">{term}</dt>
              <dd className="min-w-0">
                <CaseField
                  field={term === COPY.from ? 'from' : term === COPY.where ? 'where' : null}
                  text={value}
                  render={(text) => <Words text={text} outside={theirs} />}
                />
              </dd>
            </div>
          ))}
        </dl>
      )}
      <p data-slot="case-text" className="text-fg">
        {message.text === '' ? COPY.noText : <Words text={message.text} outside={outside} />}
      </p>
    </section>
  );
}

/** The path a run took, a step at a time: what it does, the outcome it answered, and what it would have done. */
export function RunPath({
  result,
  document,
  names,
}: {
  result: CaseResultV1;
  document: JsonObject;
  names: AccountNames;
}) {
  return (
    <section aria-label={COPY.path} className="flex flex-col gap-(--cue-space-2)">
      <h5 className="font-medium text-(length:--cue-text-label) text-fg-subtle">{COPY.path}</h5>
      {result.steps.length === 0 ? <p className="text-fg-muted">{COPY.noPath}</p> : null}
      <ol className="flex flex-col gap-(--cue-space-2)">
        {result.steps.map((step, index) => (
          <li key={step.stepId} data-ran={step.stepId} className="flex flex-col gap-(--cue-space-1)">
            <span className="flex flex-wrap items-center gap-(--cue-space-2)">
              <span className="text-fg-subtle tabular-nums">{index + 1}</span>
              <span className="text-fg">
                <StepWords parts={stepSentence(document, step.stepId)} names={names} />
              </span>
              <Chip tone="accent">{outcomeWords(step.outcome)}</Chip>
            </span>
            {step.would.length === 0 ? null : (
              <span className="text-(length:--cue-text-label) text-fg">
                <Sentence parts={step.would} names={names} />
              </span>
            )}
            {step.prompt === undefined ? null : (
              <div className="flex flex-col gap-(--cue-space-1)">
                <span className="text-(length:--cue-text-label) text-fg-muted">{COPY.prompt}</span>
                <pre className="m-0 whitespace-pre-wrap rounded-control bg-surface-2 p-(--cue-space-2) font-mono text-(length:--cue-text-label) text-fg">
                  <UntrustedText text={step.prompt} />
                </pre>
              </div>
            )}
            {step.issue === undefined ? null : (
              <div className="flex flex-col gap-(--cue-space-1)">
                <span className="text-(length:--cue-text-label) text-fg-muted">{COPY.issue}</span>
                <p className="font-semibold text-fg">
                  <UntrustedText text={step.issue.title} />
                </p>
                <p className="whitespace-pre-wrap text-fg-muted">
                  <UntrustedText text={step.issue.description} />
                </p>
              </div>
            )}
            {step.events.length === 0 ? null : (
              <p className="flex flex-wrap items-center gap-(--cue-space-1) text-(length:--cue-text-label) text-fg-muted">
                {COPY.wouldRaise}
                {step.events.map((event, at) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: a step's events come in the order it raises them.
                  <span key={at} className="font-mono text-fg">
                    <UntrustedText text={event.type} />
                  </span>
                ))}
              </p>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

/** What a case's run came to, as a line: "Case 4 failed: Expected to end at …; it ended at …". */
export function VerdictLine({
  n,
  input,
  result,
  document,
  names,
}: {
  n: number | null;
  input: WorkflowCaseInputV1;
  result: CaseResultV1;
  document: JsonObject;
  names: AccountNames;
}) {
  const verdict = verdictOf(result);
  const lead =
    n === null ? null : verdict === 'passes' ? COPY.passed(n) : verdict === 'error' ? COPY.couldNot(n) : COPY.failed(n);
  return (
    <>
      {lead === null ? null : <span className="font-semibold">{`${lead} `}</span>}
      <SaidWords said={resultSaid(input.expect, result)} document={document} names={names} />
    </>
  );
}

/** The strip above the canvas while a case is shown (board 5): what its run came to, or that it is running. */
export function CaseStrip({ shown, document, names }: { shown: ShownCase; document: JsonObject; names: AccountNames }) {
  const verdict = shown.result === null ? null : verdictOf(shown.result);
  const tone =
    verdict === 'passes'
      ? 'border-ok bg-ok-subtle'
      : verdict === null
        ? 'border-border bg-surface-2'
        : 'border-danger bg-danger-subtle';
  return (
    <div
      role="status"
      aria-label={COPY.strip}
      data-slot="case-strip"
      data-verdict={verdict ?? 'running'}
      className={`flex shrink-0 items-start gap-(--cue-space-2) rounded-control border px-(--cue-space-3) py-(--cue-space-2) text-fg ${tone}`}
    >
      <FlaskConical aria-hidden="true" className="mt-0.5 size-(--cue-icon-sm) shrink-0" />
      <p className="min-w-0">
        {shown.busy || shown.result === null ? (
          COPY.running
        ) : (
          <VerdictLine n={shown.n} input={shown.input} result={shown.result} document={document} names={names} />
        )}
      </p>
    </div>
  );
}
