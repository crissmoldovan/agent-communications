import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { Config } from '@agentcomms/core';
import { CommsError } from '@agentcomms/core';
import type { CanonicalFullRuleDocument, TargetDocument } from '../src/domain/activation-documents.ts';
import type { WallRef } from '../src/domain/wall-refs.ts';
import { eventPaths } from '../src/runtime/paths.ts';
import {
  assertWall,
  bindWallHome,
  isWallAwaitingAdoption,
  isWallStopped,
  laneTenantOf,
  type WallContext,
  wallContext,
  wallProblems,
  wallRefusal,
} from '../src/runtime/wall.ts';
import { applyMigrations } from '../src/store/migrations.ts';
import { placeItem, settleWorkspaces } from '../src/store/tenant-items.ts';
import { rule as harnessRule, lane, RULE, readDatabase, withLaneOwner } from './support/lane-harness.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';

/*
 * `assertWall` (design 2026-11-06-workspaces WS14, WS20.2, WS32, §17): each kind of reference both ways, over a database of
 * its own, in memory, and real folders in a temporary root. `acme` and `northwind` are made-up organisations.
 */

const ACME = 'ibx_ACMEACMEACMEACME';
const NORTHWIND = 'ibx_NORTHNORTHNORTHN';

const CONFIG = {
  version: 2,
  inboxes: {
    'acme/gmail': { id: ACME },
    'northwind/gmail': { id: NORTHWIND },
  },
  accounts: {},
  aiAccounts: { openrouter: { in: ['acme'] }, claude: { in: 'all' } },
} as unknown as Config;

interface Fixture {
  readonly database: DatabaseSync;
  readonly root: string;
  readonly context: WallContext;
  readonly project: (id: string, tenant: string, folder: string, repo?: string | null) => void;
}

async function withWall(work: (fixture: Fixture) => Promise<void>, config: Config = CONFIG): Promise<void> {
  const root = realpathSync(await shortTempDir('aev-wall-'));
  const database = new DatabaseSync(':memory:');
  database.exec('PRAGMA foreign_keys = ON');
  applyMigrations(database);
  // As an owner says it: a home folder no project here is at, so none is the home project.
  bindWallHome(database, async () => ({ real: join(root, 'no-home'), unheld: [] }));
  try {
    await work({
      database,
      root,
      context: wallContext(database, config),
      project: (id, tenant, folder, repo = null) => {
        mkdirSync(folder, { recursive: true });
        database
          .prepare('INSERT INTO projects (id, name, repo, tenant, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)')
          .run(id, id, repo, tenant);
        database
          .prepare('INSERT INTO project_folders (folder, project_id, kind) VALUES (?, ?, ?)')
          .run(folder, id, repo === null ? 'folder' : 'checkout');
      },
    });
  } finally {
    database.close();
    await rm(root, { recursive: true, force: true });
  }
}

function rule(over: Record<string, unknown> = {}, accountIds: readonly string[] = [ACME]): CanonicalFullRuleDocument {
  return {
    ruleId: 'rule-a',
    version: 1,
    source: { channel: 'gmail', accountIds, options: {} },
    targets: [],
    subscribers: [],
    judges: [],
    ...over,
  } as unknown as CanonicalFullRuleDocument;
}

const flow = (steps: Record<string, unknown>, more: Record<string, unknown> = {}) => ({
  flow: { flowVersion: 1, start: 'a', steps, limits: {}, ...more },
});

const refused = (kind: WallRef['kind'], step: string | null) => (error: unknown) => {
  assert.ok(isWallStopped(error), String(error));
  assert.equal((error as CommsError).code, 'APPROVAL_VOID');
  assert.deepEqual((error as CommsError).details, { reason: 'WALL_CROSSED', kind, step });
  return true;
};

/** The stored form the readers of active workflows accept: this file's `rule` is only as much as `wallProblems` reads. */
const canonicalOf = (document: CanonicalFullRuleDocument): Record<string, unknown> => ({
  ...document,
  source: {
    channel: 'gmail',
    accountIds: document.source.accountIds,
    options: { channel: 'gmail', labels: 'inbox', includeSpamTrash: false },
  },
  event: { type: 'gmail.message.received', version: 1 },
  condition: { path: '/subject', op: 'exists' },
  mapping: { subject: { $path: '/subject' } },
  targets: document.targets.map((target) => ({
    title: { text: '{{subject}}' },
    description: { text: '' },
    labels: [],
    assignee: null,
    ...target,
  })),
  deliveryRateCap: 10,
  retention: {
    ingestMs: 1,
    holdMs: 1,
    deliveryMs: 1,
    dryrunMs: 1,
    sseReplayMs: 1,
    deadLetterMs: 1,
    decisionMetadataMs: 1,
  },
});

const WEBHOOK = { targetId: 'hook', version: 1, kind: 'webhook' } as unknown as TargetDocument;
const STREAM = { subscriberId: 'stream', version: 1 };
const start = (place: unknown, id = 's') => ({
  [id]: { kind: 'start-session', in: place, provider: 'claude', mode: 'plan', next: {} },
});

test('accounts spanning two workspaces have none', async () => {
  await withWall(async ({ context }) => {
    await assert.rejects(assertWall(rule({}, [ACME, NORTHWIND]), context), refused('trigger-accounts', null));
    await assert.rejects(assertWall(rule({}, ['ibx_NOSUCHACCOUNTNOSU']), context), refused('trigger-accounts', null));
    await assertWall(rule({}, [ACME]), context);
  });
});

