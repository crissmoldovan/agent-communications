import assert from 'node:assert/strict';
import { mkdirSync, realpathSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { EventControlClient } from '../src/control/client.ts';
import { eventPaths } from '../src/runtime/paths.ts';
import type { RuleCheckResultV1 } from '../src/runtime/workflow/flow-test.ts';
import { cli, dryRun, rule as harnessRule, withLaneOwner } from './support/lane-harness.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';

/*
 * `workflow check` says the wall's reasons (design 2026-11-06-workspaces WS20): to the person the kind, the step, the words and
 * what fixes it; to anyone else the kind and the step, so an agent learns nothing of the other side. A real owner, over its
 * own control socket and the real CLI.
 */

const PERSON = 'person-setup:terminal';

const LIMITS = {
  runsPerHour: 10,
  concurrentRuns: 2,
  sessionsPerHour: 2,
  worktreesPerDay: 5,
  linearWritesPerHour: 30,
  eventsPerHour: 120,
  runMs: 259_200_000,
};

/** A workflow that starts a session in `folder`, which is in no project. */
const loose = (folder: string) => ({
  ...harnessRule(1, []),
  flow: {
    flowVersion: 1,
    start: 'work',
    steps: { work: { kind: 'start-session', in: { folder }, provider: 'claude', mode: 'plan', next: {} } },
    limits: LIMITS,
  },
});

async function withLooseFolder(work: (folder: string) => Promise<void>): Promise<void> {
  const raw = await shortTempDir('aev-check-');
  try {
    await work(realpathSync(raw));
  } finally {
    await rm(raw, { recursive: true, force: true });
  }
}

test('workflow check tells a person the kind, the step and the fix', { skip: WINDOWS_SKIP }, async () => {
  await withLaneOwner(async (harness) => {
    await withLooseFolder(async (folder) => {
      const person = new EventControlClient({ stateDir: harness.stateDir, clientName: PERSON });
      const result = (await person.request('rule-check', { document: loose(folder) })) as RuleCheckResultV1;
      assert.equal(result.ok, false);
      const [problem] = result.problems;
      assert.equal(problem?.code, 'WALL_CROSSED');
      assert.equal(problem?.kind, 'folder');
      assert.equal(problem?.stepId, 'work');
      assert.match(problem?.message ?? '', new RegExp(folder.replaceAll(/[.*+?^${}()|[\]\\/]/gu, '\\$&'), 'u'));
      assert.equal(problem?.fix, 'Create a project from this folder');
    });
  });
});

test('workflow check over MCP says kind and step only', { skip: WINDOWS_SKIP }, async () => {
  await withLaneOwner(async (harness) => {
    await withLooseFolder(async (folder) => {
      const result = (await harness.control.request('rule-check', { document: loose(folder) })) as RuleCheckResultV1;
      assert.equal(result.ok, false);
      const [problem] = result.problems;
      assert.equal(problem?.kind, 'folder');
      assert.equal(problem?.stepId, 'work');
      assert.equal(problem?.fix, undefined, 'no offer');
      assert.ok(!JSON.stringify(result).includes(folder), 'no folder');
    });
  });
});

test('an agent’s shell gets the MCP form', { skip: WINDOWS_SKIP }, async () => {
  await withLaneOwner(async (harness) => {
    await withLooseFolder(async (folder) => {
      const run = await cli(harness.stateDir, ['--json', 'workflow', 'check', JSON.stringify(loose(folder))], {
        CLAUDECODE: '1',
      });
      const result = JSON.parse(run.out) as RuleCheckResultV1;
      assert.equal(result.problems[0]?.kind, 'folder');
      assert.equal(result.problems[0]?.fix, undefined);
      assert.ok(!run.out.includes(folder), 'no folder');
    });
  });
});

test('a workflow with no crossing passes, and a shape problem comes before the wall', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withLaneOwner(async (harness) => {
    const person = new EventControlClient({ stateDir: harness.stateDir, clientName: PERSON });
    assert.deepEqual(await person.request('rule-check', { document: harnessRule(1, [dryRun]) }), {
      ok: true,
      problems: [],
    });
    const shape = (await person.request('rule-check', {
      document: { ruleId: 'not-a-whole-document' },
    })) as RuleCheckResultV1;
    assert.equal(shape.ok, false);
    assert.equal(shape.problems[0]?.code, 'VERSION_DOCUMENT_INVALID');
  });
});

