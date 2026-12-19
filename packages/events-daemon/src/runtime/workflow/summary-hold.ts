import {
  heldSummaryOf,
  type LinearChangeTargetDocument,
  linearChangeSummarySteps,
} from '../../domain/linear-change-target.ts';
import type { EventDatabase } from '../../store/database.ts';
import { NativeSessionStore } from '../native-sessions.ts';
import type { ProjectionCipher } from '../projections.ts';
import { openRunRecord } from './context.ts';
import { addRunSummary } from './runs.ts';
import type { SummaryHold } from './steps/deliver.ts';

/*
 * The summary check (native sessions design 2026-11-21 §5.3): a session's summary is sealed in its run's record, and
 * before a step passes it outside — today a Linear change's comment — it is matched against core's secret patterns. A
 * match holds the step (`SUMMARY_HELD`) until the person releases it, and it goes as it is, or drops it, and the
 * comment goes with it empty. It goes only where the approval named.
 *
 * What a hold holds is one text, built one way (`heldSummaryOf`): the summaries of the steps the comment names, from
 * the run's sealed record. The hold checks that text, Release sends it, and Active work shows it by the hold's run and
 * step (`heldSummaryText`), so the person sees exactly what Release would send.
 */

/** The summaries a run's sealed record keeps, by the wait step that kept each. */
async function summariesOf(
  store: EventDatabase,
  cipher: ProjectionCipher,
  runId: string,
): Promise<Readonly<Record<string, string>>> {
  const record = await openRunRecord(store, cipher, runId);
  return (record as { readonly summaries?: Readonly<Record<string, string>> } | null)?.summaries ?? {};
}

export function createSummaryHold(deps: {
  readonly store: EventDatabase;
  readonly cipher: ProjectionCipher;
}): SummaryHold {
  const sessions = new NativeSessionStore(deps.store, deps.cipher);
  return async (ctx, waitSteps) => {
    const summaries = await summariesOf(deps.store, deps.cipher, ctx.run.id);
    const summary = heldSummaryOf(summaries, waitSteps);
    if (summary === '') return 'send';
    const gate = sessions.summaryGate(ctx.run.id, ctx.stepId, summary, ctx.now());
    // Dropped: what the comment would carry of it is emptied in the sealed record, once, before it goes.
    if (gate === 'dropped')
      for (const step of waitSteps)
        if ((summaries[step] ?? '') !== '') await addRunSummary(deps.store, deps.cipher, ctx.run.id, step, '');
    return gate;
  };
}

/** A step of a version's document, and the target versions it embeds: only what the read needs. */
interface VersionDocument {
  readonly flow?: { readonly steps?: Readonly<Record<string, unknown>> };
  readonly targets?: readonly unknown[];
}

/**
 * The text a held summary holds (§5.3), by its run and the step that would send it on: the same steps' summaries, from
 * the same sealed record, joined the same way as when it was held — what Release sends. Null when the run, its version,
 * that step or its Linear change cannot be read, or it holds nothing.
 */
export async function heldSummaryText(
  deps: { readonly store: EventDatabase; readonly cipher: ProjectionCipher },
  runId: string,
  stepId: string,
): Promise<string | null> {
  const run = deps.store.database.prepare('SELECT rule_id, rule_version FROM workflow_runs WHERE id = ?').get(runId) as
    | { rule_id: string; rule_version: number }
    | undefined;
  if (run === undefined) return null;
  const row = deps.store.database
    .prepare('SELECT document FROM rule_versions WHERE rule_id = ? AND version = ?')
    .get(run.rule_id, run.rule_version) as { document: string } | undefined;
  if (row === undefined) return null;
  let document: VersionDocument;
  try {
    document = JSON.parse(row.document) as VersionDocument;
  } catch {
    return null;
  }
  const step = document.flow?.steps?.[stepId] as
    | { readonly kind?: unknown; readonly target?: { readonly targetId?: unknown; readonly version?: unknown } }
    | undefined;
  if (step?.kind !== 'deliver' || step.target === undefined) return null;
  const target = (document.targets ?? []).find(
    (candidate) =>
      typeof candidate === 'object' &&
      candidate !== null &&
      (candidate as { targetId?: unknown }).targetId === step.target?.targetId &&
      (candidate as { version?: unknown }).version === step.target?.version,
  ) as { readonly kind?: unknown } | undefined;
  if (target?.kind !== 'linear-change') return null;
  const text = heldSummaryOf(
    await summariesOf(deps.store, deps.cipher, runId),
    linearChangeSummarySteps(target as LinearChangeTargetDocument),
  );
  return text.trim() === '' ? null : text;
}