test('an account since removed goes dark on its own: the rest decide, and with none left it stops', async () => {
  const GONE = 'ibx_NOSUCHACCOUNTNOSU';
  await withWall(async ({ context, database }) => {
    await assertWall(rule({}, [ACME, GONE]), context);
    await assert.rejects(assertWall(rule({}, [ACME, NORTHWIND, GONE]), context), refused('trigger-accounts', null));
    await assert.rejects(assertWall(rule({}, [GONE]), context), refused('trigger-accounts', null));
    // The rest are still asked about everything else.
    placeItem(database, 'target', 'hook', 'northwind', 1);
    await assert.rejects(assertWall(rule({ targets: [WEBHOOK] }, [ACME, GONE]), context), refused('target', null));
  });
});

test('one per reference kind passes in, and fails out', { skip: WINDOWS_SKIP }, async () => {
  await withWall(async ({ database, root, context, project }) => {
    const site = join(root, 'site');
    const reports = join(root, 'reports');
    project('site', 'acme', site);
    project('reports', 'northwind', reports);
    writeFileSync(join(site, 'notes.md'), 'x');
    writeFileSync(join(reports, 'notes.md'), 'x');
    placeItem(database, 'target', 'hook', 'acme', 1);
    placeItem(database, 'target', 'other-hook', 'northwind', 1);
    placeItem(database, 'subscriber', 'stream', 'acme', 1);
    placeItem(database, 'subscriber', 'other-stream', 'northwind', 1);

    const session = (id: string, find: unknown, context_: unknown[] = []) =>
      ({
        targetId: id,
        version: 1,
        kind: 'session',
        find,
        provider: 'claude',
        context: context_,
      }) as unknown as TargetDocument;
    placeItem(database, 'target', 'sess', 'acme', 1);
    database
      .prepare(
        `INSERT INTO linear_connections
           (id, tenant, name, organization_id, organization_name, organization_url_key, teams, created_at, updated_at)
         VALUES (?, 'acme', 'north', '33333333-3333-4333-8333-333333333333', 'north', 'north', ?, 1, 1)`,
      )
      .run(
        `lnc_${'a'.repeat(16)}`,
        JSON.stringify([{ id: '11111111-1111-4111-8111-111111111111', key: 'ENG', name: 'Eng' }]),
      );
    const linear = (team: string) =>
      ({ targetId: 'issues', version: 1, kind: 'linear', team: { id: team, key: 'ENG' } }) as unknown as TargetDocument;
    placeItem(database, 'target', 'issues', 'acme', 1);
    const route = (candidates: unknown[]) => ({
      pick: { kind: 'route', by: ['hints'], inputs: [], candidates, next: {} },
    });
    const findIssue = (team: string) => ({
      find: {
        kind: 'find-issue',
        in: {
          connection: { id: `lnc_${'a'.repeat(16)}`, organization: '33333333-3333-4333-8333-333333333333' },
          team: { id: team, key: 'ENG' },
        },
        withinDays: 30,
        next: {},
      },
    });
    const candidate = (id: string, folder: string) => ({
      projectId: id,
      name: id,
      folders: [folder],
      worktreeRoot: null,
    });

    const table: readonly (readonly [
      kind: WallRef['kind'],
      step: string | null,
      inside: Record<string, unknown>,
      outside: Record<string, unknown>,
    ])[] = [
      ['target', null, { targets: [WEBHOOK] }, { targets: [{ ...WEBHOOK, targetId: 'other-hook' }] }],
      ['subscriber', null, { subscribers: [STREAM] }, { subscribers: [{ ...STREAM, subscriberId: 'other-stream' }] }],
      ['project', 'pick', flow(route([candidate('site', site)])), flow(route([candidate('reports', reports)]))],
      ['folder', 's', flow(start({ folder: site })), flow(start({ folder: reports }))],
      [
        'folder',
        null,
        { targets: [session('sess', { flow: true }, [{ file: join(site, 'notes.md') }])] },
        { targets: [session('sess', { flow: true }, [{ file: join(reports, 'notes.md') }])] },
      ],
      [
        'ai-account',
        null,
        { agentic: { judge: { judgeId: 'j', version: 1, kind: 'typesafe', provider: 'openrouter' } } },
        { agentic: { judge: { judgeId: 'j', version: 1, kind: 'typesafe', provider: 'anthropic' } } },
      ],
      [
        'linear',
        null,
        { targets: [linear('11111111-1111-4111-8111-111111111111')] },
        { targets: [linear('22222222-2222-4222-8222-222222222222')] },
      ],
      // A step's own Linear connection and team (design 2026-11-22-describe-linear §6), as a Linear target's.
      [
        'linear-team',
        'find',
        flow(findIssue('11111111-1111-4111-8111-111111111111')),
        flow(findIssue('22222222-2222-4222-8222-222222222222')),
      ],
    ];
    for (const [kind, step, inside, outside] of table) {
      await assertWall(rule(inside), context).catch((error: unknown) => {
        assert.fail(`${kind} inside: ${JSON.stringify((error as CommsError).details)}`);
      });
      await assert.rejects(assertWall(rule(outside), context), refused(kind, step), kind);
    }
  });
});

