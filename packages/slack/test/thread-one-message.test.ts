import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { say } from './support/ack.ts';
import { cli, ENG, SAM, type StandingWorld, standingWorld } from './support/standing.ts';

/*
 * One message by its `<channel>/<ts>`, as the desktop app reads it to show a message's text on the person's screen
 * (0.37.0, owner feedback 2026-11-11): `thread <channel> <ts> --limit 1` answers a message at the top of a conversation —
 * a thread's parent, or a message nobody replied to — as the thread's `parent`, alone. A reply's ts names its whole
 * thread, which Slack gives from its first message, so `--limit 1` answers that one and no row of the ts asked for; a
 * wider read gives the reply as `parent`, the row of the ts asked for. Against the loopback fake: nothing here reaches
 * Slack, and nothing is posted.
 */

interface Row {
  readonly message: { readonly ts: string; readonly enveloped: string };
  readonly author?: { readonly id: string };
}

interface Thread {
  readonly channelId: string;
  readonly parent?: Row;
  readonly replies: readonly Row[];
}

async function thread(w: StandingWorld, ts: string, limit: number): Promise<Thread> {
  const outcome = await cli(w, ['thread', ENG, ts, '--workspace', 'acme', '--limit', String(limit), '--json']);
  assert.equal(outcome.code, 0, outcome.stderr);
  const answer = outcome.json<Thread>();
  assert.equal(answer.ok, true);
  return answer.data as Thread;
}

async function world(t: TestContext): Promise<{ w: StandingWorld; alone: string; parent: string; reply: string }> {
  const w = await standingWorld(t);
  const alone = say(w, { channel: ENG, ago: 60_000, text: 'a message nobody replied to' });
  const parent = say(w, { channel: ENG, ago: 50_000, text: 'the start of a thread' });
  say(w, { channel: ENG, ago: 40_000, thread_ts: parent, text: 'a first reply' });
  const reply = say(w, { channel: ENG, user: SAM, ago: 30_000, thread_ts: parent, text: 'the reply asked for' });
  say(w, { channel: ENG, ago: 20_000, thread_ts: parent, text: 'a later reply' });
  return { w, alone, parent, reply };
}

test('a message at the top of a conversation is the parent of `thread --limit 1`, alone', async (t) => {
  const { w, alone, parent } = await world(t);
  for (const ts of [alone, parent]) {
    const read = await thread(w, ts, 1);
    assert.equal(read.channelId, ENG);
    assert.equal(read.parent?.message.ts, ts);
    assert.deepEqual(read.replies, []);
    // What its sender wrote is inside the untrusted-content envelope.
    assert.match(read.parent?.message.enveloped ?? '', /^<untrusted-content boundary="[A-Za-z0-9_-]+"/);
  }
  // Slack was asked for one message, each time.
  assert.deepEqual(
    w.requests('conversations.replies').map((request) => request.params.get('limit')),
    ['1', '1'],
  );
});

test('a reply’s ts names its thread from the parent: `--limit 1` has no row of it, a wider read has it as `parent`', async (t) => {
  const { w, parent, reply } = await world(t);
  const one = await thread(w, reply, 1);
  assert.equal(one.parent, undefined);
  assert.deepEqual(
    one.replies.map((row) => row.message.ts),
    [parent],
  );
  // Read wider, the row of the ts asked for is the answer's `parent`, as it always is; the thread's own first message
  // is among the rest.
  const wide = await thread(w, reply, 200);
  assert.equal(wide.parent?.message.ts, reply);
  assert.equal(wide.parent?.author?.id, SAM);
  assert.match(wide.parent?.message.enveloped ?? '', /the reply asked for/);
  assert.equal(
    wide.replies.some((row) => row.message.ts === parent),
    true,
  );
});
