/**
 * A simpler version's changes, for Suggestions (0.37 round 3 §4; board `workflow-tools.html`): what `workflow simplify -`
 * (the event service's `simplifyFlow`) finds in the draft — a step no path reaches, a condition or judge that decides
 * nothing, a step repeated, a split with one branch — found again whenever the draft changes, and each checked against
 * every test case on both versions (`check.ts`). A change is offered only when every case gives the same result, or,
 * with no cases, as a change of a kind that can't change what the workflow does. Your Claude's simpler version, asked
 * for in Describe it, is checked the same way and offered only against cases that still pass.
 *
 * Nothing here changes the draft: Suggestions applies a change through the editor's one undo stack, as any edit.
 */
import { useEffect, useMemo, useState } from 'react';
import { useBridge } from '../../../bridge-context.tsx';
import { errorMessage } from '../../../ipc.ts';
import { canonical, type JsonObject } from '../../../rule-editor/model.ts';
import type { SimplifyProposalV1 } from '../../../workflows/conversation-types.ts';
import { checkAgainst, type ProposalCheck } from '../simplify/check.ts';
import { SIMPLIFY_COPY } from '../simplify/copy.ts';
import { runnable } from '../test/review-line.ts';
import type { Cases } from '../test/use-cases.ts';
import { runInline } from '../test/use-cases.ts';

/** Your Claude's simpler version: asked for and awaited, or come back (its draft null when it did not read). */
export type AgentSimpler =
  | { readonly state: 'waiting' }
  | { readonly state: 'answered'; readonly document: JsonObject | null; readonly say: string };

const RULES = ['unreachable', 'decides-nothing', 'repeated', 'one-branch-split'] as const;

const plainObject = (value: unknown): boolean => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A change, its version a document the designer draws. */
export type Proposal = Omit<SimplifyProposalV1, 'document'> & { readonly document: JsonObject };

/** `workflow simplify -`'s answer (`SimplifyResultV1`), its versions documents the designer draws. */
export interface Simplified {
  readonly proposals: readonly Proposal[];
  readonly all: JsonObject | null;
}

/** `workflow simplify --json` (§4.3), read at the edge: a proposal of a shape the app doesn't know is left out. */
export function readSimplify(data: unknown): Simplified {
  const fields = typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {};
  const list = Array.isArray(fields.proposals) ? fields.proposals : [];
  const proposals = list.flatMap((raw): Proposal[] => {
    const each = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
    if (
      typeof each.id !== 'string' ||
      !(RULES as readonly unknown[]).includes(each.rule) ||
      !Array.isArray(each.steps) ||
      !each.steps.every((step) => typeof step === 'string') ||
      typeof each.why !== 'string' ||
      !plainObject(each.document)
    )
      return [];
    return [
      {
        id: each.id,
        rule: each.rule as SimplifyProposalV1['rule'],
        steps: each.steps as string[],
        why: each.why,
        document: each.document as JsonObject,
      },
    ];
  });
  return { proposals, all: plainObject(fields.all) ? (fields.all as JsonObject) : null };
}

/** A version as the person's draft would hold it: their workflow's name and version, whatever the proposal says. */
export function asDraft(document: JsonObject, proposal: JsonObject): JsonObject {
  return {
    ...proposal,
    ...(document.ruleId === undefined ? {} : { ruleId: document.ruleId }),
    ...(document.version === undefined ? {} : { version: document.version }),
  };
}

/** Whether a check came to the same result for every case. */
const passes = (check: ProposalCheck | null) => check !== null && check.problem === null && check.same === check.total;

/** What Suggestions shows of a simpler version. */
export interface Simpler {
  /** Still finding the changes, or checking them against the cases. */
  readonly busy: boolean;
  /** Why the changes could not be found, in words to show. */
  readonly problem: string | null;
  /** Each change offered, with what its check came to: null with no cases to check it against. */
  readonly offered: readonly { readonly proposal: Proposal; readonly check: ProposalCheck | null }[];
  /** How many changes were found but would give another result for a case, so aren't offered. */
  readonly notOffered: number;
  /** The draft has no test cases: a rule's change is offered saying so, your Claude's isn't. */
  readonly noCases: boolean;
  /** Your Claude's, when it came back as a workflow: offered when its cases still pass, with what they came to. */
  readonly agent: {
    readonly document: JsonObject;
    readonly offered: boolean;
    readonly check: ProposalCheck | null;
  } | null;
}

