import { randomBytes } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { CommsError, newBoundary, wrapUntrusted } from '@agentcomms/core';
import type { AnalyseChoice } from '../domain/analyse-model.ts';
import {
  KEPT_LIMITS,
  KEPT_TEXT_FIELDS,
  type KeptExampleV1,
  type KeptFindingChangeResult,
  type KeptFindingRowV1,
  type KeptFindingV1,
  type KeptItemRef,
  type KeptMark,
} from '../domain/discover-findings.ts';
import {
  WORKFLOW_DISCOVER_TEXT_FIELDS,
  type WorkflowDiscoverFactKind,
  type WorkflowDiscoverGroup,
  type WorkflowDiscoverGroupKind,
  type WorkflowDiscoverSource,
  type WorkflowDiscoverStep,
} from '../domain/workflow-discover.ts';
import {
  envelopedWriteup,
  type WorkflowWriteup,
  type WorkflowWriteupRequest,
} from '../domain/workflow-discover-writeup.ts';
import type { EventDatabase } from './database.ts';
import { EventSecretError } from './event-secrets.ts';
import { type EncryptedRecordLocation, type EventRecordCipher, RecordStorageError } from './records.ts';

/*
 * Where Discover's findings are kept (kept findings design 2026-11-23 §4–§6, §8, §9; migration 48 `discover-findings-v1`):
 * one row a finding, its plain columns content-free and everything a sender or the model wrote sealed in its record —
 * the owner's record cipher, its key the row's id — as a real test case's message is. Without a cipher, or with the
 * event service's key unavailable, nothing is kept (`NO_KEY`): nothing is ever written in the clear, and a record that
 * can no longer be opened is gone, never shown in part.
 *
 * A finding found again joins the row it matches: its new messages and session acts beside the old (the newest 50), the
 * distinct ones counted by key (at most 2,000), its first title, words, steps and authors kept, its write-up cleared
 * when it gained messages. A workspace keeps at most 500; past that the one found longest ago goes. Not useful hides a
 * row at once, and the row goes for good 30 seconds later, at the next write to the table or the service's start; Undo
 * inside that brings it back. A row made into a workflow leaves the list's group and find, and stays for its examples
 * until the app removes it or its workflow is removed.
 */

/** Someone a kept message or act came from: their key (never shown), name (someone else's words) and whether a bot. */
export interface KeptAuthor {
  readonly key: string;
  readonly name: string;
  readonly bot: boolean;
}

/** One kept message the person answered: as Discover's request carried it, with its ref, keyed for counting. */
export interface KeptItem {
  /** SHA-256 hex of `item/1|<source>|<account>|<placeKey>|<yours.at>`. */
  readonly key: string;
  readonly source: WorkflowDiscoverSource;
  readonly account: string;
  readonly place: string;
  readonly placeKey: string;
  readonly ref: KeptItemRef;
  readonly answered: { readonly author: KeptAuthor; readonly at: string; readonly text: string } | null;
  readonly yours: { readonly at: string; readonly text: string };
}

/** One kept act of a session: content-free, as Discover's request carried it, keyed for counting. */
export interface KeptFact {
  /** SHA-256 hex of `fact/1|<kind>|<at>|<placeKey>|<project>|<author key>`. */
  readonly key: string;
  readonly at: string;
  readonly kind: WorkflowDiscoverFactKind;
  readonly project: string | null;
  readonly place: string | null;
  readonly placeKey: string | null;
  readonly author: KeptAuthor | null;
}

/** What a run keeps of one finding (design §5): which row it may join, and what it found. */
export interface KeptUpsert {
  readonly workspace: string;
  readonly group: WorkflowDiscoverGroup;
  readonly fingerprint: string;
  readonly finding: {
    readonly title: string;
    readonly you: string;
    readonly words: string;
    readonly steps: readonly WorkflowDiscoverStep[];
    readonly from: readonly KeptAuthor[];
  };
  readonly provider: AnalyseChoice;
  readonly items: readonly KeptItem[];
  readonly facts: readonly KeptFact[];
  /**
   * The kept one the model named `again`, then those with an equal fingerprint the model was not shown, each still
   * held to the workspace, the group, not removed and not made; the first that still is, is joined.
   */
  readonly match: { readonly again: string | null; readonly fingerprintCandidates: readonly string[] };
}

