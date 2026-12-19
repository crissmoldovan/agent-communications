// @vitest-environment node
/*
 * The answers turn's `linear` part (design 2026-11-22-describe-linear §5.2, plan Track A2): what the app hands Describe
 * of each team the person ticked, bounded, and trimmed to 12 KiB of canonical JSON in the pinned order — labels, then
 * people, then projects, then statuses — and only then the last teams as not read. It is never refused. All made up.
 */
import { describe, expect, test } from 'vitest';
import type { LinearTeamShowV1 } from '../ipc.ts';
import { canonical } from '../rule-editor/model.ts';
import {
  DESCRIBE_LINEAR_LIMITS,
  DESCRIBE_LINEAR_PART_BYTES,
  linearPartBytes,
  linearTeamOf,
  pickWords,
  trimLinearPart,
} from '../screens/workflows/conversation/linear-part.ts';
import type { DescribeLinearPartV1 } from '../workflows/conversation-types.ts';

const ACME = {
  id: 'lnc_acmeACMEacmeACME',
  name: 'Acme Linear',
  organization: 'Acme Studio',
  organizationId: '8f14e45f-ceea-4f0e-9d2b-3b1c0d9a7e21',
};
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** A team's read with `n` of each list, names `<what> <i>` padded to `width`. */
function readOf(n: number, width = 10): LinearTeamShowV1 {
  const names = (what: string) =>
    Array.from({ length: n }, (_, i) => ({ id: uuid(i), name: `${what} ${i}`.padEnd(width, '.') }));
  return {
    labels: names('Label'),
    states: names('State').map((each, i) => ({ ...each, type: 'started', position: i })),
    projects: names('Project').map((each) => ({ ...each, state: 'started' })),
    members: names('Person').map((each, i) => ({ ...each, active: i % 5 !== 4 })),
  };
}

const team = (i: number, read: LinearTeamShowV1 | null) =>
  linearTeamOf({ connection: ACME, team: { id: uuid(100 + i), key: `T${i}`, name: `Team ${i}` }, read });

describe('one ticked team, bounded', () => {
  test('ids beside names; lists to their bounds, the rest counted in more; people active only', () => {
    const entry = team(1, readOf(40));
    expect(entry.connection).toEqual({
      id: ACME.id,
      label: 'Acme Linear',
      organization: { id: ACME.organizationId, name: 'Acme Studio' },
    });
    expect(entry.team).toEqual({ id: uuid(101), key: 'T1', name: 'Team 1' });
    expect(entry.read).toBe(true);
    expect(entry.states).toHaveLength(DESCRIBE_LINEAR_LIMITS.states);
    expect(entry.projects).toHaveLength(DESCRIBE_LINEAR_LIMITS.projects);
    expect(entry.labels).toHaveLength(DESCRIBE_LINEAR_LIMITS.labels);
    expect(entry.people).toHaveLength(DESCRIBE_LINEAR_LIMITS.people);
    // 40 people, every fifth inactive: 32 active, 30 sent.
    expect(entry.more).toEqual({ states: 20, projects: 20, labels: 10, people: 2 });
    expect(entry.people.every((person) => !/Person (4|9|14|19|24|29|34|39)\b/u.test(person.name))).toBe(true);
    expect(entry.states[0]).toEqual({ id: uuid(0), name: 'State 0...', type: 'started' });
    expect(Object.keys(entry.projects[0] ?? {})).toEqual(['id', 'name']);
  });

  test('every name is cut to 60 characters, a character never split', () => {
    const long = `${'é'.repeat(59)}🙂more`;
    const entry = linearTeamOf({
      connection: { ...ACME, name: long, organization: long },
      team: { id: uuid(1), key: 'ACME', name: long },
      read: { labels: [{ id: uuid(2), name: long }], states: null, projects: null, members: null },
    });
    for (const name of [
      entry.team.name,
      entry.labels[0]?.name,
      entry.connection.label,
      entry.connection.organization.name,
    ])
      expect([...(name ?? '')]).toHaveLength(60);
    expect(entry.team.name.endsWith('🙂')).toBe(true);
  });

  test('a team not read goes as read: false, with empty lists', () => {
    const entry = team(2, null);
    expect(entry.read).toBe(false);
    expect([entry.states, entry.projects, entry.labels, entry.people]).toEqual([[], [], [], []]);
    expect(entry.more).toEqual({ states: 0, projects: 0, labels: 0, people: 0 });
  });
});

