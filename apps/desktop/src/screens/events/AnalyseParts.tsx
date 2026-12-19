/**
 * Analyse's parts (0.33.0, design §3.3), the rule editor's Analyse view's (`RuleAnalyse`): a suggestion's card, and how
 * the suggestions were made; the workflow designer's Suggestions (`workflows/suggest/SuggestPane`) shares the providers'
 * words.
 * Before, after and why are a rule author's words or a model's, and each sending domain is the sender's: text only. A
 * suggestion about a step inside a workflow's flow names the step, by its title and id as its box shows them; the pane
 * makes that a button that selects the step on the canvas.
 */
import { Button, Chip, Link, Panel, SegmentedControl } from '@cueplusplus/ui';
import type { AccountNames } from '../../account-aliases.ts';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { ANALYSE_PROVIDERS, type AnalyseProvider } from '../../ipc.ts';
import { useNavigate } from '../../navigation.tsx';
import {
  type AnalyseModel,
  type AnalyseResult,
  applicable,
  isRuleTextPart,
  partWords,
  type Suggestion,
  valueParts,
} from '../../rule-editor/analyse.ts';
import { ANALYSE_COPY as COPY } from '../../rule-editor/copy.ts';
import { type AiAccountView, aiEnabledIn } from '../../tenants.ts';
import { AI_ACCOUNT_WORDS, LOCAL_ACCOUNT_NAME } from '../tenant/ai-account-words.ts';
import { useOpenWorkspacePart } from '../tenant/TenantProvider.tsx';
import { useAiAccountList } from '../tenant/use-ai-accounts.ts';
import { Sentence } from './parts.tsx';

/** Each provider Analyse runs on, as the person reads it: a signed-in program as the local account (owner, 2026-11-18). */
export const PROVIDER_WORDS: Readonly<Record<AnalyseProvider, string>> = {
  claude: LOCAL_ACCOUNT_NAME.claude,
  codex: LOCAL_ACCOUNT_NAME.codex,
  openrouter: 'OpenRouter',
  anthropic: 'Anthropic',
};

/**
 * This Mac's AI accounts, as a workspace's AI part reads them: each program asked at most once in a run of the app, and
 * what it said then; null until the list is in.
 */
export function useLocalAccounts(): readonly AiAccountView[] | null {
  return useAiAccountList({ check: 'once' }).accounts;
}

/**
 * What Analyse can be run on again from its result: each key's provider that has a key, and the person's own Claude or
 * Codex only once this Mac says it is signed in and it is enabled in the workflow's workspace. While that is not known
 * (the list not in, or no workspace), neither is offered. Named, each still runs only where the workspace allows it.
 */
export function offeredProviders(
  model: AnalyseModel,
  accounts: readonly AiAccountView[] | null,
  tenant: string | null,
): AnalyseProvider[] {
  return ANALYSE_PROVIDERS.filter((each) => {
    if (each !== 'claude' && each !== 'codex') return !model.noKey.includes(each);
    if (accounts === null || tenant === null) return false;
    const account = accounts.find((entry) => entry.id === each);
    return account?.hasCredential === true && aiEnabledIn(account, tenant);
  });
}

/**
 * Why the signed-in Claude or Codex gave a part no answer, in one line of plain words, and, when it could not be run or
 * did not answer, where its sign-in is checked: AI accounts. Nothing when no part says so.
 */
export function ProgramProblemLine({ model }: { model: AnalyseModel }) {
  const navigate = useNavigate();
  if (model.problem === null || (model.provider !== 'claude' && model.provider !== 'codex')) return null;
  const signIn = model.problem === 'PROGRAM_UNAVAILABLE' || model.problem === 'PROGRAM_FAILED';
  return (
    <p data-slot="program-problem" data-problem={model.problem} className="m-0 text-(length:--cue-text-ui) text-fg">
      {COPY.program[model.problem](AI_ACCOUNT_WORDS[model.provider].short)}
      {signIn && navigate !== null ? (
        <>
          {' '}
          <Link
            href="#ai-accounts"
            onClick={(event) => {
              event.preventDefault();
              navigate({ screen: 'ai-accounts' });
            }}
          >
            {COPY.checkSignIn}
          </Link>
        </>
      ) : null}
    </p>
  );
}

/** The step a suggestion is about, as the card names it: its title and id, and what selects it, when anything can. */
export interface SuggestionStep {
  readonly words: string;
  readonly onSelect: (() => void) | null;
}

/**
 * One suggestion: where it is, Apply or Skip, before and after, and why. A note has only its why. One about a step
 * names it beside where it is; with `onSelect`, pressing that selects the step.
 */
