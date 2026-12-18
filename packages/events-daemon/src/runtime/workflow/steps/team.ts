import type { TeamCandidate } from '@agentcomms/events';
import type { StepContext, StepExecutor, StepResult } from '../contracts.ts';
import { judgeAmong } from './route.ts';

/**
 * Which team? — the team step (design 2026-11-22-describe-linear §6.1). It chooses one of the Linear teams its approved
 * version names, by route's judging (`judgeAmong`): one yes-or-no per team — "Is this message for this team: <about>?"
 * — about the person's approved words only, on the step's own judge, its budget and its bar. The highest yes wins, and
 * the step goes on along that team's own arrow; two within 0.05, or a judge that said unsure or failed, are `unsure`; no
 * yes is `none`. At most 8 calls: a step names at most 8 teams.
 *
 * No Linear name reaches the judge: not a team's name, key or id, nor its connection's, which only the arrows and the
 * Linear steps after them use. The output is closed: the chosen team's key, from the document's own set, the reason
 * `judge`, and the score. What a sender wrote reaches only the judge, inside its envelope, through the step's inputs.
 */

/** The one question the judge is asked of each team: the person's approved words for what it is for. */
export function teamQuestion(about: string): string {
  return `Is this message for this team: ${about}?`;
}

async function team(ctx: StepContext): Promise<StepResult> {
  const step = ctx.step;
  if (step.kind !== 'team') return { kind: 'failed', code: 'STEP_KIND' };
  const judged = await judgeAmong<TeamCandidate>(
    ctx,
    step.judge,
    step.inputs,
    step.candidates.map((candidate) => ({
      candidate,
      order: candidate.outcome,
      question: teamQuestion(candidate.about),
    })),
  );
  if (judged.kind === 'wait') return { kind: 'wait', wait: 'limit', key: null, wakeAt: judged.until };
  if (judged.kind === 'chosen')
    return {
      kind: 'settled',
      outcome: judged.candidate.outcome,
      output: { teamKey: judged.candidate.team.key, reason: 'judge', score: judged.score },
    };
  return { kind: 'settled', outcome: judged.kind, output: { teamKey: null, reason: 'judge', score: judged.score } };
}

/** The team step's executor. A wait for the judge's budget starts the step again when it frees. */
export function createTeamExecutor(): StepExecutor<'team'> {
  return {
    kind: 'team',
    run: (ctx) => team(ctx),
    resume: (ctx) => team(ctx),
  };
}
