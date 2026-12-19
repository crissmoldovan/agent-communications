import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AI_ACCOUNTS } from '@agentcomms/core';
import type { CanonicalFullRuleDocument } from '../../src/domain/activation-documents.ts';
import { wallRefs } from '../../src/domain/wall-refs.ts';
import { eventPaths } from '../../src/runtime/paths.ts';

/*
 * For a test that is about something else: what the wall (design 2026-11-06-workspaces WS20) asks of a workflow, made so,
 * as adoption and the person would have made it. `test/wall*.test.ts` hold the wall itself.
 */

/** Every AI account enabled everywhere, as a test's configuration has it when AI accounts are not what it is about. */
export const EVERY_AI_ACCOUNT: Readonly<Record<string, { readonly in: 'all' }>> = Object.freeze(
  Object.fromEntries(AI_ACCOUNTS.map(({ id }) => [id, { in: 'all' as const }])),
);

/** A real folder for a stand-in step to name: the wall reads the disk, so a made-up path has gone. */
export const STAND_IN_FOLDER: string = realpathSync(mkdtempSync(join(tmpdir(), 'aev-wall-folder-')));
process.once('exit', () => rmSync(STAND_IN_FOLDER, { recursive: true, force: true }));

function realOf(path: string): string {
  try {
    const real = realpathSync(path);
    return statSync(real).isDirectory() ? real : dirname(real);
  } catch {
    // A file part's file may not be there yet: its folder is what the wall reads.
    return realpathSync(dirname(path));
  }
}

/** `document` with each made-up `/example/home/…` folder in it made real, under `STAND_IN_FOLDER`: the wall reads the disk. */
export function withRealFolders<T>(document: T): T {
  return JSON.parse(
    JSON.stringify(document).replace(/\/example\/home\/[^"]+/gu, (made) => {
      const real = join(STAND_IN_FOLDER, made);
      mkdirSync(real, { recursive: true });
      return real;
    }),
  ) as T;
}

/** Places what `rule` names in `tenant`, in `database`: its targets, subscribers, projects and folders. */
export function placeWhatItNames(database: DatabaseSync, rule: CanonicalFullRuleDocument, tenant: string): void {
  const place = database.prepare(
    'INSERT OR IGNORE INTO tenant_items (kind, id, tenant, placed_at) VALUES (?, ?, ?, 1)',
  );
  const project = database.prepare(
    'INSERT OR IGNORE INTO projects (id, name, repo, tenant, created_at, updated_at) VALUES (?, ?, NULL, ?, 1, 1)',
  );
  const folder = database.prepare(
    "INSERT OR IGNORE INTO project_folders (folder, project_id, kind) VALUES (?, ?, 'folder')",
  );
  const known = (path: string): string | null => {
    try {
      return realOf(path);
    } catch {
      return null;
    }
  };
  let nth = 0;
  for (const ref of wallRefs(rule)) {
    if (ref.kind === 'target') place.run('target', ref.targetId, tenant);
    if (ref.kind === 'subscriber') place.run('subscriber', ref.subscriberId, tenant);
    if (ref.kind === 'project') {
      // A project the test made is the test's: only its workspace is said here.
      const made = project.run(ref.projectId, ref.projectId, tenant).changes === 1;
      if (!made) database.prepare('UPDATE projects SET tenant = ? WHERE id = ?').run(tenant, ref.projectId);
      if (made)
        for (const path of ref.folders) {
          const real = known(path);
          if (real !== null) folder.run(real, ref.projectId);
        }
    }
    if (ref.kind === 'folder') {
      const real = known(ref.path);
      if (real === null) continue;
      nth += 1;
      const id = `fixture-${rule.ruleId
        .toLowerCase()
        .replace(/[^a-z0-9-]/gu, '-')
        .slice(0, 40)}-${nth}`;
      project.run(id, id, tenant);
      folder.run(real, id);
    }
  }
}

/** The same, for a stored version, in a running owner's database. */
export function placeStoredRule(stateDir: string, ruleId: string, version: number, tenant: string): void {
  const database = new DatabaseSync(eventPaths(stateDir).database);
  try {
    const row = database
      .prepare('SELECT document FROM rule_versions WHERE rule_id = ? AND version = ?')
      .get(ruleId, version) as { readonly document: string } | undefined;
    if (row !== undefined) placeWhatItNames(database, JSON.parse(row.document) as CanonicalFullRuleDocument, tenant);
  } finally {
    database.close();
  }
}
