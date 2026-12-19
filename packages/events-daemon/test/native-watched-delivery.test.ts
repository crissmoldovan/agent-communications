import assert from 'node:assert/strict';
import { chmod, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { assertLoopbackSeal } from '../../../test/helpers/loopback-seal-preload.mjs';
import { flowSessionRoute } from '../src/runtime/session-dispatcher.ts';
import { openEventDatabase } from '../src/store/database.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';

assertLoopbackSeal();

/*
 * A flow's delivery to the session its Find chose (native sessions design 2026-11-21 §5.3): Agent Comms' own started
 * sessions take it in their own lane; a session the person runs — `watched`, named by its Claude Code id like a started
 * one — takes it only through the lane bound to it, or waits for the person. Before this (review, low), any such id was
 * taken for a started session and the delivery ended SESSION_GONE. Made-up ids and folders.
 */

const PERSON = '4f2a91c0-1111-4222-8333-444455556666';

test('a watched session by its Claude Code id goes to its lane, or waits for the person; a started one to its own', {
  skip: WINDOWS_SKIP,
}, async () => {
  const root = await shortTempDir('aev-nwatch-');
  await chmod(root, 0o700);
  const store = await openEventDatabase({ stateDir: join(root, 'state') });
  try {
    const db = store.database;
    assert.deepEqual(flowSessionRoute(db, { sessionId: PERSON, occurredAt: 10, started: true }), { kind: 'native' });
    assert.deepEqual(
      flowSessionRoute(db, { sessionId: PERSON, occurredAt: 10, started: false }),
      { kind: 'queue' },
      'no lane bound to it: Waiting for you',
    );
    db.prepare(
      "INSERT INTO lane_bindings (lane, binding_id, session_id, folder, since) VALUES ('david', 'bind_1', ?, '/example/jo/work/acme', 20)",
    ).run(PERSON);
    assert.deepEqual(
      flowSessionRoute(db, { sessionId: PERSON, occurredAt: 10, started: false }),
      { kind: 'queue' },
      'a match from before the binding is not the lane’s (routing B3)',
    );
    assert.deepEqual(flowSessionRoute(db, { sessionId: PERSON, occurredAt: 30, started: false }), {
      kind: 'lane',
      lane: 'david',
      folder: '/example/jo/work/acme',
    });
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});