export function useSimpler({
  document,
  cases,
  agent,
}: {
  document: JsonObject;
  cases: Cases;
  agent: AgentSimpler | null;
}): Simpler {
  const bridge = useBridge();
  const key = canonical(document);
  const [found, setFound] = useState<
    { state: 'looking' } | { state: 'ready'; result: Simplified } | { state: 'failed'; problem: string }
  >({ state: 'looking' });
  const [checks, setChecks] = useState<{
    byProposal: readonly (ProposalCheck | null)[];
    agent: ProposalCheck | null;
  } | null>(null);
  const { open } = cases;

  useEffect(() => open(), [open]);

  // The rules' changes, found again whenever the draft changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key is the draft, canonical.
  useEffect(() => {
    let live = true;
    setFound({ state: 'looking' });
    setChecks(null);
    void bridge.cli({ kind: 'eventsWorkflowSimplify', document: runnable(document) }).then(
      (reply) => {
        if (!live) return;
        if (reply.status !== 'ok')
          setFound({ state: 'failed', problem: reply.status === 'failed' ? reply.message : SIMPLIFY_COPY.unreadable });
        else setFound({ state: 'ready', result: readSimplify(reply.data) });
      },
      (error: unknown) => live && setFound({ state: 'failed', problem: errorMessage(error) }),
    );
    return () => {
      live = false;
    };
  }, [bridge, key]);

  const inputs = useMemo(() => cases.rows.map((row) => row.input), [cases.rows]);
  const casesRead = cases.state === 'ready' || cases.state === 'failed';
  const agentDocument = agent?.state === 'answered' ? agent.document : null;

  // Every change, and your Claude's, run against every case on both versions (§4.2): inline, kept nowhere.
  // biome-ignore lint/correctness/useExhaustiveDependencies: what is checked is named by the draft, the cases and the proposals.
  useEffect(() => {
    if (found.state !== 'ready' || !casesRead) return;
    let live = true;
    const { proposals } = found.result;
    if (inputs.length === 0) {
      setChecks({ byProposal: proposals.map(() => null), agent: null });
      return;
    }
    setChecks(null);
    void (async () => {
      const before = await runInline(bridge, document, inputs);
      const failed = (problem: string): ProposalCheck => ({
        same: 0,
        total: inputs.length,
        passed: 0,
        differs: inputs.map((each) => each.name),
        problem,
      });
      const check = (proposal: JsonObject, removed: readonly string[] | null) =>
        before.problem !== null
          ? Promise.resolve(failed(before.problem))
          : checkAgainst(bridge, before.results, proposal, inputs, removed);
      const byProposal: ProposalCheck[] = [];
      for (const proposal of proposals) byProposal.push(await check(proposal.document, proposal.steps));
      const agentCheck = agentDocument === null ? null : await check(agentDocument, null);
      if (live) setChecks({ byProposal, agent: agentCheck });
    })();
    return () => {
      live = false;
    };
  }, [bridge, casesRead, found, inputs, key, agentDocument === null ? '' : canonical(agentDocument)]);

  return useMemo((): Simpler => {
    const result = found.state === 'ready' ? found.result : null;
    const noCases = inputs.length === 0;
    const busy = found.state === 'looking' || (result !== null && (checks === null || !casesRead));
    const offered =
      result === null || checks === null
        ? []
        : result.proposals.flatMap((proposal, index) => {
            const check = checks.byProposal[index] ?? null;
            return noCases || passes(check) ? [{ proposal, check }] : [];
          });
    return {
      busy,
      problem: found.state === 'failed' ? found.problem : null,
      offered,
      notOffered: result === null || checks === null ? 0 : result.proposals.length - offered.length,
      noCases,
      agent:
        agentDocument === null || busy
          ? null
          : {
              document: asDraft(document, agentDocument),
              offered: !noCases && passes(checks?.agent ?? null),
              check: checks?.agent ?? null,
            },
    };
  }, [agentDocument, casesRead, checks, document, found, inputs.length]);
}
