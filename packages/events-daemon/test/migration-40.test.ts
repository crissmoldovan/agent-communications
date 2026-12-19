import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { activationDocumentDigest, canonicalActivationDocument } from '../src/domain/activation-documents.ts';
import { applyMigrations, EVENT_MIGRATIONS, refuseNewerSchema } from '../src/store/migrations.ts';
import { placeItem, settleWorkspaces, tenantOfItem, workspacesSettled } from '../src/store/tenant-items.ts';

/*
 * Migration 40 (design 2026-11-06-workspaces §13, WS19, WS38) has no way back, and it rebuilds the two tables a project is
 * kept in. So it is tried from a database at schema 39 holding each shape of project and folder, on an in-memory database,
 * and what comes out is compared column by column.
 */

const HINTS = '{"people":["U0123ABCD"],"senderDomains":["example.com"],"slackConversations":["C0123ABCD"]}';

function at39(): DatabaseSync {
  const database = new DatabaseSync(':memory:');
  database.exec('PRAGMA foreign_keys = ON');
  applyMigrations(
    database,
    EVENT_MIGRATIONS.filter((migration) => migration.version <= 39),
  );
  return database;
}

function seed(database: DatabaseSync): void {
  const project = database.prepare(
    `INSERT INTO projects (id, name, repo, profile, profile_by, profile_at, hints, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  project.run('acme-site', 'Acme site', 'github.com/acme/site', 'The site.', 'person', 5, HINTS, 1, 2);
  project.run(
    'northwind-reports',
    'Reports',
    'github.com/northwind/reports',
    '',
    null,
    null,
    '{"people":[],"senderDomains":[],"slackConversations":[]}',
    3,
    4,
  );
  const folder = database.prepare(
    `INSERT INTO project_folders (folder, project_id, kind, default_branch, worktree_root, made_by_run, made_by_step)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  folder.run('/example/work/acme/site', 'acme-site', 'checkout', 'main', '/example/work/acme/trees', null, null);
  folder.run('/example/work/acme/site-wt', 'acme-site', 'worktree', null, null, null, null);
  folder.run('/example/work/acme/trees/run', 'acme-site', 'worktree', null, null, 'run-1', 'step-1');
  folder.run('/example/work/northwind/reports', 'northwind-reports', 'checkout', null, null, null, null);
}

const PROJECT_COLUMNS = 'id, name, repo, profile, profile_by, profile_at, hints, created_at, updated_at';
const rowsOf = (database: DatabaseSync, sql: string): readonly Record<string, unknown>[] =>
  database
    .prepare(sql)
    .all()
    .map((row) => ({ ...row }));
const projects = (database: DatabaseSync) => rowsOf(database, `SELECT ${PROJECT_COLUMNS} FROM projects ORDER BY id`);
const folders = (database: DatabaseSync) => rowsOf(database, 'SELECT * FROM project_folders ORDER BY folder');

test('a database at 39 comes through with every project and folder as it was', () => {
  const database = at39();
  seed(database);
  const beforeProjects = projects(database);
  const beforeFolders = folders(database);
  assert.equal(beforeProjects.length, 2, 'the fixture holds what it means to');
  assert.equal(beforeFolders.length, 4, 'the fixture holds what it means to');

  applyMigrations(
    database,
    EVENT_MIGRATIONS.filter((migration) => migration.version <= 40),
  );

  assert.deepEqual(projects(database), beforeProjects);
  assert.deepEqual(folders(database), beforeFolders);
  assert.deepEqual(rowsOf(database, 'SELECT DISTINCT tenant FROM projects'), [{ tenant: 'personal' }]);
  assert.deepEqual(database.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal((database.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check, 'ok');
  assert.equal(
    (database.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string }).value,
    '40',
  );
  // The foreign key came back with its table: a project's folders still go with it, and an unknown project is refused.
  assert.equal((database.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }).foreign_keys, 1);
  assert.throws(
    () =>
      database
        .prepare("INSERT INTO project_folders (folder, project_id, kind) VALUES ('/example/x', 'nobody', 'folder')")
        .run(),
    /FOREIGN KEY/u,
  );
  database.prepare("DELETE FROM projects WHERE id = 'acme-site'").run();
  assert.equal(
    (
      database.prepare("SELECT COUNT(*) AS n FROM project_folders WHERE project_id = 'acme-site'").get() as {
        n: number;
      }
    ).n,
    0,
  );
  // The tables it was rebuilt through are gone.
  assert.deepEqual(
    rowsOf(database, "SELECT name FROM sqlite_master WHERE name LIKE 'projects_v%' OR name LIKE 'project_folders_v%'"),
    [],
  );
  database.close();
});

test('a null repo is taken, and a bad one refused', () => {
  const database = at39();
  applyMigrations(database);
  const add = database.prepare('INSERT INTO projects (id, name, repo, created_at, updated_at) VALUES (?, ?, ?, 1, 1)');
  add.run('plain', 'Plain', null);
  add.run('kept', 'Kept', 'github.com/acme/kept');
  for (const bad of ['', 'acme/site', 'https://github.com/acme/site', 'gitlab.com/acme/site', 'github.com/acme'])
    assert.throws(() => add.run('bad', 'Bad', bad), /CHECK/u, bad);
  database.close();
});

test('the two old tables, at 39, refused what 40 now takes', () => {
  const database = at39();
  assert.throws(
    () =>
      database
        .prepare("INSERT INTO projects (id, name, repo, created_at, updated_at) VALUES ('a', 'A', NULL, 1, 1)")
        .run(),
    /NOT NULL/u,
  );
  database.close();
});

test('a project has a workspace, personal unless it says', () => {
  const database = at39();
  applyMigrations(database);
  database
    .prepare(
      "INSERT INTO projects (id, name, repo, tenant, created_at, updated_at) VALUES ('a', 'A', NULL, 'acme', 1, 1)",
    )
    .run();
  database.prepare("INSERT INTO projects (id, name, repo, created_at, updated_at) VALUES ('b', 'B', NULL, 1, 1)").run();
  assert.deepEqual(rowsOf(database, 'SELECT id, tenant FROM projects ORDER BY id'), [
    { id: 'a', tenant: 'acme' },
    { id: 'b', tenant: 'personal' },
  ]);
  assert.throws(
    () =>
      database
        .prepare(
          "INSERT INTO projects (id, name, repo, tenant, created_at, updated_at) VALUES ('c', 'C', NULL, NULL, 1, 1)",
        )
        .run(),
    /NOT NULL/u,
  );
  database.close();
});

test('a folder kind is taken, and nothing else new is', () => {
  const database = at39();
  applyMigrations(database);
  database.prepare("INSERT INTO projects (id, name, repo, created_at, updated_at) VALUES ('a', 'A', NULL, 1, 1)").run();
  const add = database.prepare('INSERT INTO project_folders (folder, project_id, kind) VALUES (?, ?, ?)');
  add.run('/example/plain', 'a', 'folder');
  add.run('/example/checkout', 'a', 'checkout');
  add.run('/example/worktree', 'a', 'worktree');
  assert.throws(() => add.run('/example/other', 'a', 'other'), /CHECK/u);
  assert.throws(() => add.run('relative', 'a', 'folder'), /CHECK/u);
  database.close();
});

test('a folder stays one project’s', () => {
  const database = at39();
  applyMigrations(database);
  const project = database.prepare(
    'INSERT INTO projects (id, name, repo, created_at, updated_at) VALUES (?, ?, NULL, 1, 1)',
  );
  project.run('a', 'A');
  project.run('b', 'B');
  const add = database.prepare(
    "INSERT INTO project_folders (folder, project_id, kind) VALUES ('/example/f', ?, 'folder')",
  );
  add.run('a');
  assert.throws(() => add.run('b'), /UNIQUE constraint failed: project_folders\.folder/u);
  // A name stays unique across workspaces too: names are the person's, and the sheet says so.
  assert.throws(
    () =>
      database
        .prepare(
          "INSERT INTO projects (id, name, repo, tenant, created_at, updated_at) VALUES ('c', 'A', NULL, 'acme', 1, 1)",
        )
        .run(),
    /UNIQUE constraint failed: projects\.name/u,
  );
  database.close();
});

test('a target or a subscriber is placed once, and its workspace is read back', () => {
  const database = at39();
  applyMigrations(database);
  assert.equal(tenantOfItem(database, 'target', 'hook'), null);
  placeItem(database, 'target', 'hook', 'acme', 10);
  placeItem(database, 'subscriber', 'hook', 'northwind', 11);
  assert.equal(tenantOfItem(database, 'target', 'hook'), 'acme');
  assert.equal(tenantOfItem(database, 'subscriber', 'hook'), 'northwind');
  assert.equal(tenantOfItem(database, 'target', 'other'), null);
  // The same answer twice changes nothing, and keeps its first time.
  placeItem(database, 'target', 'hook', 'acme', 99);
  assert.deepEqual(rowsOf(database, "SELECT placed_at FROM tenant_items WHERE kind = 'target'"), [{ placed_at: 10 }]);
  // Targets and subscribers are made again, never moved.
  assert.throws(
    () => placeItem(database, 'target', 'hook', 'northwind', 12),
    (error: unknown) =>
      (error as { code?: string; details?: { reason?: string } }).code === 'BAD_DATA' &&
      (error as { details?: { reason?: string } }).details?.reason === 'ITEM_PLACED_ELSEWHERE',
  );
  assert.equal(tenantOfItem(database, 'target', 'hook'), 'acme');
  const raw = database.prepare('INSERT INTO tenant_items (kind, id, tenant, placed_at) VALUES (?, ?, ?, 1)');
  assert.throws(() => raw.run('project', 'x', 'acme'), /CHECK/u);
  assert.throws(() => raw.run('target', 'hook', 'acme'), /UNIQUE/u);
  database.close();
});

test('the ledger records 40, and an older binary refuses it', () => {
  const database = at39();
  applyMigrations(
    database,
    EVENT_MIGRATIONS.filter((migration) => migration.version <= 40),
  );
  assert.deepEqual(
    rowsOf(database, 'SELECT version, name FROM schema_migrations WHERE version > 39 ORDER BY version'),
    [{ version: 40, name: 'projects-tenant-folder-v1' }],
  );
  const older = EVENT_MIGRATIONS.filter((migration) => migration.version <= 39);
  assert.throws(
    () => refuseNewerSchema(database, older),
    /schema version 40 is newer than this release's schema version 39/u,
  );
  database.close();
});

test('running it again does nothing, and a failure part way leaves 39 as it was', () => {
  const database = at39();
  seed(database);
  const beforeProjects = projects(database);
  const beforeFolders = folders(database);
  const migration = EVENT_MIGRATIONS.find(({ version }) => version === 40);
  assert.ok(migration);
  assert.equal(migration.rebuildsParentTable, true);
  for (const failAt of migration.statements.keys()) {
    assert.throws(() =>
      applyMigrations(database, EVENT_MIGRATIONS, {
        beforeStatement: ({ migration: running, statementIndex }) => {
          if (running.version === 40 && statementIndex === failAt) throw new Error(`stopped at ${failAt}`);
        },
      }),
    );
    assert.deepEqual(projects(database), beforeProjects, `stopped at statement ${failAt}`);
    assert.deepEqual(folders(database), beforeFolders, `stopped at statement ${failAt}`);
    assert.equal(
      (database.prepare('SELECT MAX(version) AS version FROM schema_migrations').get() as { version: number }).version,
      39,
    );
    assert.equal(database.prepare("SELECT 1 FROM sqlite_master WHERE name = 'tenant_items'").get(), undefined);
    assert.equal((database.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }).foreign_keys, 1);
  }
  applyMigrations(database);
  assert.deepEqual(projects(database), beforeProjects);
  applyMigrations(database);
  assert.deepEqual(folders(database), beforeFolders);
  database.close();
});

