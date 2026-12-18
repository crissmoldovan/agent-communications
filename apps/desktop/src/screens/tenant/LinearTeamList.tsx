/**
 * The Linear teams to tick, in Connect Linear's teams step and in Change teams (owner, 2026-11-26: with a workspace's
 * 27 teams the list ran past the sheet, its buttons out of sight, and there was no Select all). One bar holds Select
 * all, how many are ticked and, from nine teams on, Find a team; below it the teams, sorted by name with each one's key,
 * scroll inside a bounded area, so the sheet's own buttons stay in view.
 *
 * Select all acts on the teams shown: with a search, on the ones it finds, and teams ticked before stay ticked.
 */
import { Checkbox, ScrollArea, SearchInput } from '@cueplusplus/ui';
import { useDeferredValue, useMemo, useState } from 'react';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import type { LinearTeamView } from '../../tenants.ts';

export const TEAM_LIST_COPY = {
  label: 'Linear teams',
  selectAll: 'Select all',
  selectShown: 'Select all shown',
  ticked: (count: number, of: number) => `${count} of ${of}`,
  tickedSpoken: ' teams ticked',
  find: 'Find a team',
  noMatch: (query: string) => `No team matches “${query}”.`,
} as const;

/** From this many teams on, a field finds them by name or key. */
export const FIND_FROM = 9;

const byName = (one: LinearTeamView, other: LinearTeamView) =>
  one.name.localeCompare(other.name, undefined, { sensitivity: 'base' }) || one.key.localeCompare(other.key);

// The library's label is inline: here each row's label is the whole row, so the row is the hit target.
const ROW =
  'rounded-control hover:bg-surface-2 [&>[data-slot=checkbox-label]]:flex [&>[data-slot=checkbox-label]]:w-full ' +
  '[&>[data-slot=checkbox-label]]:px-(--cue-space-3) [&>[data-slot=checkbox-label]]:py-(--cue-space-2) ' +
  '[&>[data-slot=checkbox-label]>span:last-child]:min-w-0';

export function LinearTeamList({
  teams,
  ticked,
  onTickedChange,
  disabled = false,
}: {
  teams: readonly LinearTeamView[];
  ticked: readonly string[];
  onTickedChange: (next: readonly string[]) => void;
  disabled?: boolean;
}) {
  const [query, setQuery] = useState('');
  const words = useDeferredValue(query).trim().toLowerCase();
  const sorted = useMemo(() => [...teams].sort(byName), [teams]);
  const shown =
    words === ''
      ? sorted
      : sorted.filter((team) => team.name.toLowerCase().includes(words) || team.key.toLowerCase().includes(words));
  const tickedCount = sorted.filter((team) => ticked.includes(team.id)).length;
  const shownTicked = shown.filter((team) => ticked.includes(team.id)).length;
  const all = shown.length > 0 && shownTicked === shown.length;
  const toggleAll = () => {
    const ids = new Set(shown.map((team) => team.id));
    onTickedChange(
      all
        ? ticked.filter((id) => !ids.has(id))
        : [...ticked, ...shown.filter((team) => !ticked.includes(team.id)).map((team) => team.id)],
    );
  };
  return (
    <div
      data-slot="linear-team-list"
      className="flex min-w-0 flex-col rounded-surface border border-border bg-surface-1"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-(--cue-space-3) border-border border-b px-(--cue-space-3) py-(--cue-space-2)">
        <Checkbox
          size="sm"
          label={words === '' ? TEAM_LIST_COPY.selectAll : TEAM_LIST_COPY.selectShown}
          checked={all}
          indeterminate={shownTicked > 0 && !all}
          disabled={disabled || shown.length === 0}
          onCheckedChange={toggleAll}
        />
        <span
          role="status"
          aria-atomic="true"
          data-slot="linear-team-count"
          className="text-(length:--cue-text-ui) text-fg-subtle tabular-nums"
        >
          {TEAM_LIST_COPY.ticked(tickedCount, sorted.length)}
          <span className="sr-only">{TEAM_LIST_COPY.tickedSpoken}</span>
        </span>
        {sorted.length < FIND_FROM ? null : (
          <SearchInput
            size="sm"
            aria-label={TEAM_LIST_COPY.find}
            placeholder={TEAM_LIST_COPY.find}
            value={query}
            debounce={0}
            spellCheck={false}
            autoComplete="off"
            onValueChange={(value: string) => setQuery(value)}
            className="ml-auto min-w-0 flex-1 basis-40"
          />
        )}
      </div>
      <ScrollArea viewportClassName="max-h-[min(18rem,38vh)] p-(--cue-space-1)">
        <fieldset aria-label={TEAM_LIST_COPY.label} className="m-0 flex min-w-0 flex-col border-0 p-0">
          {shown.map((team) => (
            <div key={team.id} data-team={team.key} className={ROW}>
              <Checkbox
                label={
                  <span className="flex min-w-0 items-baseline gap-(--cue-space-2)">
                    <span className="min-w-0 truncate">
                      <UntrustedText text={team.name} />
                    </span>
                    <span aria-hidden="true" className="shrink-0 text-(length:--cue-text-micro) text-fg-subtle">
                      <UntrustedText text={team.key} />
                    </span>
                  </span>
                }
                checked={ticked.includes(team.id)}
                disabled={disabled}
                onCheckedChange={(checked) =>
                  onTickedChange(checked ? [...ticked, team.id] : ticked.filter((each) => each !== team.id))
                }
              />
            </div>
          ))}
          {shown.length === 0 && words !== '' ? (
            <p className="m-0 px-(--cue-space-3) py-(--cue-space-3) text-(length:--cue-text-ui) text-fg-muted">
              <UntrustedText text={TEAM_LIST_COPY.noMatch(query.trim())} />
            </p>
          ) : null}
        </fieldset>
      </ScrollArea>
    </div>
  );
}
