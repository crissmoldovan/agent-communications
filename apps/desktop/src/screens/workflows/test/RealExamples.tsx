/**
 * Find real examples (0.37 round 3 §3.1–§3.3, board 6): messages from the person's own accounts that might be ones the
 * workflow is for, made into test cases one at a time.
 *
 * - **What it looks through, first:** the trigger's accounts' own mail or workspace, read-only, through the channel's
 *   own `search` (`gmailSearch`, `slackSearch`) over the last 90 days, with a query the app builds from the trigger
 *   and the person's words (`search-hits.ts`) — never a model's. Each hit is classified by the event service against
 *   the trigger's condition, for real: "Might start it", or "Close, but wouldn't start it". **Then, as a small extra,**
 *   the messages the event service saw and still holds, which rarely keep a message's words. Each read is said in
 *   plain words, ✓ or why it couldn't.
 * - **One at a time:** the message as outside text — who, where, when, its words and its attachments — and "Is this one
 *   of the messages this workflow is for?" **Yes, it's one of those** runs it on the draft and asks whether the end it
 *   reaches is right; **No, it shouldn't start it** keeps a case that shouldn't start; **Skip**. "Added so far: 3".
 * - **Always:** "These messages stay on this Mac. Your Claude reads only the ones you say yes to, when you let it." The
 *   cases added are kept on this Mac as the event service keeps any case; the ones the person said yes to are offered
 *   to Describe it only when they let it (`ExamplesOffer`, §3.4).
 */
