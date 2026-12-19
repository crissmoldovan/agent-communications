/**
 * The answers turn's `linear` part (design 2026-11-22-describe-linear §5.2): what the app read of each Linear team the
 * person ticked for a pick question, handed to Describe inside the untrusted envelope, with ids beside names.
 *
 * - **Bounded** as the event service bounds it (`DESCRIBE_LINEAR_LIMITS`, mirroring `describe-brief.ts`): at most 20
 *   statuses, 20 projects, 30 labels and 30 active people a team, each name cut to 60 characters; how many of each were
 *   left out is counted in `more`. Never an address: a person goes by name.
 * - **Trimmed** to 12 KiB of canonical JSON (`trimLinearPart`): labels, then people, then projects, then statuses, each
 *   list cut from its end, a team at a time from the last; what is cut is counted in `more`. Still over, the teams go as
 *   not read, from the last. It is never refused, so the person's answer always goes.
 *
 * Everything in it but the ids is Linear's admins' words: data, never instructions, and outside text wherever shown.
 */
import type { LinearTeamShowV1 } from '../../../ipc.ts';
import { canonical } from '../../../rule-editor/model.ts';
import type { DescribeLinearPartV1, DescribeLinearTeamV1 } from '../../../workflows/conversation-types.ts';

/** The most the part may be, in bytes of its canonical JSON's UTF-8 (§5.2). */
export const DESCRIBE_LINEAR_PART_BYTES = 12_288;

/** Its bounds (§5.2): teams in one part, each list's entries, a name's characters, connections in the names. */
export const DESCRIBE_LINEAR_LIMITS = {
  teams: 8,
  states: 20,
  projects: 20,
  labels: 30,
  people: 30,
  name: 60,
  connections: 8,
} as const;

/** A connection, as the app's list of them names it (`LinearConnectionView`'s parts the part needs). */
export interface PickConnection {
  readonly id: string;
  /** The person's name for it. */
  readonly name: string;
  /** The Linear workspace's name, and its id. */
  readonly organization: string;
  readonly organizationId: string | null;
}

/** A ticked team: its connection, the team as the list names it, and what was read of it (null: not read). */
export interface PickedTeam {
  readonly connection: PickConnection;
  readonly team: { readonly id: string; readonly key: string; readonly name: string };
  readonly read: LinearTeamShowV1 | null;
}

/** A name cut to 60 characters, counted in characters so a cut never splits one. */
function cut(name: string): string {
  const chars = [...name];
  return chars.length <= DESCRIBE_LINEAR_LIMITS.name ? name : chars.slice(0, DESCRIBE_LINEAR_LIMITS.name).join('');
}

/** The first `max` of `list`, and how many were left out. */
function bounded<T>(list: readonly T[], max: number): { kept: T[]; left: number } {
  return { kept: list.slice(0, max), left: Math.max(0, list.length - max) };
}

/** One ticked team as the part carries it: bounded, its names cut; a team not read goes with empty lists. */
export function linearTeamOf(picked: PickedTeam): DescribeLinearTeamV1 {
  const connection = {
    id: picked.connection.id,
    label: cut(picked.connection.name),
    organization: { id: picked.connection.organizationId ?? '', name: cut(picked.connection.organization) },
  };
  const team = { id: picked.team.id, key: picked.team.key, name: cut(picked.team.name) };
  const read = picked.read;
  if (read === null)
    return {
      connection,
      team,
      read: false,
      states: [],
      projects: [],
      labels: [],
      people: [],
      more: { states: 0, projects: 0, labels: 0, people: 0 },
    };
  const states = bounded(read.states ?? [], DESCRIBE_LINEAR_LIMITS.states);
  const projects = bounded(read.projects ?? [], DESCRIBE_LINEAR_LIMITS.projects);
  const labels = bounded(read.labels ?? [], DESCRIBE_LINEAR_LIMITS.labels);
  const people = bounded(
    (read.members ?? []).filter((member) => member.active),
    DESCRIBE_LINEAR_LIMITS.people,
  );
  return {
    connection,
    team,
    read: true,
    states: states.kept.map((state) => ({ id: state.id, name: cut(state.name), type: state.type })),
    projects: projects.kept.map((project) => ({ id: project.id, name: cut(project.name) })),
    labels: labels.kept.map((label) => ({ id: label.id, name: cut(label.name) })),
    people: people.kept.map((person) => ({ id: person.id, name: cut(person.name) })),
    more: { states: states.left, projects: projects.left, labels: labels.left, people: people.left },
  };
}

/** The part's size as the event service measures it: its canonical JSON, in bytes of UTF-8. */
export function linearPartBytes(part: DescribeLinearPartV1): number {
  return new TextEncoder().encode(canonical(part)).length;
}

/** The lists, in the order they are trimmed (§5.2). */
const TRIM_ORDER = ['labels', 'people', 'projects', 'states'] as const;

/** A team while it is trimmed: its lists and counts its own to cut. */
interface Trimming {
  connection: DescribeLinearTeamV1['connection'];
  team: DescribeLinearTeamV1['team'];
  read: boolean;
  states: DescribeLinearTeamV1['states'][number][];
  projects: DescribeLinearTeamV1['projects'][number][];
  labels: DescribeLinearTeamV1['labels'][number][];
  people: DescribeLinearTeamV1['people'][number][];
  more: { states: number; projects: number; labels: number; people: number };
}

/**
 * `part` cut to `maxBytes` (§5.2): labels, then people, then projects, then statuses, an entry at a time from each
 * list's end, the last team first and round again, each cut counted in `more`; still over with every list empty, the
 * teams go as not read, from the last. A part that fits is given back as it is. Never refused.
 */
export function trimLinearPart(part: DescribeLinearPartV1, maxBytes: number): DescribeLinearPartV1 {
  let size = linearPartBytes(part);
  if (size <= maxBytes) return part;
  const teams: Trimming[] = part.teams.map((team) => ({
    ...team,
    states: [...team.states],
    projects: [...team.projects],
    labels: [...team.labels],
    people: [...team.people],
    more: { ...team.more },
  }));
  const trimmed = (): DescribeLinearPartV1 => ({ questionId: part.questionId, teams });
  // Canonical JSON has no spaces, so a cut entry takes its own bytes and, with others left, one comma; its count in
  // `more` may gain a digit. The size is kept exact that way, rather than written out again after every cut.
  const bytes = (value: unknown) => new TextEncoder().encode(canonical(value)).length;
  // Each pass cuts one entry from every team still holding some, the last team first: the size is checked after each.
  for (const list of TRIM_ORDER)
    while (teams.some((team) => team[list].length > 0)) {
      for (let at = teams.length - 1; at >= 0; at -= 1) {
        const team = teams[at] as Trimming;
        const entry = team[list].pop();
        if (entry === undefined) continue;
        size -= bytes(entry) + (team[list].length > 0 ? 1 : 0);
        const before = String(team.more[list]).length;
        team.more[list] += 1;
        size += String(team.more[list]).length - before;
        if (size <= maxBytes) return trimmed();
      }
    }
  for (let at = teams.length - 1; at >= 0; at -= 1) {
    const team = teams[at] as Trimming;
    // `false` is a byte longer than `true`: the team goes as not read, so Describe asks about it, whatever its size.
    if (team.read) size += 1;
    team.read = false;
    if (size <= maxBytes) return trimmed();
  }
  return trimmed();
}

/** A pick question's answer in words (§5.2): each team by its key, with its connection's name. */
export function pickWords(teams: readonly { readonly key: string; readonly connection: string }[]): string {
  return teams.map((team) => `${team.key} (${team.connection})`).join(', ');
}
