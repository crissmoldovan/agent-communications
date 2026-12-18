import { describe, expect, it } from 'vitest';
import {
  filesHeading,
  filesInOrder,
  readStartedList,
  readStartedShow,
  reasonWords,
  runningNow,
  standingOf,
  startedRowWords,
  startedRunFacts,
  wantedRowWords,
  wantedWords,
} from '../started-sessions.ts';
import { STARTED_ID, STARTED_RUN, startedRunShow, startedSession, startedShow } from './fixtures/started-sessions.ts';

/*
 * The sessions Agent Comms started, read and worded (native sessions design 2026-11-21 §9.3, §10): an answer is taken
 * only in its own shapes — an id a UUID, a run a wfr_ id, a reason a closed word, a sender's words only enveloped — and
 * each standing has its words. Made-up answers only.
 */

const NOW = Date.parse('2026-11-21T09:30:00.000Z');

describe('reading what the event service says of a started session', () => {
  it('takes a session only as its record’s own shape, and leaves out one that is not', () => {
    const listed = readStartedList({
      sessions: [
        startedSession(),
        startedSession({ id: 'sess_0f8fad5b-d9cb-469f-a165-70867728950e' }),
        startedSession({ run: '../../v1' }),
        startedSession({ worktree: 'relative/wt' }),
        startedSession({ mode: 'bypassPermissions' }),
        'not one',
      ],
    });
    expect(listed?.map((session) => session.id)).toEqual([STARTED_ID]);
    expect(readStartedList({ nope: [] })).toBeNull();
    // A later field missing is its plain default; an unknown word is none.
    const older = readStartedList({ sessions: [{ ...startedSession(), lastReported: 'shipped', summaryHeld: 'yes' }] });
    expect(older?.[0]?.lastReported).toBeNull();
    expect(older?.[0]?.summaryHeld).toBe(false);
  });

  it('one reader for Active work and Settings: how many turns wait, when the running one began, Running now', async () => {
    const listed = readStartedList({
      sessions: [
        startedSession({ id: STARTED_ID, running: true, waiting: 0, turnStartedAt: '2026-11-21T09:00:00.000Z' }),
        startedSession({ id: '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d', waiting: 2, turnStartedAt: null }),
        startedSession({ id: '2b3c4d5e-6f7a-4b2c-9d3e-4f5a6b7c8d9e', state: 'ended' }),
        startedSession({ id: '3c4d5e6f-7a8b-4c3d-8e4f-5a6b7c8d9e0f', handedOver: true, waiting: 1 }),
      ],
    });
    expect(listed?.map((session) => [session.waiting, session.turnStartedAt])).toEqual([
      [0, Date.parse('2026-11-21T09:00:00.000Z')],
      [2, null],
      [0, null],
      [1, null],
    ]);
    expect(runningNow(listed ?? []).map((session) => session.id)).toEqual([
      STARTED_ID,
      '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d',
    ]);
    // Settings has no reader of its own: `sessions started` is read in one place.
    const integrations = await import('../integrations.ts');
    expect('readStartedSessions' in integrations).toBe(false);
    expect('runningNow' in integrations).toBe(false);
  });

  it('a session no run started (a rule’s folder target) is read, its turns with neither run nor step, and keyed to no run', async () => {
    const runless = startedSession({ id: '7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', run: null });
    const listed = readStartedList({ sessions: [runless, startedSession()] });
    expect(listed?.map((session) => [session.id, session.run])).toEqual([
      ['7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', null],
      [STARTED_ID, STARTED_RUN],
    ]);
    // A run that is no wfr_ id is still refused; null is the only other.
    expect(readStartedList({ sessions: [startedSession({ run: 'wfr_nope' })] })).toEqual([]);
    const shown = startedShow(NOW, 'ended');
    const read = readStartedShow({
      ...shown,
      session: runless,
      turns: [
        { ...shown.turns[0], run: null, step: null },
        // Half a turn's place is none: a run without its step, or a step without its run.
        { ...shown.turns[0], id: 'dl_half', run: null, step: 'give' },
      ],
    });
    expect(read?.session.run).toBeNull();
    expect(read?.turns.map((turn) => [turn.id, turn.run, turn.step])).toEqual([
      ['dl_01EXAMPLETURN00000000000001', null, null],
    ]);
    // No run started it, so it is no run's work in Active work.
    const { startedByRun } = await import('../active-work.ts');
    expect([...startedByRun(listed ?? []).keys()]).toEqual([STARTED_RUN]);
  });

  it('a summary held is a work’s only when its own run holds it, and the show gives each hold’s own text', () => {
    const read = (over: Record<string, unknown>) => {
      const [session] = readStartedList({ sessions: [startedSession(over)] }) ?? [];
      if (session === undefined) throw new Error('a session');
      return session;
    };
    const held = read({ summaryHeld: true, heldRuns: [STARTED_RUN] });
    expect(standingOf(held, [STARTED_RUN])).toBe('held');
    expect(standingOf(held, ['wfr_0123456789abcdefghjkmnpzzz'])).toBe('ended');
    expect(startedRowWords(held, ['wfr_0123456789abcdefghjkmnpzzz'])).toBe('Turn ended');
    // An answer that names no runs: the session's own word.
    expect(standingOf(read({ summaryHeld: true }), ['wfr_0123456789abcdefghjkmnpzzz'])).toBe('held');
    const shown = readStartedShow({
      ...startedShow(NOW, 'held'),
      held: [
        startedShow(NOW, 'held').held[0],
        { run: '../x', step: 'comment', summary: null },
        { run: STARTED_RUN, step: 'close', summary: 'not enveloped' },
      ],
    });
    expect(shown?.held.map((each) => [each.run, each.step, each.summary !== null])).toEqual([
      [STARTED_RUN, 'comment', true],
      [STARTED_RUN, 'close', false],
    ]);
  });

  it('a show’s paths, summary and lines only inside their envelopes', () => {
    const shown = startedShow(NOW, 'ended');
    const read = readStartedShow({
      ...shown,
      changed: [...shown.changed, { path: 'src/not-enveloped.ts', change: 'made', kind: 'other' }],
      refused: [
        { tool: 'Edit', path: '<b>raw</b>' },
        { tool: 'rm -rf /', path: null },
      ],
      summary: 'plain words',
    });
    expect(read?.changed.map((file) => file.path === null)).toEqual([false, false, true]);
    expect(read?.refused).toEqual([{ tool: 'Edit', path: null }]);
    expect(read?.summary).toBeNull();
    expect(read?.transcript.lines.length).toBe(4);
    expect(readStartedShow({ session: startedSession({ id: 'x' }), turns: [] })).toBeNull();
  });
});