describe('the part, trimmed to 12 KiB', () => {
  const big = (): DescribeLinearPartV1 => ({
    questionId: 'teams',
    teams: Array.from({ length: 8 }, (_, i) => team(i, readOf(40, 40))),
  });

  test('a part that fits is left exactly as it is', () => {
    const small: DescribeLinearPartV1 = { questionId: 'teams', teams: [team(1, readOf(3))] };
    expect(trimLinearPart(small, DESCRIBE_LINEAR_PART_BYTES)).toEqual(small);
  });

  test('8 big teams fit after trimming, labels first, and what is left out is counted', () => {
    const before = big();
    expect(linearPartBytes(before)).toBeGreaterThan(DESCRIBE_LINEAR_PART_BYTES);
    const after = trimLinearPart(before, DESCRIBE_LINEAR_PART_BYTES);
    // Measured as the event service measures it: the canonical JSON's bytes of UTF-8.
    expect(new TextEncoder().encode(canonical(after)).length).toBeLessThanOrEqual(DESCRIBE_LINEAR_PART_BYTES);
    // Labels go before anything else: every team's labels are gone before a state is.
    const statesLeft = after.teams.reduce((sum, each) => sum + each.states.length, 0);
    expect(after.teams.every((each) => each.labels.length === 0)).toBe(true);
    expect(statesLeft).toBeGreaterThan(0);
    for (const [index, each] of after.teams.entries()) {
      const was = before.teams[index];
      expect(each.more.labels).toBe((was?.more.labels ?? 0) + (was?.labels.length ?? 0));
      expect(each.more.people + each.people.length).toBe((was?.more.people ?? 0) + (was?.people.length ?? 0));
      // Trimmed from each list's end: what is kept is its start.
      expect(each.people).toEqual(was?.people.slice(0, each.people.length));
    }
    // It is never refused: every team still goes.
    expect(after.teams).toHaveLength(8);
    expect(after.teams.every((each) => each.read)).toBe(true);
  });

  test('the order is pinned: labels, then people, then projects, then statuses', () => {
    const one: DescribeLinearPartV1 = { questionId: 'teams', teams: [team(1, readOf(40, 40))] };
    const full = linearPartBytes(one);
    // Room for all but a few labels: only labels go.
    const labelsOnly = trimLinearPart(one, full - 100);
    expect(labelsOnly.teams[0]?.people).toHaveLength(30);
    expect(labelsOnly.teams[0]?.labels.length).toBeLessThan(30);
    // Room for no labels and not all people: people go next, projects and statuses stay.
    const noLabels = { ...one, teams: [{ ...(one.teams[0] as DescribeLinearPartV1['teams'][number]), labels: [] }] };
    const people = trimLinearPart(one, linearPartBytes(noLabels) - 100);
    expect(people.teams[0]?.labels).toEqual([]);
    expect(people.teams[0]?.people.length).toBeLessThan(30);
    expect(people.teams[0]?.projects).toHaveLength(20);
    expect(people.teams[0]?.states).toHaveLength(20);
  });

  test('still over with every list empty, the teams go as not read from the last; never refused', () => {
    const part: DescribeLinearPartV1 = { questionId: 'teams', teams: [team(1, readOf(2)), team(2, readOf(2))] };
    const bare = trimLinearPart(part, 0);
    expect(bare.teams).toHaveLength(2);
    expect(bare.teams.map((each) => each.read)).toEqual([false, false]);
    expect(bare.teams.every((each) => each.labels.length + each.states.length + each.people.length === 0)).toBe(true);
    expect(bare.teams.map((each) => each.more)).toEqual([
      { states: 2, projects: 2, labels: 2, people: 2 },
      { states: 2, projects: 2, labels: 2, people: 2 },
    ]);
    // Exactly room for both with no lists: both still read.
    const empty = (each: DescribeLinearPartV1['teams'][number]) => ({
      ...each,
      states: [],
      projects: [],
      labels: [],
      people: [],
      more: { states: 2, projects: 2, labels: 2, people: 2 },
    });
    const fits = trimLinearPart(part, linearPartBytes({ ...part, teams: part.teams.map(empty) }));
    expect(fits.teams.map((each) => each.read)).toEqual([true, true]);
  });
});

describe('the answer’s words (§5.2)', () => {
  test('each team by its key, with its connection’s name', () => {
    expect(
      pickWords([
        { key: 'ACME', connection: 'Acme Linear' },
        { key: 'CLI', connection: 'Client Linear' },
      ]),
    ).toBe('ACME (Acme Linear), CLI (Client Linear)');
  });
});
