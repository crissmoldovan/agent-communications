import type { DatabaseSync } from 'node:sqlite';
import { CommsError } from '@agentcomms/core';
import { WORKFLOW_REMOVED } from '../domain/versions.ts';
import {
  CASE_LIMITS,
  type CaseResultV1,
  newCaseId,
  type WorkflowCaseInputV1,
  type WorkflowCaseV1,
} from '../runtime/workflow/cases.ts';
import type { EventDatabase } from './database.ts';
import { type EncryptedRecordLocation, type EventRecordCipher, RecordStorageError } from './records.ts';
import { workflowRemovedAt } from './workflow-removals.ts';

/*
 * Where a workflow's test cases live (0.37.0 round 3 §2.2, migration 35 `workflow-test-cases-v1`): one row a case, its
 * message, answers, expectation and source as JSON, and its last result. A case names its workflow by id — a workflow is
 * every version of one `rule_id`, so there is no single row to reference — and goes with it: `removeWorkflowCases` runs
 * in the transaction that removes the workflow. A case copied from a real message keeps that copy while it exists,
 * sealed as the event service's other kept sender content is — the owner's record cipher, its key the case's id: its
 * name and message in `encrypted_record` and its last result, whose steps quote the message, in `encrypted_last`. One
 * that can no longer be opened is gone, never shown in part, as a queue item's content is (D8). `forgetReal` removes
 * every real case of a workflow at once. A workflow keeps one message once (discover hand-over design 2026-11-22 §6): a
 * second real case of the same channel, account and id is refused, as an add or as an update into another case's.
 */

interface CaseRow {
  readonly id: string;
  readonly rule_id: string;
  readonly name: string | null;
  readonly message: string | null;
  readonly encrypted_record: Uint8Array | null;
  readonly answers: string;
  readonly real_judges: number;
  readonly expect: string;
  readonly source: string;
  readonly created_at: number;
  readonly updated_at: number;
  readonly last: string | null;
  readonly encrypted_last: Uint8Array | null;
}

/** What the owner seals a real case with: its record cipher, as every sealed event column is. */
export type CaseCipher = Pick<EventRecordCipher, 'encrypt' | 'decrypt'>;

const COLUMNS =
  'id, rule_id, name, message, encrypted_record, answers, real_judges, expect, source, created_at, updated_at, last, encrypted_last';

const sealedRecord = (id: string): EncryptedRecordLocation => ({
  table: 'workflow_test_cases',
  column: 'encryptedRecord',
  key: [{ type: 'text', value: id }],
});
const sealedLast = (id: string): EncryptedRecordLocation => ({
  table: 'workflow_test_cases',
  column: 'encryptedLast',
  key: [{ type: 'text', value: id }],
});

const isReal = (input: Pick<WorkflowCaseInputV1, 'source'>) => input.source.kind === 'real';

/**
 * A real case's message is one a workflow keeps once (discover hand-over design §6): refused when another case of the
 * workflow — any but `except`, the case being updated — has the same channel, account and id. Its source is a plain
 * column, so this reads no sealed record.
 */
function assertNotKeptAlready(
  database: DatabaseSync,
  ruleId: string,
  input: WorkflowCaseInputV1,
  except: string | null,
): void {
  if (input.source.kind !== 'real') return;
  const found = database
    .prepare(
      `SELECT 1 AS found FROM workflow_test_cases
        WHERE rule_id = ? AND id <> ?
          AND json_extract(source, '$.kind') = 'real'
          AND json_extract(source, '$.channel') = ?
          AND json_extract(source, '$.account') = ?
          AND json_extract(source, '$.sourceId') = ?
        LIMIT 1`,
    )
    .get(ruleId, except ?? '', input.source.channel, input.source.account, input.source.sourceId);
  if (found !== undefined)
    throw new CommsError('BAD_DATA', 'This message is a test case already', {
      details: { reason: 'CASE_DUPLICATE' },
    });
}

/** Whether any version of this workflow is stored: a case belongs to a workflow that exists. */
function workflowExists(database: DatabaseSync, ruleId: string): boolean {
  return database.prepare('SELECT 1 AS found FROM rule_versions WHERE rule_id = ? LIMIT 1').get(ruleId) !== undefined;
}

/** Removes every case of a workflow, inside the caller's transaction: removing a workflow removes its cases (§2.2). */
export function removeWorkflowCases(database: DatabaseSync, ruleId: string): number {
  return Number(database.prepare('DELETE FROM workflow_test_cases WHERE rule_id = ?').run(ruleId).changes);
}

