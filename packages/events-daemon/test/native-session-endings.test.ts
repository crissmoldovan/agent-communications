import assert from 'node:assert/strict';
import { chmod, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { assertLoopbackSeal } from '../../../test/helpers/loopback-seal-preload.mjs';
import { EventLifecycle } from '../src/runtime/lifecycle.ts';
import { NativeSessionService } from '../src/runtime/native-session-service.ts';
import { NativeSessionStore } from '../src/runtime/native-sessions.ts';
import { type NativeTurnAnswer, NativeTurns } from '../src/runtime/native-turns.ts';
import type { ProjectionCipher } from '../src/runtime/projections.ts';
import { purgeRevokedRuleWork } from '../src/runtime/replacements.ts';
import { cancelRunsInTransaction } from '../src/runtime/workflow/runs.ts';
import { type EventDatabase, openEventDatabase } from '../src/store/database.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';
import { seedRun } from './support/workflow-event-rows.ts';

assertLoopbackSeal();

/*
 * An ending of authority reaches a started session's turns (native sessions design 2026-11-21 §7.8, §7.9; security
 * review H1): `disable-all` turns Start sessions off, ends every waiting turn and drops its sealed item, and stops every
 * running one; a workflow's version revoked, or a run cancelled, does the same for what it reaches; and before every
 * turn the event service is switched on, the delivering run is live and the session's version is still the active one.
 * No program runs: the turns are stand-ins.
 */

const PLAIN: ProjectionCipher = {
  encrypt: async (_location: unknown, plaintext: Uint8Array) => Buffer.from(plaintext),
  decrypt: async (_location: unknown, stored: unknown) => Buffer.from(stored as Uint8Array),
} as unknown as ProjectionCipher;

interface Rig {
  readonly store: EventDatabase;
  readonly sessions: NativeSessionStore;
  readonly run: string;
  readonly session: string;
}

async function withRig(work: (rig: Rig) => Promise<void>): Promise<void> {
  const root = await shortTempDir('aev-nend-');
  await chmod(root, 0o700);
  const store = await openEventDatabase({ stateDir: join(root, 'state') });
  try {
    const db = store.database;
    db.prepare('UPDATE event_settings SET enabled = 1 WHERE singleton = 1').run();
    db.prepare('UPDATE workflow_settings SET native_sessions_on = 1 WHERE singleton = 1').run();
    db.prepare(
      "INSERT INTO active_versions (kind, object_id, version, current_cutover_id, activated_at) VALUES ('rule', 'client-asks', 1, NULL, 1)",
    ).run();
    const run = seedRun(db, { ruleId: 'client-asks', ruleVersion: 1, accountId: 'acme/gmail', now: 1 });
    const sessions = new NativeSessionStore(store, PLAIN);
    const made = sessions.recordSession(
      {
        runId: run,
        stepId: 'start',
        ruleId: 'client-asks',
        ruleVersion: 1,
        accountId: 'acme/gmail',
        workspace: 'acme',
        projectId: 'acme-site',
        checkout: '/example/jo/work/acme-site',
        worktree: '/example/jo/work/acme-site-wt/ns-1',
        worktreeKind: 'detached',
        mode: 'plan',
        threadKey: null,
        senderHash: null,
        senderVerified: false,
      },
      1,
    );
    sessions.sessionReady(made.id, { walkAll: 'w', walkGuarded: 'g', instructions: 'i' }, 1);
    await work({ store, sessions, run, session: made.id });
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
}

/** A turn recorded for the rig's session, its item in the lane, waiting. */
async function waitingTurn(r: Rig, id: string, run: string = r.run): Promise<string> {
  const turn = r.sessions.recordTurn(
    {
      deliveryId: id,
      sessionId: r.session,
      runId: run,
      stepId: 'give',
      ruleId: 'client-asks',
      senderHash: null,
      report: null,
    },
    2,
  );
  assert.ok(turn);
  await r.sessions.putItem(
    { sessionId: r.session, turnId: id, content: { item: '<untrusted-content>x</untrusted-content>', prompt: 'p' } },
    2,
  );
  return id;
}

const itemCount = (r: Rig, turn: string): number =>
  (
    r.store.database.prepare('SELECT COUNT(*) AS n FROM native_session_items WHERE turn_id = ?').get(turn) as {
      n: number;
    }
  ).n;

test('disable-all: Start sessions off, a waiting turn ended and its item gone, and the pump starts nothing', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withRig(async (r) => {
    await waitingTurn(r, 'dlv_1');
    const status = await new EventLifecycle(r.store).disableAll();
    assert.equal(status.enabled, false);
    assert.equal(r.sessions.settings().on, false, 'Start sessions goes off with it');
    const turn = r.sessions.turn('dlv_1');
    assert.equal(turn?.state, 'ended');
    assert.equal(turn?.outcome, 'stopped');
    assert.equal(turn?.reason, 'DISABLED_ALL');
    assert.equal(itemCount(r, 'dlv_1'), 0, 'its sealed item is dropped');
    // Even were Start sessions on again, the event service is off: the pump starts nothing.
    r.sessions.setSettings({ on: true }, 3);
    await waitingTurn(r, 'dlv_2');
    const ran: string[] = [];
    const service = new NativeSessionService({
      sessions: r.sessions,
      now: () => 10,
      over: () => undefined,
      turns: {
        async runRecorded(id) {
          ran.push(id);
          return { kind: 'refused', turn: id, reason: 'X' };
        },
      },
    });
    service.kick();
    await new Promise((done) => setTimeout(done, 100));
    service.close();
    assert.deepEqual(ran, [], 'no turn ran after disable-all');
  });
});

test('disable-all stops a running turn: its token is spent at once and the watch aborts it', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withRig(async (r) => {
    await waitingTurn(r, 'dlv_1');
    let token = '';
    let aborted: () => void = () => undefined;
    const stopped = new Promise<void>((done) => {
      aborted = done;
    });
    const started = new Promise<void>((ready) => {
      const service = new NativeSessionService({
        sessions: r.sessions,
        now: () => 10,
        over: () => undefined,
        watchMs: 20,
        turns: {
          async runRecorded(id, _prompt, signal): Promise<NativeTurnAnswer> {
            const begun = r.sessions.startTurn(id, 10);
            assert.ok(begun);
            token = begun.token;
            ready();
            await new Promise<void>((done) => signal?.addEventListener('abort', () => done(), { once: true }));
            aborted();
            const end = {
              outcome: 'stopped' as const,
              reason: 'STOPPED_BY_YOU' as const,
              reported: null,
              changed: [],
              denials: [],
              transcript: null,
              walk: null,
            };
            r.sessions.turnEnded(id, end, 11);
            service.close();
            return { kind: 'refused', turn: id, reason: 'STOPPED_BY_YOU' };
          },
        },
      });
      service.kick();
    });
    await started;
    assert.deepEqual(r.sessions.turnForToken(token), { sessionId: r.session, turnId: 'dlv_1' });
    // Not the owner's immediate stopAll: the watch alone must find it.
    await new EventLifecycle(r.store).disableAll();
    assert.equal(r.sessions.turnForToken(token), null, 'the token is spent in the transaction');
    assert.equal(itemCount(r, 'dlv_1'), 0);
    await Promise.race([
      stopped,
      new Promise((_, refuse) => setTimeout(() => refuse(new Error('the watch did not stop it')), 2_000)),
    ]);
    const turn = r.sessions.turn('dlv_1');
    assert.equal(turn?.state, 'ended');
    assert.equal(turn?.outcome, 'stopped');
    assert.equal(turn?.reason, 'DISABLED_ALL', 'the ending of authority is why it stopped');
  });
});

