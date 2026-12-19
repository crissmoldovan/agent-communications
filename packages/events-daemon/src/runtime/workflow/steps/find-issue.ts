import type { StepContext, StepExecutor, StepResult } from '../contracts.ts';
import type { ConversationIssues } from '../conversation-issues.ts';

/**
 * Find the thread's issue — the find-issue step (design 2026-11-22-describe-linear §6.2, §7). It finds the newest issue
 * a workflow of this run's workspace made for this run's conversation (`thread ?? id` of its message, from this
 * message's account), through the step's own Linear connection and in its own team, within its days: `found`, or
 * `none`. It reads only the thread's record, content-free; it asks Linear nothing, and a later Linear change on it acts
 * on that issue as on one its own run made.
 *
 * The output is closed: `issue`, the create step's own `{ id, identifier, url }` (null when none was found), and the
 * team's key from the approved document. Never a title.
 */

export interface FindIssueDeps {
  readonly conversations: Pick<ConversationIssues, 'conversationOf' | 'find'>;
  /** The workspace an account is in, as the dispatcher that recorded the issue resolved it; null when in none. */
  readonly tenantOf: (accountId: string) => Promise<string | null>;
}

async function findIssue(ctx: StepContext, deps: FindIssueDeps): Promise<StepResult> {
  const step = ctx.step;
  if (step.kind !== 'find-issue') return { kind: 'failed', code: 'STEP_KIND' };
  const teamKey = step.in.team.key;
  const none: StepResult = { kind: 'settled', outcome: 'none', output: { issue: null, teamKey } };
  const message = (await ctx.message?.()) ?? null;
  if (message === null) return none;
  const accountId = ctx.run.accountId;
  const tenant = await deps.tenantOf(accountId);
  if (tenant === null) return none;
  const issue = deps.conversations.find({
    tenant,
    accountId,
    conversation: await deps.conversations.conversationOf(accountId, message),
    connectionId: step.in.connection.id,
    teamId: step.in.team.id,
    withinDays: step.withinDays,
    now: ctx.now(),
  });
  if (issue === null) return none;
  return {
    kind: 'settled',
    outcome: 'found',
    output: { issue: { id: issue.id, identifier: issue.identifier, url: issue.url }, teamKey },
  };
}

/** The find-issue step's executor: it settles at once, and a resume finds again. */
export function createFindIssueExecutor(deps: FindIssueDeps): StepExecutor<'find-issue'> {
  return {
    kind: 'find-issue',
    run: (ctx) => findIssue(ctx, deps),
    resume: (ctx) => findIssue(ctx, deps),
  };
}
