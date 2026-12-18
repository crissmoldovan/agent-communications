/**
 * Suggestions (screens rework 2026-11-16, board `workflow-tools.html`): Simplify and Analyse in one pane, opened by
 * Suggest…. One header — Suggestions, how many, Analyse (or Run again), × — one quiet line of where Analyse runs and
 * what it read, then a calm row per suggestion: what it changes, in words, and why. The row picked is marked on the
 * canvas, and under the rows says Now and After, with Apply and Skip; a part of the rule text has its text behind Show
 * as text. With nothing to suggest the pane is one empty state, with Ask Claude….
 *
 * - **Nothing goes to a model on its own.** A simpler version's changes are the event service's own rules, found on this
 *   Mac whenever the draft changes and offered only when every test case still ends the same (`use-simpler.ts`).
 *   Analyse sends the workflow's text to an AI account, so it runs only when Analyse is pressed (`use-analyse.ts`);
 *   what it sends is said in the pane's ⓘ.
 * - **Apply is any edit.** It goes through the editor's one undo stack, as Analyse and Simplify always did: in the
 *   draft, unsaved, and approved only through Review and approve…. Skip puts a suggestion away.
 * - **Ask Claude…** asks Describe it for a simpler version; its answer comes back here, checked against the cases.
 *
 * Everything a model or a sender wrote — a suggestion's why and after, Claude's words, the event service's account of
 * what it sent — is outside text: shown as text, never as markup.
 */
import { Button, IconButton, Link, SegmentedControl } from '@cueplusplus/ui';
import { Lightbulb, Sparkles, X } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import type { AccountNames } from '../../../account-aliases.ts';
import { InfoPopover } from '../../../components/InfoPopover.tsx';
import { ListItem, ListItems, RowLines } from '../../../components/ListItems.tsx';
import { LoadingPanelRows } from '../../../components/Loading.tsx';
import { OutsideText } from '../../../components/OutsideText.tsx';
import { UntrustedText } from '../../../components/UntrustedText.tsx';
import { ANALYSE_PROVIDERS, type AnalyseProvider } from '../../../ipc.ts';
import { useNavigate } from '../../../navigation.tsx';
import { type AnalyseResult, applicable, applySuggestions } from '../../../rule-editor/analyse.ts';
import { ANALYSE_COPY } from '../../../rule-editor/copy.ts';
import type { JsonObject } from '../../../rule-editor/model.ts';
import { offeredProviders, PROVIDER_WORDS, ProgramProblemLine, useLocalAccounts } from '../../events/AnalyseParts.tsx';
import { Problem, Sentence } from '../../events/parts.tsx';
import { useOpenWorkspacePart } from '../../tenant/TenantProvider.tsx';
import type { Analysing } from '../analyse/use-analyse.ts';
import { stepIdsOf } from '../conversation/use-conversation.ts';
import type { ProposalCheck } from '../simplify/check.ts';
import type { Cases } from '../test/use-cases.ts';
import { type AgentSimpler, useSimpler } from './use-simpler.ts';
import { proposalNowAfter, proposalTitle, suggestionNowAfter, suggestionTitle } from './words.ts';

export const SUGGEST_COPY = {
  open: 'Suggest…',
  title: 'Suggestions',
  close: 'Close suggestions',
  analyse: 'Analyse',
  again: 'Run again',
  about: [
    'Ways to make the workflow simpler or clearer: steps it doesn’t need, checked against your test cases, and Analyse’s rewrites of its words.',
    'Analyse sends the workflow’s own text and content-free counts of its last 30 days to the AI this workspace chose for it; never a message or anything from one.',
    'Nothing changes until you apply one, and nothing runs until you approve the new version.',
  ],
  on: (where: string) => `On ${where}`,
  where: 'OpenRouter or Anthropic',
  days: (days: number) => `last ${days} days`,
  messages: (count: number) => (count === 1 ? '1 message' : `${count} messages`),
  now: 'Now',
  after: 'After',
  apply: 'Apply',
  skip: 'Skip',
  showText: 'Show as text',
  claude: 'Claude’s simpler version',
  steps: (count: number) => (count === 1 ? '1 step' : `${count} steps`),
  stillPass: (passed: number, total: number) =>
    `${passed} of ${total} test ${total === 1 ? 'case still passes' : 'cases still pass'}`,
  noCases: 'No test cases to check it against',
  noCasesAgent: 'Add test cases first, so it can be checked',
  differs: (differ: number, total: number) => `${differ} of ${total} test cases would end another way`,
  waiting: 'Claude is working on one in Describe it',
  nothing: 'Nothing to suggest',
  nothingLine: (analysed: boolean) => (analysed ? 'Its steps and the last 30 days look fine.' : 'Its steps look fine.'),
  askClaude: 'Ask Claude…',
  applied: 'Applied to the draft.',
  notApplied: 'It no longer fits the draft: its part changed since Analyse read it.',
} as const;