test('no stored document digest moves', async () => {
  const vectors = JSON.parse(
    await readFile(new URL('./fixtures/activation-documents-v1.json', import.meta.url), 'utf8'),
  ) as {
    readonly name: string;
    readonly document: Parameters<typeof canonicalActivationDocument>[0];
    readonly canonical: string;
    readonly digest: string;
  }[];
  assert.ok(vectors.length > 0);
  for (const vector of vectors) {
    assert.equal(canonicalActivationDocument(vector.document), vector.canonical, vector.name);
    assert.equal(activationDocumentDigest(vector.document), vector.digest, vector.name);
  }
  // A stored row's own bytes and digest are carried over untouched: the migration does not name these tables.
  const migration = EVENT_MIGRATIONS.find(({ version }) => version === 40);
  assert.ok(migration);
  for (const statement of migration.statements)
    assert.doesNotMatch(statement, /\b(rule_versions|target_versions|subscriber_versions|judge_versions)\b/u);
});

test('the writer inventory lists tenant-items', async () => {
  const entry = 'packages/events-daemon/src/store/tenant-items.ts';
  const manifest = JSON.parse(
    await readFile(new URL('./b3-guard-manifests/secrets.json', import.meta.url), 'utf8'),
  ) as { readonly writerInventory: readonly string[] };
  assert.ok(manifest.writerInventory.includes(entry));
  const script = await readFile(new URL('../../../scripts/verify-b3-writer-inventory.mjs', import.meta.url), 'utf8');
  assert.ok(script.includes(`'${entry}'`), 'and the independent expectation beside it');
});