test('a target this draft brings with it is not asked about: it is placed as it is added', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withLaneOwner(async (harness) => {
    const person = new EventControlClient({ stateDir: harness.stateDir, clientName: PERSON });
    const fresh = { targetId: 'not-stored-yet', version: 1, kind: 'dry-run', retentionMs: 86_400_000 };
    const brought = { targetId: 'brought', version: 1, kind: 'queue', retentionMs: 86_400_000, show: 'summary' };
    const result = (await person.request('rule-check', {
      document: harnessRule(1, [fresh, brought]),
    })) as RuleCheckResultV1;
    assert.deepEqual(result, { ok: true, problems: [] });
  });
});

test('a folder in a project nothing has placed: the person is told it waits, and what to run', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withLaneOwner(async (harness) => {
    await withLooseFolder(async (folder) => {
      const writer = new DatabaseSync(eventPaths(harness.stateDir).database);
      try {
        writer
          .prepare(
            "INSERT INTO projects (id, name, repo, tenant, created_at, updated_at, placed_by) VALUES ('old', 'old', NULL, 'personal', 1, 1, NULL)",
          )
          .run();
        writer
          .prepare("INSERT INTO project_folders (folder, project_id, kind) VALUES (?, 'old', 'folder')")
          .run(folder);
      } finally {
        writer.close();
      }
      const person = new EventControlClient({ stateDir: harness.stateDir, clientName: PERSON });
      const [told] = ((await person.request('rule-check', { document: loose(folder) })) as RuleCheckResultV1).problems;
      assert.equal(told?.kind, 'folder');
      assert.match(told?.message ?? '', /has not been placed in a workspace yet/u);
      assert.match(told?.fix ?? '', /workspace adopt/u);
      // An agent still has the kind and the step alone.
      const [agent] = ((await harness.control.request('rule-check', { document: loose(folder) })) as RuleCheckResultV1)
        .problems;
      assert.equal(agent?.fix, undefined);
      assert.doesNotMatch(agent?.message ?? '', /placed/u);
    });
  });
});

test('a folder held by two workspaces: the person is told what to do, and neither they nor an agent are told whose', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withLaneOwner(async (harness) => {
    await withLooseFolder(async (folder) => {
      const inside = join(folder, 'theirs-folder');
      mkdirSync(inside);
      const writer = new DatabaseSync(eventPaths(harness.stateDir).database);
      try {
        const project = writer.prepare(
          'INSERT INTO projects (id, name, repo, tenant, created_at, updated_at) VALUES (?, ?, NULL, ?, 1, 1)',
        );
        const row = writer.prepare("INSERT INTO project_folders (folder, project_id, kind) VALUES (?, ?, 'folder')");
        project.run('mine', 'mine', 'events');
        row.run(folder, 'mine');
        project.run('theirs', 'Their private project', 'personal');
        row.run(inside, 'theirs');
      } finally {
        writer.close();
      }
      const person = new EventControlClient({ stateDir: harness.stateDir, clientName: PERSON });
      const [told] = ((await person.request('rule-check', { document: loose(folder) })) as RuleCheckResultV1).problems;
      assert.equal(told?.code, 'WALL_CROSSED');
      assert.equal(told?.kind, 'folder');
      assert.equal(told?.stepId, 'work');
      assert.match(told?.message ?? '', /another workspace/u);
      assert.match(told?.fix ?? '', /one workspace/u);
      assert.doesNotMatch(JSON.stringify(told), /theirs|Their private|personal/u);
      const [agent] = ((await harness.control.request('rule-check', { document: loose(folder) })) as RuleCheckResultV1)
        .problems;
      assert.equal(agent?.kind, 'folder');
      assert.equal(agent?.fix, undefined);
      assert.doesNotMatch(JSON.stringify(agent), /theirs|Their private|personal/u);
    });
  });
});