/** The most of a model's why a row says: the row cuts it to its width; its detail says it whole. */
const WHY_MOST = 160;

/** One suggestion, from wherever it came, as a row and what its detail says. */
interface Row {
  readonly key: string;
  readonly title: string;
  /** Its why, one line: the event service's words, or a model's (outside text). */
  readonly why: ReactNode;
  /** The step it is about, marked on the canvas. */
  readonly step: string | null;
  readonly detail: ReactNode;
  /** What Apply puts in the draft; null for a note, which is only to read. */
  readonly apply: (() => JsonObject | null) | null;
  /** Its rule text, behind Show as text. */
  readonly text: { readonly before: string; readonly after: string } | null;
}

/** Now and After, as the board draws them: a quiet block, the after inserted. */
function NowAfter({ now, after }: { now: ReactNode; after: ReactNode }) {
  return (
    <dl
      data-slot="now-after"
      className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-(--cue-space-3) gap-y-(--cue-space-1) rounded-control bg-surface-2 px-(--cue-space-3) py-(--cue-space-2) text-(length:--cue-text-ui)"
    >
      <dt className="text-fg-subtle">{SUGGEST_COPY.now}</dt>
      <dd data-slot="now" className="m-0 min-w-0 text-fg-muted">
        {now}
      </dd>
      <dt className="text-fg-subtle">{SUGGEST_COPY.after}</dt>
      <dd data-slot="after" className="m-0 min-w-0 text-fg">
        {after}
      </dd>
    </dl>
  );
}

/** A check's line: how many cases still pass, or that there are none to check it against. */
function checkWords(check: ProposalCheck | null, noCases: boolean): string | null {
  if (noCases) return SUGGEST_COPY.noCases;
  return check === null ? null : SUGGEST_COPY.stillPass(check.passed, check.total);
}

/** Where Analyse ran, or why no model did, with the way to fix it: AI accounts for a key, the workspace's AI part. */
function RanOn({ result, tenant }: { result: AnalyseResult; tenant: string | null }) {
  const navigate = useNavigate();
  const openPart = useOpenWorkspacePart();
  const { model } = result;
  if (model.ran && model.name !== null) return null;
  // A local account that could not be run says why in its own line (`ProgramProblemLine`), and once.
  if (model.reason === null && model.problem !== null) return null;
  const words =
    model.reason === 'NO_KEY'
      ? ANALYSE_COPY.noKey
      : model.reason === 'NO_MODEL_PARTS'
        ? ANALYSE_COPY.noModelParts
        : model.reason === 'AI_ACCOUNT_NOT_ENABLED'
          ? ANALYSE_COPY.notEnabled
          : ANALYSE_COPY.noModel;
  return (
    <p data-slot="ran-on" className="m-0 text-(length:--cue-text-ui) text-fg-muted">
      {words}
      {model.reason === 'NO_KEY' && navigate !== null ? (
        <>
          {' '}
          <Link
            href="#ai-accounts"
            onClick={(event) => {
              event.preventDefault();
              navigate({ screen: 'ai-accounts' });
            }}
          >
            {ANALYSE_COPY.addKey}
          </Link>
        </>
      ) : model.reason === 'AI_ACCOUNT_NOT_ENABLED' && openPart !== null ? (
        <>
          {' '}
          <Link
            href="#workspace-ai"
            onClick={(event) => {
              event.preventDefault();
              openPart('ai', tenant);
            }}
          >
            {ANALYSE_COPY.enableOne}
          </Link>
        </>
      ) : null}
    </p>
  );
}