/** A kept one of a group, as a run shows it to the model and matches by fingerprint. */
export interface KeptOfGroup {
  readonly id: string;
  readonly title: string;
  readonly you: string;
  readonly fingerprint: string;
}

/**
 * What a write-up of a kept finding is asked over: Discover's request shapes, with fresh run-local ids; the AI that found
 * it; the write-up kept, if one is; and when it was last found, so a write-up asked over an older basis is not kept.
 */
export type KeptBasis = Omit<WorkflowWriteupRequest, 'provider'> & {
  readonly provider: AnalyseChoice | null;
  readonly writeup: WorkflowWriteup | null;
  readonly writeupProvider: AnalyseChoice | null;
  readonly foundAt: number;
};

/** Remove, restore and made, as the wire answers them. */
export type KeptChange = KeptFindingChangeResult;

/** A finding as find reads it: its words, never its messages. */
export interface KeptForFind {
  readonly id: string;
  readonly version: string;
  readonly text: string;
}

/** The sealed record: every text as it came, raw; enveloped on every read. */
interface KeptRecordV1 {
  readonly v: 1;
  readonly title: string;
  readonly you: string;
  readonly words: string;
  readonly steps: readonly WorkflowDiscoverStep[];
  readonly timed: false;
  readonly covers: null;
  readonly source: KeptFindingRowV1['source'];
  readonly place: string;
  readonly from: readonly KeptAuthor[];
  readonly provider: AnalyseChoice | null;
  readonly items: readonly KeptItem[];
  readonly facts: readonly KeptFact[];
  readonly itemKeys: readonly string[];
  readonly last: string | null;
  readonly writeup: WorkflowWriteup | null;
  readonly writeupProvider: AnalyseChoice | null;
}

interface FindingRow {
  readonly id: string;
  readonly workspace: string;
  readonly group_kind: WorkflowDiscoverGroupKind;
  readonly group_key: string;
  readonly fingerprint: string;
  readonly first_found_at: number;
  readonly found_at: number;
  readonly mark: KeptMark;
  readonly removed_at: number | null;
  readonly made_rule_id: string | null;
  readonly created_at: number;
  readonly encrypted_record: Uint8Array;
}

/** What the owner seals a kept finding with: its record cipher, as every sealed event column is. */
export type FindingCipher = Pick<EventRecordCipher, 'encrypt' | 'decrypt'>;

/** The Not useful list before kept findings (`<state>/events/discover-dismissed.json`), retired with them. */
export const DISCOVER_DISMISSED_FILE = 'discover-dismissed.json';

const COLUMNS =
  'id, workspace, group_kind, group_key, fingerprint, first_found_at, found_at, mark, removed_at, made_rule_id, created_at, encrypted_record';

const sealedRecord = (id: string): EncryptedRecordLocation => ({
  table: 'discover_findings',
  column: 'encryptedRecord',
  key: [{ type: 'text', value: id }],
});

const SOURCE_OF: Readonly<Record<WorkflowDiscoverGroupKind, KeptFindingRowV1['source']>> = Object.freeze({
  'slack-conversation': 'slack',
  'mail-correspondent': 'mail',
  'sessions-conversation': 'sessions',
});

/** Refused when nothing can be sealed: no cipher composed, or the event service's key unavailable. */
export function noKeyError(): CommsError {
  return new CommsError('CONFIG', "a kept finding is sealed, and the event service's key isn't available", {
    details: { reason: 'NO_KEY' },
  });
}

/** Whether a refusal is `noKeyError`'s. */
export function isNoKey(error: unknown): boolean {
  return error instanceof CommsError && (error.details as { reason?: unknown } | undefined)?.reason === 'NO_KEY';
}

/** A new kept finding's id: `fnd_` and 16 random hex. */
function newFindingId(): string {
  return `fnd_${randomBytes(8).toString('hex')}`;
}

/** When a kept message or act happened: the person's reply for a message, the act's own time for a fact. */
const timeOfItem = (item: KeptItem): number => Date.parse(item.yours.at);
const timeOfFact = (fact: KeptFact): number => Date.parse(fact.at);

/** The newest of the times, as ISO, or null. */
function newest(times: readonly (string | null)[]): string | null {
  let best: string | null = null;
  for (const time of times) if (time !== null && (best === null || Date.parse(time) > Date.parse(best))) best = time;
  return best;
}