test('a turn whose Stop was already given and still runs is ended by its marker, not only by its signal (H1)', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withRig(async (r) => {
    await waitingTurn(r, 'dlv_1');
    let marker = '';
    const ended: { marker: string; graceMs: number }[] = [];
    let processGone: () => void = () => undefined;
    const gone = new Promise<void>((done) => {
      processGone = done;
    });
    let service: NativeSessionService | undefined;
    const started = new Promise<void>((ready) => {
      service = new NativeSessionService({
        sessions: r.sessions,
        now: () => 10,
        over: () => undefined,
        watchMs: 20,
        graceMs: 50,
        // The turn's processes, found by its marker: ending them is what ends this stand-in turn.
        endMarked: async (found, graceMs) => {
          ended.push({ marker: found, graceMs });
          processGone();
          return 1;
        },
        turns: {
          // A turn that missed its Stop: it never listens to the signal, as one did when the Stop landed while it was
          // being prepared. Only its processes ending ends it.
          async runRecorded(id): Promise<NativeTurnAnswer> {
            const begun = r.sessions.startTurn(id, 10);
            assert.ok(begun);
            marker = begun.turn.marker;
            ready();
            await gone;
            r.sessions.turnEnded(
              id,
              {
                outcome: 'stopped',
                reason: 'STOPPED_BY_YOU',
                reported: null,
                changed: [],
                denials: [],
                transcript: null,
                walk: null,
              },
              11,
            );
            return { kind: 'refused', turn: id, reason: 'STOPPED_BY_YOU' };
          },
        },
      });
      service.kick();
    });
    await started;
    // disable-all, and the owner's own stopAll at once: the signal is aborted before the watch looks.
    await new EventLifecycle(r.store).disableAll();
    assert.equal(service?.stopAll(), 1);
    await Promise.race([
      gone,
      new Promise((_, refuse) => setTimeout(() => refuse(new Error('the watch did not end it by its marker')), 2_000)),
    ]);
    service?.close();
    assert.equal(ended[0]?.marker, marker, 'by the turn’s own marker');
    assert.equal(ended[0]?.graceMs, 50);
    assert.equal(r.sessions.turn('dlv_1')?.state, 'ended');
    assert.equal(r.sessions.turn('dlv_1')?.reason, 'DISABLED_ALL');
  });
});

