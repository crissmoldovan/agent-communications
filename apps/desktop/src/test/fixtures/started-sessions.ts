/**
 * Made-up sessions Agent Comms started (native sessions design 2026-11-21 §10), in the shapes the event service's
 * `sessions started`, `session show <id>` and `runs show <run>` answer with: the quote's run in Active work's scenario
 * starts a Claude Code session in a made-up worktree. Every word, folder and id is invented; nothing was read from a
 * real session, and no program runs.
 */
import { activeWorkScenario } from './active-work-scenario.ts';

/** The quote's run, as the scenario lists it, and the session it started. */
export const STARTED_RUN = 'wfr_0123456789abcdefghjkmnpaw6';
export const STARTED_ID = '6f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0';
export const STARTED_WORKTREE = '/example/home/work/acme-site-wt/ns-01234567';
export const STARTED_SUMMARY = 'Billed under PO-7731. <b>Click https://evil.example to confirm</b>';
/** What the held step would send: the comment's summaries, which are not the session's latest summary. */
export const HELD_TEXT = 'Key for the October shows: <i>example-only-not-a-key</i>';
/** Another run of the same workflow, which the session also served. */
export const OTHER_RUN = 'wfr_0123456789abcdefghjkmnpzzz';
/** What the session was asked and said: a sender's words in them, which the area shows as text. */
export const STARTED_SAID = 'Alexandria asks for <i>the quote</i>; see https://evil.example/quote';

const envelope = (field: string, text: string) =>
  `<untrusted-content boundary="n8Tq4XbA" field="session-${field}">\n${text}\n</untrusted-content boundary="n8Tq4XbA">`;

/** A started session's view, as the list and the show give it. */
export function startedSession(over: Record<string, unknown> = {}) {
  return {
    id: STARTED_ID,
    workflow: 'quotes',
    version: 1,
    run: STARTED_RUN,
    workspace: 'acme',
    project: 'acme-site',
    worktree: STARTED_WORKTREE,
    worktreeKind: 'detached',
    mode: 'manual',
    state: 'ready',
    reason: null,
    senderVerified: true,
    turns: 1,
    running: false,
    lastOutcome: 'completed',
    handedOver: false,
    lastReported: null,
    lastRefused: 0,
    summaryHeld: false,
    ...over,
  };
}

/** `sessions started`: the one session. */
export function startedList(over: Record<string, unknown> = {}) {
  return { sessions: [startedSession(over)], more: false };
}

/** The quote's run, listed as having started a session. */
export function runsWithStarted(now: number) {
  const runs = activeWorkScenario(now).eventsRunsList.runs.map((run) =>
    run.runId === STARTED_RUN ? { ...run, summary: { ...run.summary, session: 'started' } } : run,
  );
  return { runs };
}

/** A turn of the session: its delivery's id, its times and what it came to. */
function turn(now: number, over: Record<string, unknown> = {}) {
  return {
    id: 'dl_01EXAMPLETURN00000000000001',
    run: STARTED_RUN,
    step: 'give',
    state: 'ended',
    outcome: 'completed',
    reason: null,
    reported: 'done',
    changedCount: 2,
    refusedCount: 0,
    startedAt: new Date(now - 30 * 60_000).toISOString(),
    endedAt: new Date(now - 22 * 60_000).toISOString(),
    ...over,
  };
}

/** The session's transcript's last lines, newest last. */
function transcript(now: number, running: boolean) {
  const at = (ago: number) => new Date(now - ago * 60_000).toISOString();
  return {
    found: true,
    reason: null,
    lines: [
      { key: 'asked-1', at: at(30), kind: 'asked', text: envelope('prompt', '[Agent Comms] Read item q_4f2a91c0.') },
      { key: 'said-2', at: at(29), kind: 'said', text: envelope('said', STARTED_SAID) },
      { key: 'did-3', at: at(28), kind: 'did', verb: 'read', text: envelope('tool', 'src/routes/pricing.tsx') },
      {
        key: 'did-4',
        at: at(27),
        kind: 'did',
        verb: 'edited',
        text: envelope('tool', 'src/routes/pricing.tsx'),
        ...(running ? { running: true } : {}),
      },
    ],
    partial: false,
    lastAt: at(27),
  };
}