import { Button, Chip, Field, FieldDescription, FieldLabel, Input, Select, Spinner } from '@cueplusplus/ui';
import { Check, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { type AccountNames, aliasOf } from '../../../account-aliases.ts';
import { useBridge } from '../../../bridge-context.tsx';
import { SenderWords } from '../../../components/OutsideText.tsx';
import { type Bridge, type CliResult, type DescribeProvider, errorMessage } from '../../../ipc.ts';
import type { JsonObject } from '../../../rule-editor/model.ts';
import { partsText, stepSentence } from '../../../workflows/canvas.ts';
import type {
  CaseExpectV1,
  CaseMessageV1,
  CaseResultV1,
  ExampleCandidateV1,
  ExampleHitV1,
  WorkflowCaseInputV1,
} from '../../../workflows/conversation-types.ts';
import { FromOutsideMark, Problem, SenderText } from '../../events/parts.tsx';
import { runnable } from '../conversation/PlayedCase.tsx';
import { StepWords } from '../StepWords.tsx';
import { EXAMPLES_COPY as COPY, FORM_COPY } from './copy.ts';
import { accountsOf, CASE_BOUNDS, channelOf, eventTypeOf, stepIdsInOrder } from './model.ts';
import type { ShownCase } from './parts.tsx';
import { readCaseMessage } from './read-cases.ts';
import { gmailHits, LOOK_BACK_DAYS, SEARCH_LIMIT, searchQuery, slackHits, WORDS_MAX } from './search-hits.ts';
import { type Cases, runInline } from './use-cases.ts';

/** At most this many candidates a search (§3.2). */
const CANDIDATES_MAX = 20;

/** One read, said: what was looked through, or why it couldn't be. */
interface Looked {
  readonly ok: boolean;
  readonly words: string;
  /** The reason it couldn't, in the CLI's words. */
  readonly why?: string;
}

/** A real example the person said yes to: what Describe it may be let to read (§3.4). */
export interface PickedExample {
  readonly message: CaseMessageV1;
  readonly sourceId: string;
}

type Reply = CliResult | { status: 'thrown'; message: string };

async function ask(bridge: Bridge, call: Parameters<Bridge['cli']>[0]): Promise<Reply> {
  try {
    return await bridge.cli(call);
  } catch (error) {
    return { status: 'thrown', message: errorMessage(error) };
  }
}

/**
 * The event service's refusal of a draft that doesn't read (`workflow examples`: "the workflow doesn't read: …"): the
 * conversation lists that problem, so the panel says once, plainly, that nothing can be checked until it is fixed.
 */
const doesNotRead = (reply: Reply) =>
  (reply.status === 'failed' || reply.status === 'thrown') && /^the workflow doesn['’]t read/u.test(reply.message);

const why = (reply: Reply) =>
  reply.status === 'failed'
    ? reply.message
    : reply.status === 'thrown'
      ? reply.message
      : 'The answer could not be read.';

/** `workflow examples`'s candidates, read at the edge: a candidate of a shape the app doesn't know is left out. */
function readCandidates(data: unknown): ExampleCandidateV1[] {
  const fields = typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {};
  const list = Array.isArray(fields.candidates) ? fields.candidates : [];
  return list.flatMap((raw, at): ExampleCandidateV1[] => {
    const each = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
    const source = each.source as Record<string, unknown> | undefined;
    if (
      (each.kind !== 'might-start' && each.kind !== 'close') ||
      source?.kind !== 'real' ||
      (source.channel !== 'gmail' && source.channel !== 'slack') ||
      typeof source.account !== 'string' ||
      typeof source.sourceId !== 'string' ||
      typeof source.at !== 'string'
    )
      return [];
    try {
      return [
        {
          message: readCaseMessage(each.message, `workflow examples.candidates[${at}].message`),
          source: {
            kind: 'real',
            channel: source.channel,
            account: source.account,
            sourceId: source.sourceId,
            at: source.at,
          },
          kind: each.kind,
        },
      ];
    } catch {
      return [];
    }
  });
}

/** A day as the card says it: "3 Oct". */
function dayWords(at: string): string {
  const date = new Date(at);
  return Number.isNaN(date.getTime()) || date.getTime() === 0
    ? ''
    : date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

/** What a real case is called: who wrote it, where, when, cut to a case name's 80 characters. */
function caseName(candidate: ExampleCandidateV1, gmail: boolean): string {
  const { message } = candidate;
  const who = message.from.replace(/\s*<[^>]*>\s*$/u, '').trim() || COPY.unknownSender;
  const where = message.where ?? (gmail ? COPY.inbox : COPY.direct);
  const name = COPY.caseName(who, where, dayWords(candidate.source.at)).replace(/,\s*$/u, '');
  const chars = [...name];
  return chars.length > CASE_BOUNDS.name ? `${chars.slice(0, CASE_BOUNDS.name - 1).join('')}…` : name;
}

/** The case a candidate becomes, should it `expect` so. */
function caseOf(candidate: ExampleCandidateV1, gmail: boolean, expect: CaseExpectV1): WorkflowCaseInputV1 {
  return {
    name: caseName(candidate, gmail),
    message: candidate.message,
    answers: {},
    realJudges: false,
    expect,
    source: candidate.source,
  };
}

/**
 * The message as the card quotes it: who · where · when, its words and its attachments, all outside text. Its subject
 * and its text stand on their own, so they are plain (`SenderWords`, screen text design T5); who, where and its
 * attachments sit in a line of the app's words, so they keep their boxes.
 */
function Quoted({ candidate, gmail }: { candidate: ExampleCandidateV1; gmail: boolean }) {
  const { message } = candidate;
  const when = dayWords(candidate.source.at);
  return (
    <blockquote
      data-slot="example-message"
      className="m-0 flex flex-col gap-(--cue-space-1) rounded-control border-accent border-s-2 bg-surface-2 p-(--cue-space-2)"
    >
      <p className="flex flex-wrap items-center gap-(--cue-space-1) text-(length:--cue-text-label) text-fg-muted">
        <SenderText text={message.from === '' ? COPY.unknownSender : message.from} />
        <span aria-hidden="true">·</span>
        {message.where === null ? <span>{gmail ? COPY.inbox : COPY.direct}</span> : <SenderText text={message.where} />}
        {when === '' ? null : (
          <>
            <span aria-hidden="true">·</span>
            <span>{when}</span>
          </>
        )}
      </p>
      {message.subject === null ? null : (
        <p className="font-medium text-fg">
          <SenderWords text={message.subject} />
        </p>
      )}
      <p data-slot="example-text" className="text-fg">
        <SenderWords text={message.text} />
      </p>
      {message.attachments.length === 0 ? null : (
        <p className="text-(length:--cue-text-label) text-fg-muted">
          {`${COPY.attachments}: `}
          <SenderText text={message.attachments.join(', ')} />
        </p>
      )}
    </blockquote>
  );
}

/** Where the person says a "yes" should end: the run's end, or another step. */
function EndAt({
  document,
  names,
  result,
  onAdd,
}: {
  document: JsonObject;
  names: AccountNames;
  result: CaseResultV1 | null;
  onAdd: (end: string) => void;
}) {
  const steps = useMemo(() => stepIdsInOrder(document), [document]);
  const ended = result?.started === true && result.error === null ? (result.path.at(-1) ?? null) : null;
  const [other, setOther] = useState<string | null>(ended === null ? (steps.at(-1) ?? null) : null);
  const choice = (
    <span className="flex flex-wrap items-center gap-(--cue-space-2)">
      <Select
        aria-label={COPY.endStep}
        value={other}
        placeholder={COPY.endStep}
        items={steps.map((id) => ({ value: id, label: partsText(stepSentence(document, id)) }))}
        onValueChange={(chosen) => setOther(chosen)}
      />
      <Button size="sm" variant="secondary" disabled={other === null} onClick={() => other !== null && onAdd(other)}>
        {COPY.add}
      </Button>
    </span>
  );
  if (ended === null)
    return (
      <div data-slot="example-end" className="flex flex-col gap-(--cue-space-2)">
        <p className="text-fg">{COPY.doesNotStart}</p>
        {choice}
      </div>
    );
  return (
    <div data-slot="example-end" className="flex flex-col gap-(--cue-space-2)">
      <p className="text-fg">
        {`${COPY.endsAt} `}
        <StepWords parts={stepSentence(document, ended)} names={names} />
        {`. ${COPY.right}`}
      </p>
      <span className="flex flex-wrap items-center gap-(--cue-space-2)">
        <Button size="sm" variant="primary" onClick={() => onAdd(ended)}>
          {COPY.rightYes}
        </Button>
        <span className="text-(length:--cue-text-label) text-fg-muted">{COPY.rightNo}</span>
      </span>
      {choice}
    </div>
  );
}

export interface RealExamplesProps {
  document: JsonObject;
  names: AccountNames;
  cases: Cases;
  /** A case the person said yes to was added: Describe it may be let to read it (§3.4). */
  onPicked: (picked: PickedExample) => void;
  onLight: (shown: ShownCase | null) => void;
  onDone: () => void;
}

export function RealExamples({ document, names, cases, onPicked, onLight, onDone }: RealExamplesProps) {
  const bridge = useBridge();
  const channel = channelOf(document);
  const gmail = channel === 'gmail';
  const accounts = accountsOf(document);
  const [words, setWords] = useState('');
  const [looking, setLooking] = useState(true);
  const [looked, setLooked] = useState<readonly Looked[]>([]);
  const [candidates, setCandidates] = useState<readonly ExampleCandidateV1[]>([]);
  const [at, setAt] = useState(0);
  const [added, setAdded] = useState(0);
  const [stage, setStage] = useState<
    { kind: 'asking' } | { kind: 'running' } | { kind: 'end'; result: CaseResultV1 | null }
  >({ kind: 'asking' });
  const [problem, setProblem] = useState<string | null>(null);
  // The draft itself doesn't read (a problem the conversation lists): nothing can be checked against it, said once.
  const [unreadable, setUnreadable] = useState(false);
  const live = useRef(true);
  // Live again on every mount: StrictMode mounts, unmounts and mounts again in a dev build, and a look must not bail.
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  // What is kept already is not offered again.
  const keptIds = useMemo(
    () => new Set(cases.rows.flatMap((row) => (row.input.source.kind === 'real' ? [row.input.source.sourceId] : []))),
    [cases.rows],
  );

  /** Looks through the trigger's accounts, then the record, for `said`: what was kept already is not offered again. */
  const look = async (said: string) => {
    setLooking(true);
    setProblem(null);
    let draftUnreadable = false;
    const lines: Looked[] = [];
    const type = eventTypeOf(document);
    const query = searchQuery(document, said, Date.now());
    const hits: ExampleHitV1[] = [];
    const request = {
      document: runnable(document),
      words: said.trim() === '' ? null : said.trim().slice(0, WORDS_MAX),
      since: `${LOOK_BACK_DAYS}d`,
      limit: CANDIDATES_MAX,
    };
    // The person's own mail or workspace first: the channel's own search, read-only.
    if (channel === 'gmail' || channel === 'slack')
      for (const account of accounts) {
        const alias = names.get(account)?.alias ?? null;
        if (alias === null) {
          lines.push({ ok: false, words: COPY.searchFailed(account), why: COPY.noName });
          continue;
        }
        const reply = await ask(
          bridge,
          channel === 'gmail'
            ? { kind: 'gmailSearch', inbox: alias, query, limit: SEARCH_LIMIT }
            : { kind: 'slackSearch', workspace: alias, query, limit: SEARCH_LIMIT },
        );
        if (reply.status !== 'ok') {
          lines.push({ ok: false, words: COPY.searchFailed(alias), why: why(reply) });
          continue;
        }
        const found = channel === 'gmail' ? gmailHits(reply.data, account, type) : slackHits(reply.data, account, type);
        hits.push(...found);
        lines.push({ ok: true, words: COPY.searched(alias, found.length) });
      }
    else lines.push({ ok: false, words: COPY.notSearchable });
    const found: ExampleCandidateV1[] = [];
    if (hits.length > 0 && !draftUnreadable) {
      const reply = await ask(bridge, { kind: 'eventsWorkflowExamples', request: { ...request, hits } });
      if (reply.status === 'ok') found.push(...readCandidates(reply.data));
      else if (doesNotRead(reply)) draftUnreadable = true;
      else setProblem(why(reply));
    }
    // Then, a small extra: what the event service saw itself and still holds. A draft that doesn't read is not asked
    // again: the answer would be the same.
    if ((channel === 'gmail' || channel === 'slack') && !draftUnreadable) {
      const reply = await ask(bridge, { kind: 'eventsWorkflowExamples', request: { ...request, hits: null } });
      if (reply.status === 'ok') {
        const seen = new Set(found.map((each) => `${each.source.channel}:${each.source.sourceId}`));
        const more = readCandidates(reply.data).filter(
          (each) => !seen.has(`${each.source.channel}:${each.source.sourceId}`),
        );
        found.push(...more);
        lines.push({ ok: true, words: COPY.record(more.length) });
      } else if (doesNotRead(reply)) draftUnreadable = true;
      else lines.push({ ok: false, words: COPY.recordFailed, why: why(reply) });
    }
    if (!live.current) return;
    setUnreadable(draftUnreadable);
    // The ones that might start it first, newest first; at most 20; none kept already.
    const ordered = found
      .filter((each) => !keptIds.has(each.source.sourceId))
      .sort(
        (left, right) =>
          (left.kind === right.kind ? 0 : left.kind === 'might-start' ? -1 : 1) ||
          Date.parse(right.source.at) - Date.parse(left.source.at),
      )
      .slice(0, CANDIDATES_MAX);
    setLooked(lines);
    setCandidates(ordered);
    setAt(0);
    setStage({ kind: 'asking' });
    setLooking(false);
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: the first look runs once, as the panel opens.
  useEffect(() => {
    void look('');
  }, []);

  const candidate = candidates[at] ?? null;
  const next = () => {
    setAt((before) => before + 1);
    setStage({ kind: 'asking' });
    onLight(null);
  };

  const keep = async (input: WorkflowCaseInputV1, picked: boolean) => {
    const kept = await cases.add(input);
    if (kept === 'failed') {
      setProblem(cases.problem ?? FORM_COPY.notKept);
      return;
    }
    setAdded((before) => before + 1);
    if (picked && candidate !== null) onPicked({ message: candidate.message, sourceId: candidate.source.sourceId });
    next();
  };

  const yes = async () => {
    if (candidate === null) return;
    setStage({ kind: 'running' });
    const input = caseOf(candidate, gmail, { kind: 'not-started' });
    onLight({ n: null, input, result: null, busy: true });
    const { results, problem: wrong } = await runInline(bridge, document, [input]);
    const result = results[0] ?? null;
    if (!live.current) return;
    if (wrong !== null) setProblem(wrong);
    onLight(result === null ? null : { n: null, input, result, busy: false });
    setStage({ kind: 'end', result });
  };

  const where = accounts.map((id) => aliasOf(names, id)).join(', ');
  return (
    <section aria-label={COPY.title} data-slot="real-examples" className="flex flex-col gap-(--cue-space-3)">
      <header className="flex flex-col gap-(--cue-space-1)">
        <div className="flex items-center gap-(--cue-space-2)">
          <h3 className="min-w-0 font-semibold text-fg">
            {COPY.title} <span className="font-normal text-fg-muted">{COPY.where(where, LOOK_BACK_DAYS)}</span>
          </h3>
          <Button size="sm" variant="ghost" className="ml-auto" onClick={onDone}>
            {COPY.done}
          </Button>
        </div>
        <p data-slot="examples-stay" className="text-(length:--cue-text-label) text-fg-muted">
          {COPY.stays}
        </p>
      </header>
      <form
        className="flex items-end gap-(--cue-space-2)"
        onSubmit={(event) => {
          event.preventDefault();
          if (!looking) void look(words);
        }}
      >
        <Field name="example-words" className="min-w-0 flex-1">
          <FieldLabel>{COPY.words}</FieldLabel>
          <Input value={words} onValueChange={(value: string) => setWords(value.slice(0, WORDS_MAX))} />
          <FieldDescription>{COPY.wordsHint}</FieldDescription>
        </Field>
        <Button size="sm" variant="secondary" type="submit" disabled={looking}>
          {COPY.look}
        </Button>
      </form>
      {looking ? <Spinner size="sm" label={COPY.looking} /> : null}
      {looked.length === 0 || looking ? null : (
        <section aria-label={COPY.looked} className="flex flex-col gap-(--cue-space-1)">
          <h4 className="sr-only">{COPY.looked}</h4>
          <ul className="flex flex-col gap-(--cue-space-1) text-(length:--cue-text-label)">
            {looked.map((line, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the lines come in the order the reads were made.
              <li key={index} data-looked={line.ok ? 'ok' : 'failed'} className="flex items-start gap-(--cue-space-1)">
                {line.ok ? (
                  <Check aria-hidden="true" className="mt-0.5 size-(--cue-icon-sm) shrink-0 text-ok" />
                ) : (
                  <X aria-hidden="true" className="mt-0.5 size-(--cue-icon-sm) shrink-0 text-warn" />
                )}
                <span className="text-fg-muted">
                  {line.words}
                  {line.why === undefined ? null : ` ${line.why}`}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {problem === null ? null : <Problem message={problem} />}
      {looking ? null : unreadable ? (
        <p data-slot="draft-unreadable" className="text-fg">
          {COPY.draftUnreadable}
        </p>
      ) : candidates.length === 0 ? (
        <p className="text-fg-muted">{COPY.none}</p>
      ) : candidate === null ? (
        <p className="text-fg">{COPY.allSeen}</p>
      ) : (
        <section aria-label={COPY.card} data-slot="example-card" className="flex flex-col gap-(--cue-space-2)">
          <p className="flex flex-wrap items-center gap-(--cue-space-2) text-(length:--cue-text-label) text-fg-muted">
            {COPY.counter(at + 1, candidates.length)}
            <Chip tone={candidate.kind === 'might-start' ? 'accent' : 'neutral'} variant="tag" data-slot="example-kind">
              {candidate.kind === 'might-start' ? COPY.mightStart : COPY.close}
            </Chip>
            <FromOutsideMark />
          </p>
          <Quoted candidate={candidate} gmail={gmail} />
          {stage.kind === 'end' ? (
            <EndAt
              key={at}
              document={document}
              names={names}
              result={stage.result}
              onAdd={(end) => void keep(caseOf(candidate, gmail, { kind: 'ends-at', step: end, through: [] }), true)}
            />
          ) : (
            <>
              <p className="font-medium text-fg">{COPY.question}</p>
              <div className="flex flex-wrap items-center gap-(--cue-space-2)">
                <Button size="sm" variant="primary" loading={stage.kind === 'running'} onClick={() => void yes()}>
                  {COPY.yes}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={stage.kind === 'running'}
                  onClick={() => void keep(caseOf(candidate, gmail, { kind: 'not-started' }), false)}
                >
                  {COPY.no}
                </Button>
                <Button size="sm" variant="ghost" disabled={stage.kind === 'running'} onClick={next}>
                  {COPY.skip}
                </Button>
              </div>
            </>
          )}
        </section>
      )}
      <p data-slot="examples-added" className="text-(length:--cue-text-label) text-fg-muted">
        {COPY.added(added)}
      </p>
    </section>
  );
}

/**
 * The offer in the conversation (§3.4): "Let your Claude on this Mac read the 3 examples you picked? They go marked as
 * someone else's words." — naming who reads them, the provider of the conversation's key when it has one (security
 * review L1), and that a copy stays there (L2). Yes sends them in the next turn, inside the untrusted envelope, as
 * examples; No keeps them as test cases only. Nothing the person didn't say yes to is ever among them. It is asked again
 * when the provider changes after a yes, before they go to the new one.
 */
export function ExamplesOffer({
  count,
  provider,
  busy,
  onYes,
  onNo,
}: {
  count: number;
  provider: DescribeProvider;
  busy: boolean;
  onYes: () => void;
  onNo: () => void;
}) {
  return (
    <section
      aria-label={COPY.offerRegion}
      data-slot="examples-offer"
      className="flex flex-col gap-(--cue-space-2) rounded-control border border-border bg-surface-2 p-(--cue-space-3)"
    >
      <p className="text-fg">{COPY.offer(count, provider)}</p>
      <div className="flex items-center gap-(--cue-space-2)">
        <Button size="sm" variant="primary" disabled={busy} onClick={onYes}>
          {COPY.offerYes}
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onNo}>
          {COPY.offerNo}
        </Button>
      </div>
    </section>
  );
}