test('a run cancelled ends the turns it delivered; a version revoked ends every turn of its sessions', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withRig(async (r) => {
    await waitingTurn(r, 'dlv_1');
    r.store.immediate(() =>
      cancelRunsInTransaction(r.store.database, { ruleId: 'client-asks', versions: [1] }, 'CANCELLED_BY_PERSON', 5),
    );
    assert.equal(r.sessions.turn('dlv_1')?.reason, 'CANCELLED_BY_PERSON');
    assert.equal(r.sessions.turn('dlv_1')?.state, 'ended');
    assert.equal(itemCount(r, 'dlv_1'), 0);
  });
  await withRig(async (r) => {
    // A later run's turn to the session: revoking the version the session was started under ends it too.
    const later = seedRun(r.store.database, { ruleId: 'client-asks', ruleVersion: 1, accountId: 'acme/gmail', now: 3 });
    await waitingTurn(r, 'dlv_2', later);
    await waitingTurn(r, 'dlv_3', later);
    assert.ok(r.sessions.startTurn('dlv_2', 4));
    r.store.immediate(() => purgeRevokedRuleWork(r.store.database, 'client-asks', [1], 6));
    assert.equal(r.sessions.turn('dlv_3')?.state, 'ended');
    assert.equal(r.sessions.turn('dlv_3')?.reason, 'AUTHORIZATION_REVOKED');
    assert.equal(r.sessions.turn('dlv_2')?.state, 'running', 'its row ends when its process has');
    assert.deepEqual(r.sessions.stopsAsked(), [r.session], 'and its stop is asked');
  });
});

test('before every turn: the event service on, the delivering run live, the session’s version the active one', {
  skip: WINDOWS_SKIP,
}, async () => {
  const turnsOf = (r: Rig) =>
    new NativeTurns({
      sessions: r.sessions,
      runner: {
        async turn() {
          throw new Error('no turn may run');
        },
      },
      place: { runtimeRoot: '/nonexistent', server: { command: '/nonexistent', args: [] } },
      home: '/example/jo',
      sessionRoots: async () => ['/example/jo/work'],
      keptOutFolders: async () => [],
      projectNow: () => ({
        tenant: 'acme',
        checkouts: ['/example/jo/work/acme-site'],
        worktreeRoot: '/example/jo/work/acme-site-wt',
      }),
      aiAccountEnabled: () => true,
      authority: (id) => r.sessions.authority(id),
      memoryFolder: () => null,
      now: () => 10,
    });
  const ask = (id: string, run: string) => ({
    deliveryId: id,
    runId: run,
    stepId: 'give',
    prompt: 'p',
    report: null,
    senderHash: null,
  });
  await withRig(async (r) => {
    r.store.database.prepare('UPDATE event_settings SET enabled = 0 WHERE singleton = 1').run();
    assert.deepEqual(await turnsOf(r).deliver(r.session, ask('dlv_1', r.run)), {
      kind: 'refused',
      turn: 'dlv_1',
      reason: 'EVENTS_OFF',
    });
  });
  await withRig(async (r) => {
    r.store.database.prepare("UPDATE workflow_runs SET state = 'done' WHERE id = ?").run(r.run);
    const answer = await turnsOf(r).deliver(r.session, ask('dlv_1', r.run));
    assert.equal(answer.kind === 'refused' && answer.reason, 'RUN_ENDED');
  });
  await withRig(async (r) => {
    r.store.database.prepare("UPDATE active_versions SET version = 2 WHERE object_id = 'client-asks'").run();
    const answer = await turnsOf(r).deliver(r.session, ask('dlv_1', r.run));
    assert.equal(answer.kind === 'refused' && answer.reason, 'VERSION_NOT_ACTIVE');
    assert.equal(r.sessions.turn('dlv_1')?.state, 'ended', 'the refused turn never starts later');
  });
});
