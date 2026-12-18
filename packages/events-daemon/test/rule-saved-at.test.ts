import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertLoopbackSeal } from '../../../test/helpers/loopback-seal-preload.mjs';
import { dryRun, RULE, readDatabase, rule, withLaneOwner } from './support/lane-harness.ts';
import { WINDOWS_SKIP } from './support/short-temp.ts';

assertLoopbackSeal();

/*
 * When a workflow's version was saved (migration 44; screens rework design 2026-11-16, board `workflows.html`: "version
 * 1, saved Mon"). `rule create` and `rule update` write the owner's own time beside the version they store, and `rule
 * show` gives it as each entry's `savedAt`, additive and content-free. A version stored before migration 44 has none
 * (`rule-show.test.ts`).
 */

const MONDAY = Date.UTC(2026, 10, 16, 9, 30);
const TUESDAY = Date.UTC(2026, 10, 17, 14, 5);

const savedColumn = (stateDir: string): unknown[] =>
  readDatabase(stateDir, (database) =>
    database
      .prepare('SELECT id, created_at FROM rule_versions ORDER BY id')
      .all()
      .map((row) => ({ ...row })),
  );

test('rule create and rule update save each version at the owner’s time, and rule show says it as savedAt', {
  skip: WINDOWS_SKIP,
}, async () => {
  let clock = MONDAY - 60_000;
  await withLaneOwner(
    async (harness) => {
      await harness.control.request('target-add', { document: dryRun, tenant: 'events' });
      clock = MONDAY;
      await harness.control.request('rule-create', { document: rule(1, [dryRun]) });
      clock = TUESDAY;
      await harness.control.request('rule-update', {
        document: rule(2, [dryRun], { path: '/subject', op: 'contains', value: 'invoice', caseSensitive: false }),
      });
      clock = TUESDAY + 86_400_000;
      const entries = (await harness.control.request('rule-show', { ruleId: RULE })) as {
        document: { version: number };
        savedAt: unknown;
        activatedAt: unknown;
      }[];
      assert.deepEqual(
        entries.map((entry) => [entry.document.version, entry.savedAt, entry.activatedAt]),
        [
          [1, MONDAY, null],
          [2, TUESDAY, null],
        ],
        'each version says when it was saved, whatever the clock says now; neither was switched on',
      );
      const one = (await harness.control.request('rule-show', { ruleId: RULE, version: 1 })) as { savedAt: unknown }[];
      assert.deepEqual(
        one.map((entry) => entry.savedAt),
        [MONDAY],
      );
      assert.deepEqual(savedColumn(harness.stateDir), [
        { id: `${RULE}@1`, created_at: MONDAY },
        { id: `${RULE}@2`, created_at: TUESDAY },
      ]);
    },
    { now: () => clock },
  );
});
