/**
 * New case, and Edit case (0.37 round 3 §2.5): a case's message — who it is from, where, the subject for Gmail, the
 * text and the attachments' names — the answers of the steps that look outside, each a choice of the step's outcomes
 * in words, defaulting to the first, and **What should happen**: "It shouldn't start", or "It should end at [step ▾]",
 * optionally "passing [step ▾]…". A judge answers as the case says, too: a test never asks one (in this build the event
 * service cannot charge a judge's call to a test, so every case is run with `realJudges: false`).
 *
 * A new case starts from the trigger's catalogue example, so a quick try is one press: **Try it on the draft** runs the
 * case as the form has it, inline and kept nowhere, and the canvas lights the path it took. **Add case** keeps it.
 *
 * What a case from outside says — a real message, or one a model wrote — is shown and edited as text only.
 */
import {
  Button,
  Field,
  FieldError,
  FieldLabel,
  IconButton,
  Input,
  Radio,
  RadioGroup,
  Select,
  Spinner,
  Textarea,
} from '@cueplusplus/ui';
import { Plus, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { type AccountNames, aliasOf } from '../../../account-aliases.ts';
import { useBridge } from '../../../bridge-context.tsx';
import { isObject, type JsonObject } from '../../../rule-editor/model.ts';
import { partsText, stepSentence, stepTitle } from '../../../workflows/canvas.ts';
import type { CaseExpectV1, CaseResultV1, WorkflowCaseInputV1 } from '../../../workflows/conversation-types.ts';
import { outcomeWords } from '../../../workflows/copy.ts';
import { FromOutsideMark, Problem } from '../../events/parts.tsx';
import { FORM_COPY as COPY } from './copy.ts';
import {
  accountsOf,
  answeredSteps,
  CASE_BOUNDS,
  channelOf,
  endStepOf,
  fromOutside,
  GATE_ANSWER,
  resultSaid,
  startingMessage,
  stepIdsInOrder,
} from './model.ts';
import { RunPath, SaidWords, type ShownCase } from './parts.tsx';
import { runInline } from './use-cases.ts';

const FIRST_ACCOUNT = '';

/** The attachments' names a field holds: separated by commas, empty ones left out. */
function namesOf(value: string): string[] {
  return value
    .split(',')
    .map((each) => each.trim())
    .filter((each) => each !== '');
}

const over = (value: string, most: number) => [...value].length > most;

export interface CaseFormProps {
  document: JsonObject;
  names: AccountNames;
  /** The case being edited, or null for a new one. */
  initial: WorkflowCaseInputV1 | null;
  /** How many cases the workflow has: a new one is named after the next. */
  count: number;
  /** Its title, where the form's own would not do: a flagged example of Discover's, set as a new case. */
  title?: string;
  onLight: (shown: ShownCase | null) => void;
  onSubmit: (input: WorkflowCaseInputV1) => Promise<boolean>;
  onCancel: () => void;
}

/** A step's title, as its box shows it. */
function stepTitleOf(document: JsonObject, stepId: string): string {
  const steps = (isObject(document.flow) && isObject(document.flow.steps) ? document.flow.steps : {}) as Record<
    string,
    JsonObject
  >;
  return stepTitle(document, steps[stepId]);
}

export function CaseForm({ document, names, initial, count, title, onLight, onSubmit, onCancel }: CaseFormProps) {
  const bridge = useBridge();
  const start = initial?.message ?? startingMessage(document);
  const channel = channelOf(document);
  const gmail = channel === 'gmail';
  const place = channel === 'gmail' || channel === 'slack' ? channel : null;
  const outside = initial !== null && fromOutside(initial);
  const [name, setName] = useState(initial?.name ?? COPY.defaultName(count + 1));
  const [from, setFrom] = useState(start.from);
  const [where, setWhere] = useState(start.where ?? '');
  const [subject, setSubject] = useState(start.subject ?? '');
  const [text, setText] = useState(start.text);
  const [attachments, setAttachments] = useState(start.attachments.join(', '));
  const [account, setAccount] = useState(start.account ?? FIRST_ACCOUNT);
  const answered = useMemo(() => answeredSteps(document), [document]);
  const [answers, setAnswers] = useState<Readonly<Record<string, string>>>(() => ({ ...(initial?.answers ?? {}) }));
  const steps = useMemo(() => stepIdsInOrder(document), [document]);
  const firstEnd = endStepOf(document);
  const [expectKind, setExpectKind] = useState<CaseExpectV1['kind']>(
    initial?.expect.kind ?? (firstEnd === null ? 'not-started' : 'ends-at'),
  );
  const [endStep, setEndStep] = useState(initial?.expect.kind === 'ends-at' ? initial.expect.step : (firstEnd ?? ''));
  const [through, setThrough] = useState<readonly string[]>(
    initial?.expect.kind === 'ends-at' ? initial.expect.through : [],
  );
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [tried, setTried] = useState<CaseResultV1 | null>(null);
  const accounts = accountsOf(document);

  const stepItems = steps.map((id) => ({ value: id, label: partsText(stepSentence(document, id)) }));
  const files = namesOf(attachments);
  const wrong = {
    name: name.trim() === '' ? COPY.nameNeeded : over(name, CASE_BOUNDS.name) ? COPY.tooLong(CASE_BOUNDS.name) : null,
    from: over(from, CASE_BOUNDS.from) ? COPY.tooLong(CASE_BOUNDS.from) : null,
    where: over(where, CASE_BOUNDS.where) ? COPY.tooLong(CASE_BOUNDS.where) : null,
    subject: over(subject, CASE_BOUNDS.subject) ? COPY.tooLong(CASE_BOUNDS.subject) : null,
    text: over(text, CASE_BOUNDS.text) ? COPY.tooLong(CASE_BOUNDS.text) : null,
    attachments:
      files.length > CASE_BOUNDS.attachments
        ? COPY.tooMany
        : files.some((file) => over(file, CASE_BOUNDS.attachmentName))
          ? COPY.tooLong(CASE_BOUNDS.attachmentName)
          : null,
  };
  const valid =
    Object.values(wrong).every((each) => each === null) && (expectKind === 'not-started' || steps.includes(endStep));

  /** The case as the form has it: every step that looks outside answering as chosen, or with its first outcome. */
  const input = (): WorkflowCaseInputV1 => ({
    name: name.trim(),
    message: {
      type: start.type,
      from: from.trim(),
      where: where.trim() === '' ? null : where.trim(),
      subject: gmail ? subject : null,
      text,
      attachments: files,
      account: account === FIRST_ACCOUNT ? null : account,
    },
    answers: Object.fromEntries(
      answered.map((step) => {
        const chosen = answers[step.stepId];
        return [
          step.stepId,
          chosen !== undefined && step.outcomes.includes(chosen) ? chosen : (step.outcomes[0] ?? ''),
        ];
      }),
    ),
    realJudges: false,
    expect:
      expectKind === 'not-started'
        ? { kind: 'not-started' }
        : { kind: 'ends-at', step: endStep, through: through.filter((step) => steps.includes(step)) },
    source: initial?.source ?? { kind: 'written' },
  });

  const tryIt = async () => {
    const asked = input();
    setBusy(true);
    setProblem(null);
    onLight({ n: null, input: asked, result: null, busy: true });
    // A quick try asks no judge for real: it is the form's, and costs nothing.
    const { results, problem: why } = await runInline(bridge, document, [asked]);
    const result = results[0] ?? null;
    setTried(result);
    setProblem(why);
    onLight(result === null ? null : { n: null, input: asked, result, busy: false });
    setBusy(false);
  };

  const submit = async () => {
    setBusy(true);
    setProblem(null);
    const done = await onSubmit(input());
    setBusy(false);
    if (!done) setProblem(COPY.notKept);
  };

  return (
    <section
      aria-label={title ?? (initial === null ? COPY.newTitle : COPY.editTitle)}
      data-slot="case-form"
      className="flex flex-col gap-(--cue-space-3)"
    >
      {/* One row (board `workflow-tools.html`): its title, then Cancel and Save; no line explaining it (W2). */}
      <header className="flex items-center gap-(--cue-space-2)">
        <h3 className="m-0 flex min-w-0 flex-1 flex-wrap items-center gap-(--cue-space-2) font-semibold text-fg">
          {title ?? (initial === null ? COPY.newTitle : COPY.editTitle)}
          {outside ? <FromOutsideMark /> : null}
        </h3>
        <Button size="sm" variant="secondary" disabled={busy} onClick={onCancel}>
          {COPY.cancel}
        </Button>
        <Button size="sm" variant="primary" disabled={busy || !valid} onClick={() => void submit()}>
          {COPY.saveShort}
        </Button>
      </header>
      <Field name="case-name" invalid={wrong.name !== null}>
        <FieldLabel>{COPY.name}</FieldLabel>
        <Input value={name} onValueChange={(value: string) => setName(value)} />
        <FieldError issues={wrong.name === null ? [] : [{ message: wrong.name }]} />
      </Field>
      <h4 className="m-0 font-semibold text-fg">{COPY.message}</h4>
      <Field name="case-from" invalid={wrong.from !== null}>
        <FieldLabel>{COPY.from}</FieldLabel>
        <Input value={from} spellCheck={false} onValueChange={(value: string) => setFrom(value)} />
        <FieldError issues={wrong.from === null ? [] : [{ message: wrong.from }]} />
      </Field>
      {place === null ? null : (
        <Field name="case-where" invalid={wrong.where !== null}>
          <FieldLabel>{COPY.where[place]}</FieldLabel>
          <Input value={where} spellCheck={false} onValueChange={(value: string) => setWhere(value)} />
          <FieldError issues={wrong.where === null ? [] : [{ message: wrong.where }]} />
        </Field>
      )}
      {gmail ? (
        <Field name="case-subject" invalid={wrong.subject !== null}>
          <FieldLabel>{COPY.subject}</FieldLabel>
          <Input value={subject} onValueChange={(value: string) => setSubject(value)} />
          <FieldError issues={wrong.subject === null ? [] : [{ message: wrong.subject }]} />
        </Field>
      ) : null}
      <Field name="case-text" invalid={wrong.text !== null}>
        <FieldLabel>{COPY.text}</FieldLabel>
        <Textarea rows={4} className="w-full" value={text} onChange={(event) => setText(event.target.value)} />
        <FieldError issues={wrong.text === null ? [] : [{ message: wrong.text }]} />
      </Field>
      <Field name="case-attachments" invalid={wrong.attachments !== null}>
        <FieldLabel>{COPY.attachments}</FieldLabel>
        <Input value={attachments} spellCheck={false} onValueChange={(value: string) => setAttachments(value)} />
        <FieldError issues={wrong.attachments === null ? [] : [{ message: wrong.attachments }]} />
      </Field>
      {accounts.length < 2 ? null : (
        <div className="flex flex-col gap-(--cue-space-1)">
          <span className="font-medium text-(length:--cue-text-label) text-fg-subtle">{COPY.account}</span>
          <Select
            aria-label={COPY.account}
            value={account === FIRST_ACCOUNT ? (accounts[0] ?? null) : account}
            items={accounts.map((id) => ({ value: id, label: aliasOf(names, id) }))}
            onValueChange={(chosen) => chosen !== null && setAccount(chosen === accounts[0] ? FIRST_ACCOUNT : chosen)}
          />
        </div>
      )}
      <section aria-label={COPY.answers} className="flex flex-col gap-(--cue-space-2)">
        <h4 className="m-0 font-semibold text-fg">{COPY.answersHeading}</h4>
        {answered.length === 0 ? <p className="text-fg-muted">{COPY.noAnswers}</p> : null}
        <ul className="flex flex-col gap-(--cue-space-2)">
          {answered.map((step) => {
            // Each step by its title (board `workflow-tools.html`: "Ask a judge"), its sentence on hover.
            const said = step.stepId === GATE_ANSWER ? COPY.gate : stepTitleOf(document, step.stepId);
            return (
              <li key={step.stepId} data-answer={step.stepId} className="flex flex-col gap-(--cue-space-1)">
                <span
                  className="text-(length:--cue-text-ui) text-fg-muted"
                  title={step.stepId === GATE_ANSWER ? undefined : partsText(stepSentence(document, step.stepId))}
                >
                  {said}
                </span>
                <Select
                  aria-label={COPY.answerOf(said)}
                  value={
                    (answers[step.stepId] !== undefined && step.outcomes.includes(answers[step.stepId] ?? '')
                      ? answers[step.stepId]
                      : step.outcomes[0]) ?? null
                  }
                  items={step.outcomes.map((outcome) => ({ value: outcome, label: outcomeWords(outcome) }))}
                  onValueChange={(chosen) =>
                    chosen !== null && setAnswers((before) => ({ ...before, [step.stepId]: chosen }))
                  }
                />
              </li>
            );
          })}
        </ul>
      </section>
      <section aria-label={COPY.whatShould} className="flex flex-col gap-(--cue-space-2)">
        <h4 className="font-medium text-(length:--cue-text-label) text-fg-subtle">{COPY.whatShould}</h4>
        <RadioGroup
          aria-label={COPY.whatShould}
          value={expectKind}
          onValueChange={(value) => setExpectKind(value as CaseExpectV1['kind'])}
        >
          <Radio value="not-started" label={COPY.notStart} />
          <Radio value="ends-at" label={COPY.endAt} disabled={steps.length === 0} />
        </RadioGroup>
        {expectKind === 'ends-at' ? (
          <div className="flex flex-col gap-(--cue-space-2) ps-(--cue-space-5)">
            <Select
              aria-label={COPY.endStep}
              value={endStep === '' ? null : endStep}
              items={stepItems}
              onValueChange={(chosen) => chosen !== null && setEndStep(chosen)}
            />
            {through.map((step, at) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the steps it passes are in the order the person gave them.
              <div key={at} className="flex items-center gap-(--cue-space-1)">
                <span className="shrink-0 text-(length:--cue-text-label) text-fg-muted">{COPY.passing}</span>
                <Select
                  aria-label={COPY.passingStep(at + 1)}
                  value={step}
                  items={stepItems}
                  onValueChange={(chosen) =>
                    chosen !== null &&
                    setThrough((before) => before.map((each, index) => (index === at ? chosen : each)))
                  }
                />
                <IconButton
                  size="sm"
                  icon={X}
                  aria-label={COPY.removePassing}
                  onClick={() => setThrough((before) => before.filter((_each, index) => index !== at))}
                />
              </div>
            ))}
            <Button
              size="sm"
              variant="ghost"
              icon={Plus}
              className="self-start"
              disabled={steps.length === 0 || through.length >= 8}
              onClick={() => setThrough((before) => [...before, steps[0] ?? ''])}
            >
              {COPY.addPassing}
            </Button>
          </div>
        ) : null}
      </section>
      {problem === null ? null : <Problem message={problem} />}
      {tried === null || busy ? null : (
        <section data-slot="case-try" className="flex flex-col gap-(--cue-space-2)">
          <p className="text-fg">
            <SaidWords said={resultSaid(input().expect, tried)} document={document} names={names} />
          </p>
          {tried.error === null ? <RunPath result={tried} document={document} names={names} /> : null}
        </section>
      )}
      <div className="flex flex-wrap items-center gap-(--cue-space-2)">
        <Button size="sm" variant="secondary" disabled={busy || !valid} onClick={() => void tryIt()}>
          {COPY.tryIt}
        </Button>
        {busy ? <Spinner size="sm" label={COPY.tryIt} /> : null}
      </div>
    </section>
  );
}