/**
 * The newest `most` of the items and facts together, each list kept in that order, newest first: what a write-up is
 * asked over (design §4, the write-up's own limit).
 */
function newestEvidence(
  items: readonly KeptItem[],
  facts: readonly KeptFact[],
  most: number,
): { readonly items: KeptItem[]; readonly facts: KeptFact[] } {
  const all = [
    ...items.map((item) => ({ at: timeOfItem(item), item, fact: null })),
    ...facts.map((fact) => ({ at: timeOfFact(fact), item: null, fact })),
  ]
    .sort((a, b) => b.at - a.at)
    .slice(0, most);
  return {
    items: all.flatMap((each) => (each.item === null ? [] : [each.item])),
    facts: all.flatMap((each) => (each.fact === null ? [] : [each.fact])),
  };
}

/** Keys in the order they were first seen, the oldest dropped past `most`. */
function unionKeys(kept: readonly string[], added: readonly string[], most: number): string[] {
  const seen = new Set(kept);
  const keys = [...kept];
  for (const key of added)
    if (!seen.has(key)) {
      seen.add(key);
      keys.push(key);
    }
  return keys.slice(Math.max(0, keys.length - most));
}

/** One finding's own items and facts, ordered oldest first so the newest key is the last kept. */
function keysOf(items: readonly KeptItem[], facts: readonly KeptFact[]): string[] {
  return [
    ...items.map((item) => ({ at: timeOfItem(item), key: item.key })),
    ...facts.map((fact) => ({ at: timeOfFact(fact), key: fact.key })),
  ]
    .sort((a, b) => a.at - b.at)
    .map((each) => each.key);
}

export class DiscoverFindingStore {
  readonly #store: EventDatabase;
  readonly #now: () => number;
  readonly #cipher: FindingCipher | undefined;
  #turn: Promise<unknown> = Promise.resolve();

  /** Without a cipher nothing is kept or shown: nothing anyone wrote is ever written in the clear. */
  constructor(store: EventDatabase, options: { readonly now?: () => number; readonly cipher?: FindingCipher } = {}) {
    this.#store = store;
    this.#now = options.now ?? Date.now;
    this.#cipher = options.cipher;
  }

