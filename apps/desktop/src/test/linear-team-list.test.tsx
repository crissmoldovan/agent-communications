import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { FIND_FROM, LinearTeamList, TEAM_LIST_COPY } from '../screens/tenant/LinearTeamList.tsx';
import type { LinearTeamView } from '../tenants.ts';

afterEach(cleanup);

const team = (n: number, name: string, key: string): LinearTeamView => ({
  id: `0b1c2d3e-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`,
  key,
  name,
});
const WEB = team(1, 'Web', 'WEB');
const FIELD = team(3, 'Field', 'FLD');
const THREE = [WEB, team(2, 'acme', 'ACM'), FIELD];
const TREND_LAB = team(5, 'Trend Lab', 'TRL');
const TRENDS = team(6, 'Trends', 'TRN');
const MANY = [
  ...THREE,
  team(4, 'Relay', 'REL'),
  TREND_LAB,
  TRENDS,
  team(7, 'Data Hub', 'DAT'),
  team(8, 'Design', 'DES'),
  team(9, 'Signal Twins', 'SIG'),
  team(10, 'Management', 'MGT'),
];

/** The list as a sheet holds it: the ticked ids are the caller's. */
function Holder({ teams, start = [] }: { teams: readonly LinearTeamView[]; start?: readonly string[] }) {
  const [ticked, setTicked] = useState<readonly string[]>(start);
  return (
    <>
      <LinearTeamList teams={teams} ticked={ticked} onTickedChange={setTicked} />
      <div data-testid="ticked">{[...ticked].sort().join(',')}</div>
    </>
  );
}
const tickedIds = () => screen.getByTestId('ticked').textContent;
const idsOf = (teams: readonly LinearTeamView[]) =>
  teams
    .map((each) => each.id)
    .sort()
    .join(',');
const names = () =>
  within(screen.getByRole('group', { name: TEAM_LIST_COPY.label }))
    .getAllByRole('checkbox')
    .map((box) => box.getAttribute('aria-labelledby'))
    .map((id) => document.getElementById(id ?? '')?.textContent);

describe('LinearTeamList (owner, 2026-11-26: the team step was clunky, with no Select all)', () => {
  it('lists the teams by name, each with its key, and Select all ticks and unticks them all', () => {
    render(<Holder teams={THREE} />);
    expect(names()).toEqual(['acmeACM', 'FieldFLD', 'WebWEB']);
    // The key is shown, and kept out of the box's name.
    expect(screen.getByRole('checkbox', { name: 'Field' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain(TEAM_LIST_COPY.ticked(0, 3));
    // A short list has no search.
    expect(screen.queryByRole('searchbox', { name: TEAM_LIST_COPY.find })).toBeNull();

    fireEvent.click(screen.getByRole('checkbox', { name: TEAM_LIST_COPY.selectAll }));
    expect(tickedIds()).toBe(idsOf(THREE));
    expect(screen.getByRole('status').textContent).toContain(TEAM_LIST_COPY.ticked(3, 3));

    fireEvent.click(screen.getByRole('checkbox', { name: TEAM_LIST_COPY.selectAll }));
    expect(tickedIds()).toBe('');
  });

  it('Select all is part ticked when some are, and ticks the rest', () => {
    render(<Holder teams={THREE} start={[FIELD.id]} />);
    const all = screen.getByRole('checkbox', { name: TEAM_LIST_COPY.selectAll });
    expect(all.getAttribute('aria-checked')).toBe('mixed');
    fireEvent.click(all);
    expect(tickedIds()).toBe(idsOf(THREE));
  });

  it(`from ${FIND_FROM} teams, Find a team narrows them by name or key, and Select all shown keeps the others ticked`, () => {
    render(<Holder teams={MANY} start={[WEB.id]} />);
    const find = screen.getByRole('searchbox', { name: TEAM_LIST_COPY.find });
    fireEvent.change(find, { target: { value: 'tr' } });
    expect(names()).toEqual(['Trend LabTRL', 'TrendsTRN']);
    // By key: no team's name holds these letters.
    fireEvent.change(find, { target: { value: 'mgt' } });
    expect(names()).toEqual(['ManagementMGT']);

    fireEvent.change(find, { target: { value: 'trend' } });
    fireEvent.click(screen.getByRole('checkbox', { name: TEAM_LIST_COPY.selectShown }));
    expect(tickedIds()).toBe(idsOf([WEB, TREND_LAB, TRENDS]));
    expect(screen.getByRole('status').textContent).toContain(TEAM_LIST_COPY.ticked(3, MANY.length));

    // Unticking what it found leaves the team ticked before the search.
    fireEvent.click(screen.getByRole('checkbox', { name: TEAM_LIST_COPY.selectShown }));
    expect(tickedIds()).toBe(idsOf([WEB]));

    fireEvent.change(find, { target: { value: 'zzz' } });
    expect(screen.getByText(TEAM_LIST_COPY.noMatch('zzz'))).toBeTruthy();
    expect(
      (screen.getByRole('checkbox', { name: TEAM_LIST_COPY.selectShown }) as HTMLElement).hasAttribute('data-disabled'),
    ).toBe(true);
  });
});
