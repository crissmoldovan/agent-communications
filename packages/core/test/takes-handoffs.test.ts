import assert from 'node:assert/strict';
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  TAKE_HANDOFF_MS,
  TAKE_LEASE_MS,
  TAKE_OFFER_MS,
  type TakeAct,
  type TakeHolder,
  type TakeMessage,
  TakeStore,
  type TakeUnmatched,
  type TakeWindow,
} from '../src/takes.ts';
import { tempDir } from './helpers/temp.ts';

/*
 * Hand-offs (design 2026-11-06-workspaces WS36): a workflow handed a message to a session, and that counts as the session
 * working on it until the work is done, with a cap of 24 hours. It is a record of its own beside the take, in
 * `<takes>/handoffs/<accountId>/`: it refuses nobody, it never writes `taken`, and only `workingOn` reads it. Every test
 * runs against a temporary state folder, synthetic ids and synthetic sessions.
 */

const ACME = 'acc_AAAAAAAAAAAAAAAA';
const NORTHWIND = 'ibx_BBBBBBBBBBBBBBBB';
const MESSAGE: TakeMessage = { channel: 'slack', accountId: ACME, id: 'C0123/1729936800.000100', thread: null };
const MAIL: TakeMessage = { channel: 'gmail', accountId: NORTHWIND, id: '18c0a1b2c3d4e5f6', thread: null };
const ACT: TakeAct = { account: 'acme/slack', shown: MESSAGE.id, act: 'slack.react', takeWith: 'slack_take' };
const SESSION_ID = '25f971a3-0c69-44e3-971c-3a4656afa986';

function holder(over: Partial<TakeHolder> = {}): TakeHolder {
  return {
    key: 'aaaaaaaaaaaaaaaa',
    grouped: true,
    process: 'a1a1a1a1a1a1',
    sessionId: SESSION_ID,
    parent: { pid: 4242, startedAt: 'Mon Oct 26 10:00:00 2026', name: 'claude' },
    folder: '/example/home/work/acme-site',
    client: { name: 'claude-code', version: '2.1.0' },
    ...over,
  };
}

const DAVID = holder();
const BOB = holder({
  key: 'bbbbbbbbbbbbbbbb',
  process: 'b2b2b2b2b2b2',
  sessionId: 'f9423d69-c1d7-45a2-a979-a4343c34477f',
});
const UNMATCHED: TakeUnmatched = { unmatched: true, marker: 'CLAUDECODE' };
const TO_DAVID: TakeWindow = {
  sessionId: SESSION_ID,
  key: null,
  parent: null,
  folder: '/example/home/work/acme-site',
  client: null,
};
const TO_BOB: TakeWindow = { ...TO_DAVID, sessionId: BOB.sessionId };

function storeAt() {
  let now = Date.parse('2026-11-06T10:00:00.000Z');
  const dir = tempDir('comms-take-handoffs-');
  const store = new TakeStore(dir, {
    now: () => new Date(now),
    running: () => true,
    probe: async () => null,
    pinLive: async () => false,
    platform: process.platform === 'win32' ? 'linux' : process.platform,
  });
  return {
    dir,
    store,
    now: () => now,
    advance(ms: number) {
      now += ms;
    },
  };
}

test('WS36: a hand-off is a record of its own, in <takes>/handoffs/<accountId>/, owner-only', async () => {
  const { store, dir, now } = storeAt();
  await store.recordHandOff({ message: MESSAGE, to: TO_DAVID, at: now() });
  const folder = join(dir, 'takes', 'handoffs', ACME);
  const files = await readdir(folder);
  assert.equal(files.filter((name) => name.endsWith('.json')).length, 1);
  const [file] = files.filter((name) => name.endsWith('.json'));
  assert.match(file as string, /^[0-9a-f]{64}\.json$/u);
  if (process.platform !== 'win32') {
    assert.equal((await stat(join(folder, file as string))).mode & 0o777, 0o600);
    assert.equal((await stat(folder)).mode & 0o777, 0o700);
  }
});

test('WS36: workingOn says what is handed to this session, by its Claude Code session id', async () => {
  const { store, now } = storeAt();
  assert.deepEqual(await store.workingOn(DAVID), [], 'nothing yet: no folder at all');
  await store.recordHandOff({ message: MESSAGE, to: TO_DAVID, at: now() });
  assert.deepEqual(await store.workingOn(DAVID), [{ accountId: ACME, id: MESSAGE.id, how: 'handed' }]);
  assert.deepEqual(await store.workingOn(BOB), [], 'another session was handed nothing');
});