  /** One change after another: a change that reads a record, changes it and seals it again waits for the last. */
  #change<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#turn.then(work, work);
    this.#turn = next.catch(() => undefined);
    return next;
  }

  async #seal(id: string, record: KeptRecordV1): Promise<Buffer> {
    if (this.#cipher === undefined) throw noKeyError();
    try {
      return await this.#cipher.encrypt(sealedRecord(id), Buffer.from(JSON.stringify(record), 'utf8'));
    } catch (error) {
      if (error instanceof EventSecretError) throw noKeyError();
      throw error;
    }
  }

  /**
   * A row's record, opened: null without a cipher (not shown), and a record that cannot be authenticated or read is
   * removed and not shown, as sealed content that cannot be read is purged elsewhere.
   */
  async #open(row: FindingRow): Promise<KeptRecordV1 | null> {
    if (this.#cipher === undefined) return null;
    try {
      const record = JSON.parse(
        (await this.#cipher.decrypt(sealedRecord(row.id), row.encrypted_record)).toString('utf8'),
      ) as KeptRecordV1;
      if (record.v !== 1) throw new SyntaxError('a kept finding of another version');
      return record;
    } catch (error) {
      if (!(error instanceof RecordStorageError) && !(error instanceof SyntaxError)) throw error;
      this.#store.immediate(() =>
        this.#store.database.prepare('DELETE FROM discover_findings WHERE id = ?').run(row.id),
      );
      return null;
    }
  }

  /** Every row Not useful was said to more than 30 seconds ago, gone for good: the first step of every write. */
  #purgeHeld(now: number): number {
    return Number(
      this.#store.database
        .prepare('DELETE FROM discover_findings WHERE removed_at IS NOT NULL AND removed_at <= ?')
        .run(now - KEPT_LIMITS.purgeMs).changes,
    );
  }

  /** The service's start, and any write: removed rows past their Undo deleted for good. */
  purge(now: number = this.#now()): number {
    return this.#store.immediate(() => this.#purgeHeld(now));
  }

  #row(workspace: string, id: string): FindingRow | undefined {
    return this.#store.database
      .prepare(`SELECT ${COLUMNS} FROM discover_findings WHERE workspace = ? AND id = ?`)
      .get(workspace, id) as unknown as FindingRow | undefined;
  }

  /** The row's summary, its texts enveloped with the boundary given. */
  #summary(row: FindingRow, record: KeptRecordV1, boundary: string): KeptFindingRowV1 {
    return {
      id: row.id,
      title: wrapUntrusted(record.title, { field: WORKFLOW_DISCOVER_TEXT_FIELDS.title }, boundary),
      source: record.source,
      place: wrapUntrusted(record.place, { field: KEPT_TEXT_FIELDS.place }, boundary),
      count: record.itemKeys.length,
      last: record.last,
      firstFoundAt: new Date(row.first_found_at).toISOString(),
      foundAt: new Date(row.found_at).toISOString(),
      mark: row.mark,
      made: row.made_rule_id,
    };
  }

  /**
   * The workspace's kept findings, found most recently first, each its summary: one removed is left out, and a made one
   * whose workflow is gone — removed, or never stored — is deleted here. A made one stays, carrying its workflow, so the
   * app can offer its examples; the list's group leaves it out.
   */
  async list(workspace: string): Promise<KeptFindingRowV1[]> {
    const rows = this.#store.immediate(() => {
      const database = this.#store.database;
      this.#purgeHeld(this.#now());
      database
        .prepare(
          `DELETE FROM discover_findings
            WHERE workspace = ? AND made_rule_id IS NOT NULL
              AND (made_rule_id IN (SELECT rule_id FROM workflow_removals)
                   OR NOT EXISTS (SELECT 1 FROM rule_versions WHERE rule_versions.rule_id = discover_findings.made_rule_id))`,
        )
        .run(workspace);
      return database
        .prepare(
          `SELECT ${COLUMNS} FROM discover_findings
            WHERE workspace = ? AND removed_at IS NULL
            ORDER BY found_at DESC, first_found_at DESC, id`,
        )
        .all(workspace) as unknown as FindingRow[];
    });
    const boundary = newBoundary();
    const out: KeptFindingRowV1[] = [];
    for (const row of rows) {
      const record = await this.#open(row);
      if (record !== null) out.push(this.#summary(row, record, boundary));
    }
    return out;
  }

  /**
   * One kept finding for its page, every text enveloped, made or not, and its mark cleared: opened, it is no longer New
   * or Found again. Null when there is none by that id in the workspace, it was removed, or it can't be opened.
   */
  async show(workspace: string, id: string): Promise<KeptFindingV1 | null> {
    const row = this.#row(workspace, id);
    if (row === undefined || row.removed_at !== null) return null;
    const record = await this.#open(row);
    if (record === null) return null;
    this.#store.immediate(() => {
      this.#purgeHeld(this.#now());
      this.#store.database
        .prepare('UPDATE discover_findings SET mark = NULL WHERE workspace = ? AND id = ? AND mark IS NOT NULL')
        .run(workspace, id);
    });
    const boundary = newBoundary();
    const envelope = (text: string, field: string) => wrapUntrusted(text, { field }, boundary);
    const examples: KeptExampleV1[] = [...record.items]
      .sort((a, b) => timeOfItem(b) - timeOfItem(a))
      .map((item) => ({
        channel: item.source,
        account: item.account,
        ref: {
          sourceId: item.ref.sourceId,
          userId: item.ref.userId,
          files: item.ref.files.map((file) => envelope(file, KEPT_TEXT_FIELDS.file)),
        },
        place: envelope(item.place, KEPT_TEXT_FIELDS.place),
        author: item.answered === null ? null : envelope(item.answered.author.name, KEPT_TEXT_FIELDS.author),
        at: item.answered?.at ?? item.yours.at,
        answered: item.answered === null ? null : envelope(item.answered.text, KEPT_TEXT_FIELDS.answered),
        did: envelope(item.yours.text, KEPT_TEXT_FIELDS.did),
      }));
    return {
      ...this.#summary({ ...row, mark: null }, record, boundary),
      you: envelope(record.you, WORKFLOW_DISCOVER_TEXT_FIELDS.you),
      words: envelope(record.words, WORKFLOW_DISCOVER_TEXT_FIELDS.words),
      steps: [...record.steps],
      from: record.from.map((author) => ({ name: envelope(author.name, KEPT_TEXT_FIELDS.from), bot: author.bot })),
      provider: record.provider,
      writeup: record.writeup === null ? null : envelopedWriteup(record.writeup, boundary),
      examples,
    };
  }

  /**
   * The group's kept ones a run may show the model and match by fingerprint (design §5): not removed and not made,
   * found most recently first, their two texts raw for the run to envelope.
   */
  async ofGroup(workspace: string, groupKey: string): Promise<KeptOfGroup[]> {
    const rows = this.#store.database
      .prepare(
        `SELECT ${COLUMNS} FROM discover_findings
          WHERE workspace = ? AND group_key = ? AND removed_at IS NULL AND made_rule_id IS NULL
          ORDER BY found_at DESC, first_found_at DESC, id`,
      )
      .all(workspace, groupKey) as unknown as FindingRow[];
    const out: KeptOfGroup[] = [];
    for (const row of rows) {
      const record = await this.#open(row);
      if (record !== null) out.push({ id: row.id, title: record.title, you: record.you, fingerprint: row.fingerprint });
    }
    return out;
  }

  /**
   * Keeps one finding (design §5): joined to the first of `match` that is still the workspace's, in this group, not
   * removed and not made — its new messages and acts beside its own, its first texts kept, marked Found again unless it
   * is still an unopened New, its write-up cleared when it gained messages — else a new row, marked New. Refused with
   * `NO_KEY`, writing nothing, when nothing can be sealed.
   */
  upsert(input: KeptUpsert): Promise<{ readonly id: string; readonly again: boolean }> {
    if (this.#cipher === undefined) return Promise.reject(noKeyError());
    return this.#change(async () => {
      for (const candidate of [
        ...(input.match.again === null ? [] : [{ id: input.match.again, byFingerprint: false }]),
        ...input.match.fingerprintCandidates.map((id) => ({ id, byFingerprint: true })),
      ]) {
        const row = this.#row(input.workspace, candidate.id);
        if (
          row === undefined ||
          row.group_key !== input.group.key ||
          row.removed_at !== null ||
          row.made_rule_id !== null ||
          (candidate.byFingerprint && row.fingerprint !== input.fingerprint)
        )
          continue;
        const record = await this.#open(row);
        if (record === null) continue;
        if (await this.#join(row, record, input)) return { id: row.id, again: true };
      }
      return { id: await this.#insert(input), again: false };
    });
  }

  /** Joins a run's finding to a kept row; false when the row changed under it (removed, made or gone). */
  async #join(row: FindingRow, record: KeptRecordV1, input: KeptUpsert): Promise<boolean> {
    const added = keysOf(input.items, input.facts);
    const known = new Set(record.itemKeys);
    const gained = added.some((key) => !known.has(key));
    const itemKeys = new Set(record.items.map((item) => item.key));
    const factKeys = new Set(record.facts.map((fact) => fact.key));
    const evidence = newestEvidence(
      [...record.items, ...input.items.filter((item) => !itemKeys.has(item.key))],
      [...record.facts, ...input.facts.filter((fact) => !factKeys.has(fact.key))],
      KEPT_LIMITS.itemsPerFinding,
    );
    const next: KeptRecordV1 = {
      ...record,
      items: evidence.items,
      facts: evidence.facts,
      itemKeys: unionKeys(record.itemKeys, added, KEPT_LIMITS.itemKeys),
      last: newest([record.last, ...input.items.map((item) => item.yours.at), ...input.facts.map((fact) => fact.at)]),
      ...(gained ? { writeup: null, writeupProvider: null } : {}),
    };
    const sealed = await this.#seal(row.id, next);
    const now = this.#now();
    return this.#store.immediate(() => {
      this.#purgeHeld(now);
      return (
        Number(
          this.#store.database
            .prepare(
              `UPDATE discover_findings
                  SET encrypted_record = ?, found_at = ?, mark = CASE WHEN mark = 'new' THEN 'new' ELSE 'again' END
                WHERE id = ? AND removed_at IS NULL AND made_rule_id IS NULL`,
            )
            .run(sealed, now, row.id).changes,
        ) === 1
      );
    });
  }

  /** A new row, marked New; past 500 kept in the workspace, the one found longest ago goes. */
  async #insert(input: KeptUpsert): Promise<string> {
    const id = newFindingId();
    const evidence = newestEvidence(input.items, input.facts, KEPT_LIMITS.itemsPerFinding);
    const record: KeptRecordV1 = {
      v: 1,
      title: input.finding.title,
      you: input.finding.you,
      words: input.finding.words,
      steps: [...input.finding.steps],
      timed: false,
      covers: null,
      source: SOURCE_OF[input.group.kind],
      place: input.group.name,
      from: [...input.finding.from],
      provider: input.provider,
      items: evidence.items,
      facts: evidence.facts,
      itemKeys: unionKeys([], keysOf(input.items, input.facts), KEPT_LIMITS.itemKeys),
      last: newest([...input.items.map((item) => item.yours.at), ...input.facts.map((fact) => fact.at)]),
      writeup: null,
      writeupProvider: null,
    };
    const sealed = await this.#seal(id, record);
    const now = this.#now();
    this.#store.immediate(() => {
      const database = this.#store.database;
      this.#purgeHeld(now);
      database
        .prepare(`INSERT INTO discover_findings (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, 'new', NULL, NULL, ?, ?)`)
        .run(id, input.workspace, input.group.kind, input.group.key, input.fingerprint, now, now, now, sealed);
      const kept = (
        database
          .prepare('SELECT COUNT(*) AS count FROM discover_findings WHERE workspace = ? AND made_rule_id IS NULL')
          .get(input.workspace) as { count: number }
      ).count;
      if (kept > KEPT_LIMITS.perWorkspace)
        database
          .prepare(
            `DELETE FROM discover_findings WHERE id IN (
               SELECT id FROM discover_findings
                WHERE workspace = ? AND made_rule_id IS NULL AND id <> ?
                ORDER BY found_at, first_found_at, id LIMIT ?)`,
          )
          .run(input.workspace, id, kept - KEPT_LIMITS.perWorkspace);
    });
    return id;
  }

  /** A change to one row's plain columns: missing when it isn't the workspace's or is already gone. */
  #plain(workspace: string, id: string, change: (row: FindingRow, now: number) => boolean): KeptChange {
    const now = this.#now();
    return this.#store.immediate(() => {
      this.#purgeHeld(now);
      const row = this.#row(workspace, id);
      if (row === undefined) return { kind: 'missing' } as const;
      return { kind: 'done', id, changed: change(row, now) } as const;
    });
  }

  /** Not useful (design §6): hidden at once, deleted for good 30 seconds later. Already removed changes nothing. */
  remove(workspace: string, id: string): KeptChange {
    return this.#plain(workspace, id, (row, now) => {
      if (row.removed_at !== null) return false;
      this.#store.database.prepare('UPDATE discover_findings SET removed_at = ? WHERE id = ?').run(now, id);
      return true;
    });
  }

  /** Undo (design §6): brought back while the row is still there; one not removed changes nothing. */
  restore(workspace: string, id: string): KeptChange {
    return this.#plain(workspace, id, (row) => {
      if (row.removed_at === null) return false;
      this.#store.database.prepare('UPDATE discover_findings SET removed_at = NULL WHERE id = ?').run(id);
      return true;
    });
  }

  /**
   * Made into a workflow (design §9): it leaves the list's group and find, and its record stays for its examples. A
   * removed one is missing; one made already keeps its first workflow.
   */
  made(workspace: string, id: string, ruleId: string): KeptChange {
    const now = this.#now();
    return this.#store.immediate(() => {
      this.#purgeHeld(now);
      const row = this.#row(workspace, id);
      if (row === undefined || row.removed_at !== null) return { kind: 'missing' } as const;
      if (row.made_rule_id !== null) return { kind: 'done', id, changed: false } as const;
      this.#store.database.prepare('UPDATE discover_findings SET made_rule_id = ? WHERE id = ?').run(ruleId, id);
      return { kind: 'done', id, changed: true } as const;
    });
  }

  /**
   * What a write-up of a kept finding is asked over (design §8): its three texts, its group, and its kept messages and
   * acts with fresh `i…`, `f…` and `p…` ids — items newest first — and the AI that found it. Null when there is none.
   */
  async basis(workspace: string, id: string): Promise<KeptBasis | null> {
    const row = this.#row(workspace, id);
    if (row === undefined || row.removed_at !== null) return null;
    const record = await this.#open(row);
    if (record === null) return null;
    const authors = new Map<string, { id: string; key: string; name: string; bot: boolean }>();
    const authorOf = (author: KeptAuthor): string => {
      const known = authors.get(author.key);
      if (known !== undefined) return known.id;
      const minted = { id: `p${authors.size + 1}`, key: author.key, name: author.name, bot: author.bot };
      authors.set(author.key, minted);
      return minted.id;
    };
    const items = [...record.items]
      .sort((a, b) => timeOfItem(b) - timeOfItem(a))
      .map((item, index) => ({
        id: `i${index + 1}`,
        source: item.source,
        account: item.account,
        place: item.place,
        placeKey: item.placeKey,
        answered:
          item.answered === null
            ? null
            : { author: authorOf(item.answered.author), at: item.answered.at, text: item.answered.text },
        yours: { at: item.yours.at, text: item.yours.text },
      }));
    const facts = [...record.facts]
      .sort((a, b) => timeOfFact(b) - timeOfFact(a))
      .map((fact, index) => ({
        id: `f${index + 1}`,
        at: fact.at,
        kind: fact.kind,
        project: fact.project,
        place: fact.place,
        placeKey: fact.placeKey,
        author: fact.author === null ? null : authorOf(fact.author),
      }));
    return {
      workspace,
      provider: record.provider,
      finding: { title: record.title, you: record.you, words: record.words },
      group: { kind: row.group_kind, key: row.group_key, name: record.place },
      authors: [...authors.values()],
      items,
      facts,
      writeup: record.writeup,
      writeupProvider: record.writeupProvider,
      foundAt: row.found_at,
    };
  }

  /**
   * Keeps a write-up in the record, raw, while the row is still there — and, given `basisFoundAt`, only while it has not
   * been found again since the write-up's basis was read; true when it was kept.
   */
  setWriteup(
    workspace: string,
    id: string,
    writeup: WorkflowWriteup,
    provider: AnalyseChoice,
    basisFoundAt?: number,
  ): Promise<boolean> {
    return this.#change(async () => {
      const row = this.#row(workspace, id);
      if (row === undefined || row.removed_at !== null) return false;
      if (basisFoundAt !== undefined && row.found_at !== basisFoundAt) return false;
      const record = await this.#open(row);
      if (record === null) return false;
      const sealed = await this.#seal(row.id, { ...record, writeup, writeupProvider: provider });
      const now = this.#now();
      return this.#store.immediate(() => {
        this.#purgeHeld(now);
        return (
          Number(
            this.#store.database
              .prepare(
                'UPDATE discover_findings SET encrypted_record = ? WHERE id = ? AND found_at = ? AND removed_at IS NULL',
              )
              .run(sealed, id, row.found_at).changes,
          ) === 1
        );
      });
    });
  }

  /**
   * The workspace's kept findings as find reads them (design §7): not removed, not made; each its title, what the
   * person did, its words and, once written, its write-up's lines — never a message. The version changes when it is
   * found again or its write-up is written or cleared.
   */
  async forFind(workspace: string): Promise<KeptForFind[]> {
    const rows = this.#store.database
      .prepare(
        `SELECT ${COLUMNS} FROM discover_findings
          WHERE workspace = ? AND removed_at IS NULL AND made_rule_id IS NULL
          ORDER BY found_at DESC, id`,
      )
      .all(workspace) as unknown as FindingRow[];
    const out: KeptForFind[] = [];
    for (const row of rows) {
      const record = await this.#open(row);
      if (record === null) continue;
      const parts = record.writeup?.parts;
      const lines =
        parts === undefined
          ? []
          : [
              ...parts.starts,
              ...parts.who,
              ...parts.often,
              ...parts.did,
              ...parts.different,
              ...parts.needs,
              ...parts.open,
            ].map((line) => line.text);
      out.push({
        id: row.id,
        version: `${row.found_at}:${record.writeup === null ? 0 : 1}`,
        text: [record.title, record.you, record.words, ...lines].join('\n'),
      });
    }
    return out;
  }
}

/**
 * The Not useful list from before kept findings (design §4, retired): deleted when the event service starts, best
 * effort — it held only content-free fingerprints, and nothing reads it any more.
 */
export async function retireDiscoverDismissed(root: string): Promise<void> {
  await rm(join(root, DISCOVER_DISMISSED_FILE), { force: true }).catch(() => undefined);
}