test('§13: the old slot passes a Linear target only while exactly one workspace uses Linear', async () => {
  await withWall(async ({ database, context }) => {
    const TEAM = '11111111-1111-4111-8111-111111111111';
    const linear = {
      targetId: 'issues',
      version: 1,
      kind: 'linear',
      team: { id: TEAM, key: 'ENG' },
    } as unknown as TargetDocument;
    placeItem(database, 'target', 'issues', 'acme', 1);
    placeItem(database, 'target', 'north-issues', 'northwind', 1);
    const northwind = { ...linear, targetId: 'north-issues' } as unknown as TargetDocument;
    const inAcme = rule({ targets: [linear] }, [ACME]);
    const inNorthwind = rule({ ruleId: 'rule-n', targets: [northwind] }, [NORTHWIND]);
    const activate = (document: CanonicalFullRuleDocument) => {
      database
        .prepare(
          `INSERT INTO rule_versions (id, rule_id, version, document, digest, state, approval_id, authorization_activation_id, activated_at)
           VALUES (?, ?, 1, ?, 'd', 'active', 'a', 'c', 1)`,
        )
        .run(`${document.ruleId}@1`, document.ruleId, JSON.stringify(canonicalOf(document)));
      database
        .prepare(
          "INSERT INTO active_versions (kind, object_id, version, current_cutover_id, activated_at) VALUES ('rule', ?, 1, 'c', 1)",
        )
        .run(document.ruleId);
    };
    // Nobody uses it yet: this workflow's own workspace would be the one.
    await assertWall(inAcme, context);
    activate(inAcme);
    await assertWall(inAcme, context);
    // A second workspace, at its approval: the slot's one key cannot belong to both.
    await assert.rejects(assertWall(inNorthwind, context), refused('linear', null));
    await assertWall(inAcme, context);
    // Two already active, as an older install has them: both stop, until the person says where the key belongs.
    activate(inNorthwind);
    await assert.rejects(assertWall(inAcme, context), refused('linear', null));
    await assert.rejects(assertWall(inNorthwind, context), refused('linear', null));
  });
});

test('a candidate bound to a project of another workspace, or to one removed, is refused whatever folders it names', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withWall(async ({ root, context, project }) => {
    const site = join(root, 'site');
    project('site', 'acme', site);
    project('reports', 'northwind', join(root, 'reports'));
    const route = (projectId: string) => ({
      pick: {
        kind: 'route',
        by: ['hints'],
        inputs: [],
        candidates: [{ projectId, name: projectId, folders: [site], worktreeRoot: null }],
        next: {},
      },
    });
    await assertWall(rule(flow(route('site'))), context);
    await assert.rejects(assertWall(rule(flow(route('reports'))), context), refused('project', 'pick'));
    await assert.rejects(assertWall(rule(flow(route('gone'))), context), refused('project', 'pick'));
  });
});

test('a target or a subscriber with no workspace is outside every one', async () => {
  await withWall(async ({ context }) => {
    await assert.rejects(assertWall(rule({ targets: [WEBHOOK] }), context), refused('target', null));
    await assert.rejects(assertWall(rule({ subscribers: [STREAM] }), context), refused('subscriber', null));
  });
});

test('a deliver step’s target is refused at that step', async () => {
  await withWall(async ({ context }) => {
    const deliver = { give: { kind: 'deliver', target: { targetId: 'hook', version: 1 }, next: {} } };
    await assert.rejects(
      assertWall(rule({ targets: [WEBHOOK], ...flow(deliver) }), context),
      refused('target', 'give'),
    );
  });
});

test('a loose folder is refused', { skip: WINDOWS_SKIP }, async () => {
  await withWall(async ({ root, context, project }) => {
    project('site', 'acme', join(root, 'site'));
    const loose = join(root, 'loose');
    mkdirSync(loose);
    await assert.rejects(assertWall(rule(flow(start({ folder: loose }))), context), refused('folder', 's'));
    const target = {
      targetId: 'sess',
      version: 1,
      kind: 'session',
      find: { folder: loose },
      provider: 'claude',
      context: [],
    };
    await assert.rejects(assertWall(rule({ targets: [target] }), context), (error: unknown) => {
      // The target itself is unplaced, and is said first.
      return isWallStopped(error);
    });
  });
});

test('a file part’s file that is not there yet is judged by where it would be', { skip: WINDOWS_SKIP }, async () => {
  await withWall(async ({ database, root, context, project }) => {
    const site = join(root, 'site');
    project('site', 'acme', site);
    placeItem(database, 'target', 'sess', 'acme', 1);
    const session = (file: string) => ({
      targetId: 'sess',
      version: 1,
      kind: 'session',
      find: { flow: true },
      provider: 'claude',
      context: [{ file }],
    });
    await assertWall(rule({ targets: [session(join(site, 'not-yet.md'))] }), context);
    await assert.rejects(
      assertWall(rule({ targets: [session(join(root, 'not-yet.md'))] }), context),
      refused('folder', null),
    );
    await assert.rejects(
      assertWall(rule({ targets: [session(join(root, 'no-such-folder', 'x.md'))] }), context),
      refused('folder', null),
    );
  });
});

test('a subfolder of a project’s folder is in it', { skip: WINDOWS_SKIP }, async () => {
  await withWall(async ({ root, context, project }) => {
    const site = join(root, 'site');
    project('site', 'acme', site);
    const inner = join(site, 'a', 'b');
    mkdirSync(inner, { recursive: true });
    await assertWall(rule(flow(start({ folder: inner }))), context);
  });
});

test('a symlink inside a checkout that leads out is refused', { skip: WINDOWS_SKIP }, async () => {
  await withWall(async ({ root, context, project }) => {
    const site = join(root, 'site');
    const reports = join(root, 'reports');
    project('site', 'acme', site);
    project('reports', 'northwind', reports);
    const link = join(site, 'link');
    symlinkSync(reports, link);
    await assert.rejects(assertWall(rule(flow(start({ folder: link }))), context), refused('folder', 's'));
    // And one that stays inside is the folder it leads to.
    const inner = join(site, 'real');
    mkdirSync(inner);
    const stays = join(site, 'stays');
    symlinkSync(inner, stays);
    await assertWall(rule(flow(start({ folder: stays }))), context);
  });
});