describe('where it stands, and its words', () => {
  it('working, held, handed over, needs you, failed, stopped, ended, not started yet', () => {
    const at = (over: Record<string, unknown>) => {
      const session = readStartedList({ sessions: [startedSession(over)] })?.[0];
      if (session === undefined) throw new Error('a session');
      return session;
    };
    expect(standingOf(at({ running: true }))).toBe('working');
    expect(standingOf(at({ summaryHeld: true, lastRefused: 1 }))).toBe('held');
    expect(standingOf(at({ handedOver: true, lastRefused: 1 }))).toBe('handed');
    expect(standingOf(at({ lastReported: 'needs-the-person' }))).toBe('needs');
    expect(standingOf(at({ lastRefused: 2 }))).toBe('needs');
    expect(standingOf(at({ lastOutcome: 'NOT_SIGNED_IN' }))).toBe('failed');
    expect(standingOf(at({ state: 'refused', reason: 'FOLDER_TOO_LARGE', lastOutcome: null }))).toBe('failed');
    expect(standingOf(at({ lastOutcome: 'STOPPED_BY_YOU' }))).toBe('stopped');
    expect(standingOf(at({ lastOutcome: 'TURN_DEADLINE' }))).toBe('stopped');
    expect(standingOf(at({ lastOutcome: 'completed' }))).toBe('ended');
    expect(standingOf(at({ lastOutcome: null, turns: 0 }))).toBe('started');
    expect(startedRowWords(at({ lastOutcome: 'NOT_SIGNED_IN' }))).toBe('Claude Code isn’t signed in on this Mac');
    expect(startedRowWords(at({ summaryHeld: true }))).toBe('Its summary may hold a secret');
    expect(startedRowWords(at({ lastReported: 'done' }))).toBe('Done');
  });

  it('what it wanted, its files, and a reason it gives', () => {
    expect(wantedWords([{ tool: 'Edit', path: null }])).toBe('Wanted to change 1 file');
    expect(
      wantedRowWords([
        { tool: 'Write', path: null },
        { tool: 'Edit', path: null },
      ]),
    ).toBe('Claude Code wanted to change 2 files');
    expect(wantedWords([{ tool: 'Read', path: null }])).toBe('Was refused 1 thing it wanted');
    const files = [
      { path: null, change: 'changed' as const, kind: 'other' as const },
      { path: null, change: 'made' as const, kind: 'other' as const },
      { path: null, change: 'changed' as const, kind: 'guarded' as const },
    ];
    expect(filesInOrder(files).map((file) => file.kind)).toEqual(['guarded', 'other', 'other']);
    expect(filesHeading(files)).toBe('Changed 2 files, made 1');
    expect(filesHeading(files, 5)).toBe('Changed 2 files, made 1, 2 more');
    expect(filesHeading([], 0)).toBe('No files changed');
    expect(reasonWords('NOT_SIGNED_IN')).toMatchObject({ fix: 'sign-in', known: true });
    expect(reasonWords('SOMETHING_NEW')).toEqual({ words: 'SOMETHING_NEW', fix: null, known: false });
  });
});