export function SuggestPane({
  analysing,
  cases,
  agent,
  document,
  names,
  choice,
  tenant,
  onApply,
  onAskAgent,
  onPick,
  onClose,
}: {
  analysing: Analysing;
  /** The workflow's test cases, which a simpler version's changes are checked against. */
  cases: Cases;
  agent: AgentSimpler | null;
  /** The draft as the designer holds it now. */
  document: JsonObject;
  names: AccountNames;
  /** This workspace's choice for Analyse, an AI account's id, when it has one: where a model would run. */
  choice: string | null;
  tenant: string | null;
  /** Puts a version in the draft, as any edit, through the one undo stack: nothing is saved. */
  onApply: (next: JsonObject) => void;
  /** Ask Claude…: Describe it is asked for a simpler version. */
  onAskAgent: () => void;
  /** The step the picked suggestion is about, to mark on the canvas; null for none. */
  onPick: (stepId: string | null) => void;
  onClose: () => void;
}) {
  const { state, skipped } = analysing;
  // Which of the person's own Claude and Codex Run on may offer: signed in here, and enabled in this workspace.
  const localAccounts = useLocalAccounts();
  // A simpler version's changes: found while the pane is open, again on each change to the draft.
  const simpler = useSimpler({ document, cases, agent });
  const [put, setPut] = useState<ReadonlySet<string>>(new Set());
  const [picked, setPicked] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [asText, setAsText] = useState(false);
  const result = state.state === 'ready' ? state.result : null;

  const rows = useMemo((): Row[] => {
    const own: Row[] = simpler.offered.map(({ proposal, check }) => {
      const { now, after } = proposalNowAfter(document, proposal);
      const line = checkWords(check, simpler.noCases);
      return {
        // By what it does, not the id the event service gave it this time: a change Skip put away stays away, and
        // the next draft's changes are their own.
        key: `simpler:${proposal.rule}:${proposal.steps.join(',')}`,
        title: proposalTitle(document, proposal),
        why: <UntrustedText text={proposal.why} />,
        step: proposal.steps[0] ?? null,
        detail: (
          <>
            <NowAfter now={<UntrustedText text={now} />} after={<UntrustedText text={after} />} />
            {line === null ? null : <p className="m-0 text-(length:--cue-text-ui) text-fg-muted">{line}</p>}
          </>
        ),
        apply: () => proposal.document,
        text: null,
      };
    });
    const agentRow: Row[] =
      simpler.agent === null || agent?.state !== 'answered'
        ? []
        : [
            {
              key: 'agent',
              title: SUGGEST_COPY.claude,
              why: agent.say === '' ? null : <OutsideText text={agent.say} oneLine={WHY_MOST} />,
              step: null,
              detail: (
                <>
                  <NowAfter
                    now={SUGGEST_COPY.steps(stepIdsOf(document).length)}
                    after={SUGGEST_COPY.steps(stepIdsOf(simpler.agent.document).length)}
                  />
                  {agent.say === '' ? null : (
                    <p data-slot="simpler-say" className="m-0 text-(length:--cue-text-ui) text-fg">
                      <OutsideText text={agent.say} />
                    </p>
                  )}
                  <p data-slot="simpler-agent-check" className="m-0 text-(length:--cue-text-ui) text-fg-muted">
                    {simpler.noCases
                      ? SUGGEST_COPY.noCasesAgent
                      : simpler.agent.offered
                        ? checkWords(simpler.agent.check, false)
                        : SUGGEST_COPY.differs(
                            simpler.agent.check?.differs.length ?? 0,
                            simpler.agent.check?.total ?? 0,
                          )}
                  </p>
                </>
              ),
              apply: simpler.agent.offered ? () => simpler.agent?.document ?? null : null,
              text: null,
            },
          ];
    const analysed: Row[] = (result?.suggestions ?? []).flatMap((suggestion, index): Row[] => {
      if (skipped.has(index)) return [];
      const shown = suggestionNowAfter(document, suggestion);
      const canApply = applicable(suggestion);
      return [
        {
          key: `analyse:${index}`,
          title: suggestionTitle(document, suggestion),
          why: suggestion.why === '' ? null : <OutsideText text={suggestion.why} oneLine={WHY_MOST} />,
          step: suggestion.step ?? null,
          detail: (
            <>
              {shown === null ? null : shown.kind === 'text' ? (
                <NowAfter
                  now={<UntrustedText text={`“${shown.now}”`} />}
                  after={<OutsideText text={`“${shown.after}”`} />}
                />
              ) : shown.kind === 'rule' ? (
                <NowAfter
                  now={
                    <span className="font-mono">
                      <UntrustedText text={shown.now} />
                    </span>
                  }
                  after={
                    <span className="font-mono">
                      <OutsideText text={shown.after} />
                    </span>
                  }
                />
              ) : (
                <NowAfter
                  now={<Sentence parts={shown.now} names={names} />}
                  after={<Sentence parts={shown.after} names={names} />}
                />
              )}
              {canApply || suggestion.why === '' ? null : (
                <p data-slot="why" className="m-0 text-(length:--cue-text-ui) text-fg-muted">
                  <OutsideText text={suggestion.why} />
                </p>
              )}
            </>
          ),
          apply: canApply
            ? () => {
                const applied = applySuggestions(document, [suggestion]);
                return applied.notApplied.length > 0 ? null : applied.document;
              }
            : null,
          // A part of the rule text said in words has its text behind Show as text; one said as its text has none.
          text:
            canApply && shown?.kind === 'words' && suggestion.before !== null && suggestion.after !== null
              ? { before: suggestion.before, after: suggestion.after }
              : null,
        },
      ];
    });
    return [...own, ...agentRow, ...analysed].filter((row) => !put.has(row.key));
  }, [agent, document, names, put, result, simpler, skipped]);

  const current = rows.find((row) => row.key === picked) ?? rows[0] ?? null;
  const step = current?.step ?? null;
  useEffect(() => onPick(step), [onPick, step]);
  useEffect(() => () => onPick(null), [onPick]);

  const putAway = (row: Row) => {
    setPut((before) => new Set([...before, row.key]));
    setPicked(null);
    setAsText(false);
    if (row.key.startsWith('analyse:')) analysing.keep(Number(row.key.slice('analyse:'.length)), false);
  };
  const apply = (row: Row) => {
    const next = row.apply?.() ?? null;
    if (next === null) {
      setSaid(SUGGEST_COPY.notApplied);
      return;
    }
    setSaid(SUGGEST_COPY.applied);
    putAway(row);
    onApply(next);
  };

  const offered = result === null ? [] : offeredProviders(result.model, localAccounts, tenant);
  const where = result?.model.ran === true && result.model.name !== null ? result.model.name : null;
  // The workspace's choice: a key's provider, or the person's own signed-in Claude or Codex (owner decision 2026-11-18).
  const chosen = (ANALYSE_PROVIDERS as readonly (string | null)[]).includes(choice)
    ? PROVIDER_WORDS[choice as AnalyseProvider]
    : SUGGEST_COPY.where;
  const running = state.state === 'running';
  const busy = simpler.busy || running;
  const nothing = !busy && rows.length === 0 && agent?.state !== 'waiting';
  const press = (provider?: AnalyseProvider) => {
    setSaid(null);
    setPut((before) => new Set([...before].filter((key) => !key.startsWith('analyse:'))));
    analysing.analyse(provider);
  };
  const about = model(result) ?? SUGGEST_COPY.about;

  return (
    <section
      aria-label={SUGGEST_COPY.title}
      data-slot="suggest-panel"
      className="flex min-h-0 flex-col gap-(--cue-space-3)"
    >
      {/* One row (board `workflow-tools.html`): its name and count, Analyse or Run again, and ×. */}
      <header className="flex items-center gap-(--cue-space-2)">
        <h3 className="m-0 font-semibold text-fg">{SUGGEST_COPY.title}</h3>
        <InfoPopover term={SUGGEST_COPY.title} sentences={about} />
        {busy || rows.length === 0 ? null : (
          <span data-slot="suggestion-count" className="text-fg-muted tabular-nums">
            {rows.length}
          </span>
        )}
        <span className="flex-1" />
        <Button
          size="sm"
          variant={state.state === 'start' ? 'primary' : 'secondary'}
          {...(state.state === 'start' ? { icon: Lightbulb } : {})}
          loading={running}
          onClick={() => press()}
        >
          {state.state === 'start' ? SUGGEST_COPY.analyse : SUGGEST_COPY.again}
        </Button>
        <IconButton size="sm" icon={X} aria-label={SUGGEST_COPY.close} title={SUGGEST_COPY.close} onClick={onClose} />
      </header>
      {/* What Analyse runs on and read, one quiet line (W2): before it ran, where it would. */}
      <div
        data-slot="suggest-strip"
        className="flex flex-wrap items-center gap-x-(--cue-space-3) gap-y-(--cue-space-1) text-(length:--cue-text-ui) text-fg-muted"
      >
        {where !== null ? (
          <span data-slot="ran-on-name">
            <UntrustedText text={SUGGEST_COPY.on(where)} />
          </span>
        ) : result === null ? (
          <span data-slot="analyse-start">{SUGGEST_COPY.on(chosen)}</span>
        ) : null}
        {result?.counts.windowDays == null ? null : (
          <>
            <span aria-hidden="true">·</span>
            <span>{SUGGEST_COPY.days(result.counts.windowDays)}</span>
          </>
        )}
        {result?.counts.decisions == null ? null : (
          <>
            <span aria-hidden="true">·</span>
            <span>{SUGGEST_COPY.messages(result.counts.decisions)}</span>
          </>
        )}
        {offered.length < 2 || result === null ? null : (
          <SegmentedControl
            indicator
            aria-label={ANALYSE_COPY.runOn}
            size="sm"
            className="ml-auto"
            value={result.model.provider ?? ''}
            items={offered.map((each) => ({ value: each, label: PROVIDER_WORDS[each] }))}
            onValueChange={(value) => press(value as AnalyseProvider)}
          />
        )}
      </div>
      {result === null ? null : <RanOn result={result} tenant={tenant} />}
      {result === null ? null : <ProgramProblemLine model={result.model} />}
      {state.state === 'failed' ? <Problem message={state.message} /> : null}
      {simpler.problem === null ? null : <Problem message={simpler.problem} />}
      {said === null ? null : (
        <p role="status" data-slot="suggest-said" className="m-0 text-(length:--cue-text-ui) text-fg-muted">
          {said}
        </p>
      )}
      {busy && rows.length === 0 ? (
        <LoadingPanelRows rows={2} detail end="none" padded={false} />
      ) : nothing ? (
        // The pane's one empty state (L6): nothing to suggest, and Claude to ask for a simpler version.
        <div
          data-slot="suggest-nothing"
          className="flex flex-col items-center gap-(--cue-space-3) py-(--cue-space-8) text-center"
        >
          <span className="flex size-11 items-center justify-center rounded-surface bg-surface-2 text-fg-muted">
            <Lightbulb aria-hidden="true" className="size-(--cue-icon-md)" />
          </span>
          <p className="m-0 font-semibold text-fg">{SUGGEST_COPY.nothing}</p>
          <p className="m-0 text-(length:--cue-text-ui) text-fg-muted">{SUGGEST_COPY.nothingLine(result !== null)}</p>
          <Button size="sm" variant="secondary" icon={Sparkles} onClick={onAskAgent}>
            {SUGGEST_COPY.askClaude}
          </Button>
        </div>
      ) : (
        <>
          <ListItems label={SUGGEST_COPY.title}>
            {rows.map((row) => (
              <ListItem
                key={row.key}
                current={row.key === current?.key}
                onOpen={() => {
                  setPicked(row.key);
                  setAsText(false);
                }}
                data-suggestion={row.key}
              >
                <RowLines title={<UntrustedText text={row.title} />} meta={row.why ?? undefined} />
              </ListItem>
            ))}
          </ListItems>
          {agent?.state === 'waiting' ? (
            <p data-slot="simpler-agent-waiting" className="m-0 text-(length:--cue-text-ui) text-fg-muted">
              {SUGGEST_COPY.waiting}
            </p>
          ) : null}
          {current === null ? null : (
            <div
              data-slot="suggestion-detail"
              data-picked-suggestion={current.key}
              className="flex flex-col gap-(--cue-space-3) border-border border-t pt-(--cue-space-3)"
            >
              {current.detail}
              <div className="flex flex-wrap items-center gap-(--cue-space-2)">
                {current.apply === null ? null : (
                  <Button size="sm" variant="primary" onClick={() => apply(current)}>
                    {SUGGEST_COPY.apply}
                  </Button>
                )}
                <Button size="sm" variant="secondary" onClick={() => putAway(current)}>
                  {SUGGEST_COPY.skip}
                </Button>
                <span className="flex-1" />
                {current.text === null ? null : (
                  <button
                    type="button"
                    aria-expanded={asText}
                    onClick={() => setAsText(!asText)}
                    className="flex cursor-pointer items-center gap-(--cue-space-1) border-0 bg-transparent p-0 text-(length:--cue-text-ui) text-fg-muted hover:text-fg"
                  >
                    <span aria-hidden="true">{asText ? '▾' : '›'}</span>
                    {SUGGEST_COPY.showText}
                  </button>
                )}
              </div>
              {asText && current.text !== null ? (
                <div
                  data-slot="suggestion-text"
                  className="flex flex-col gap-(--cue-space-1) font-mono text-(length:--cue-text-label)"
                >
                  <pre
                    data-slot="before"
                    className="m-0 whitespace-pre-wrap rounded-control bg-surface-2 px-(--cue-space-2) py-(--cue-space-1) text-fg-muted line-through"
                  >
                    <UntrustedText text={current.text.before} />
                  </pre>
                  <pre
                    data-slot="after"
                    className="m-0 whitespace-pre-wrap rounded-control bg-surface-2 px-(--cue-space-2) py-(--cue-space-1) text-fg"
                  >
                    <OutsideText text={current.text.after} />
                  </pre>
                </div>
              ) : null}
            </div>
          )}
        </>
      )}
    </section>
  );
}

/** The pane's ⓘ, once Analyse ran: what it sent, in the event service's own words, in place of the general line. */
function model(result: AnalyseResult | null): readonly string[] | null {
  if (result?.model.sent == null) return null;
  return [SUGGEST_COPY.about[0], result.model.sent, SUGGEST_COPY.about[2]];
}