test('a folder gone is refused, not thrown', { skip: WINDOWS_SKIP }, async () => {
  await withWall(async ({ root, context, project }) => {
    const site = join(root, 'site');
    project('site', 'acme', site);
    await assert.rejects(
      assertWall(rule(flow(start({ folder: join(site, 'gone') }))), context),
      refused('folder', 's'),
    );
    const route = {
      pick: {
        kind: 'route',
        by: ['hints'],
        inputs: [],
        candidates: [{ projectId: 'site', name: 'site', folders: [join(root, 'gone')], worktreeRoot: null }],
        next: {},
      },
    };
    await assert.rejects(assertWall(rule(flow(route)), context), refused('project', 'pick'));
  });
});

test('a folder typed in another case is the same folder', { skip: WINDOWS_SKIP }, async (t) => {
  await withWall(async ({ root, context, project }) => {
    const site = join(root, 'Site');
    project('site', 'acme', site);
    const typed = join(root, 'site');
    let insensitive = false;
    try {
      insensitive = realpathSync(typed) !== '';
    } catch {
      insensitive = false;
    }
    if (!insensitive) {
      t.skip('this volume tells the two apart');
      return;
    }
    await assertWall(rule(flow(start({ folder: typed }))), context);
    await assertWall(rule(flow(start({ folder: join(typed, '..', 'SITE') }))), context);
  });
});

test('a lane no active target carries is refused; a lane another workspace’s target carries is refused', async () => {
  await withWall(async ({ database, context }) => {
    const find = { s: { kind: 'find-session', in: { lane: 'billing' }, provider: 'claude', next: {} } };
    await assert.rejects(assertWall(rule(flow(find)), context), refused('lane', 's'));
    const carrying = (ruleId: string, targetId: string) => {
      database
        .prepare(
          `INSERT INTO rule_versions (id, rule_id, version, document, digest, state, approval_id, authorization_activation_id, activated_at)
           VALUES (?, ?, 1, ?, 'd', 'active', 'a', 'c', 1)`,
        )
        .run(
          `row-${ruleId}`,
          ruleId,
          JSON.stringify({ targets: [{ targetId, version: 1, kind: 'queue', lane: { name: 'billing' } }] }),
        );
      database
        .prepare(
          "INSERT INTO active_versions (kind, object_id, version, current_cutover_id, activated_at) VALUES ('rule', ?, 1, 'c', 1)",
        )
        .run(ruleId);
    };
    carrying('other', 'other-lane');
    placeItem(database, 'target', 'other-lane', 'northwind', 1);
    assert.equal(laneTenantOf(database, 'billing'), 'northwind');
    await assert.rejects(assertWall(rule(flow(find)), context), refused('lane', 's'));
    database.prepare("UPDATE tenant_items SET tenant = 'acme' WHERE id = 'other-lane'").run();
    await assertWall(rule(flow(find)), context);
    // A lane this document's own target carries is that target's to answer for.
    database.prepare("DELETE FROM tenant_items WHERE id = 'other-lane'").run();
    const own = { targetId: 'own', version: 1, kind: 'queue', lane: { name: 'billing' } };
    await assert.rejects(assertWall(rule({ targets: [own], ...flow(find) }), context), refused('target', null));
    placeItem(database, 'target', 'own', 'acme', 1);
    await assertWall(rule({ targets: [own], ...flow(find) }), context);
  });
});

test('a worktree step whose route can choose a folder project is refused, in plain words', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withWall(async ({ root, context, project }) => {
    const site = join(root, 'site');
    const notes = join(root, 'notes');
    project('site', 'acme', site, 'github.com/acme/site');
    project('notes', 'acme', notes);
    const candidates = [
      { projectId: 'site', name: 'site', folders: [site], worktreeRoot: null },
      { projectId: 'notes', name: 'notes', folders: [notes], worktreeRoot: null },
    ];
    const route = { kind: 'route', by: ['hints'], inputs: [], candidates, next: {} };
    const make = { kind: 'worktree', project: 'pick', next: {} };
    await assert.rejects(assertWall(rule(flow({ pick: route, make })), context), refused('project', 'make'));
    // With the folder project out of the route, or with no worktree step, it passes.
    await assertWall(rule(flow({ pick: { ...route, candidates: [candidates[0]] }, make })), context);
    await assertWall(rule(flow({ pick: route })), context);
  });
});

test('acceptEdits stays refused outside a run-made worktree', async () => {
  // flow.ts holds it when a document is canonicalised, and the wall changes nothing about it.
  const { readFile } = await import('node:fs/promises');
  const flowSource = await readFile(new URL('../src/domain/flow.ts', import.meta.url), 'utf8');
  assert.match(flowSource, /ACCEPT_EDITS_OUTSIDE_RUN_WORKTREE/u);
});

test('a thread place and a dry-run target pass', async () => {
  await withWall(async ({ context }) => {
    const dry = { targetId: 'dry', version: 1, kind: 'dry-run', retentionMs: 1 };
    const find = { s: { kind: 'find-session', in: { thread: true }, provider: 'claude', next: {} } };
    await assertWall(rule({ targets: [dry], ...flow(find) }), context);
  });
});