test('WS36: a window bound by its key alone is matched by its key, as an offer is', async () => {
  const { store, now } = storeAt();
  await store.recordHandOff({
    message: MESSAGE,
    to: { sessionId: null, key: DAVID.key, parent: null, folder: null, client: null },
    at: now(),
  });
  assert.equal((await store.workingOn(holder({ sessionId: null }))).length, 1);
  // A key of a process's own, with no agent window, matches nobody's hand-off.
  assert.deepEqual(await store.workingOn(holder({ sessionId: null, grouped: false })), []);
});

test('WS36: it refuses nobody, and the record stays as it was', async () => {
  const { store, now } = storeAt();
  await store.recordHandOff({ message: MESSAGE, to: TO_DAVID, at: now() });
  assert.equal(await store.read(MESSAGE), null, 'no take record is written for it');
  // Another session's gate passes, required off and a take of its own.
  assert.deepEqual(await store.gate(MESSAGE, BOB, ACT, { required: false }), { held: false, line: null });
  const taken = await store.take(MESSAGE, BOB);
  assert.equal(taken.record.state, 'taken', 'and the other session may take it');
  assert.equal(taken.changed, true);
});

test('WS36: it never writes taken, and never moves a take', async () => {
  const { store, now } = storeAt();
  await store.take(MESSAGE, BOB);
  const before = await store.read(MESSAGE);
  await store.recordHandOff({ message: MESSAGE, to: TO_DAVID, at: now() });
  assert.deepEqual(await store.read(MESSAGE), before, 'the record is byte for byte as it was');
  assert.deepEqual(await store.workingOn(DAVID), [{ accountId: ACME, id: MESSAGE.id, how: 'handed' }]);
});

test('WS36: workingOn reads across accounts: taken, offered and handed', async () => {
  const { store, now } = storeAt();
  await store.take(MESSAGE, DAVID);
  await store.offer(MAIL, TO_DAVID, { rule: 'r', delivery: 'd1' }, null);
  const third: TakeMessage = { ...MAIL, id: '18c0a1b2c3d4e5f7' };
  await store.recordHandOff({ message: third, to: TO_DAVID, at: now() });
  assert.deepEqual(await store.workingOn(DAVID), [
    { accountId: ACME, id: MESSAGE.id, how: 'taken' },
    { accountId: NORTHWIND, id: MAIL.id, how: 'offered' },
    { accountId: NORTHWIND, id: third.id, how: 'handed' },
  ]);
});

test('WS36: a message both taken and handed is listed once, as taken', async () => {
  const { store, now } = storeAt();
  await store.recordHandOff({ message: MESSAGE, to: TO_DAVID, at: now() });
  await store.take(MESSAGE, DAVID);
  assert.deepEqual(await store.workingOn(DAVID), [{ accountId: ACME, id: MESSAGE.id, how: 'taken' }]);
});

test('WS36: a done or lapsed take does not count', async () => {
  const { store, advance } = storeAt();
  await store.take(MESSAGE, DAVID);
  await store.finish(MESSAGE, DAVID, undefined, ACT);
  assert.deepEqual(await store.workingOn(DAVID), [], 'done');
  await store.take(MAIL, DAVID);
  assert.equal((await store.workingOn(DAVID)).length, 1);
  advance(TAKE_LEASE_MS + 1);
  assert.deepEqual(await store.workingOn(DAVID), [], 'lapsed: its lease ran out');
});

test('WS36: a lapsed offer does not count', async () => {
  const { store, advance, now } = storeAt();
  await store.offer(MESSAGE, TO_DAVID, { rule: 'r', delivery: 'd1' }, new Date(now() + TAKE_OFFER_MS).toISOString());
  assert.equal((await store.workingOn(DAVID)).length, 1);
  advance(TAKE_OFFER_MS + 1);
  assert.deepEqual(await store.workingOn(DAVID), []);
});

test('WS36: another session’s take is not this session’s, and neither is an offer to another', async () => {
  const { store } = storeAt();
  await store.take(MESSAGE, BOB);
  await store.offer(MAIL, { ...TO_DAVID, sessionId: BOB.sessionId }, { rule: 'r', delivery: 'd1' }, null);
  assert.deepEqual(await store.workingOn(DAVID), []);
});