test('every project from before the move is placed by nobody, and one added since by the person', () => {
  const database = at39();
  seed(database);
  applyMigrations(database);
  assert.deepEqual(rowsOf(database, 'SELECT DISTINCT placed_by FROM projects'), [{ placed_by: null }]);
  assert.equal(workspacesSettled(database), false, 'and the store waits for adoption');
  database
    .prepare("INSERT INTO projects (id, name, repo, created_at, updated_at) VALUES ('new', 'New', NULL, 1, 1)")
    .run();
  assert.deepEqual(rowsOf(database, "SELECT placed_by FROM projects WHERE id = 'new'"), [{ placed_by: 'person' }]);
  assert.throws(
    () => database.prepare("UPDATE projects SET placed_by = 'agent' WHERE id = 'new'").run(),
    /CHECK constraint/u,
  );
});

test('a store made from nothing has nothing to wait for, and a store from before the move does', () => {
  const made = new DatabaseSync(':memory:');
  applyMigrations(made);
  assert.equal(workspacesSettled(made), true);
  // From an older release, even with nothing in it yet: adoption runs on it, and says so.
  const upgraded = at39();
  applyMigrations(upgraded);
  assert.equal(workspacesSettled(upgraded), false);
  settleWorkspaces(upgraded, 5);
  settleWorkspaces(upgraded, 9);
  assert.equal(workspacesSettled(upgraded), true);
  assert.deepEqual(rowsOf(upgraded, "SELECT value FROM meta WHERE key = 'workspaces_settled'"), [{ value: '5' }]);
});
