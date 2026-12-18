import type { DatabaseSync } from 'node:sqlite';

/*
 * Which workflows were removed (0.37.0, migration 36 `workflow-removals-v1`): one row a workflow, by its id, with when.
 * `workflow remove` writes it in the transaction that switches the workflow off and removes its test cases; `workflows
 * list` leaves a workflow named here out unless asked for it, `workflow show` says when, and no version of it is created
 * or switched on again (`domain/versions.ts`). Its versions stay, for the runs, deliveries and audit that name them.
 */

/** Records a workflow's removal, inside the caller's transaction. Removing it again keeps the first removal's time. */
export function recordWorkflowRemoval(database: DatabaseSync, ruleId: string, removedAt: number): void {
  database
    .prepare('INSERT INTO workflow_removals (rule_id, removed_at) VALUES (?, ?) ON CONFLICT (rule_id) DO NOTHING')
    .run(ruleId, removedAt);
}

/** When this workflow was removed, in ms; null when it was not. */
export function workflowRemovedAt(database: DatabaseSync, ruleId: string): number | null {
  const row = database.prepare('SELECT removed_at FROM workflow_removals WHERE rule_id = ?').get(ruleId) as
    | { removed_at: number }
    | undefined;
  return row?.removed_at ?? null;
}

/** Every removed workflow's id. */
export function removedWorkflowIds(database: DatabaseSync): ReadonlySet<string> {
  return new Set(
    (database.prepare('SELECT rule_id FROM workflow_removals').all() as Array<{ rule_id: string }>).map(
      (row) => row.rule_id,
    ),
  );
}