test('WS36: endHandOff ends this session’s; ending one that is not there is no error', async () => {
  const { store, now } = storeAt();
  const david = { sessionId: DAVID.sessionId, key: null };
  await store.endHandOff(MESSAGE, david);
  await store.recordHandOff({ message: MESSAGE, to: TO_DAVID, at: now() });
  await store.endHandOff(MESSAGE, { sessionId: BOB.sessionId, key: BOB.key });
  assert.equal((await store.workingOn(DAVID)).length, 1, 'another session’s end is not this one’s');
  await store.endHandOff(MESSAGE, david);
  assert.deepEqual(await store.workingOn(DAVID), []);
});

test('F3: one message handed to two sessions: each ends its own, and the other’s stands', async () => {
  const { store, now } = storeAt();
  await store.recordHandOff({ message: MESSAGE, to: TO_DAVID, at: now() });
  await store.recordHandOff({ message: MESSAGE, to: TO_BOB, at: now() });
  const handed = [{ accountId: ACME, id: MESSAGE.id, how: 'handed' }];
  // David takes it and marks it done: his alone. Bob was handed it too, and is still working on it.
  await store.take(MESSAGE, DAVID);
  await store.finish(MESSAGE, DAVID, undefined, ACT);
  assert.deepEqual(await store.workingOn(DAVID), []);
  assert.deepEqual(await store.workingOn(BOB), handed, 'done by one is not done by the other');
});

test('F3: a hand-back ends the session’s own only', async () => {
  const { store, now } = storeAt();
  await store.recordHandOff({ message: MESSAGE, to: TO_DAVID, at: now() });
  await store.recordHandOff({ message: MESSAGE, to: TO_BOB, at: now() });
  await store.take(MESSAGE, BOB);
  await store.handBack(MESSAGE, BOB, 'not-mine', undefined, ACT);
  assert.deepEqual(await store.workingOn(BOB), []);
  assert.deepEqual(await store.workingOn(DAVID), [{ accountId: ACME, id: MESSAGE.id, how: 'handed' }]);
});

test('F3: the 24-hour cap applies per entry', async () => {
  const { store, now, advance } = storeAt();
  await store.recordHandOff({ message: MESSAGE, to: TO_DAVID, at: now() });
  advance(TAKE_HANDOFF_MS - 1000);
  await store.recordHandOff({ message: MESSAGE, to: TO_BOB, at: now() });
  advance(2000);
  assert.deepEqual(await store.workingOn(DAVID), [], 'David’s ran out');
  assert.equal((await store.workingOn(BOB)).length, 1, 'Bob’s has most of a day left');
});

test('WS36: it ends when the take is done', async () => {
  const { store, now } = storeAt();
  await store.recordHandOff({ message: MESSAGE, to: TO_DAVID, at: now() });
  await store.take(MESSAGE, DAVID);
  await store.finish(MESSAGE, DAVID, undefined, ACT);
  assert.deepEqual(await store.workingOn(DAVID), []);
});

test('WS36: it ends when the take is handed back', async () => {
  const { store, now } = storeAt();
  await store.recordHandOff({ message: MESSAGE, to: TO_DAVID, at: now() });
  await store.take(MESSAGE, DAVID);
  await store.handBack(MESSAGE, DAVID, 'not-mine', undefined, ACT);
  assert.deepEqual(await store.workingOn(DAVID), []);
});

test('WS36: a lease that lapses leaves the hand-off: it lasts past the take', async () => {
  const { store, now, advance } = storeAt();
  await store.recordHandOff({ message: MESSAGE, to: TO_DAVID, at: now() });
  await store.take(MESSAGE, DAVID);
  advance(TAKE_LEASE_MS + 1);
  assert.deepEqual(await store.workingOn(DAVID), [{ accountId: ACME, id: MESSAGE.id, how: 'handed' }]);
});

test('WS36: it ends after 24 hours, on the store’s clock', async () => {
  const { store, now, advance } = storeAt();
  assert.equal(TAKE_HANDOFF_MS, 24 * 60 * 60 * 1000);
  await store.recordHandOff({ message: MESSAGE, to: TO_DAVID, at: now() });
  advance(TAKE_HANDOFF_MS - 1);
  assert.equal((await store.workingOn(DAVID)).length, 1, 'still counts a moment before');
  advance(1);
  assert.deepEqual(await store.workingOn(DAVID), [], 'over at the cap');
});

