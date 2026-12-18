import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadSearchSqlite } from './search/sqlite.ts';

/**
 * Which of the event service's master keys the kept backups need (design 2026-11-20-backups-before-updates §2, "The
 * event service's master keys"). A backup holds the event database sealed under the master key that was current when it
 * was taken, and never that key: it lives in the event service's own store — the keychain by default — which no backup
 * holds and no restore puts back. So a key rotation keeps the master key it retires, never to seal again, while a kept
 * backup was taken under it, and deletes it once none is.
 *
 * Core may not depend on the event service, so both sides read it from here: `backup create` writes each backup's keys
 * into its manifest (`eventMasterKeys`), and the event service, before it deletes a retired master key, asks
 * `eventMasterKeysKept` whether any backup kept here still needs it. Nothing a person sees shows them: `backup list` and
 * `backup create` say nothing new.
 */

/** The manifest's field: the master key ids the backup's event database is sealed under. */
export const BACKUP_EVENT_MASTER_KEYS = 'eventMasterKeys';

/** A master key's id, as the event service makes one. Anything else in a database is not one this release made. */
const MASTER_KEY_ID = /^evt_[a-f0-9]{24}$/;
const MANIFEST = 'manifest.json';
/** A backup being taken: renamed into place, whole, once it is. */
const STAGING = '.incomplete-';
/** Where a backup holds the event database. */
const EVENTS_DATABASE = ['state', 'events', 'events.sqlite'] as const;
/** A walk that meets a folder renamed or removed meanwhile looks again, this many times, before it keeps everything. */
const WALKS = 3;

/** What the kept backups need: these master keys, or `all` when that cannot be known — so nothing is deleted. */
export type BackupMasterKeysNeed = ReadonlySet<string> | 'all';

/**
 * The master keys an event database is sealed under, read from it read-only: every one not retired, and every retired
 * one its use counts still name — a rotation not yet finished, whose records may still be under the retired key. A key
 * the event service retired once every record had moved off it has no use counts left, so a backup taken after that
 * does not name it. `[]` when there is no database, or no master key table in it; null when it cannot be read.
 */
export async function eventMasterKeysOf(database: string): Promise<string[] | null> {
  try {
    if (!(await lstat(database)).isFile()) return null;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? [] : null;
  }
  let opened: import('node:sqlite').DatabaseSync;
  try {
    const { DatabaseSync } = await loadSearchSqlite();
    opened = new DatabaseSync(database, { readOnly: true });
  } catch {
    return null;
  }
  try {
    const tables = new Set(
      (
        opened
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('event_secret_masters', 'nonce_counters')",
          )
          .all() as Array<{ name: string }>
      ).map((row) => row.name),
    );
    if (!tables.has('event_secret_masters')) return [];
    const rows = opened
      .prepare(
        tables.has('nonce_counters')
          ? 'SELECT key_id FROM event_secret_masters WHERE retired_at IS NULL OR key_id IN (SELECT key_id FROM nonce_counters)'
          : 'SELECT key_id FROM event_secret_masters WHERE retired_at IS NULL',
      )
      .all() as Array<{ key_id: unknown }>;
    const ids = rows.map((row) => row.key_id);
    if (!ids.every((id): id is string => typeof id === 'string' && MASTER_KEY_ID.test(id))) return null;
    return [...new Set(ids)].sort();
  } catch {
    return null;
  } finally {
    opened.close();
  }
}

/**
 * What one backup folder needs: the keys its manifest names; for a manifest from before backups named them, what its
 * event database is sealed under, read from it. A folder with no manifest, or one that is not JSON, is no backup a
 * restore would use, and needs none.
 */
async function backupNeeds(folder: string): Promise<BackupMasterKeysNeed | 'gone'> {
  let text: string;
  try {
    text = await readFile(join(folder, MANIFEST), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return 'all';
    return (await lstat(folder).then(
      () => true,
      () => false,
    ))
      ? new Set()
      : 'gone';
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return new Set();
  }
  const named =
    parsed !== null && typeof parsed === 'object'
      ? (parsed as Record<string, unknown>)[BACKUP_EVENT_MASTER_KEYS]
      : undefined;
  if (Array.isArray(named) && named.every((id) => typeof id === 'string' && MASTER_KEY_ID.test(id)))
    return new Set(named as string[]);
  const read = await eventMasterKeysOf(join(folder, ...EVENTS_DATABASE));
  return read === null ? 'all' : new Set(read);
}

async function walk(folder: string): Promise<BackupMasterKeysNeed | 'again'> {
  let names: string[];
  try {
    names = await readdir(folder);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? new Set() : 'all';
  }
  const need = new Set<string>();
  for (const name of names) {
    const path = join(folder, name);
    let directory: boolean;
    try {
      const info = await lstat(path);
      // A link is never followed, and never a backup; the lock and the records beside the backups are files.
      directory = info.isDirectory();
    } catch (error) {
      // Gone since the folder was read: removed, or renamed into place — then the walk looks again.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'again';
      return 'all';
    }
    if (!directory) continue;
    // A backup being taken: what its database is sealed under is not known until it is whole.
    if (name.startsWith(STAGING)) return 'all';
    const needs = await backupNeeds(path);
    if (needs === 'gone') return 'again';
    if (needs === 'all') return 'all';
    for (const id of needs) need.add(id);
  }
  return need;
}

/**
 * The master keys every backup kept in `<data>/backups/` needs — the last three, the `before-restore` slot, and any copy
 * a crash set aside — or `all` when any of that cannot be read, or a backup is being taken. The event service deletes a
 * retired master key only when it is not among them.
 */
export async function eventMasterKeysKept(dataDir: string): Promise<BackupMasterKeysNeed> {
  const folder = join(dataDir, 'backups');
  for (let attempt = 0; attempt < WALKS; attempt += 1) {
    const need = await walk(folder);
    if (need !== 'again') return need;
  }
  return 'all';
}