test('a chain naming a workflow of another workspace is refused', async () => {
  await withWall(async ({ database, context }) => {
    const raising = (ruleId: string, account: string) => {
      database
        .prepare(
          `INSERT INTO rule_versions (id, rule_id, version, document, digest, state, approval_id, authorization_activation_id, activated_at)
           VALUES (?, ?, 1, ?, 'd', 'active', 'a', 'c', 1)`,
        )
        .run(`row-${ruleId}`, ruleId, JSON.stringify(rawRule(ruleId, account)));
      database
        .prepare(
          "INSERT INTO active_versions (kind, object_id, version, current_cutover_id, activated_at) VALUES ('rule', ?, 1, 'c', 1)",
        )
        .run(ruleId);
    };
    const chained = rule(
      flow({ a: { kind: 'notify', text: 'x', next: {} } }, { on: { raised: ['acme.upstream.*.*'], withinMs: 1 } }),
    );
    await assertWall(chained, context);
    raising('upstream', NORTHWIND);
    await assert.rejects(assertWall(chained, context), refused('chain', null));
  });
});

test('a document this release cannot read is refused, not thrown', async () => {
  await withWall(async ({ context }) => {
    await assert.rejects(assertWall(rule(flow({ a: { kind: 'later' } })), context), (error: unknown) =>
      isWallStopped(error),
    );
    await assert.rejects(
      assertWall(rule({ targets: [{ kind: 'later', targetId: 'x', version: 1 }] }), context),
      (error: unknown) => isWallStopped(error),
    );
  });
});

test('a refusal names only the kind and step', { skip: WINDOWS_SKIP }, async () => {
  await withWall(async ({ root, context, project, database }) => {
    const reports = join(root, 'reports-northwind');
    project('reports', 'northwind', reports);
    placeItem(database, 'target', 'hook', 'northwind', 1);
    for (const document of [
      rule({ targets: [WEBHOOK] }),
      rule(flow(start({ folder: reports }))),
      rule(flow(start({ lane: 'lane-of-northwind' }))),
      rule(
        flow({
          pick: {
            kind: 'route',
            by: ['hints'],
            inputs: [],
            candidates: [{ projectId: 'reports', name: 'reports', folders: [reports], worktreeRoot: null }],
            next: {},
          },
        }),
      ),
    ]) {
      await assert.rejects(assertWall(document, context), (error: unknown) => {
        const said = `${(error as CommsError).message} ${JSON.stringify((error as CommsError).details)} ${(error as CommsError).hint ?? ''}`;
        assert.doesNotMatch(said, /northwind|reports|hook"|lane-of|\/.*\//u, said);
        return isWallStopped(error);
      });
    }
    assert.deepEqual(Object.keys(wallRefusal('folder', 's').details ?? {}).sort(), ['kind', 'reason', 'step']);
  });
});

test('isWallStopped tells the wall from every other refusal', () => {
  assert.equal(isWallStopped(wallRefusal('project', 'x')), true);
  assert.equal(isWallStopped(new CommsError('APPROVAL_VOID', 'x')), false);
  assert.equal(isWallStopped(new Error('x')), false);
});

// Through a real owner: at approval, and again at the claim's completion.

const QUEUE = lane(1);
const QUEUE_ID = QUEUE.targetId as string;

test('a workflow that crosses the wall is refused when it is enabled, naming the kind and no more', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withLaneOwner(async (harness) => {
    await harness.control.request('target-add', { document: QUEUE, tenant: 'personal' });
    await harness.control.request('rule-create', { document: harnessRule(1, [QUEUE]) });
    await assert.rejects(harness.control.request('rule-enable', { ruleId: RULE, version: 1 }), (error: unknown) => {
      assert.equal(isWallStopped(error), true, String(error));
      assert.deepEqual((error as CommsError).details, { reason: 'WALL_CROSSED', kind: 'target', step: null });
      assert.doesNotMatch(String(error), /personal/u);
      return true;
    });
    assert.equal(
      readDatabase(harness.stateDir, (database) =>
        database.prepare("SELECT 1 FROM activation_intents WHERE status = 'pending'").get(),
      ),
      undefined,
      'nothing is left waiting for a yes',
    );
  });
});

test('a replacement version that crosses the wall is refused too', { skip: WINDOWS_SKIP }, async () => {
  await withLaneOwner(async (harness) => {
    await harness.control.request('target-add', { document: QUEUE, tenant: 'events' });
    await harness.control.request('rule-create', { document: harnessRule(1, [QUEUE]) });
    await harness.approve(1);
    const elsewhere = { ...QUEUE, targetId: 'lane-elsewhere', lane: { name: 'elsewhere' } };
    await harness.control.request('target-add', { document: elsewhere, tenant: 'personal' });
    await harness.control.request('rule-create', { document: harnessRule(2, [elsewhere]) });
    await assert.rejects(harness.control.request('rule-enable', { ruleId: RULE, version: 2 }), (error: unknown) =>
      isWallStopped(error),
    );
  });
});

test('a workflow that crossed after it was prepared is refused when the claim completes', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withLaneOwner(async (harness) => {
    await harness.control.request('target-add', { document: QUEUE, tenant: 'events' });
    await harness.control.request('rule-create', { document: harnessRule(1, [QUEUE]) });
    const prepared = (await harness.control.request('rule-enable', { ruleId: RULE, version: 1 })) as {
      readonly approvalId: string;
    };
    const challenge = (await harness.control.request('approve-challenge', {
      approvalId: prepared.approvalId,
    })) as string;
    const writer = new DatabaseSync(eventPaths(harness.stateDir).database);
    try {
      writer.prepare("UPDATE tenant_items SET tenant = 'personal' WHERE id = ?").run(QUEUE_ID);
    } finally {
      writer.close();
    }
    await assert.rejects(
      harness.control.request('approve', { approvalId: prepared.approvalId, answer: challenge }),
      (error: unknown) => isWallStopped(error),
    );
    assert.equal(
      readDatabase(harness.stateDir, (database) =>
        database.prepare("SELECT 1 FROM active_versions WHERE kind = 'rule' AND object_id = ?").get(RULE),
      ),
      undefined,
      'it did not become active',
    );
  });
});