test('WS36: handed again, it counts from then; two sessions are handed one message each their own', async () => {
  const { store, now, advance } = storeAt();
  await store.recordHandOff({ message: MESSAGE, to: TO_DAVID, at: now() });
  advance(TAKE_HANDOFF_MS - 1000);
  await store.recordHandOff({ message: MESSAGE, to: TO_DAVID, at: now() });
  await store.recordHandOff({ message: MESSAGE, to: { ...TO_DAVID, sessionId: BOB.sessionId }, at: now() });
  advance(2000);
  assert.equal((await store.workingOn(DAVID)).length, 1, 'from the second hand-off');
  assert.equal((await store.workingOn(BOB)).length, 1);
});

test('WS36: an offer still lasts fifteen minutes', async () => {
  const { store, now, advance } = storeAt();
  assert.equal(TAKE_OFFER_MS, 15 * 60 * 1000);
  await store.offer(MESSAGE, TO_DAVID, { rule: 'r', delivery: 'd1' }, new Date(now() + TAKE_OFFER_MS).toISOString());
  await store.recordHandOff({ message: MESSAGE, to: TO_DAVID, at: now() });
  advance(TAKE_OFFER_MS + 1);
  const record = await store.read(MESSAGE);
  assert.equal(record !== 'unreadable' && record?.state, 'open', 'a hand-off holds no offer open');
  assert.deepEqual(await store.workingOn(DAVID), [{ accountId: ACME, id: MESSAGE.id, how: 'handed' }]);
});

test('WS36: a person or an unmatched shell holds none, and nothing is read', async () => {
  const { store, dir, now } = storeAt();
  await store.recordHandOff({ message: MESSAGE, to: TO_DAVID, at: now() });
  await store.take(MAIL, DAVID);
  assert.deepEqual(await store.workingOn(null), []);
  assert.deepEqual(await store.workingOn(UNMATCHED), []);
  // Made unreadable: neither is any the wiser, because neither reads.
  await writeFile(join(dir, 'takes', 'handoffs', ACME, `${'0'.repeat(64)}.json`), 'not json');
  assert.deepEqual(await store.workingOn(null), []);
  assert.deepEqual(await store.workingOn(UNMATCHED), []);
});

test('F2: handOffsItMayBe: the person may be no session, and nothing is read for them; an unmatched caller may be any', async () => {
  const { store, dir, now } = storeAt();
  await store.recordHandOff({ message: MESSAGE, to: TO_DAVID, at: now() });
  assert.deepEqual(await store.handOffsItMayBe(null), []);
  assert.deepEqual(await store.handOffsItMayBe(UNMATCHED), [{ accountId: ACME, id: MESSAGE.id }]);
  assert.deepEqual(await store.handOffsItMayBe(DAVID), [], 'it is known to be this session’s, so no doubt about it');
  assert.deepEqual(await store.handOffsItMayBe(BOB), [], 'both have an id, and they differ');
  await writeFile(join(dir, 'takes', 'handoffs', ACME, `${'0'.repeat(64)}.json`), 'not json');
  assert.deepEqual(await store.handOffsItMayBe(null), [], 'nothing is read for the person');
  await assert.rejects(store.handOffsItMayBe(UNMATCHED));
});

test('WS36: the record listing ignores the folder', async () => {
  const { store, dir, now } = storeAt();
  await store.recordHandOff({ message: MESSAGE, to: TO_DAVID, at: now() });
  assert.deepEqual(await store.list(), [], 'list');
  assert.deepEqual(await store.list({ accountId: ACME }), [], 'list, by account');
  assert.equal(await store.recordsIn(ACME), false, 'recordsIn: an account with only hand-offs has no take records');
  assert.equal(await store.recordsIn('handoffs'), false, 'recordsIn: the folder is no account');
  assert.deepEqual(await store.lapse(), { ended: 0, expired: 0 }, 'lapse');
  assert.deepEqual(await store.prune(), { records: 0, accounts: [] }, 'prune counts takes');
  assert.ok((await readdir(join(dir, 'takes'))).includes('handoffs'));
  assert.deepEqual(await store.mine('slack', ACME, DAVID), [], 'mine is about takes');
});

