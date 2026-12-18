/**
 * Analyse (0.33.0, design §3.3, the prototype's RuleAnalyse): suggestions for the rule, or for the draft being edited,
 * each with what it was, what it would be and why, to apply or skip. Analyse runs only when the person presses it, and
 * applies nothing: Apply and review… puts the applied ones into the editor, and the person still approves the version.
 * A line says where the model ran, on the provider the person picks among those with a key, and another says what was
 * sent, in the event service's own words. What it counted is shown too: each sending domain is the sender's choice,
 * and arrives — and is shown — as outside text. Before and after are a rule author's words or a model's: text only.
 * The card and how it was made are `AnalyseParts.tsx`'s, shared with the workflow designer's Analyse pane.
 */
import { Button, Chip, Spinner } from '@cueplusplus/ui';
import { useEffect, useState } from 'react';
import type { AccountNames } from '../../account-aliases.ts';
import { useBridge } from '../../bridge-context.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import type { Loadable } from '../../data.tsx';
import { accountIdsOf } from '../../events-rules.ts';
import { type AnalyseProvider, errorMessage } from '../../ipc.ts';
import { type AnalyseResult, applicable, applySuggestions, readAnalyse } from '../../rule-editor/analyse.ts';
import { ANALYSE_COPY as COPY } from '../../rule-editor/copy.ts';
import type { JsonObject } from '../../rule-editor/model.ts';
import { tenantOfAccountIds } from '../../tenants.ts';
import { useTenantView } from '../tenant/TenantProvider.tsx';
import { HowMade, SuggestionCard } from './AnalyseParts.tsx';
import { BackTo, Problem } from './parts.tsx';

export function RuleAnalyse({
  ruleId,
  document,
  draft,
  tenant,
  names,
  onBack,
  onApply,
}: {
  ruleId: string;
  document: JsonObject;
  /** Whether the editor's document is a draft, not a stored version: Analyse then reads it from stdin. */
  draft: boolean;
  /** The workspace the draft is for (WS13): named only while it has no accounts to say so itself. */
  tenant?: string | null | undefined;
  names: AccountNames;
  onBack: () => void;
  /** The document with the applied suggestions in it, and how many could not be applied. */
  onApply: (document: JsonObject, notApplied: number) => void;
}) {
  const bridge = useBridge();
  const { tenants } = useTenantView();
  // The workflow's workspace, for where Analyse's AI is chosen: what its accounts say, else the one it is drafted for.
  const home = tenantOfAccountIds(accountIdsOf(document), tenants) ?? tenant ?? null;
  const [read, setRead] = useState<Loadable<AnalyseResult>>({ state: 'loading' });
  const [provider, setProvider] = useState<AnalyseProvider | null>(null);
  const [skipped, setSkipped] = useState<ReadonlySet<number>>(new Set());
  // Analyse runs when the person pressed it — this view opening — and again when they pick another provider.
  // biome-ignore lint/correctness/useExhaustiveDependencies: it reads the document it opened with.
  useEffect(() => {
    let cancelled = false;
    setRead({ state: 'loading' });
    setSkipped(new Set());
    void (async () => {
      let next: Loadable<AnalyseResult>;
      try {
        const result = await bridge.cli({
          kind: 'eventsRuleAnalyse',
          ruleId,
          ...(draft ? { draft: document } : {}),
          ...(provider === null ? {} : { provider }),
          ...(draft && tenant != null && accountIdsOf(document).length === 0 ? { tenant } : {}),
        });
        if (result.status === 'ok') {
          const analysed = readAnalyse(result.data);
          next = analysed === null ? { state: 'error', message: COPY.unreadable } : { state: 'ready', value: analysed };
        } else next = { state: 'error', message: result.status === 'failed' ? result.message : COPY.unreadable };
      } catch (error) {
        next = { state: 'error', message: errorMessage(error) };
      }
      if (!cancelled) setRead(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [bridge, provider]);

  const suggestions = read.state === 'ready' ? read.value.suggestions : [];
  const offered = suggestions.filter(applicable);
  const applied = suggestions.filter((suggestion, index) => applicable(suggestion) && !skipped.has(index));
  return (
    <section aria-label={COPY.title(ruleId)} className="flex w-full max-w-3xl flex-col gap-(--cue-space-3)">
      <BackTo label={COPY.backToEditing} onBack={onBack} />
      <div className="flex flex-wrap items-center gap-(--cue-space-2)">
        <h2 className="font-semibold text-(length:--cue-text-title) text-fg">
          <UntrustedText text={COPY.title(ruleId)} />
        </h2>
        {read.state === 'ready' ? <Chip tone="accent">{COPY.suggestions(offered.length)}</Chip> : null}
      </div>
      {read.state === 'ready' ? <HowMade result={read.value} tenant={home} onProvider={setProvider} /> : null}
      {read.state === 'loading' ? <Spinner label={COPY.analysing} /> : null}
      {read.state === 'error' ? <Problem message={read.message} /> : null}
      {read.state === 'ready' && suggestions.length === 0 ? <p className="text-fg-muted">{COPY.none}</p> : null}
      {suggestions.map((suggestion, index) => (
        <SuggestionCard
          // biome-ignore lint/suspicious/noArrayIndexKey: the suggestions come in Analyse's order and never move.
          key={index}
          suggestion={suggestion}
          applied={!skipped.has(index)}
          names={names}
          onApplied={(on) =>
            setSkipped((before) => {
              const next = new Set(before);
              if (on) next.delete(index);
              else next.add(index);
              return next;
            })
          }
        />
      ))}
      <div className="sticky bottom-0 flex flex-wrap items-center gap-(--cue-space-2) bg-bg py-(--cue-space-3)">
        <span className="flex-1 text-(length:--cue-text-label) text-fg-muted">
          {COPY.willApply(applied.length, offered.length)}
        </span>
        <Button variant="ghost" onClick={onBack}>
          {COPY.backToEditing}
        </Button>
        <Button
          variant="primary"
          disabled={read.state !== 'ready' || applied.length === 0}
          onClick={() => {
            const result = applySuggestions(document, applied);
            onApply(result.document, result.notApplied.length);
          }}
        >
          {COPY.applyAndReview}
        </Button>
      </div>
    </section>
  );
}
