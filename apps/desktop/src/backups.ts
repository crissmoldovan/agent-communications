/**
 * Backups (0.37.0, design 2026-11-20-backups-before-updates §4–§5): what Settings › Updates reads from core's `backup
 * list --json`, `backup create --json` and `backup restore --json`, and the words a row says of one backup.
 *
 * A manifest's words — its reason, the versions — are what core cleaned when it read them (`backupReason`), and they are
 * still shown as text, never markup. A backup whose manifest could not be read is listed, and never restored. Nothing
 * here makes markup.
 */
import { atLeast } from './gates.ts';

/** The slot a restore keeps what was there before it in (`BEFORE_RESTORE`): restoring it undoes the last restore. */
export const BEFORE_RESTORE = 'before-restore';

/** The size of one part, as the manifest says it. */
export interface BackupPartView {
  part: 'config' | 'secrets' | 'app' | 'state' | 'search' | string;
  bytes: number;
}

/** One backup, as a row shows it. `readable` is false when its manifest could not be read: it cannot be restored. */
export interface BackupView {
  id: string;
  readable: boolean;
  /** When it was made, as an ISO time; null when the manifest could not be read. */
  createdAt: string | null;
  /** The Agent Comms version that made it. */
  made: string | null;
  /** The version the update it was taken for went to; null for one taken by hand, or before a restore. */
  to: string | null;
  /** Why: `update`, `background update`, `before restore`, `by hand`, or the person's own words. */
  reason: string;
  /** The backup the restore it was taken before put back; null for any other. */
  beforeRestoreOf: string | null;
  bytes: number | null;
  parts: BackupPartView[];
}

/** How the last restore ended, when it failed or did not finish: until it is undone, only `before-restore` restores. */
export interface LastRestoreView {
  id: string;
  state: 'running' | 'failed' | 'done';
  at: string;
}

/** `backup list --json`, as Backups shows it. */
export interface BackupsView {
  keep: number;
  /** The last `keep`, newest first. */
  backups: BackupView[];
  /** The `before-restore` slot, or null. */
  beforeRestore: BackupView | null;
  lastRestore: LastRestoreView | null;
}

/** What a restore that ran came to, as the screen says it. */
export interface RestoreView {
  id: string;
  /** `off`: the event database came back, and collection, every workflow, judge kind and subscriber with it are off. */
  collection: 'off' | 'unchanged';
  /** `not-started`: the event service was stopped for it and did not start again here; the app starts it. */
  service: 'started' | 'not-running' | 'not-started';
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);
const count = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

/** One listed backup (`BackupListed`): its name, and its manifest when it reads. */
function readListed(value: unknown): BackupView | null {
  if (!isRecord(value)) return null;
  const id = text(value.id);
  if (id === null) return null;
  const manifest = value.manifest;
  if (!isRecord(manifest)) {
    return {
      id,
      readable: false,
      createdAt: null,
      made: null,
      to: null,
      reason: '',
      beforeRestoreOf: null,
      bytes: null,
      parts: [],
    };
  }
  const parts: BackupPartView[] = [];
  for (const part of Array.isArray(manifest.parts) ? manifest.parts : []) {
    if (!isRecord(part)) continue;
    const name = text(part.part);
    const bytes = count(part.bytes);
    if (name !== null && bytes !== null) parts.push({ part: name, bytes });
  }
  return {
    id,
    readable: true,
    createdAt: text(manifest.createdAt),
    made: text(manifest.from),
    to: text(manifest.to),
    reason: text(manifest.reason) ?? '',
    beforeRestoreOf: text(manifest.beforeRestoreOf),
    bytes: count(manifest.bytes),
    parts,
  };
}

/** `backup list --json` (core `BackupList`). Null when it is not that answer at all. */
export function readBackupList(value: unknown): BackupsView | null {
  if (!isRecord(value) || !Array.isArray(value.backups)) return null;
  const backups = value.backups.map(readListed).filter((each): each is BackupView => each !== null);
  const beforeRestore = value.beforeRestore === null ? null : readListed(value.beforeRestore);
  const last = value.lastRestore;
  const lastId = isRecord(last) ? text(last.id) : null;
  const lastState = isRecord(last) ? last.state : null;
  const lastRestore: LastRestoreView | null =
    isRecord(last) && lastId !== null && (lastState === 'running' || lastState === 'failed' || lastState === 'done')
      ? { id: lastId, state: lastState, at: text(last.at) ?? '' }
      : null;
  return { keep: count(value.keep) ?? 3, backups, beforeRestore, lastRestore };
}

/** `backup create --json` (core `BackupMade`): the new backup's name. Null when it is not that answer. */
export function readBackupMade(value: unknown): { id: string } | null {
  if (!isRecord(value)) return null;
  const id = text(value.id);
  return id === null ? null : { id };
}

/** `backup restore --json` (core `RestoreResult`). Null when it is not that answer. */
export function readRestore(value: unknown): RestoreView | null {
  if (!isRecord(value)) return null;
  const id = text(value.id);
  if (id === null) return null;
  return {
    id,
    collection: value.collection === 'off' ? 'off' : 'unchanged',
    service: value.service === 'not-started' ? 'not-started' : value.service === 'started' ? 'started' : 'not-running',
  };
}

/** The newest of the rotation's backups, by name: what a backup that just landed changes. */
export function newestBackup(view: BackupsView | null): string | null {
  return view?.backups[0]?.id ?? null;
}

/** Whether a backup was taken for an update: an update's, the background job's, or the app's own updater's. */
function forUpdate(backup: BackupView): boolean {
  return backup.to !== null || backup.reason === 'update' || backup.reason === 'background update';
}

/**
 * Which update a backup was for, as its row's second line says it (board `updates-backups.html`): `0.36.2 → 0.37.0`;
 * `By hand · 0.36.1`; `Before a restore · 0.37.0`. One taken for an update whose target is not known says `Update`, and
 * one taken with the person's own words says them.
 */
export function backupWhat(backup: BackupView): string {
  const made = backup.made ?? '?';
  if (backup.id === BEFORE_RESTORE || backup.beforeRestoreOf !== null) return `Before a restore · ${made}`;
  if (backup.to !== null) return `${made} → ${backup.to}`;
  if (forUpdate(backup)) return `Update · ${made}`;
  if (backup.reason === '' || backup.reason === 'by hand') return `By hand · ${made}`;
  return `${backup.reason} · ${made}`;
}

/** A size as a row says it: `48.6 MB`, `64 KB`, `12 B`. */
export function sizeWords(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

/**
 * Whether `made` is newer than the `running` core, as core's restore refuses it: newer, or a version that cannot be
 * compared. Then a restore is refused before anything runs (board state "Refused · from a newer version").
 */
export function madeByNewer(made: string | null, running: string): boolean {
  if (made === null) return false;
  return !atLeast(running, made);
}

/**
 * What a data restore puts back, by the manifest's parts (design §4): the state folder's data and Search. Settings and
 * the secrets folder stay as they are; `--settings` is the terminal's.
 */
export const DATA_PARTS: readonly { part: string; label: string }[] = [
  { part: 'state', label: 'Event service and activity' },
  { part: 'search', label: 'Search' },
];