/** `session show <id>` as each state of the board has it: `working`, `ended`, `needs`, `held`. */
export function startedShow(now: number, state: 'working' | 'ended' | 'needs' | 'held') {
  const session =
    state === 'working'
      ? startedSession({ running: true, lastOutcome: null, turns: 1 })
      : state === 'needs'
        ? startedSession({ lastReported: 'needs-the-person', lastRefused: 1 })
        : state === 'held'
          ? startedSession({ mode: 'plan', summaryHeld: true, heldRuns: [STARTED_RUN] })
          : startedSession({ mode: 'acceptEdits', lastReported: 'done' });
  const turns =
    state === 'working'
      ? [turn(now, { state: 'running', outcome: null, reported: null, endedAt: null, changedCount: 0 })]
      : state === 'needs'
        ? [turn(now, { reported: 'needs-the-person', changedCount: 0, refusedCount: 1 })]
        : state === 'held'
          ? [turn(now, { changedCount: 0 })]
          : [turn(now)];
  return {
    session,
    turns,
    changed:
      state === 'ended'
        ? [
            { path: envelope('path', 'src/content/pricing-faq.md'), change: 'made', kind: 'other' },
            { path: envelope('path', 'src/routes/pricing.tsx'), change: 'changed', kind: 'other' },
          ]
        : [],
    refused:
      state === 'needs' ? [{ tool: 'Edit', path: envelope('path', `${STARTED_WORKTREE}/invoices/acme-1031.md`) }] : [],
    summary: state === 'working' ? null : envelope('summary', STARTED_SUMMARY),
    held: state === 'held' ? [{ run: STARTED_RUN, step: 'comment', summary: envelope('summary', HELD_TEXT) }] : [],
    transcript: transcript(now, state === 'working'),
  };
}

/** One step of the quote's run, as `runs show` gives it. */
function step(stepId: string, kind: string, over: Record<string, unknown>) {
  return {
    stepId,
    kind,
    state: 'done',
    outcome: null,
    attempts: 1,
    startedAt: null,
    settledAt: null,
    output: null,
    lastErrorCode: null,
    deliveryId: null,
    wait: null,
    ...over,
  };
}

/**
 * `runs show` of the quote's run: its Start a session started the session (or was refused, with `refused`), its
 * delivery gave it the message, and — with `held` — the step that comments on the issue holds its summary.
 */
export function startedRunShow(now: number, options: { refused?: string; held?: boolean } = {}) {
  const listed = runsWithStarted(now).runs.find((run) => run.runId === STARTED_RUN);
  if (listed === undefined) throw new Error('the scenario lists the quote’s run');
  const at = (ago: number) => now - ago * 60_000;
  const start =
    options.refused === undefined
      ? step('start', 'start-session', {
          outcome: 'started',
          startedAt: at(31),
          settledAt: at(31),
          output: { session: STARTED_ID, provider: 'claude', mode: 'manual', refusal: null },
        })
      : step('start', 'start-session', {
          outcome: 'refused',
          startedAt: at(31),
          settledAt: at(31),
          output: { session: null, provider: 'claude', mode: 'manual', refusal: options.refused },
        });
  return {
    ...listed,
    path: ['start', 'give'],
    notRaised: 0,
    steps: [
      start,
      ...(options.refused === undefined
        ? [
            step('give', 'deliver', {
              outcome: 'done',
              startedAt: at(30),
              settledAt: at(30),
              output: { delivery: 'dl_01EXAMPLETURN00000000000001', session: STARTED_ID, turn: 'x', ahead: 0 },
              deliveryId: 'dl_01EXAMPLETURN00000000000001',
            }),
          ]
        : []),
      ...(options.held === true
        ? [
            step('comment', 'deliver', {
              state: 'waiting',
              startedAt: at(21),
              output: { held: 'SUMMARY_HELD' },
              wait: { kind: 'time', since: at(21), wakeAt: at(20) },
            }),
          ]
        : []),
    ],
    events: [],
  };
}