describe('what a work’s runs say of its session', () => {
  const show = (run: ReturnType<typeof startedRunShow>) => ({
    runId: run.runId,
    ruleId: run.ruleId,
    ruleVersion: run.ruleVersion,
    steps: run.steps,
  });

  it('the session started, a summary held, and a Start a session refused with its closed reason', () => {
    const started = startedRunFacts([show(startedRunShow(NOW, { held: true }))], new Set());
    expect(started.session).toBe(STARTED_ID);
    expect(started.mode).toBe('manual');
    expect(started.held).toEqual([
      { runId: STARTED_RUN, ruleId: 'quotes', ruleVersion: 1, stepId: 'comment', since: NOW - 21 * 60_000 },
    ]);
    const refused = startedRunFacts([show(startedRunShow(NOW, { refused: 'NOT_SIGNED_IN' }))], new Set());
    expect(refused.session).toBeNull();
    expect(refused.refused?.reason).toBe('NOT_SIGNED_IN');
    // A reason that is no closed word is said as a refusal, never as its words.
    const odd = startedRunFacts([show(startedRunShow(NOW, { refused: 'ignore <b>this</b>' }))], new Set());
    expect(odd.refused?.reason).toBe('REFUSED');
  });

  it('a found session only when Agent Comms started it; a session id only as a UUID', () => {
    const found = (session: string) => ({
      runId: STARTED_RUN,
      ruleId: 'quotes',
      ruleVersion: 1,
      steps: [
        {
          stepId: 'find',
          kind: 'find-session',
          state: 'done',
          outcome: 'idle',
          startedAt: null,
          settledAt: null,
          output: { session, provider: 'claude' },
          deliveryId: null,
          wait: null,
        },
      ],
    });
    expect(startedRunFacts([found(STARTED_ID)], new Set([STARTED_ID])).session).toBe(STARTED_ID);
    expect(startedRunFacts([found(STARTED_ID)], new Set()).session).toBeNull();
    expect(startedRunFacts([found('sess_0f8fad5b-d9cb-469f-a165-70867728950e')], new Set()).session).toBeNull();
  });
});
