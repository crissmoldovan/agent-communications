/**
 * Analyse in the workflow designer (the owner's word, 2026-11-09: "Analyze should be separate, not simplify"): what its
 * pane holds, kept by the editor rather than the pane, so a look at the properties or the conversation opened keeps the
 * suggestions a model was asked for.
 *
 * A model call sends the workflow's text to an AI account, so Analyse runs only on a press: `analyse` is called by the
 * pane's buttons and by its Run on switch, never by an effect, and an edit to the document runs nothing. Each press is
 * one `workflow analyse` (`eventsRuleAnalyse`), as the rule editor's Analyse makes it: the document goes as a draft
 * whenever it is not exactly the version the event service would read, and a draft with no accounts names its workspace
 * (WS13). Applying puts the suggestions kept into the document, as any edit, through the editor's one undo stack:
 * nothing is saved or approved.
 */
import { useEffect, useRef, useState } from 'react';
import { useBridge } from '../../../bridge-context.tsx';
import { accountIdsOf } from '../../../events-rules.ts';
import { type AnalyseProvider, type Call, errorMessage } from '../../../ipc.ts';
import { type AnalyseResult, applicable, applySuggestions, readAnalyse } from '../../../rule-editor/analyse.ts';
import { ANALYSE_COPY } from '../../../rule-editor/copy.ts';
import { canonical, type JsonObject } from '../../../rule-editor/model.ts';

/** Where the pane is: not run yet, running, its suggestions, why it failed, or what applying them came to. */
export type AnalyseState =
  | { readonly state: 'start' }
  | { readonly state: 'running' }
  | { readonly state: 'ready'; readonly result: AnalyseResult }
  | { readonly state: 'failed'; readonly message: string }
  | { readonly state: 'applied'; readonly applied: number; readonly notApplied: number };

export interface AnalyseInput {
  /** The workflow's name: the one it is saved under, or the editor's stand-in for one never saved. */
  readonly ruleId: string;
  readonly document: JsonObject;
  /**
   * The version `workflow analyse` reads when it is sent no draft, as the editor holds it; null when none is this
   * document's (never saved, or a version runs other than the one saved here), and the document always goes as a draft.
   */
  readonly saved: JsonObject | null;
  /** The workspace the draft is for (WS13): named only while it has no accounts to say so itself. */
  readonly tenant: string | null;
}

/**
 * The call one press makes. A draft is the document under the workflow's own name: one never saved may carry the name
 * its draft gave itself, and the event service reads a draft only as a version of the workflow it analyses.
 */
export function analyseRequest(
  input: AnalyseInput,
  provider: AnalyseProvider | null,
): Extract<Call, { kind: 'eventsRuleAnalyse' }> {
  const { ruleId, document, saved, tenant } = input;
  const draft = saved === null || canonical(document) !== canonical(saved);
  const named = typeof document.ruleId === 'string' && document.ruleId !== ruleId ? { ...document, ruleId } : document;
  return {
    kind: 'eventsRuleAnalyse',
    ruleId,
    ...(draft ? { draft: named } : {}),
    ...(provider === null ? {} : { provider }),
    ...(draft && tenant !== null && accountIdsOf(document).length === 0 ? { tenant } : {}),
  };
}

export interface Analysing {
  readonly state: AnalyseState;
  /** The suggestions the person skipped, by their place in the answer. */
  readonly skipped: ReadonlySet<number>;
  /** One press: runs Analyse once, on `provider` when the person picked one, else on the one picked last. */
  readonly analyse: (provider?: AnalyseProvider) => void;
  /** Keeps or skips the suggestion at `index`. */
  readonly keep: (index: number, kept: boolean) => void;
  /** Puts the suggestions kept into the document, through `onApply`. */
  readonly apply: () => void;
}

export function useAnalyse(input: AnalyseInput & { readonly onApply: (next: JsonObject) => void }): Analysing {
  const bridge = useBridge();
  const [state, setState] = useState<AnalyseState>({ state: 'start' });
  const [skipped, setSkipped] = useState<ReadonlySet<number>>(new Set());
  const [provider, setProvider] = useState<AnalyseProvider | null>(null);
  // Only the last press's answer is shown, and none once the editor is gone.
  const runs = useRef(0);
  useEffect(
    () => () => {
      runs.current += 1;
    },
    [],
  );

  const analyse = (picked?: AnalyseProvider) => {
    const chosen = picked ?? provider;
    const run = ++runs.current;
    setProvider(chosen);
    setSkipped(new Set());
    setState({ state: 'running' });
    const request = analyseRequest(input, chosen);
    void (async () => {
      let next: AnalyseState;
      try {
        const reply = await bridge.cli(request);
        if (reply.status === 'ok') {
          const result = readAnalyse(reply.data);
          next = result === null ? { state: 'failed', message: ANALYSE_COPY.unreadable } : { state: 'ready', result };
        } else next = { state: 'failed', message: reply.status === 'failed' ? reply.message : ANALYSE_COPY.unreadable };
      } catch (error) {
        next = { state: 'failed', message: errorMessage(error) };
      }
      if (run === runs.current) setState(next);
    })();
  };

  const keep = (index: number, kept: boolean) =>
    setSkipped((before) => {
      const next = new Set(before);
      if (kept) next.delete(index);
      else next.add(index);
      return next;
    });

  const apply = () => {
    if (state.state !== 'ready') return;
    const chosen = state.result.suggestions.filter((each, index) => applicable(each) && !skipped.has(index));
    // Each is applied to the document as it is now: one whose part changed since Analyse read it is left out, and said.
    const result = applySuggestions(input.document, chosen);
    const applied = chosen.length - result.notApplied.length;
    if (applied > 0) input.onApply(result.document);
    setState({ state: 'applied', applied, notApplied: result.notApplied.length });
  };

  return { state, skipped, analyse, keep, apply };
}