test('WS36: workingOn says it cannot read rather than saying nothing: a file or a folder it cannot read', async (t) => {
  // Review Focus 4 reads this: a store that cannot be read is never "this session holds nothing".
  await t.test('a take record that is not one', async () => {
    const { store, dir } = storeAt();
    await store.take(MESSAGE, BOB);
    await writeFile(join(dir, 'takes', ACME, `${'0'.repeat(64)}.json`), 'not json');
    await assert.rejects(store.workingOn(DAVID));
  });
  await t.test('a hand-off that is not one', async () => {
    const { store, dir, now } = storeAt();
    await store.recordHandOff({ message: MESSAGE, to: TO_DAVID, at: now() });
    await writeFile(join(dir, 'takes', 'handoffs', ACME, `${'0'.repeat(64)}.json`), '{"v":1}');
    await assert.rejects(store.workingOn(DAVID));
  });
  await t.test('a store that is a file', async () => {
    const dir = tempDir('comms-take-handoffs-');
    await writeFile(join(dir, 'takes'), 'not a folder');
    await assert.rejects(new TakeStore(dir).workingOn(DAVID));
  });
  await t.test('a hand-off folder that is a file', async () => {
    const { store, dir } = storeAt();
    await store.take(MESSAGE, DAVID);
    await writeFile(join(dir, 'takes', 'handoffs'), 'not a folder');
    await assert.rejects(store.workingOn(DAVID));
  });
  await t.test('an account that is a file', async () => {
    const { store, dir } = storeAt();
    await store.take(MESSAGE, BOB);
    await writeFile(join(dir, 'takes', NORTHWIND), 'not a folder');
    await assert.rejects(store.workingOn(DAVID));
  });
});

test('WS36: a record is rebuilt field by field: nothing but ids and closed words is kept', async () => {
  const { store, dir, now } = storeAt();
  await store.recordHandOff({
    message: { ...MESSAGE, thread: 'C0123/1729936800.000100', extra: 'a sender wrote this' } as TakeMessage,
    to: { ...TO_DAVID, extra: 'and this' } as TakeWindow,
    at: now(),
  });
  const folder = join(dir, 'takes', 'handoffs', ACME);
  const [file] = (await readdir(folder)).filter((name) => name.endsWith('.json'));
  assert.doesNotMatch(await readFile(join(folder, file as string), 'utf8'), /a sender wrote this|and this/u);
});

const NOBODY_YET: TakeWindow = { sessionId: null, key: null, parent: null, folder: '/example/acme', client: null };
const RELAY = { session: 'rs_acme_one', provider: 'claude' };

test('F1: a session not yet identified has an entry all the same, which nobody matches until its id is known', async () => {
  const { store, now } = storeAt();
  await store.recordHandOff({ message: MESSAGE, to: NOBODY_YET, at: now(), relay: RELAY });
  assert.deepEqual(await store.workingOn(DAVID), [], 'it cannot be called this session’s yet');
  assert.deepEqual(await store.handOffRelaySessions(), [RELAY.session]);
  await store.settleRelaySession(RELAY.session, SESSION_ID);
  assert.deepEqual(await store.workingOn(DAVID), [{ accountId: ACME, id: MESSAGE.id, how: 'handed' }]);
  assert.deepEqual(await store.workingOn(BOB), [], 'and only its own');
});

test('F1: only a relay session may stand in for a window: otherwise a hand-off names one', async () => {
  const { store, now } = storeAt();
  await assert.rejects(store.recordHandOff({ message: MESSAGE, to: NOBODY_YET, at: now() }), { code: 'USAGE' });
  await assert.rejects(
    store.recordHandOff({ message: MESSAGE, to: NOBODY_YET, at: now(), relay: { session: 'not one!', provider: 'x' } }),
    { code: 'USAGE' },
  );
});

test('F1: a relay session handed the message again keeps one entry, and its id moves with what the relay says', async () => {
  const { store, now } = storeAt();
  await store.recordHandOff({ message: MESSAGE, to: NOBODY_YET, at: now(), relay: RELAY });
  await store.recordHandOff({ message: MESSAGE, to: NOBODY_YET, at: now(), relay: RELAY });
  await store.settleRelaySession(RELAY.session, SESSION_ID);
  assert.equal((await store.workingOn(DAVID)).length, 1);
  // A resume gives it another id: the relay says so, and the entry follows it.
  await store.settleRelaySession(RELAY.session, BOB.sessionId);
  assert.deepEqual(await store.workingOn(DAVID), []);
  assert.equal((await store.workingOn(BOB)).length, 1);
});

test('F1: a relay session that has gone takes an entry naming nobody with it, and leaves one that names its session', async () => {
  const { store, now } = storeAt();
  await store.recordHandOff({ message: MESSAGE, to: NOBODY_YET, at: now(), relay: RELAY });
  await store.recordHandOff({
    message: MAIL,
    to: TO_DAVID,
    at: now(),
    relay: { session: 'rs_named', provider: 'claude' },
  });
  await store.settleRelaySession(RELAY.session, null);
  await store.settleRelaySession('rs_named', null);
  assert.deepEqual(await store.handOffRelaySessions(), ['rs_named']);
  assert.deepEqual(await store.workingOn(DAVID), [{ accountId: NORTHWIND, id: MAIL.id, how: 'handed' }]);
});

