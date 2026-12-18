import assert from 'node:assert/strict';
import { chmod, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { assertLoopbackSeal } from '../../../test/helpers/loopback-seal-preload.mjs';
import { NativeSessionStore, type NewNativeSession } from '../src/runtime/native-sessions.ts';
import type { ProjectionCipher } from '../src/runtime/projections.ts';
import { type EventDatabase, openEventDatabase } from '../src/store/database.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';

assertLoopbackSeal();

/*
 * Agent Comms' record of the sessions it started (design 2026-11-21 §2, §4, §5, §7.7): sessions once per start step,
 * turns once per delivery, tokens good only while their turn runs, the limits, summary holds and the restart check.
 * A throwaway database, a stand-in cipher that seals nothing, made-up ids.
 */

const PLAIN: ProjectionCipher = {
  encrypt: async (_location: unknown, plaintext: Uint8Array) => Buffer.from(plaintext),
  decrypt: async (_location: unknown, stored: unknown) => Buffer.from(stored as Uint8Array),
} as unknown as ProjectionCipher;

async function opened(): Promise<{ store: EventDatabase; sessions: NativeSessionStore; close: () => Promise<void> }> {
  const root = await shortTempDir('aev-nss-');
  await chmod(root, 0o700);
  const store = await openEventDatabase({ stateDir: join(root, 'state') });
  return {
    store,
    sessions: new NativeSessionStore(store, PLAIN),
    close: async () => {
      store.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

const NEW: NewNativeSession = {
  runId: 'wfr_00000000000000000000000001',
  stepId: 'start',
  ruleId: 'client-asks',
  ruleVersion: 3,
  accountId: 'acme/gmail',
  workspace: 'acme',
  projectId: 'acme-site',
  checkout: '/example/jo/work/acme-site',
  worktree: '/example/jo/work/acme-site-wt/ns-00000000',
  worktreeKind: 'detached',
  mode: 'manual',
  threadKey: 'gmail/acme/gmail/thread-1',
  senderHash: 'a'.repeat(64),
  senderVerified: true,
};

function setLimits(store: EventDatabase, limits: Record<string, number>): void {
  for (const [column, value] of Object.entries(limits))
    store.database.prepare(`UPDATE workflow_settings SET ${column} = ? WHERE singleton = 1`).run(value);
}

test('sessions start off, with the limits of §7.7, and a session is recorded once per start step', {
  skip: WINDOWS_SKIP,
}, async () => {
  const t = await opened();
  try {
    assert.deepEqual(t.sessions.settings(), {
      on: false,
      limits: {
        turnsPerWorkflowHour: 6,
        turnsPerHour: 20,
        turnsAtOnce: 3,
        turnsPerSenderHour: 3,
        waitingMax: 5,
        turnMinutes: 20,
      },
    });
    const first = t.sessions.recordSession(NEW, 1_000);
    const again = t.sessions.recordSession(NEW, 2_000);
    assert.equal(again.id, first.id, 'a retry adopts it');
    assert.match(first.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
    assert.equal(first.state, 'recording');
    t.sessions.sessionReady(first.id, { walkAll: 'w', walkGuarded: 'g', instructions: 'i' }, 3_000);
    assert.equal(t.sessions.session(first.id)?.state, 'ready');
    const hash = await t.sessions.senderHash('Jo@Example.com');
    assert.equal(hash, await t.sessions.senderHash('jo@example.com'));
    assert.match(hash, /^[0-9a-f]{64}$/u);
    assert.notEqual(hash, await t.sessions.senderHash('someone@example.com'));
    assert.equal(await new NativeSessionStore(t.store, PLAIN).senderHash('jo@example.com'), hash, 'one key, kept');
  } finally {
    await t.close();
  }
});

test('Find’s candidates: this run’s, or the same thread from the same verified sender, in the same workflow and workspace', {
  skip: WINDOWS_SKIP,
}, async () => {
  const t = await opened();
  try {
    const ready = (input: NewNativeSession) => {
      const made = t.sessions.recordSession(input, 1_000);
      t.sessions.sessionReady(made.id, { walkAll: 'w', walkGuarded: 'g', instructions: 'i' }, 1_000);
      return made.id;
    };
    const mine = ready(NEW);
    const other = { ...NEW, runId: 'wfr_00000000000000000000000002', worktree: '/example/jo/w/2' };
    const threadSender = ready(other);
    ready({
      ...other,
      runId: 'wfr_00000000000000000000000003',
      worktree: '/example/jo/w/3',
      senderHash: 'b'.repeat(64),
    });
    ready({
      ...other,
      runId: 'wfr_00000000000000000000000004',
      worktree: '/example/jo/w/4',
      threadKey: 'gmail/acme/gmail/thread-2',
    });
    ready({ ...other, runId: 'wfr_00000000000000000000000005', worktree: '/example/jo/w/5', workspace: 'beta' });
    ready({ ...other, runId: 'wfr_00000000000000000000000006', worktree: '/example/jo/w/6', ruleId: 'other-flow' });
    ready({ ...other, runId: 'wfr_00000000000000000000000007', worktree: '/example/jo/w/7', senderVerified: false });
    // Same thread and verified sender, started under another version of the workflow: never found (review M1).
    ready({ ...other, runId: 'wfr_00000000000000000000000008', worktree: '/example/jo/w/8', ruleVersion: 2 });
    const ask = {
      ruleId: 'client-asks',
      ruleVersion: 3,
      workspace: 'acme',
      runId: 'wfr_00000000000000000000000009',
      threadKey: NEW.threadKey,
      senderHash: NEW.senderHash,
      senderVerified: true,
    };
    assert.deepEqual(
      t.sessions
        .candidates(ask)
        .map((session) => session.id)
        .sort(),
      [mine, threadSender].sort(),
    );
    assert.deepEqual(
      t.sessions.candidates({ ...ask, senderVerified: false }),
      [],
      'an unverified sender gets a new one',
    );
    assert.deepEqual(
      t.sessions.candidates({ ...ask, runId: NEW.runId, senderVerified: false }).map((session) => session.id),
      [mine],
      'its own run’s session, always',
    );
  } finally {
    await t.close();
  }
});

test('a turn is recorded once per delivery, its token good only while it runs, and at most 5 wait', {
  skip: WINDOWS_SKIP,
}, async () => {
  const t = await opened();
  try {
    const session = t.sessions.recordSession(NEW, 1_000);
    t.sessions.sessionReady(session.id, { walkAll: 'w', walkGuarded: 'g', instructions: 'i' }, 1_000);
    const record = (deliveryId: string) =>
      t.sessions.recordTurn(
        {
          deliveryId,
          sessionId: session.id,
          runId: NEW.runId,
          stepId: 'deliver',
          ruleId: 'client-asks',
          senderHash: NEW.senderHash,
          report: ['done'],
        },
        2_000,
      );
    const turn = record('dlv_1');
    assert.ok(turn !== null);
    assert.equal(record('dlv_1')?.marker, turn.marker, 'a retry adopts it');
    assert.equal(t.sessions.turnForToken('0'.repeat(64)), null, 'no turn runs: no token is good');
    const started = t.sessions.startTurn('dlv_1', 3_000);
    assert.ok(started !== null);
    assert.match(started.token, /^[0-9a-f]{64}$/u);
    assert.equal(t.sessions.startTurn('dlv_1', 3_000), null, 'once');
    assert.deepEqual(t.sessions.turnForToken(started.token), { sessionId: session.id, turnId: 'dlv_1' });
    assert.equal(t.sessions.turnForToken(undefined), null);
    // One character off (never the same one: a token ending in 0 made this pass by chance one time in sixteen).
    assert.equal(
      t.sessions.turnForToken(`${started.token.slice(0, 63)}${started.token.endsWith('0') ? '1' : '0'}`),
      null,
    );
    const stored = JSON.stringify(t.store.database.prepare('SELECT * FROM native_turns').all());
    assert.ok(!stored.includes(started.token), 'the token itself is never stored');
    for (const id of ['dlv_2', 'dlv_3', 'dlv_4', 'dlv_5', 'dlv_6']) assert.ok(record(id) !== null, id);
    assert.equal(record('dlv_7'), null, 'a sixth waiting item goes to Waiting for you');
    assert.equal(t.sessions.startTurn('dlv_2', 3_500), null, 'one turn at a time in a session');
    t.sessions.turnEnded(
      'dlv_1',
      {
        outcome: 'completed',
        reason: null,
        reported: 'done',
        changed: [{ path: 'src/a.ts', change: 'changed', kind: 'other' }],
        denials: [],
        transcript: 'h',
        walk: null,
      },
      4_000,
    );
    assert.equal(t.sessions.turnForToken(started.token), null, 'spent with its turn');
    assert.deepEqual(t.sessions.turn('dlv_1')?.changed, [{ path: 'src/a.ts', change: 'changed', kind: 'other' }]);
    assert.equal(t.sessions.session(session.id)?.transcript, 'h');
    assert.ok(t.sessions.handOver(session.id, 5_000));
    assert.equal(t.sessions.startTurn('dlv_2', 5_500), null, 'never a turn after the handover');
    assert.deepEqual(
      t.sessions
        .candidates({
          ruleId: 'client-asks',
          ruleVersion: 3,
          workspace: 'acme',
          runId: NEW.runId,
          threadKey: null,
          senderHash: null,
          senderVerified: false,
        })
        .map((s) => s.state),
      ['handed-over'],
    );
  } finally {
    await t.close();
  }
});

test('the limits hold a turn: at once, per workflow and per Mac an hour, and from one sender', {
  skip: WINDOWS_SKIP,
}, async () => {
  const t = await opened();
  try {
    setLimits(t.store, {
      native_turns_per_sender_hour: 1,
      native_turns_per_workflow_hour: 2,
      native_turns_per_hour: 3,
      native_turns_at_once: 1,
    });
    let n = 0;
    const turnIn = (ruleId: string, senderHash: string | null) => {
      n += 1;
      const session = t.sessions.recordSession(
        { ...NEW, runId: `wfr_${String(n).padStart(26, '0')}`, ruleId, worktree: `/example/w/${n}` },
        0,
      );
      t.sessions.sessionReady(session.id, { walkAll: 'w', walkGuarded: 'g', instructions: 'i' }, 0);
      t.sessions.recordTurn(
        {
          deliveryId: `dlv_${n}`,
          sessionId: session.id,
          runId: session.runId,
          stepId: 'd',
          ruleId,
          senderHash,
          report: null,
        },
        0,
      );
      return `dlv_${n}`;
    };
    const end = (id: string) =>
      t.sessions.turnEnded(
        id,
        { outcome: 'completed', reason: null, reported: null, changed: [], denials: [], transcript: null, walk: null },
        0,
      );
    const a = turnIn('client-asks', 'a'.repeat(64));
    assert.ok(t.sessions.startTurn(a, 1_000));
    assert.deepEqual(t.sessions.turnLimit('client-asks', null, 1_100), { ok: false, limit: 'at-once', until: null });
    end(a);
    assert.deepEqual(t.sessions.turnLimit('client-asks', 'a'.repeat(64), 1_200), {
      ok: false,
      limit: 'sender-hour',
      until: 3_601_000,
    });
    const b = turnIn('client-asks', 'b'.repeat(64));
    assert.ok(t.sessions.startTurn(b, 2_000));
    end(b);
    assert.deepEqual(t.sessions.turnLimit('client-asks', 'c'.repeat(64), 2_100), {
      ok: false,
      limit: 'workflow-hour',
      until: 3_601_000,
    });
    const c = turnIn('other-flow', null);
    assert.ok(t.sessions.startTurn(c, 3_000));
    end(c);
    assert.deepEqual(t.sessions.turnLimit('third-flow', null, 3_100), {
      ok: false,
      limit: 'mac-hour',
      until: 3_601_000,
    });
    assert.deepEqual(t.sessions.turnLimit('third-flow', 'd'.repeat(64), 3_602_000), { ok: true }, 'the window frees');
    // No readable sender is one sender among them (review, low): c's turn holds the next until its hour is up.
    assert.deepEqual(t.sessions.turnLimit('third-flow', null, 3_602_000), {
      ok: false,
      limit: 'sender-hour',
      until: 3_603_000,
    });
  } finally {
    await t.close();
  }
});

test('a summary that matches a secret pattern is held until released or dropped; the restart check stops running turns', {
  skip: WINDOWS_SKIP,
}, async () => {
  const t = await opened();
  try {
    const run = NEW.runId;
    assert.equal(t.sessions.summaryGate(run, 'close-issue', 'Quoted 3 items.', 1), 'send');
    const leaked = `the key is ${'gh'}${'p_'}${'Q'.repeat(30)}`;
    assert.equal(t.sessions.summaryGate(run, 'close-issue', leaked, 2), 'held');
    assert.equal(t.sessions.summaryGate(run, 'close-issue', leaked, 3), 'held');
    assert.ok(t.sessions.settleSummary(run, 'close-issue', 'released', 4));
    assert.equal(t.sessions.summaryGate(run, 'close-issue', leaked, 5), 'send');
    assert.equal(t.sessions.summaryGate(run, 'comment', leaked, 6), 'held');
    assert.ok(t.sessions.settleSummary(run, 'comment', 'dropped', 7));
    assert.equal(t.sessions.summaryGate(run, 'comment', leaked, 8), 'dropped');
    assert.equal(t.sessions.settleSummary(run, 'comment', 'released', 9), false, 'settled once');

    const session = t.sessions.recordSession(NEW, 0);
    t.sessions.sessionReady(session.id, { walkAll: 'w', walkGuarded: 'g', instructions: 'i' }, 0);
    t.sessions.recordTurn(
      {
        deliveryId: 'dlv_r',
        sessionId: session.id,
        runId: run,
        stepId: 'd',
        ruleId: 'client-asks',
        senderHash: null,
        report: null,
      },
      0,
    );
    const started = t.sessions.startTurn('dlv_r', 10);
    assert.ok(started);
    const ended: string[] = [];
    assert.equal(
      await t.sessions.restartCheck(20, { end: async (marker) => void ended.push(marker) as unknown as number }),
      1,
    );
    assert.deepEqual(ended, [started.turn.marker]);
    assert.equal(t.sessions.turn('dlv_r')?.reason, 'SERVICE_RESTARTED');
    assert.equal(t.sessions.turn('dlv_r')?.outcome, 'stopped');
    assert.equal(t.sessions.turnForToken(started.token), null);
  } finally {
    await t.close();
  }
});

test('messages with no readable sender share one sender’s limit; a turn’s deadline is the limit when it starts (low)', {
  skip: WINDOWS_SKIP,
}, async () => {
  const t = await opened();
  try {
    const session = t.sessions.recordSession({ ...NEW, senderHash: null, senderVerified: false }, 1_000);
    t.sessions.sessionReady(session.id, { walkAll: 'w', walkGuarded: 'g', instructions: 'i' }, 1_000);
    const end = {
      outcome: 'completed' as const,
      reason: null,
      reported: null,
      changed: [],
      denials: [],
      transcript: 'h',
      walk: null,
    };
    for (const [n, at] of [
      [1, 2_000],
      [2, 3_000],
      [3, 4_000],
    ] as const) {
      const id = `dlv_u${n}`;
      t.sessions.recordTurn(
        {
          deliveryId: id,
          sessionId: session.id,
          runId: NEW.runId,
          stepId: 'give',
          ruleId: NEW.ruleId,
          senderHash: null,
          report: null,
        },
        at,
      );
      assert.ok(t.sessions.startTurn(id, at), id);
      t.sessions.turnEnded(id, end, at + 1);
    }
    assert.deepEqual(t.sessions.turnLimit(NEW.ruleId, null, 5_000), {
      ok: false,
      limit: 'sender-hour',
      until: 2_000 + 3_600_000,
    });
    // Recorded under a 20-minute limit, started once it is 5: its deadline is 5 minutes.
    t.sessions.setSettings({ limits: { turnsPerSenderHour: 10 } }, 5_000);
    t.sessions.recordTurn(
      {
        deliveryId: 'dlv_d',
        sessionId: session.id,
        runId: NEW.runId,
        stepId: 'give',
        ruleId: NEW.ruleId,
        senderHash: null,
        report: null,
      },
      5_000,
    );
    assert.equal(t.sessions.turn('dlv_d')?.deadlineMs, 1_200_000);
    t.sessions.setSettings({ limits: { turnMinutes: 5 } }, 5_500);
    const started = t.sessions.startTurn('dlv_d', 6_000);
    assert.equal(started?.turn.deadlineMs, 300_000);
  } finally {
    await t.close();
  }
});

test('a turn that did not complete keeps no reported word, nor one an ending of authority stopped (M3)', {
  skip: WINDOWS_SKIP,
}, async () => {
  const t = await opened();
  try {
    const session = t.sessions.recordSession(NEW, 1_000);
    t.sessions.sessionReady(session.id, { walkAll: 'w', walkGuarded: 'g', instructions: 'i' }, 1_000);
    const end = (outcome: 'completed' | 'failed' | 'stopped', reason: 'GUARDED_FILE_CHANGED' | null) => ({
      outcome,
      reason,
      reported: 'done',
      changed: [],
      denials: [],
      transcript: 'h',
      walk: null,
    });
    const run = (deliveryId: string, at: number) => {
      t.sessions.recordTurn(
        {
          deliveryId,
          sessionId: session.id,
          runId: NEW.runId,
          stepId: 'deliver',
          ruleId: 'client-asks',
          senderHash: NEW.senderHash,
          report: ['done'],
        },
        at,
      );
      assert.ok(t.sessions.startTurn(deliveryId, at + 1), deliveryId);
    };
    run('dlv_1', 2_000);
    t.sessions.turnEnded('dlv_1', end('failed', 'GUARDED_FILE_CHANGED'), 2_100);
    assert.equal(t.sessions.turn('dlv_1')?.outcome, 'failed');
    assert.equal(t.sessions.turn('dlv_1')?.reported, null, 'a failed turn reports nothing');
    // An ending of authority asked it to stop (H1): it ended stopped, and what it reported is not kept either.
    run('dlv_2', 3_000);
    t.store.database.prepare("UPDATE native_turns SET reason = 'DISABLED_ALL' WHERE id = 'dlv_2'").run();
    t.sessions.turnEnded('dlv_2', end('completed', null), 3_100);
    assert.equal(t.sessions.turn('dlv_2')?.outcome, 'stopped');
    assert.equal(t.sessions.turn('dlv_2')?.reported, null);
    run('dlv_3', 4_000);
    t.sessions.turnEnded('dlv_3', end('completed', null), 4_100);
    assert.equal(t.sessions.turn('dlv_3')?.reported, 'done', 'a completed turn keeps its word');
  } finally {
    await t.close();
  }
});