export function SuggestionCard({
  suggestion,
  applied,
  onApplied,
  names,
  step = null,
}: {
  suggestion: Suggestion;
  applied: boolean;
  onApplied: (applied: boolean) => void;
  names: AccountNames;
  step?: SuggestionStep | null;
}) {
  const where = partWords(suggestion.part, step !== null);
  const canApply = applicable(suggestion);
  const type = isRuleTextPart(suggestion.part) ? 'font-mono text-(length:--cue-text-ui) whitespace-pre-wrap' : '';
  return (
    <section
      aria-label={step === null ? where : COPY.inStep(where, step.words)}
      data-suggestion={suggestion.part}
      {...(suggestion.step === undefined ? {} : { 'data-step': suggestion.step })}
    >
      <Panel
        className={`flex flex-col gap-(--cue-space-2) p-(--cue-space-4) ${canApply && applied ? 'ring-2 ring-accent-subtle' : ''}`}
      >
        <div className="flex flex-wrap items-center gap-(--cue-space-2)">
          <span className="font-semibold text-(length:--cue-text-label) text-fg-subtle uppercase">{where}</span>
          {step === null ? null : step.onSelect === null ? (
            <span data-slot="suggestion-step" className="text-(length:--cue-text-label) text-fg-muted">
              <UntrustedText text={step.words} />
            </span>
          ) : (
            <Button
              size="sm"
              variant="ghost"
              data-slot="suggestion-step"
              aria-label={COPY.selectStep(step.words)}
              title={COPY.selectStep(step.words)}
              onClick={step.onSelect}
            >
              <UntrustedText text={step.words} />
            </Button>
          )}
          {suggestion.evidence.by === 'model' ? <Chip tone="accent">{COPY.byModel}</Chip> : null}
          {canApply ? (
            <SegmentedControl
              indicator
              aria-label={COPY.keepThis}
              size="sm"
              className="ml-auto"
              value={applied ? 'apply' : 'skip'}
              items={[
                { value: 'apply', label: COPY.apply },
                { value: 'skip', label: COPY.skip },
              ]}
              onValueChange={(value) => onApplied(value === 'apply')}
            />
          ) : null}
        </div>
        {canApply ? (
          <>
            <div
              data-slot="before"
              className={`rounded-control bg-danger-subtle px-(--cue-space-2) py-(--cue-space-1) text-fg-muted line-through ${type}`}
            >
              <Sentence parts={valueParts(suggestion.before)} names={names} />
            </div>
            <div
              data-slot="after"
              className={`rounded-control bg-ok-subtle px-(--cue-space-2) py-(--cue-space-1) text-fg ${type}`}
            >
              <Sentence parts={valueParts(suggestion.after)} names={names} />
            </div>
          </>
        ) : null}
        {suggestion.why === '' ? null : (
          <p data-slot="why" className="text-fg-muted">
            <UntrustedText text={suggestion.why} />
          </p>
        )}
      </Panel>
    </section>
  );
}

/**
 * Where the model ran, or why it did not; and the provider to run it on, among those with a key. No key goes to AI
 * accounts, where keys are added; nothing allowed here goes to the workspace's AI part, where Analyse's is chosen (N14).
 */
export function HowMade({
  result,
  tenant = null,
  onProvider,
}: {
  result: AnalyseResult;
  /** The workspace the workflow is in, whose AI part chooses what Analyse runs on. */
  tenant?: string | null | undefined;
  onProvider: (provider: AnalyseProvider) => void;
}) {
  const navigate = useNavigate();
  const openPart = useOpenWorkspacePart();
  const { model, counts } = result;
  const ran =
    model.ran && model.name !== null
      ? COPY.ranOn(model.name, model.model)
      : model.reason === 'NO_KEY'
        ? COPY.noKey
        : model.reason === 'NO_MODEL_PARTS'
          ? COPY.noModelParts
          : model.reason === 'AI_ACCOUNT_NOT_ENABLED'
            ? COPY.notEnabled
            : COPY.noModel;
  const offered = offeredProviders(model, useLocalAccounts(), tenant);
  return (
    <section aria-label={COPY.howMadeTitle}>
      <Panel className="flex flex-col gap-(--cue-space-2) p-(--cue-space-4)">
        <p className="text-fg-muted">{COPY.howMade}</p>
        {!model.ran && model.reason === null && model.problem !== null ? null : (
          <p data-slot="ran-on" className="text-(length:--cue-text-label) text-fg">
            <UntrustedText text={ran} />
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
                  {COPY.addKey}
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
                  {COPY.enableOne}
                </Link>
              </>
            ) : null}
          </p>
        )}
        <ProgramProblemLine model={model} />
        {model.sent === null ? null : (
          <p data-slot="sent" className="text-(length:--cue-text-label) text-fg-subtle">
            <UntrustedText text={model.sent} />
          </p>
        )}
        {offered.length < 2 ? null : (
          <div className="flex flex-wrap items-center gap-(--cue-space-2)">
            <span className="text-(length:--cue-text-label) text-fg-muted">{COPY.runOn}</span>
            <SegmentedControl
              indicator
              aria-label={COPY.runOn}
              size="sm"
              value={model.provider ?? ''}
              items={offered.map((each) => ({ value: each, label: PROVIDER_WORDS[each] }))}
              onValueChange={(value) => onProvider(value as AnalyseProvider)}
            />
          </div>
        )}
        {counts.decisions === null ? null : (
          <p className="text-(length:--cue-text-label) text-fg-muted">
            {COPY.counted(counts.decisions, counts.windowDays ?? 30)}
          </p>
        )}
        {counts.domains.length === 0 ? null : (
          <ul aria-label={COPY.domains} className="flex flex-col gap-(--cue-space-1)">
            {counts.domains.map((entry, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the domains come in the event service's order.
              <li key={index} data-slot="domain" className="flex flex-wrap items-center gap-(--cue-space-2)">
                <UntrustedText text={entry.domain} />
                <span className="text-(length:--cue-text-label) text-fg-muted">
                  {COPY.domainCounts(entry.judged, entry.yes, entry.no)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </section>
  );
}