test('F1: a store that cannot be read says nothing here, and throws nothing: workingOn is what refuses', async () => {
  const dir = tempDir('comms-take-handoffs-');
  await writeFile(join(dir, 'takes'), 'not a folder');
  const store = new TakeStore(dir);
  assert.deepEqual(await store.handOffRelaySessions(), []);
  await store.settleRelaySession(RELAY.session, SESSION_ID);
});

test('F5: a hand-off is not held to the channels a session can take a message on', async () => {
  const { store, now } = storeAt();
  const whatsapp = { channel: 'whatsapp', accountId: ACME, id: '123@s.whatsapp.net/MSG1' };
  await store.recordHandOff({ message: whatsapp, to: TO_DAVID, at: now() });
  assert.deepEqual(await store.workingOn(DAVID), [{ accountId: ACME, id: whatsapp.id, how: 'handed' }]);
  await store.endHandOff(whatsapp, { sessionId: DAVID.sessionId, key: null });
  assert.deepEqual(await store.workingOn(DAVID), []);
  for (const message of [
    { ...whatsapp, channel: 'Not A Channel' },
    { ...whatsapp, accountId: 'nobody' },
    { ...whatsapp, id: 'a sender wrote this' },
  ]) {
    await assert.rejects(store.recordHandOff({ message, to: TO_DAVID, at: now() }), { code: 'USAGE' });
  }
});

test('WS36: a hand-off names its window, or it is refused as USAGE, and its time is a time', async () => {
  const { store, now } = storeAt();
  await assert.rejects(
    store.recordHandOff({
      message: MESSAGE,
      to: { sessionId: null, key: null, parent: null, folder: null, client: null },
      at: now(),
    }),
    { code: 'USAGE' },
  );
  await assert.rejects(store.recordHandOff({ message: MESSAGE, to: TO_DAVID, at: Number.NaN }), { code: 'USAGE' });
  await assert.rejects(
    store.recordHandOff({ message: { ...MESSAGE, id: 'not a message id' }, to: TO_DAVID, at: now() }),
    { code: 'USAGE' },
  );
});

test('one prune at a time: a prune asked for while another runs starts only once the first has finished', async () => {
  const dir = tempDir('comms-take-prune-once-');
  const asked: string[] = [];
  let release: () => void = () => undefined;
  const first = new Promise<void>((resolve) => {
    release = resolve;
  });
  let calls = 0;
  const store = new TakeStore(dir, {
    now: () => new Date('2026-11-06T10:00:00.000Z'),
    running: () => true,
    probe: async () => null,
    accountIds: async () => {
      calls += 1;
      asked.push(`read ${calls}`);
      if (calls === 1) await first;
      return new Set([ACME]);
    },
  });
  const one = store.prune().then(() => asked.push('first done'));
  const two = store.prune().then(() => asked.push('second done'));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(asked, ['read 1'], 'the second waits while the first is still reading');
  release();
  await Promise.all([one, two]);
  assert.deepEqual(asked, ['read 1', 'first done', 'read 2', 'second done']);
});

test('WS36: the daily prune removes what has ended, and a folder of an account no longer connected', async () => {
  let now = Date.parse('2026-11-06T10:00:00.000Z');
  const dir = tempDir('comms-take-handoffs-');
  let connected = new Set([ACME, NORTHWIND]);
  const store = new TakeStore(dir, {
    now: () => new Date(now),
    running: () => true,
    probe: async () => null,
    accountIds: async () => connected,
  });
  await store.recordHandOff({ message: MESSAGE, to: TO_DAVID, at: now });
  await store.recordHandOff({ message: MAIL, to: TO_DAVID, at: now });
  connected = new Set([ACME]);
  await store.prune();
  const handoffs = join(dir, 'takes', 'handoffs');
  assert.deepEqual(await readdir(handoffs), [ACME], 'the account that is gone goes');
  assert.equal((await readdir(join(handoffs, ACME))).filter((name) => name.endsWith('.json')).length, 1);
  now += TAKE_HANDOFF_MS + 1;
  await store.prune();
  assert.deepEqual(
    (await readdir(join(handoffs, ACME))).filter((name) => name.endsWith('.json')),
    [],
    'past its cap',
  );
});