export class WorkflowCaseStore {
  readonly #store: EventDatabase;
  readonly #now: () => number;
  readonly #cipher: CaseCipher | undefined;

  /** Without a cipher, a real case is neither kept nor shown: nothing a sender wrote is ever written in the clear. */
  constructor(store: EventDatabase, now: () => number = Date.now, cipher?: CaseCipher) {
    this.#store = store;
    this.#now = now;
    this.#cipher = cipher;
  }

  #requireCipher(): CaseCipher {
    if (this.#cipher === undefined)
      throw new CommsError('CONFIG', 'a test case copied from a real message is kept sealed, and no key is composed');
    return this.#cipher;
  }

  async #seal(location: EncryptedRecordLocation, value: unknown): Promise<Buffer> {
    return this.#requireCipher().encrypt(location, Buffer.from(JSON.stringify(value), 'utf8'));
  }

  /**
   * A row as a case: a real one opened with the owner's key. One that cannot be authenticated or read is removed and
   * not shown (null), as sealed content that cannot be read is purged elsewhere; without a cipher it is not shown.
   */
  async #caseOf(row: CaseRow): Promise<WorkflowCaseV1 | null> {
    const base = {
      id: row.id,
      ruleId: row.rule_id,
      answers: JSON.parse(row.answers),
      realJudges: row.real_judges === 1,
      expect: JSON.parse(row.expect),
      source: JSON.parse(row.source),
      createdAt: new Date(row.created_at).toISOString(),
      updatedAt: new Date(row.updated_at).toISOString(),
    };
    if (row.encrypted_record === null)
      return {
        ...base,
        name: row.name as string,
        message: JSON.parse(row.message as string),
        last: row.last === null ? null : JSON.parse(row.last),
      };
    if (this.#cipher === undefined) return null;
    try {
      const sealed = JSON.parse(
        (await this.#cipher.decrypt(sealedRecord(row.id), row.encrypted_record)).toString('utf8'),
      ) as { name: string; message: WorkflowCaseV1['message'] };
      const last =
        row.encrypted_last === null
          ? null
          : (JSON.parse(
              (await this.#cipher.decrypt(sealedLast(row.id), row.encrypted_last)).toString('utf8'),
            ) as CaseResultV1);
      return { ...base, name: sealed.name, message: sealed.message, last };
    } catch (error) {
      if (!(error instanceof RecordStorageError) && !(error instanceof SyntaxError)) throw error;
      this.#store.immediate(() =>
        this.#store.database.prepare('DELETE FROM workflow_test_cases WHERE id = ?').run(row.id),
      );
      return null;
    }
  }

  /** The workflow's cases, oldest first: a real one that can no longer be opened is not among them. */
  async list(ruleId: string): Promise<readonly WorkflowCaseV1[]> {
    const rows = this.#store.database
      .prepare(`SELECT ${COLUMNS} FROM workflow_test_cases WHERE rule_id = ? ORDER BY created_at, id`)
      .all(ruleId) as unknown as CaseRow[];
    const cases: WorkflowCaseV1[] = [];
    for (const row of rows) {
      const opened = await this.#caseOf(row);
      if (opened !== null) cases.push(opened);
    }
    return cases;
  }

  /** One case, or null when there is none by that id (or a real one that can no longer be opened). */
  async get(caseId: string): Promise<WorkflowCaseV1 | null> {
    const row = this.#store.database
      .prepare(`SELECT ${COLUMNS} FROM workflow_test_cases WHERE id = ?`)
      .get(caseId) as unknown as CaseRow | undefined;
    return row === undefined ? null : this.#caseOf(row);
  }

  /** Adds a case to a workflow that exists, at most 200 a workflow (`CASES_FULL`); a real one sealed first. */
  async add(ruleId: string, input: WorkflowCaseInputV1): Promise<WorkflowCaseV1> {
    const id = newCaseId();
    // Sealed before the transaction: the cipher keeps its own count of what it has sealed under each key.
    const sealed = isReal(input)
      ? await this.#seal(sealedRecord(id), { name: input.name, message: input.message })
      : null;
    this.#store.immediate(() => {
      const database = this.#store.database;
      if (!workflowExists(database, ruleId))
        throw new CommsError('NOT_FOUND', `there is no workflow ${ruleId} to add a test case to`);
      // A removed workflow's cases went with it (0.37.0), and it gathers none again.
      if (workflowRemovedAt(database, ruleId) !== null)
        throw new CommsError('NOT_FOUND', WORKFLOW_REMOVED, { details: { reason: 'WORKFLOW_REMOVED' } });
      const count = (
        database.prepare('SELECT COUNT(*) AS count FROM workflow_test_cases WHERE rule_id = ?').get(ruleId) as {
          count: number;
        }
      ).count;
      if (count >= CASE_LIMITS.perWorkflow)
        throw new CommsError('USAGE', `a workflow keeps at most ${CASE_LIMITS.perWorkflow} test cases`, {
          details: { reason: 'CASES_FULL' },
          hint: 'Remove a case you no longer need, then add this one.',
        });
      assertNotKeptAlready(database, ruleId, input, null);
      const at = this.#now();
      database
        .prepare(`INSERT INTO workflow_test_cases (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`)
        .run(
          id,
          ruleId,
          sealed === null ? input.name : null,
          sealed === null ? JSON.stringify(input.message) : null,
          sealed,
          JSON.stringify(input.answers),
          input.realJudges ? 1 : 0,
          JSON.stringify(input.expect),
          JSON.stringify(input.source),
          at,
          at,
        );
    });
    return (await this.get(id)) as WorkflowCaseV1;
  }

  /** Replaces a case's fields, sealed or plain as its source now says. Its last result was of the case before. */
  async update(caseId: string, input: WorkflowCaseInputV1): Promise<WorkflowCaseV1> {
    const sealed = isReal(input)
      ? await this.#seal(sealedRecord(caseId), { name: input.name, message: input.message })
      : null;
    const changed = this.#store.immediate(() => {
      const database = this.#store.database;
      const ruleId = (
        database.prepare('SELECT rule_id FROM workflow_test_cases WHERE id = ?').get(caseId) as
          | { readonly rule_id: string }
          | undefined
      )?.rule_id;
      // Its own source is its own: only another case's is refused.
      if (ruleId !== undefined) assertNotKeptAlready(database, ruleId, input, caseId);
      return database
        .prepare(
          `UPDATE workflow_test_cases
              SET name = ?, message = ?, encrypted_record = ?, answers = ?, real_judges = ?, expect = ?, source = ?,
                  updated_at = ?, last = NULL, encrypted_last = NULL
            WHERE id = ?`,
        )
        .run(
          sealed === null ? input.name : null,
          sealed === null ? JSON.stringify(input.message) : null,
          sealed,
          JSON.stringify(input.answers),
          input.realJudges ? 1 : 0,
          JSON.stringify(input.expect),
          JSON.stringify(input.source),
          this.#now(),
          caseId,
        );
    });
    if (Number(changed.changes) === 0) throw new CommsError('NOT_FOUND', `there is no test case ${caseId}`);
    return (await this.get(caseId)) as WorkflowCaseV1;
  }

  remove(caseId: string): { readonly caseId: string; readonly removed: true } {
    const changed = this.#store.immediate(() =>
      this.#store.database.prepare('DELETE FROM workflow_test_cases WHERE id = ?').run(caseId),
    );
    if (Number(changed.changes) === 0) throw new CommsError('NOT_FOUND', `there is no test case ${caseId}`);
    return { caseId, removed: true };
  }

  /** Removes every case of the workflow copied from a real message (§2.2, Forget real messages); says how many. */
  forgetReal(ruleId: string): number {
    return this.#store.immediate(() =>
      Number(
        this.#store.database
          .prepare("DELETE FROM workflow_test_cases WHERE rule_id = ? AND json_extract(source, '$.kind') = 'real'")
          .run(ruleId).changes,
      ),
    );
  }

  /**
   * Keeps a run's result as the case's last, unless the case was removed meanwhile: sealed for a real case, whose
   * steps quote its message, and only while the case is still the kind it was.
   */
  async setLast(caseId: string, result: CaseResultV1): Promise<void> {
    const kind = (
      this.#store.database
        .prepare("SELECT json_extract(source, '$.kind') AS kind FROM workflow_test_cases WHERE id = ?")
        .get(caseId) as { kind: string } | undefined
    )?.kind;
    if (kind === undefined) return;
    if (kind === 'real') {
      const sealed = await this.#seal(sealedLast(caseId), result);
      this.#store.immediate(() =>
        this.#store.database
          .prepare(
            "UPDATE workflow_test_cases SET encrypted_last = ? WHERE id = ? AND json_extract(source, '$.kind') = 'real'",
          )
          .run(sealed, caseId),
      );
      return;
    }
    this.#store.immediate(() =>
      this.#store.database
        .prepare("UPDATE workflow_test_cases SET last = ? WHERE id = ? AND json_extract(source, '$.kind') <> 'real'")
        .run(JSON.stringify(result), caseId),
    );
  }
}