function rawRule(ruleId: string, account: string): Record<string, unknown> {
  return {
    ruleId,
    version: 1,
    source: {
      channel: 'gmail',
      accountIds: [account],
      options: { channel: 'gmail', labels: 'inbox', includeSpamTrash: false },
    },
    flow: { events: { namespace: 'acme', workflow: 'upstream' } },
  };
}

// A worktree is made under its root, and a session starts there: that root is what the step reaches (WS38, finding 3).

const makesWorktree = (projectId: string, folder: string, worktreeRoot: string | null) => ({
  pick: {
    kind: 'route',
    by: ['hints'],
    inputs: [],
    candidates: [{ projectId, name: projectId, folders: [folder], worktreeRoot }],
    next: { chosen: 'make' },
  },
  make: { kind: 'worktree', project: 'pick', next: {} },
});

test('a worktree root inside another workspace’s project stops the step that would make it', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withWall(async ({ root, context, project }) => {
    const site = join(root, 'site');
    const reports = join(root, 'reports');
    project('site', 'acme', site, 'github.com/acme/site');
    project('reports', 'northwind', reports);
    await assert.rejects(
      assertWall(rule(flow(makesWorktree('site', site, join(reports, 'trees')))), context),
      refused('project', 'make'),
    );
    // Holding it is the same reach, and a root nothing has made yet still counts for where it would be.
    await assert.rejects(
      assertWall(rule(flow(makesWorktree('site', site, root))), context),
      refused('project', 'make'),
    );
    await assertWall(rule(flow(makesWorktree('site', site, join(root, 'trees')))), context);
  });
});

test('the default worktree root, beside the checkout, is held the same', { skip: WINDOWS_SKIP }, async () => {
  await withWall(async ({ root, context, project }) => {
    const site = join(root, 'site');
    project('site', 'acme', site, 'github.com/acme/site');
    await assertWall(rule(flow(makesWorktree('site', site, null))), context);
    project('north-trees', 'northwind', `${site}-wt`);
    await assert.rejects(
      assertWall(rule(flow(makesWorktree('site', site, null))), context),
      refused('project', 'make'),
    );
  });
});

test('a route alone makes no worktree, so its candidate’s root is not asked about', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withWall(async ({ root, context, project }) => {
    const site = join(root, 'site');
    const reports = join(root, 'reports');
    project('site', 'acme', site, 'github.com/acme/site');
    project('reports', 'northwind', reports);
    const { pick } = makesWorktree('site', site, join(reports, 'trees'));
    await assertWall(rule(flow({ pick })), context);
  });
});

test('a worktree root reached through a symlink is judged by where it leads', { skip: WINDOWS_SKIP }, async () => {
  await withWall(async ({ root, context, project }) => {
    const site = join(root, 'site');
    const reports = join(root, 'reports');
    project('site', 'acme', site, 'github.com/acme/site');
    project('reports', 'northwind', reports);
    const link = join(root, 'trees-link');
    symlinkSync(reports, link);
    await assert.rejects(
      assertWall(rule(flow(makesWorktree('site', site, join(link, 'trees')))), context),
      refused('project', 'make'),
    );
  });
});

// A stored folder that is no longer its own real path has been moved, or swapped for a link: it holds nothing (finding 4).

const whys = async (document: CanonicalFullRuleDocument, context: WallContext) =>
  (await wallProblems(document, context)).map(({ kind, why, step }) => ({ kind, why, step }));

test('a stored folder swapped for a link to another workspace’s folder gives its project nothing', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withWall(async ({ root, context, project }) => {
    const acme = join(root, 'acme-private');
    const north = join(root, 'north-two');
    project('acme-private', 'acme', acme);
    project('north-two', 'northwind', north);
    const naming = rule(flow(start({ folder: acme })), [NORTHWIND]);
    assert.deepEqual(await whys(naming, context), [{ kind: 'folder', why: 'loose', step: 's' }]);
    rmSync(north, { recursive: true });
    symlinkSync(acme, north);
    assert.deepEqual(await whys(naming, context), [{ kind: 'folder', why: 'loose', step: 's' }], 'as before the swap');
    await assertWall(rule(flow(start({ folder: acme })), [ACME]), context);
  });
});

test('a project’s folder moved and left as a link stops what names it, and says so', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withWall(async ({ root, context, project }) => {
    const old = join(root, 'old-name');
    const moved = join(root, 'new-name');
    project('site', 'acme', old);
    mkdirSync(join(old, 'docs'));
    renameSync(old, moved);
    symlinkSync(moved, old);
    const route = {
      pick: {
        kind: 'route',
        by: ['hints'],
        inputs: [],
        candidates: [{ projectId: 'site', name: 'site', folders: [old], worktreeRoot: null }],
        next: {},
      },
    };
    assert.deepEqual(await whys(rule(flow(route)), context), [{ kind: 'project', why: 'moved', step: 'pick' }]);
    // Named by its old path, or inside it, it is that project's to fix; by where it is now, it is in no project yet.
    assert.deepEqual(await whys(rule(flow(start({ folder: old }))), context), [
      { kind: 'folder', why: 'moved', step: 's' },
    ]);
    assert.deepEqual(await whys(rule(flow(start({ folder: join(old, 'docs') }))), context), [
      { kind: 'folder', why: 'moved', step: 's' },
    ]);
    assert.deepEqual(await whys(rule(flow(start({ folder: moved }))), context), [
      { kind: 'folder', why: 'loose', step: 's' },
    ]);
  });
});

