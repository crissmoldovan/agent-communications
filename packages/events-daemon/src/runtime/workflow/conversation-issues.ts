import { createHmac, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { EventDatabase } from '../../store/database.ts';
import type { ProjectionCipher } from '../projections.ts';
import type { RunMessage } from './contracts.ts';

/*
 * The thread's issue (design 2026-11-22-describe-linear §7): the issue a workflow's Linear step made for a
 * conversation, kept so that a later message in it — a reply in the same Slack thread, a mail in the same Gmail thread —
 * can find that issue with a Find the thread's issue step and move it on.
 *
 * What is kept is content-free: the workflow's workspace, the run's message account, a keyed hash of the conversation,
 * the Linear connection and team the issue was made through, Linear's id, identifier and address, and the workflow and
 * run that made it. Never a title, and never a sender's word. The conversation is `thread ?? id`: a Slack reply's thread
 * is its parent's `<channel>/<ts>`, which is the parent's own id, and a Gmail message's thread is its thread id, so a
 * reply finds the issue its thread's first message made.
 *
 * The hash is HMAC-SHA-256 of `<account>\0<conversation>` under a key of this database's own: made on first use, sealed
 * by the event service's cipher in `linear_conversation_key`, as the native sessions' sender key is. It cannot be
 * compared with another installation's, and the channel's ids are not in the table.
 *
 * A row is written only by a Linear issue's delivery as it settles (`settleLinearOutcome`), in that transaction, and
 * goes after 90 days (`sweep`, from the expiry sweep), with its connection (`removeConnection`), or with the database.
 */

/** How long a thread's issue is kept, in days: the longest a find may look back. */
export const CONVERSATION_ISSUE_DAYS = 90;

const DAY_MS = 86_400_000;

/** The cipher the conversation key is sealed by: the event service's own (`ProjectionCipher`'s two calls). */
export type EventCipher = Pick<ProjectionCipher, 'encrypt' | 'decrypt'>;

/** An issue as a create step's output gives it, and as a find gives it back. */
export interface ConversationIssue {
  readonly id: string;
  readonly identifier: string;
  readonly url: string;
}

/** What one row records. */
export interface ConversationIssueRecord {
  readonly tenant: string;
  readonly accountId: string;
  readonly conversation: string;
  readonly connectionId: string;
  readonly teamId: string;
  readonly issue: ConversationIssue;
  readonly ruleId: string;
  readonly runId: string;
  readonly now: number;
}

/** The sealed key's location, for the cipher's associated data. */
const KEY_LOCATION: {
  readonly table: 'linear_conversation_key';
  readonly column: 'encryptedKey';
  readonly key: readonly [{ readonly type: 'integer'; readonly value: 1 }];
} = { table: 'linear_conversation_key', column: 'encryptedKey', key: [{ type: 'integer', value: 1 }] };

/** Records an issue made for a conversation, inside the caller's transaction. A row already there is kept as it is. */
export function recordConversationIssueInTransaction(database: DatabaseSync, input: ConversationIssueRecord): void {
  database
    .prepare(
      `INSERT OR IGNORE INTO linear_conversation_issues
         (tenant, account_id, conversation, connection_id, team_id, issue_id, identifier, url, rule_id, run_id,
          made_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.tenant,
      input.accountId,
      input.conversation,
      input.connectionId,
      input.teamId,
      input.issue.id,
      input.issue.identifier,
      input.issue.url,
      input.ruleId,
      input.runId,
      input.now,
      input.now + CONVERSATION_ISSUE_DAYS * DAY_MS,
    );
}

/** Removes every row whose 90 days are over, inside the caller's transaction; returns how many went. */
export function sweepConversationIssuesInTransaction(database: DatabaseSync, now: number): number {
  return Number(database.prepare('DELETE FROM linear_conversation_issues WHERE expires_at <= ?').run(now).changes);
}

/** Removes every row made through one Linear connection, inside the caller's transaction; returns how many went. */
export function removeConnectionIssuesInTransaction(database: DatabaseSync, connectionId: string): number {
  return Number(
    database.prepare('DELETE FROM linear_conversation_issues WHERE connection_id = ?').run(connectionId).changes,
  );
}

export class ConversationIssues {
  readonly #store: EventDatabase;
  readonly #cipher: EventCipher;
  #key: Buffer | null = null;

  constructor(store: EventDatabase, cipher: EventCipher) {
    this.#store = store;
    this.#cipher = cipher;
  }

  /** The key, made once for this database and sealed; every instance opens the one kept. */
  async #keyOf(): Promise<Buffer> {
    if (this.#key !== null) return this.#key;
    const database = this.#store.database;
    const read = () =>
      database.prepare('SELECT encrypted_key FROM linear_conversation_key WHERE singleton = 1').get() as
        | { encrypted_key: Uint8Array }
        | undefined;
    let row = read();
    if (row === undefined) {
      const sealed = await this.#cipher.encrypt(KEY_LOCATION, randomBytes(32));
      // Two first uses at once: one key is kept, and both open it.
      this.#store.immediate(() =>
        database
          .prepare('INSERT OR IGNORE INTO linear_conversation_key (singleton, encrypted_key) VALUES (1, ?)')
          .run(sealed),
      );
      row = read();
      if (row === undefined) throw new Error('the conversation key was not kept');
    }
    this.#key = await this.#cipher.decrypt(KEY_LOCATION, row.encrypted_key);
    return this.#key;
  }

  /** The conversation's keyed hash, in hex: of the run's message account and the message's thread, or its own id. */
  async conversationOf(accountId: string, message: RunMessage): Promise<string> {
    const key = await this.#keyOf();
    return createHmac('sha256', key)
      .update(`${accountId}\u0000${message.thread ?? message.id}`, 'utf8')
      .digest('hex');
  }

  /** Records an issue made for a conversation, in a transaction of its own. */
  record(input: ConversationIssueRecord): void {
    this.#store.immediate(() => recordConversationIssueInTransaction(this.#store.database, input));
  }

  /**
   * The newest issue made for this conversation, by this tenant's workflows, from this account, through this connection
   * in this team, within the last `withinDays` days; null when there is none.
   */
  find(input: {
    readonly tenant: string;
    readonly accountId: string;
    readonly conversation: string;
    readonly connectionId: string;
    readonly teamId: string;
    readonly withinDays: number;
    readonly now: number;
  }): ConversationIssue | null {
    const days = Math.min(Math.max(input.withinDays, 0), CONVERSATION_ISSUE_DAYS);
    const row = this.#store.database
      .prepare(
        `SELECT issue_id, identifier, url FROM linear_conversation_issues
          WHERE tenant = ? AND account_id = ? AND conversation = ? AND connection_id = ? AND team_id = ?
            AND made_at >= ? AND expires_at > ?
          ORDER BY made_at DESC, issue_id DESC LIMIT 1`,
      )
      .get(
        input.tenant,
        input.accountId,
        input.conversation,
        input.connectionId,
        input.teamId,
        input.now - days * DAY_MS,
        input.now,
      ) as { issue_id: string; identifier: string; url: string } | undefined;
    return row === undefined ? null : { id: row.issue_id, identifier: row.identifier, url: row.url };
  }

  /** Removes every row whose 90 days are over; returns how many went. */
  sweep(now: number): number {
    return this.#store.immediate(() => sweepConversationIssuesInTransaction(this.#store.database, now));
  }

  /** Removes every row made through one Linear connection; returns how many went. */
  removeConnection(connectionId: string): number {
    return this.#store.immediate(() => removeConnectionIssuesInTransaction(this.#store.database, connectionId));
  }
}
