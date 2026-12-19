/**
 * What a workflow's page says in its quiet lines (screens rework design 2026-11-16, board `workflows.html`): who decides,
 * its limit, a run's state and row, a version's change and time, and an older version's steps that differ — in words,
 * never a step's id (W1). Pure; names are made up.
 */
import { describe, expect, it } from 'vitest';
import type { RuleVersionView } from '../events-rules.ts';
import type { JsonObject } from '../rule-editor/model.ts';
import {
  judgeWords,
  limitWords,
  PAGE_WORDS,
  runMeta,
  runStateWords,
  savedWhen,
  versionState,
  versionWhen,
  weekWords,
} from '../screens/workflows/page/facts.ts';
import { stepsThatDiffer, versionChange } from '../screens/workflows/page/words.ts';
import { OWNER } from './workflow-bridge.ts';

const owner = OWNER as JsonObject;

/** The owner's example with its notice saying something else. */
function told(text: string): JsonObject {
  const flow = owner.flow as JsonObject;
  const steps = flow.steps as Record<string, JsonObject>;
  return { ...owner, flow: { ...flow, steps: { ...steps, tell: { ...steps.tell, text } } } } as JsonObject;
}

const version = (fields: Partial<RuleVersionView>): RuleVersionView => ({
  version: 1,
  state: 'active',
  digest: null,
  approvalId: null,
  activationId: null,
  activatedAt: null,
  supersededAt: null,
  revokedAt: null,
  savedAt: null,
  summary: null,
  counts7d: null,
  document: null,
  ...fields,
});

describe("a workflow's page in words", () => {
  it('the strip: who decides, its runs an hour, its week; no judge and no limit said plainly', () => {
    expect(judgeWords(owner)).toBe('Jev decides');
    expect(judgeWords({ ruleId: 'x' })).toBe(PAGE_WORDS.noJudge);
    expect(limitWords(owner)).toBe('At most 6 runs an hour');
    expect(limitWords({ deliveryRateCap: 60 })).toBe('At most 60 an hour');
    expect(limitWords({})).toBeNull();
    const counted = [
      version({
        counts7d: { matched: 15, judgedYes: 10, judgedNo: 5, held: 0, delivered: 10, failed: 2 },
      }),
    ];
    expect(weekWords(counted, true)).toEqual({ line: 'Last 7 days: 15 matched · 10 delivered', problems: 2 });
    expect(weekWords(counted, false)).toBeNull();
    expect(weekWords([version({})], true)).toBeNull();
  });

  it('a run: what it waits for while it waits, Done once done; its row its version, project and issue', () => {
    expect(runStateWords({ state: 'waiting', waiting: { kind: 'session-idle' } as never })).toEqual({
      tone: 'warn',
      words: 'Waiting for a free session',
    });
    expect(runStateWords({ state: 'done', waiting: null })).toEqual({ tone: 'ok', words: 'Done' });
    expect(runStateWords({ state: 'failed', waiting: null })).toEqual({ tone: 'danger', words: 'Failed' });
    expect(
      runMeta({ ruleVersion: 4, summary: { project: 'acme-site', issue: 'ACME-123', session: null, turn: null } }),
    ).toBe('version 4 · acme-site · ACME-123');
    expect(runMeta({ ruleVersion: 3 })).toBe('version 3');
  });

  it('a version: what changed by its steps’ titles, never their ids; when it ran; how it stands', () => {
    expect(versionChange(null, owner)).toBe(PAGE_WORDS.firstVersion);
    expect(versionChange(owner, owner)).toBe(PAGE_WORDS.nothingChanged);
    const changed = versionChange(owner, told('Look at this client ask'));
    expect(changed).toBe('Changed: Notify me');
    expect(changed).not.toContain('tell');
    const day = 1_792_915_200_000;
    expect(versionWhen(version({ state: 'active', activatedAt: day }))).toMatch(/^since /u);
    expect(versionWhen(version({ state: 'superseded', activatedAt: day - 86_400_000, supersededAt: day }))).toMatch(
      /–/u,
    );
    expect(versionWhen(version({ state: null }))).toBeNull();
    // One never switched on says when it was saved, where the event service kept that (board: "saved Mon").
    const monday = new Date(2026, 10, 16, 9, 30).getTime();
    expect(versionWhen(version({ state: null, savedAt: monday }), new Date(2026, 10, 19, 12).getTime())).toBe(
      `saved ${new Date(monday).toLocaleDateString(undefined, { weekday: 'short' })}`,
    );
    // One switched on says when it ran, whenever it was saved.
    expect(versionWhen(version({ state: 'active', activatedAt: day, savedAt: monday }))).toMatch(/^since /u);
    expect(versionState({ state: 'superseded' }).words).toBe('Replaced');
    expect(versionState({ state: null }).words).toBe('Not switched on');
  });

  it('when a version was saved: the time today, yesterday, the day of the week within the week, else the day', () => {
    const at = new Date(2026, 10, 16, 9, 30).getTime();
    const later = (days: number, hour = 8) => new Date(2026, 10, 16 + days, hour).getTime();
    expect(savedWhen(at, later(0, 18))).toBe(
      new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }),
    );
    expect(savedWhen(at, later(1))).toBe('yesterday');
    for (const days of [2, 6])
      expect(savedWhen(at, later(days)), String(days)).toBe(
        new Date(at).toLocaleDateString(undefined, { weekday: 'short' }),
      );
    expect(savedWhen(at, later(7))).toBe(
      new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }),
    );
    // A clock behind the save still says the time, never a day to come.
    expect(savedWhen(at, at - 3_600_000)).toBe(
      new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }),
    );
  });

  it('an older version: the steps that differ from the one on, each by its title and what about it', () => {
    const older = told('Someone needs you');
    expect(stepsThatDiffer(older, owner)).toEqual([{ stepId: 'tell', title: 'Notify me', what: 'Its words' }]);
    expect(stepsThatDiffer(owner, owner)).toEqual([]);
  });
});