test('a project’s folder that is not there holds nothing, and is said to have gone', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withWall(async ({ root, context, project }) => {
    const site = join(root, 'site');
    project('site', 'acme', site);
    rmSync(site, { recursive: true });
    assert.deepEqual(await whys(rule(flow(start({ folder: site }))), context), [
      { kind: 'folder', why: 'gone', step: 's' },
    ]);
  });
});

test('a worktree root meets another workspace’s folder that is gone by its words, and one that moved only where it leads', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withWall(async ({ root, context, project }) => {
    const site = join(root, 'site');
    project('site', 'acme', site, 'github.com/acme/site');
    const away = join(root, 'away');
    project('away', 'northwind', away);
    rmSync(away, { recursive: true });
    // It may come back: an unplugged drive is not a folder given up.
    await assert.rejects(
      assertWall(rule(flow(makesWorktree('site', site, join(away, 'trees')))), context),
      refused('project', 'make'),
    );
    const old = join(root, 'old-trees');
    const leads = join(root, 'leads-here');
    project('old-trees', 'northwind', old);
    renameSync(old, leads);
    symlinkSync(leads, old);
    await assert.rejects(
      assertWall(rule(flow(makesWorktree('site', site, leads))), context),
      refused('project', 'make'),
    );
    // A link holds nothing above or below the one folder it leads to, so planting one blocks nothing around it.
    await assertWall(rule(flow(makesWorktree('site', site, join(leads, 'trees')))), context);
  });
});

// Between migration 40 and the first adoption (finding 5): what only adoption settles has crossed nothing yet.

const fromBeforeTheMove = (database: DatabaseSync, id: string): void => {
  database.prepare('UPDATE projects SET placed_by = NULL WHERE id = ?').run(id);
  database.prepare("DELETE FROM meta WHERE key = 'workspaces_settled'").run();
};

const waits = (error: unknown): boolean => {
  assert.ok(isWallAwaitingAdoption(error), String(error));
  assert.equal(isWallStopped(error), false);
  assert.equal((error as CommsError).code, 'TRANSIENT');
  return true;
};

test('a project nothing has placed is in no workspace: its `personal` passes nobody', {
  skip: WINDOWS_SKIP,
}, async () => {
  const personal = { ...CONFIG, inboxes: { ...CONFIG.inboxes, 'personal/gmail': { id: 'ibx_PERSONALPERSONAL' } } };
  await withWall(
    async ({ database, root, context, project }) => {
      const site = join(root, 'site');
      project('site', 'personal', site);
      const named = rule(flow(start({ folder: site })), ['ibx_PERSONALPERSONAL']);
      const route = rule(
        flow({
          pick: {
            kind: 'route',
            by: ['hints'],
            inputs: [],
            candidates: [{ projectId: 'site', name: 'site', folders: [site], worktreeRoot: null }],
            next: {},
          },
        }),
        ['ibx_PERSONALPERSONAL'],
      );
      await assertWall(named, context);
      await assertWall(route, context);
      fromBeforeTheMove(database, 'site');
      assert.deepEqual(await whys(named, context), [{ kind: 'folder', why: 'not-placed', step: 's' }]);
      assert.deepEqual(await whys(route, context), [{ kind: 'project', why: 'not-placed', step: 'pick' }]);
      assert.deepEqual(await whys(rule(flow(start({ folder: site }))), context), [
        { kind: 'folder', why: 'not-placed', step: 's' },
      ]);
      // At approval it is refused; at use it waits.
      await assert.rejects(assertWall(named, context), refused('folder', 's'));
      await assert.rejects(assertWall(named, context, 'at-use'), waits);
    },
    personal as unknown as Config,
  );
});

test('at use, only what adoption settles waits, and only until it has run', { skip: WINDOWS_SKIP }, async () => {
  await withWall(async ({ database, root, context, project }) => {
    const site = join(root, 'site');
    project('site', 'acme', site);
    fromBeforeTheMove(database, 'site');
    const unplaced = rule(flow(start({ folder: site })));
    const hook = rule({ targets: [WEBHOOK] });
    const judged = rule(flow(start({ thread: true })), [NORTHWIND]);
    await assert.rejects(assertWall(unplaced, context, 'at-use'), waits);
    await assert.rejects(assertWall(hook, context, 'at-use'), waits);
    // No AI account is enabled yet: adoption does that too.
    const noAccounts = wallContext(database, { ...CONFIG, aiAccounts: undefined } as unknown as Config);
    await assert.rejects(assertWall(judged, noAccounts, 'at-use'), waits);

    // A crossing stops whatever else is unplaced: adoption can't let that through.
    project('reports', 'northwind', join(root, 'reports'));
    const crossing = rule({
      targets: [WEBHOOK],
      ...flow(start({ folder: join(root, 'reports') }, 'over')),
    });
    await assert.rejects(assertWall(crossing, context, 'at-use'), refused('target', null));
    const loose = join(root, 'loose');
    mkdirSync(loose);
    await assert.rejects(assertWall(rule(flow(start({ folder: loose }))), context, 'at-use'), refused('folder', 's'));
    await assert.rejects(assertWall(rule({}, [ACME, NORTHWIND]), context, 'at-use'), refused('trigger-accounts', null));

    // Once adoption has run, a stop is a stop.
    settleWorkspaces(database, 1);
    await assert.rejects(assertWall(hook, context, 'at-use'), refused('target', null));
    await assert.rejects(assertWall(judged, noAccounts, 'at-use'), refused('ai-account', 's'));
  });
});

