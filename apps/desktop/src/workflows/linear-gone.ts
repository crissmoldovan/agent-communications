/**
 * Which of a Linear step's values its team no longer has (design 2026-11-22-describe-linear §12, "Stale values"), from
 * what the editor read of that team: a status, a project, a label or an assignee gone from Linear. Pure: the reads are
 * the editor's (`screens/workflows/linear-reads.tsx`), and nothing here asks Linear. A team not read yet has nothing
 * gone. Activation stays the gate (§8.3); this says it sooner, on the field, the box and the toolbar.
 */
import type { LinearTeamShowV1 } from '../ipc.ts';
import { isObject, type Json, type JsonObject } from '../rule-editor/model.ts';
import { flowOfDocument, targetOf } from './canvas.ts';

/** A team's read: under way, read, or failed and why. */
export type LinearTeamRead =
  | { readonly state: 'reading' }
  | { readonly state: 'read'; readonly read: LinearTeamShowV1 }
  | { readonly state: 'failed'; readonly reason: string };

/** Reads by `<connection id>/<team id>`. */
export type LinearReads = ReadonlyMap<string, LinearTeamRead>;

export const linearReadKey = (connection: string, team: string) => `${connection}/${team}`;

/** A field of a Linear step that can hold a value gone from its team. */
export type GoneField = 'project' | 'state' | 'labels' | 'assignee';

export interface GonePart {
  readonly field: GoneField;
  /** The value's approved name, as the target keeps it: the person's copy of Linear's words. */
  readonly name: string;
}

const text = (value: Json | undefined): string | null => (typeof value === 'string' && value !== '' ? value : null);

/** The Linear target's connection and team, by id: where its team is read from. */
export function linearPlace(target: JsonObject): { connection: string | null; team: string | null; key: string } {
  const team = isObject(target.team) ? target.team : {};
  const connection = isObject(target.connection) ? text(target.connection.id) : null;
  return { connection, team: text(team.id), key: text(team.key) ?? '' };
}

/** What was read of `target`'s team: by its own connection, or for a target naming none, any read of that team. */
export function readOfTarget(target: JsonObject, reads: LinearReads): LinearTeamShowV1 | null {
  const { connection, team } = linearPlace(target);
  if (team === null) return null;
  const got =
    connection === null
      ? [...reads.entries()].find(([key]) => key.endsWith(`/${team}`))?.[1]
      : reads.get(linearReadKey(connection, team));
  return got?.state === 'read' ? got.read : null;
}

const named = (value: Json | undefined): { id: string; name: string } | null =>
  isObject(value) && typeof value.id === 'string' && value.id !== ''
    ? { id: value.id, name: typeof value.name === 'string' ? value.name : value.id }
    : null;

/** The labels a target names: a create's list, or a change's added and removed. */
function labelsOf(target: JsonObject): { id: string; name: string }[] {
  const lists =
    target.kind === 'linear-change'
      ? isObject(target.labels)
        ? [target.labels.add, target.labels.remove]
        : []
      : [target.labels];
  return lists.flatMap((list) =>
    Array.isArray(list)
      ? list.flatMap((label) => (named(label) === null ? [] : [named(label) as { id: string; name: string }]))
      : [],
  );
}

/** The values of a Linear target its team, as read, no longer has; none when it is not read. */
export function goneOf(target: JsonObject, read: LinearTeamShowV1 | null): GonePart[] {
  if (read === null || (target.kind !== 'linear' && target.kind !== 'linear-change')) return [];
  const gone: GonePart[] = [];
  const has = (list: readonly { id: string }[] | null, id: string) =>
    list === null || list.some((each) => each.id === id);
  const project = named(target.project);
  if (project !== null && !has(read.projects, project.id)) gone.push({ field: 'project', name: project.name });
  const state = named(target.state);
  if (state !== null && !has(read.states, state.id)) gone.push({ field: 'state', name: state.name });
  for (const label of labelsOf(target))
    if (!has(read.labels, label.id)) gone.push({ field: 'labels', name: label.name });
  const assignee = named(target.assignee);
  if (assignee !== null && !has(read.members, assignee.id)) gone.push({ field: 'assignee', name: assignee.name });
  return gone;
}

/** Every Linear step's values gone from its team, by its id. */
export function goneByStep(document: JsonObject, reads: LinearReads): Map<string, { key: string; gone: GonePart[] }> {
  const found = new Map<string, { key: string; gone: GonePart[] }>();
  const steps = flowOfDocument(document).flow.steps as unknown as Readonly<Record<string, Json>>;
  for (const [stepId, step] of Object.entries(steps ?? {})) {
    if (!isObject(step) || step.kind !== 'deliver') continue;
    const target = targetOf(document, step);
    if (target === null) continue;
    const gone = goneOf(target, readOfTarget(target, reads));
    if (gone.length > 0) found.set(stepId, { key: linearPlace(target).key, gone });
  }
  return found;
}
