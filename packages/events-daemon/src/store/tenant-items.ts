import type { DatabaseSync } from 'node:sqlite';
import { CommsError, type Config, readTenants } from '@agentcomms/core';

/*
 * Which workspace a target or a subscriber is in (design 2026-11-06-workspaces WS19, migration 40). It is a row beside the
 * object's versions, not a field of its document, so placing one moves no digest and renews no approval. A webhook is
 * someone's address, and its secret is the target's, so each belongs to one workspace, and nothing moves one: it is made
 * again in the other. An object with no row is in no workspace, and the wall treats it as outside every one. The row goes when
 * its last version does.
 */

export type TenantItemKind = 'target' | 'subscriber';

/**
 * The workspace a new project, target or subscriber goes in: the word given, which must be a workspace, or the only one
 * there is. With several and none given it refuses, naming none, so that an agent adding one learns nothing here.
 */
export function chooseTenant(config: Config, given: unknown): string {
  const tenants = readTenants(config);
  if (given !== undefined) {
    if (typeof given !== 'string' || !tenants.has(given))
      throw new CommsError('NOT_FOUND', `no workspace called "${String(given)}"`, {
        details: { reason: 'WORKSPACE_NOT_FOUND' },
      });
    return given;
  }
  if (tenants.size === 1) return [...tenants.keys()][0] as string;
  throw new CommsError('USAGE', 'this Mac has several workspaces: say which one this belongs to', {
    details: { reason: 'WORKSPACE_REQUIRED' },
  });
}

/**
 * Whether this store has moved over to workspaces: adoption has run once, or it had nothing from before them to place. Until
 * then, work the wall stops only for what adoption settles waits, rather than ends (WS22, WS30).
 */
export function workspacesSettled(database: DatabaseSync): boolean {
  return database.prepare("SELECT 1 AS found FROM meta WHERE key = 'workspaces_settled'").get() !== undefined;
}

/** Says adoption has run. One way: nothing unsettles a store again, and its first time stays. */
export function settleWorkspaces(database: DatabaseSync, now: number): void {
  database.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('workspaces_settled', ?)").run(String(now));
}

/**
 * Adoption places a project no person or adoption has placed, once. False when it was no longer there to place, because a
 * person got there first: it stays where they put it.
 */
export function placeAdoptedProject(database: DatabaseSync, id: string, tenant: string, now: number): boolean {
  return (
    database
      .prepare(
        "UPDATE projects SET tenant = ?, placed_by = 'adoption', updated_at = ? WHERE id = ? AND placed_by IS NULL",
      )
      .run(tenant, now, id).changes === 1
  );
}

/** The workspace `id` is placed in, or null when it has not been placed. */
export function tenantOfItem(database: DatabaseSync, kind: TenantItemKind, id: string): string | null {
  const row = database.prepare('SELECT tenant FROM tenant_items WHERE kind = ? AND id = ?').get(kind, id) as
    | { tenant: string }
    | undefined;
  return row?.tenant ?? null;
}

const VERSIONS = {
  target: { table: 'target_versions', column: 'target_id' },
  subscriber: { table: 'subscriber_versions', column: 'subscriber_id' },
} as const;

/** Whether `id` has a live version at all, and whether one reaches anywhere: a dry-run target touches nothing outside. */
function liveVersions(database: DatabaseSync, kind: TenantItemKind, id: string): { any: boolean; reaching: boolean } {
  const { table, column } = VERSIONS[kind];
  const rows = database
    .prepare(`SELECT json_extract(document, '$.kind') AS kind FROM ${table} WHERE ${column} = ? AND revoked_at IS NULL`)
    .all(id) as unknown as readonly { readonly kind: unknown }[];
  return { any: rows.length > 0, reaching: rows.some((row) => row.kind !== 'dry-run') };
}

/**
 * A thing with no live version left belongs nowhere: its row goes with its last version, so nothing that has gone can hold a
 * workspace up, and its id is free again. Inside the removal's own transaction.
 */
export function forgetItemWithNoVersions(database: DatabaseSync, kind: TenantItemKind, id: string): void {
  if (liveVersions(database, kind, id).any) return;
  database.prepare('DELETE FROM tenant_items WHERE kind = ? AND id = ?').run(kind, id);
}

/**
 * Adding says where a thing belongs, so it can't say so for one adoption is still to place: its id, name and workflows decide
 * that, and an agent getting there first would hide a crossing from before the move. A dry-run target is never adoption's.
 */
export function assertAddCanPlace(database: DatabaseSync, kind: TenantItemKind, id: string): void {
  if (tenantOfItem(database, kind, id) !== null) return;
  if (liveVersions(database, kind, id).reaching)
    throw new CommsError('BAD_DATA', `the ${kind} ${id} is from before workspaces: workspace adopt places it`, {
      details: { reason: 'ITEM_NOT_PLACED' },
    });
}

/**
 * An update takes a next version and says nothing of where a thing belongs, so it has to be a thing that is there, and can't
 * be how one that reached nowhere starts to reach somewhere with nothing saying where.
 */
export function assertUpdateKnowsItem(
  database: DatabaseSync,
  kind: TenantItemKind,
  id: string,
  reaches: boolean,
): void {
  if (tenantOfItem(database, kind, id) !== null) return;
  const live = liveVersions(database, kind, id);
  if (!live.any)
    throw new CommsError('NOT_FOUND', `there is no ${kind} ${id} to update: ${kind} add makes one, in its workspace`, {
      details: { reason: 'ITEM_NOT_FOUND' },
    });
  if (reaches && !live.reaching)
    throw new CommsError(
      'BAD_DATA',
      `the ${kind} ${id} would now reach somewhere: ${kind} add says in which workspace`,
      {
        details: { reason: 'ITEM_NOT_PLACED' },
      },
    );
}

/**
 * Places `id` in `tenant`. The same answer again changes nothing and keeps its first time. Another answer is refused: an
 * object placed once stays where it is.
 */
export function placeItem(database: DatabaseSync, kind: TenantItemKind, id: string, tenant: string, now: number): void {
  const placed = tenantOfItem(database, kind, id);
  if (placed === tenant) return;
  if (placed !== null)
    throw new CommsError('BAD_DATA', `the ${kind} ${id} is in another workspace: make it again in this one`, {
      details: { reason: 'ITEM_PLACED_ELSEWHERE' },
    });
  database
    .prepare('INSERT INTO tenant_items (kind, id, tenant, placed_at) VALUES (?, ?, ?, ?)')
    .run(kind, id, tenant, now);
}