test('a lane carried by a target nothing has placed waits, and one nothing carries does not', async () => {
  await withWall(async ({ database, context }) => {
    const carrier = {
      ...rule({ targets: [{ targetId: 'carrier', version: 1, kind: 'queue', lane: { name: 'billing' } }] }),
      ruleId: 'carries',
    };
    database
      .prepare(
        `INSERT INTO rule_versions (id, rule_id, version, document, digest, state, approval_id, authorization_activation_id, activated_at)
         VALUES ('carries@1', 'carries', 1, ?, 'd', 'active', 'a', 'c', 1)`,
      )
      .run(JSON.stringify(carrier));
    database
      .prepare(
        "INSERT INTO active_versions (kind, object_id, version, current_cutover_id, activated_at) VALUES ('rule', 'carries', 1, 'c', 1)",
      )
      .run();
    fromBeforeTheMove(database, 'nobody');
    const asks = rule(flow(start({ lane: 'billing' })));
    assert.deepEqual(await whys(asks, context), [{ kind: 'lane', why: 'not-placed', step: 's' }]);
    await assert.rejects(assertWall(asks, context, 'at-use'), waits);
    assert.deepEqual(await whys(rule(flow(start({ lane: 'nobodys' }))), context), [
      { kind: 'lane', why: 'lane-not-carried', step: 's' },
    ]);
    await assert.rejects(assertWall(rule(flow(start({ lane: 'nobodys' }))), context, 'at-use'), refused('lane', 's'));
  });
});

test('a worktree root in a project nothing has placed waits', { skip: WINDOWS_SKIP }, async () => {
  await withWall(async ({ database, root, context, project }) => {
    const site = join(root, 'site');
    const other = join(root, 'other');
    project('site', 'acme', site, 'github.com/acme/site');
    project('other', 'personal', other);
    fromBeforeTheMove(database, 'other');
    assert.deepEqual(await whys(rule(flow(makesWorktree('site', site, join(other, 'trees')))), context), [
      { kind: 'project', why: 'not-placed', step: 'make' },
    ]);
  });
});

// WS38: a folder is one workspace's. Adding, updating and moving refuse a nest across workspaces, and if one stands anyway the
// wall lets neither side through, and says nothing of the other.

test('a folder held by two workspaces passes neither, and the refusal names nothing from the other side', {
  skip: WINDOWS_SKIP,
}, async () => {
  const personal = { ...CONFIG, inboxes: { ...CONFIG.inboxes, 'personal/gmail': { id: 'ibx_PERSONALPERSONAL' } } };
  await withWall(
    async ({ root, context, project }) => {
      const outer = join(root, 'outer-folder');
      const inner = join(outer, 'inner-folder');
      const beside = join(outer, 'beside');
      project('outer-site', 'personal', outer);
      project('inner-site', 'acme', inner);
      mkdirSync(beside);
      const naming = (folder: string, account: string) => rule(flow(start({ folder })), [account]);
      for (const account of ['ibx_PERSONALPERSONAL', ACME]) {
        assert.deepEqual(await whys(naming(inner, account), context), [
          { kind: 'folder', why: 'two-workspaces', step: 's' },
        ]);
        await assert.rejects(assertWall(naming(inner, account), context), (error: unknown) => {
          refused('folder', 's')(error);
          assert.doesNotMatch(
            `${(error as CommsError).message} ${JSON.stringify((error as CommsError).details)}`,
            /outer|inner|personal|acme/u,
          );
          return true;
        });
      }
      // Holding the other workspace's folder is the same reach, by a route candidate too.
      assert.deepEqual(await whys(naming(outer, 'ibx_PERSONALPERSONAL'), context), [
        { kind: 'folder', why: 'two-workspaces', step: 's' },
      ]);
      const route = (projectId: string, folder: string) =>
        flow({
          pick: {
            kind: 'route',
            by: ['hints'],
            inputs: [],
            candidates: [{ projectId, name: projectId, folders: [folder], worktreeRoot: null }],
            next: {},
          },
        });
      assert.deepEqual(await whys(rule(route('inner-site', inner), [ACME]), context), [
        { kind: 'project', why: 'two-workspaces', step: 'pick' },
      ]);
      // What meets neither stays as it was: its own workspace's, and another's only as loose.
      await assertWall(naming(beside, 'ibx_PERSONALPERSONAL'), context);
      assert.deepEqual(await whys(naming(beside, ACME), context), [{ kind: 'folder', why: 'loose', step: 's' }]);
    },
    personal as unknown as Config,
  );
});

test('nesting inside one workspace still passes, and a stored folder that has gone or moved holds nothing here', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withWall(async ({ root, context, project }) => {
    const outer = join(root, 'outer');
    const inner = join(outer, 'inner');
    project('outer', 'acme', outer);
    project('inner', 'acme', inner);
    await assertWall(rule(flow(start({ folder: inner }))), context);
    await assertWall(rule(flow(start({ folder: outer }))), context);
    // A link planted at another workspace's stored path can't stop this workflow by leading here.
    const north = join(root, 'north');
    project('north', 'northwind', north);
    rmSync(north, { recursive: true });
    symlinkSync(inner, north);
    await assertWall(rule(flow(start({ folder: inner }))), context);
  });
});

test('before adoption, a folder also held by a project nothing has placed waits', { skip: WINDOWS_SKIP }, async () => {
  await withWall(async ({ database, root, context, project }) => {
    const outer = join(root, 'outer');
    const inner = join(outer, 'inner');
    project('inner', 'acme', inner);
    project('outer', 'personal', outer);
    fromBeforeTheMove(database, 'outer');
    assert.deepEqual(await whys(rule(flow(start({ folder: inner }))), context), [
      { kind: 'folder', why: 'not-placed', step: 's' },
    ]);
    await assert.rejects(assertWall(rule(flow(start({ folder: inner }))), context, 'at-use'), waits);
  });
});
