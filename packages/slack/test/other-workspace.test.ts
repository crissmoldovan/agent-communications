import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { type ApprovalRecord, CommsError, type Config, OTHER_WORKSPACE_FLAG, type TakeHolder } from '@agentcomms/core';
import { SlackContext } from '../src/context.ts';
import { ack } from '../src/operations/ack.ts';
import { renderDeletionPreview } from '../src/operations/amend.ts';
import { beginApproval, finishApproval } from '../src/operations/approve.ts';
import { renderSlackPreview } from '../src/operations/behaviour.ts';
import { gateDepsFor } from '../src/operations/gate.ts';
import {
  prepareDelete,
  prepareDraftPost,
  prepareEdit,
  react,
  sendDelete,
  sendEdit,
  sendPost,
} from '../src/operations/post.ts';
import { prepareReaction } from '../src/operations/send.ts';
import { takeMessage } from '../src/operations/take.ts';
import { acknowledge, betweenMintAndClaim, ledger, refused, say, standing } from './support/ack.ts';
import { ENG, SELF, type StandingWorld, standingWorld } from './support/standing.ts';

/** New in 0.38 and built on macOS: the take store reads no session parent there (§12), so an unreadable record takes another path. Windows follows after 0.38. */
const WINDOWS_LATER =
  process.platform === 'win32' &&
  'new in 0.38, Windows after it: the take store reads no session parent there (§12), so an unreadable record takes another path.';

/*
 * The preflight, in Slack (design 2026-11-06-workspaces WS36): every act that reaches a person — a post, a reaction, an
 * edit, a deletion — from a session working on another workspace's message, says so and takes the person's yes. And a
 * standing approval does not cover it. Slack is the fake, through its injected fetch; the message in the other workspace
 * is a take written straight into the harness's store, and nothing leaves this machine.
 */

const ALICE = '11111111-1111-4111-8111-111111111111';
const OTHER_ACCOUNT = 'acc_BBBBBBBBBBBBBBBB';
const THERE = { channel: 'slack' as const, accountId: OTHER_ACCOUNT, id: 'C9/1700000000.000100', thread: null };
const LINE = 'This session is working on a message in northwind. This would send from acme, in acme.';
const BOTH = 'This session is working on messages in acme and northwind. This would send from acme, in acme.';
const UNREAD =
  "Agent Comms couldn't read a record of what sessions on this computer are working on, so this send needs your yes. Agent Comms doctor names the record and says how to clear it.";
const WRITES = ['chat.postMessage', 'chat.update', 'chat.delete', 'reactions.add', 'reactions.remove'] as const;

const ALICE_ELSEWHERE: TakeHolder = {
  key: 'aaaaaaaaaaaaaaaa',
  grouped: true,
  process: 'a1a1a1a1a1a1',
  sessionId: ALICE,
  parent: null,
  folder: '/example/home/work/northwind-site',
  client: null,
};

/** `acme` is stamped into the workspace acme, and `other` into northwind; this session is Alice, with no take yet. */
async function world(t: TestContext, options: { sendPolicy?: 'chat' | 'confirm' } = {}): Promise<StandingWorld> {
  const w = await standingWorld(t, { sendPolicy: options.sendPolicy ?? 'chat' });
  await w.core.config.update((config): Config => {
    const acme = config.accounts.acme;
    if (acme === undefined) throw new Error('no acme');
    return {
      ...config,
      accounts: {
        ...config.accounts,
        acme: { ...acme, tenant: 'acme' } as never,
        other: { ...acme, id: OTHER_ACCOUNT, tenant: 'northwind' } as never,
      },
    };
  });
  w.harness.env.CLAUDE_CODE_SESSION_ID = ALICE;
  return w;
}

/** The take store is a file, so nothing in it can be read, as a folder this process may not open is. */
function breakTheStore(w: StandingWorld): void {
  const takes = join(w.core.paths.stateDir, 'takes');
  rmSync(takes, { recursive: true, force: true });
  mkdirSync(w.core.paths.stateDir, { recursive: true });
  writeFileSync(takes, 'not a folder');
}

async function workingElsewhere(w: StandingWorld): Promise<void> {
  await w.core.takes.take(THERE, ALICE_ELSEWHERE);
}

function nothingSent(w: StandingWorld, what: string): void {
  for (const method of WRITES) assert.equal(w.requests(method).length, 0, `${what}: Slack was asked ${method}`);
}

async function recordOf(w: StandingWorld, approvalId: string): Promise<ApprovalRecord> {
  const stored = await w.core.approvals.get(approvalId);
  assert.equal(stored?.form, 'v2');
  return (stored as { record: ApprovalRecord }).record;
}

/** One act's two halves, as the surfaces make them, on a message of this account it can act on. */
interface Act {
  readonly name: 'post' | 'reaction' | 'edit' | 'delete';
  readonly method: (typeof WRITES)[number];
  /** What it says, which the record keeps beside the line as its preview shows it: none for a reaction or deletion. */
  readonly says?: string;
  prepare(w: StandingWorld): Promise<{
    approvalId: string;
    requiredPolicy: string;
    riskFlags?: readonly string[];
    line: string | undefined;
    rendered: string;
    claim: () => Promise<unknown>;
  }>;
}

const POST: Act = {
  name: 'post',
  method: 'chat.postMessage',
  says: 'notes are up',
  async prepare(w) {
    const prepared = await prepareDraftPost(w.context, 'acme', { channel: ENG, text: 'notes are up' }, w.slack);
    return {
      approvalId: prepared.approvalId,
      requiredPolicy: prepared.requiredPolicy,
      riskFlags: prepared.riskFlags,
      line: prepared.preview.otherWorkspace,
      rendered: renderSlackPreview(prepared.preview),
      claim: () =>
        sendPost(
          w.context,
          'acme',
          { draftId: prepared.draftId, approvalId: prepared.approvalId, expectChannel: ENG },
          w.slack,
        ),
    };
  },
};

const REACTION: Act = {
  name: 'reaction',
  method: 'reactions.add',
  async prepare(w) {
    const ts = say(w, { channel: ENG, user: 'U0ANA' });
    const wanted = { channel: ENG, ts, name: 'eyes' };
    const prepared = await prepareReaction(await gateDepsFor(w.context, 'acme', w.slack), wanted);
    return {
      approvalId: prepared.approvalId,
      requiredPolicy: prepared.requiredPolicy,
      riskFlags: (await recordOf(w, prepared.approvalId)).riskFlags,
      line: prepared.otherWorkspace,
      rendered: prepared.otherWorkspace ?? prepared.allowedHere,
      claim: () => react(w.context, 'acme', wanted, prepared.approvalId, w.slack),
    };
  },
};

const EDIT: Act = {
  name: 'edit',
  method: 'chat.update',
  says: 'new words',
  async prepare(w) {
    const ts = say(w, { channel: ENG, user: SELF, text: 'old words' });
    const prepared = await prepareEdit(w.context, 'acme', { channel: ENG, ts, text: 'new words' }, w.slack);
    return {
      approvalId: prepared.approvalId,
      requiredPolicy: prepared.requiredPolicy,
      riskFlags: prepared.riskFlags,
      line: prepared.preview.otherWorkspace,
      rendered: renderSlackPreview(prepared.preview),
      claim: () =>
        sendEdit(
          w.context,
          'acme',
          { draftId: prepared.draftId, approvalId: prepared.approvalId, expectChannel: ENG, ts },
          w.slack,
        ),
    };
  },
};

const DELETE: Act = {
  name: 'delete',
  method: 'chat.delete',
  async prepare(w) {
    const ts = say(w, { channel: ENG, user: SELF, text: 'to go' });
    const prepared = await prepareDelete(w.context, 'acme', { channel: ENG, ts }, w.slack);
    return {
      approvalId: prepared.approvalId,
      requiredPolicy: prepared.requiredPolicy,
      riskFlags: prepared.riskFlags,
      line: prepared.preview.otherWorkspace,
      rendered: renderDeletionPreview(prepared.preview),
      claim: () => sendDelete(w.context, 'acme', { channel: ENG, ts, approvalId: prepared.approvalId }, w.slack),
    };
  },
};

/** An approval's id, a draft's, and a message's time differ between two prepares; nothing else may. */
function normalised(rendered: string): string {
  return rendered
    .replaceAll(/ap_[A-Za-z0-9]+/gu, 'ap_')
    .replaceAll(/dft_[A-Za-z0-9]+/gu, 'dft_')
    .replaceAll(/\d{10}\.\d{6}/gu, 'ts');
}

for (const act of [POST, REACTION, EDIT, DELETE]) {
  test(`${act.name}: a crossing adds the flag, requiredPolicy confirm, and otherWorkspace beside taken`, async (t) => {
    const w = await world(t);
    await workingElsewhere(w);
    const prepared = await act.prepare(w);
    assert.equal(prepared.requiredPolicy, 'confirm');
    assert.ok(prepared.riskFlags?.includes(OTHER_WORKSPACE_FLAG));
    assert.equal(prepared.line, LINE);
    assert.equal(prepared.rendered.split('\n')[0], LINE, 'first in what a person reads');
    const record = await recordOf(w, prepared.approvalId);
    assert.ok(record.riskFlags.includes(OTHER_WORKSPACE_FLAG));
    assert.equal(record.otherWorkspaceLine, LINE, 'and in the approval record');
    if (act.says === undefined) assert.equal(Object.hasOwn(record, 'bodyExcerpt'), false, 'it says no words');
    else assert.ok(record.bodyExcerpt?.includes(act.says), 'and what it says, as its preview does, for the app');
    assert.equal(record.route, 'confirm');
    // An agent cannot claim it, and the person is told why.
    await assert.rejects(prepared.claim(), { code: 'APPROVAL_PENDING' });
    nothingSent(w, act.name);
    assert.equal((await recordOf(w, prepared.approvalId)).state, 'pending');
  });

  test(`${act.name}: the person's terminal shows the line first, and their yes lets it go`, async (t) => {
    const w = await world(t);
    await workingElsewhere(w);
    const prepared = await act.prepare(w);
    const prompt = await beginApproval(w.context, prepared.approvalId, w.slack);
    assert.equal(prompt.preview.split('\n')[0], LINE, 'from the record');
    await finishApproval(w.context, prepared.approvalId, prompt.challenge, w.slack);
    await prepared.claim();
    assert.equal(w.requests(act.method).length, 1, 'it was shown the line, so the claim lets it go');
  });

  test(`${act.name}: a matching one is unchanged byte for byte`, async (t) => {
    const w = await world(t);
    const plain = await act.prepare(w);
    const plainRecord = await recordOf(w, plain.approvalId);
    assert.equal(plain.requiredPolicy, 'chat');
    assert.equal(plain.line, undefined);
    // Working on a message in this same workspace, in this same account: there is nothing to say.
    const accountId = (await w.context.config()).accounts.acme?.id as string;
    await w.core.takes.take({ channel: 'slack', accountId, id: 'C8/1700000000.000100', thread: null }, ALICE_ELSEWHERE);
    const matching = await act.prepare(w);
    assert.equal(normalised(matching.rendered), normalised(plain.rendered));
    assert.equal(matching.requiredPolicy, 'chat');
    assert.deepEqual(matching.riskFlags, plain.riskFlags);
    const record = await recordOf(w, matching.approvalId);
    assert.equal(Object.hasOwn(record, 'otherWorkspaceLine'), false);
    assert.equal(Object.hasOwn(record, 'bodyExcerpt'), false, 'nor what it says');
    assert.equal(record.route, plainRecord.route);
    await matching.claim();
    assert.equal(w.requests(act.method).length, 1);
  });

  test(`${act.name}: a crossing since the prepare refuses at the claim`, async (t) => {
    const w = await world(t);
    const prepared = await act.prepare(w);
    assert.equal(prepared.requiredPolicy, 'chat');
    await workingElsewhere(w);
    await assert.rejects(prepared.claim(), (error: unknown) => {
      assert.ok(error instanceof CommsError);
      assert.equal(error.code, 'APPROVAL_VOID');
      assert.match(error.message, /nothing was sent/u);
      assert.match(error.hint ?? '', /prepare it again/iu);
      assert.equal((error.details?.approval as { state: string } | undefined)?.state, 'revoked');
      return true;
    });
    nothingSent(w, act.name);
    assert.equal((await recordOf(w, prepared.approvalId)).state, 'revoked');
  });
}

// An edit, a deletion and a post in a room answer no message whose own record has to be read first. A reaction does: next.
for (const act of [POST, EDIT, DELETE]) {
  test(`${act.name}: Review Focus 4: a store it can't read goes up to the person, says why, and sends nothing`, async (t) => {
    const w = await world(t);
    breakTheStore(w);
    const prepared = await act.prepare(w);
    assert.equal(prepared.requiredPolicy, 'confirm');
    assert.equal(prepared.line, UNREAD);
    assert.equal(prepared.rendered.split('\n')[0], UNREAD);
    await assert.rejects(prepared.claim(), { code: 'APPROVAL_PENDING' });
    nothingSent(w, act.name);
  });
}

test('F10: another session working elsewhere is refused at this one’s approval and doesn’t void it: this one can still post', async (t) => {
  const w = await world(t);
  const prepared = await POST.prepare(w);
  const before = await recordOf(w, prepared.approvalId);
  assert.equal(before.preparedSessionId, ALICE, 'the approval says which session prepared it');
  const BOB = '22222222-2222-4222-8222-222222222222';
  await w.core.takes.take(THERE, {
    ...ALICE_ELSEWHERE,
    key: 'bbbbbbbbbbbbbbbb',
    process: 'b2b2b2b2b2b2',
    sessionId: BOB,
  });
  const bob = new SlackContext({
    core: w.core,
    env: { ...w.harness.env, CLAUDE_CODE_SESSION_ID: BOB },
    exchange: (params) => w.harness.exchange(params),
    now: () => new Date(w.clock.now),
    platform: 'darwin',
    surface: 'mcp',
  });
  const { draftId } = before;
  await assert.rejects(
    sendPost(bob, 'acme', { draftId, approvalId: prepared.approvalId, expectChannel: ENG }, w.slack),
    (error: unknown) => {
      assert.ok(error instanceof CommsError);
      assert.equal(error.code, 'APPROVAL_REQUIRED');
      assert.equal(error.details?.reason, 'not-the-preparer');
      assert.match(error.message, /nothing was sent/u);
      assert.doesNotMatch(`${error.message} ${error.hint}`, /northwind/u, 'nothing of the other workspace');
      return true;
    },
  );
  nothingSent(w, 'another session');
  assert.equal((await recordOf(w, prepared.approvalId)).state, before.state, 'nothing was voided');
  await prepared.claim();
  assert.equal(w.requests(POST.method).length, 1);
});

for (const act of [POST, EDIT, DELETE]) {
  test(`F8: ${act.name}: a store it can't read at the claim refuses, the approval as it was, and the same approval goes once it reads`, async (t) => {
    const w = await world(t);
    const prepared = await act.prepare(w);
    assert.equal(prepared.requiredPolicy, 'chat');
    const before = (await recordOf(w, prepared.approvalId)).state;
    breakTheStore(w);
    await assert.rejects(prepared.claim(), (error: unknown) => {
      assert.ok(error instanceof CommsError);
      assert.equal(error.code, 'TRANSIENT');
      assert.match(error.message, /nothing was sent/u);
      assert.match(error.message, /could not be read/u);
      assert.doesNotMatch(error.message, /started working/u, 'no message arrived');
      assert.match(error.hint ?? '', /doctor/u);
      return true;
    });
    nothingSent(w, act.name);
    assert.equal((await recordOf(w, prepared.approvalId)).state, before, 'nothing was voided');
    rmSync(join(w.core.paths.stateDir, 'takes'));
    await prepared.claim();
    assert.equal(w.requests(act.method).length, 1);
  });
}

test('F9: a reaction with its message’s record unreadable stays refused, says so, and points at the doctor', {
  skip: WINDOWS_LATER,
}, async (t) => {
  const w = await world(t);
  breakTheStore(w);
  const error = await refused(REACTION.prepare(w), 'an unreadable store');
  assert.equal(error.code, 'TAKE_UNREADABLE');
  assert.match(error.message, /could not be read/u);
  assert.doesNotMatch(`${error.message} ${error.hint}`, /another session/u);
  assert.match(error.hint ?? '', /doctor/u);
  nothingSent(w, 'reaction');
});

test('in one step, a reaction waits for the person, and what it says to the agent says why', async (t) => {
  const w = await world(t);
  await workingElsewhere(w);
  const ts = say(w, { channel: ENG, user: 'U0ANA' });
  const error = await refused(
    react(w.context, 'acme', { channel: ENG, ts, name: 'eyes' }, undefined, w.slack),
    'react',
  );
  assert.equal(error.code, 'APPROVAL_PENDING');
  assert.equal(error.details?.otherWorkspace, LINE);
  assert.ok(error.hint?.startsWith(LINE), error.hint);
  nothingSent(w, 'reaction');
});

test('in both, a post answering a message it took, from that account: nothing changes', async (t) => {
  const w = await world(t);
  await workingElsewhere(w);
  const parent = say(w, { channel: ENG, user: 'U0ANA' });
  await takeMessage(w.context, 'acme', ENG, parent, {}, w.slack);
  const prepared = await prepareDraftPost(
    w.context,
    'acme',
    { channel: ENG, threadTs: parent, text: 'on it' },
    w.slack,
  );
  assert.equal(prepared.requiredPolicy, 'chat');
  assert.equal(prepared.preview.otherWorkspace, undefined);
  await sendPost(
    w.context,
    'acme',
    { draftId: prepared.draftId, approvalId: prepared.approvalId, expectChannel: ENG },
    w.slack,
  );
  assert.equal(w.requests('chat.postMessage').length, 1);
});

test('in both, a post in a thread handed over and never taken: Slack is asked what it answers, at the claim too', async (t) => {
  const w = await world(t);
  await workingElsewhere(w);
  const accountId = (await w.context.config()).accounts.acme?.id as string;
  const parent = say(w, { channel: ENG, user: 'U0ANA' });
  await w.core.takes.recordHandOff({
    message: { channel: 'slack', accountId, id: `${ENG}/${parent}`, thread: null },
    to: { sessionId: ALICE, key: null, parent: null, folder: null, client: null },
    at: w.clock.now,
  });
  assert.equal(await w.core.takes.recordsIn(accountId), false, 'no take record is in this account');
  const prepared = await prepareDraftPost(
    w.context,
    'acme',
    { channel: ENG, threadTs: parent, text: 'on it' },
    w.slack,
  );
  assert.equal(prepared.requiredPolicy, 'chat');
  await sendPost(
    w.context,
    'acme',
    { draftId: prepared.draftId, approvalId: prepared.approvalId, expectChannel: ENG },
    w.slack,
  );
  assert.equal(w.requests('chat.postMessage').length, 1);
});

test('in both, a new post: the preflight, naming both', async (t) => {
  const w = await world(t);
  await workingElsewhere(w);
  const parent = say(w, { channel: ENG, user: 'U0ANA' });
  await takeMessage(w.context, 'acme', ENG, parent, {}, w.slack);
  const prepared = await prepareDraftPost(w.context, 'acme', { channel: ENG, text: 'a new thing' }, w.slack);
  assert.equal(prepared.preview.otherWorkspace, BOTH);
});

test('a person at a terminal: nothing changes', async (t) => {
  const w = await world(t);
  await workingElsewhere(w);
  delete w.harness.env.CLAUDE_CODE_SESSION_ID;
  const person = new SlackContext({
    core: w.core,
    env: w.harness.env,
    exchange: (params) => w.harness.exchange(params),
    now: () => new Date(w.clock.now),
    platform: 'darwin',
    surface: 'cli',
  });
  const prepared = await prepareDraftPost(person, 'acme', { channel: ENG, text: 'notes are up' }, w.slack);
  assert.equal(prepared.requiredPolicy, 'chat');
  assert.equal(prepared.preview.otherWorkspace, undefined);
});

// ── A standing approval doesn't cover it ───────────────────────────────────────────────────────────────────────

test('a standing use is refused before the mint, with no count spent', async (t) => {
  const w = await world(t);
  const s = await standing(w, { reactions: ['eyes'], places: [ENG] });
  const ts = say(w, { channel: ENG });
  await workingElsewhere(w);
  const before = await ledger(w);
  const reads = w.fake.requests.length;
  const error = await refused(
    acknowledge(w, { standingId: s.id, channel: ENG, ts, content: s.digest('reaction', 'eyes') }),
    'a standing use across workspaces',
  );
  assert.equal(error.code, 'STANDING_REFUSED');
  assert.equal(error.details?.reason, 'other-workspace');
  assert.match(error.message, /^nothing was sent: /u);
  assert.deepEqual(await ledger(w), before, 'the ledger is as it was: no count is spent');
  assert.equal((await ledger(w)).uses.length, 0);
  assert.equal(w.fake.requests.length, reads, 'Slack was asked nothing either');
  nothingSent(w, 'a standing use');
  const stored = (await w.core.approvals.list()).filter(
    (record) => record.form === 'v2' && record.record.route === 'standing',
  );
  assert.equal(stored.length, 0, 'no child was minted');
});

test('the agent is told to stop and ask the person', async (t) => {
  const w = await world(t);
  const s = await standing(w, { reactions: ['eyes'], places: [ENG] });
  const ts = say(w, { channel: ENG });
  await workingElsewhere(w);
  const error = await refused(
    acknowledge(w, { standingId: s.id, channel: ENG, ts, content: s.digest('reaction', 'eyes') }),
    'a standing use across workspaces',
  );
  assert.ok(error.hint?.startsWith(LINE), error.hint);
  assert.match(error.hint ?? '', /ask the person/iu);
  assert.match(error.hint ?? '', /standing list|comms_standing/u);
  assert.doesNotMatch(error.hint ?? '', /standing add|slack_standing_add/u, 'and never how to widen it');
});

test('a standing use on a message it took, from that account, is unchanged', async (t) => {
  const w = await world(t);
  const s = await standing(w, { reactions: ['eyes'], places: [ENG] });
  const ts = say(w, { channel: ENG });
  await workingElsewhere(w);
  await takeMessage(w.context, 'acme', ENG, ts, {}, w.slack);
  const done = await acknowledge(w, { standingId: s.id, channel: ENG, ts, content: s.digest('reaction', 'eyes') });
  assert.equal(done.act, 'reaction');
  assert.equal(w.requests('reactions.add').length, 1);
});

test('a standing use with the store unreadable is refused too, before the count, and says why', async (t) => {
  const w = await world(t);
  const s = await standing(w, { reactions: ['eyes'], places: [ENG] });
  const ts = say(w, { channel: ENG });
  const accountId = (await w.context.config()).accounts.acme?.id as string;
  const dir = join(w.core.paths.stateDir, 'takes', accountId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${'0'.repeat(64)}.json`), 'not json');
  const error = await refused(
    acknowledge(w, { standingId: s.id, channel: ENG, ts, content: s.digest('reaction', 'eyes') }),
    'an unreadable store',
  );
  assert.equal(error.details?.reason, 'other-workspace');
  assert.ok(error.hint?.startsWith(UNREAD), error.hint);
  assert.equal((await ledger(w)).uses.length, 0);
});

const CANNOT_TELL =
  "Agent Comms can't tell which session this is, and a message of another workspace was handed to a session on this computer, so this send needs your yes.";

/** An agent's shell that joined no window and has no session id: not the person, and no session anything can match. */
function agentShell(w: StandingWorld): SlackContext {
  return new SlackContext({
    core: w.core,
    env: { ...w.harness.env, CLAUDE_CODE_SESSION_ID: '', CLAUDECODE: '1' },
    exchange: (params) => w.harness.exchange(params),
    now: () => new Date(w.clock.now),
    platform: 'darwin',
    surface: 'cli',
  });
}

test('F2: an agent’s shell that is no session, with a hand-off in another workspace: up to the person, naming nothing', async (t) => {
  const w = await world(t);
  await w.core.takes.recordHandOff({
    message: THERE,
    to: { sessionId: ALICE, key: null, parent: null, folder: null, client: null },
    at: w.clock.now,
  });
  const shell = agentShell(w);
  const prepared = await prepareDraftPost(shell, 'acme', { channel: ENG, text: 'notes are up' }, w.slack);
  assert.equal(prepared.requiredPolicy, 'confirm');
  assert.equal(prepared.preview.otherWorkspace, CANNOT_TELL);
  assert.doesNotMatch(prepared.preview.otherWorkspace ?? '', /northwind/u, 'nothing of the other workspace');
  nothingSent(w, 'an unmatched shell');
});

test('F2: a standing approval doesn’t cover a caller that can’t be told apart: before the mint, and no count is spent', async (t) => {
  const w = await world(t);
  const s = await standing(w, { reactions: ['eyes'], places: [ENG] });
  const ts = say(w, { channel: ENG });
  await w.core.takes.recordHandOff({
    message: THERE,
    to: { sessionId: ALICE, key: null, parent: null, folder: null, client: null },
    at: w.clock.now,
  });
  const error = await refused(
    ack(agentShell(w), 'acme', { standingId: s.id, channel: ENG, ts, content: s.digest('reaction', 'eyes') }, w.slack),
    'an unmatched caller’s standing use',
  );
  assert.equal(error.code, 'STANDING_REFUSED');
  assert.equal(error.details?.reason, 'other-workspace');
  assert.ok(error.hint?.startsWith(CANNOT_TELL), error.hint);
  assert.doesNotMatch(`${error.message} ${error.hint}`, /northwind/u);
  assert.equal((await ledger(w)).uses.length, 0);
});

test('F8: a record it can’t read between the mint and the claim: the child is refused, says so, and the agent asks the person', async (t) => {
  const w = await world(t);
  const s = await standing(w, { reactions: ['eyes'], places: [ENG] });
  const ts = say(w, { channel: ENG });
  // Some other message's hand-off: the message this acts on still reads, so its own gate lets it by.
  betweenMintAndClaim(w, async () => {
    const folder = join(w.core.paths.stateDir, 'takes', 'handoffs', THERE.accountId);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, `${'a'.repeat(64)}.json`), 'not a record');
  });
  const error = await refused(
    acknowledge(w, { standingId: s.id, channel: ENG, ts, content: s.digest('reaction', 'eyes') }),
    'a record it cannot read after the mint',
  );
  assert.equal(error.code, 'TRANSIENT');
  assert.match(error.message, /could not be read/u);
  assert.match(error.hint ?? '', /ask the person/iu);
  assert.doesNotMatch(error.hint ?? '', /prepare/iu, 'a standing child has nothing to prepare');
  nothingSent(w, 'a child');
});

test('a crossing between the mint and the claim: the child is refused and revoked, and the agent asks the person', async (t) => {
  const w = await world(t);
  const s = await standing(w, { reactions: ['eyes'], places: [ENG] });
  const ts = say(w, { channel: ENG });
  betweenMintAndClaim(w, () => workingElsewhere(w));
  const error = await refused(
    acknowledge(w, { standingId: s.id, channel: ENG, ts, content: s.digest('reaction', 'eyes') }),
    'a crossing after the mint',
  );
  assert.equal(error.code, 'APPROVAL_VOID');
  assert.match(error.hint ?? '', /ask the person/iu);
  assert.doesNotMatch(error.hint ?? '', /prepare/iu, 'a standing child has nothing to prepare');
  nothingSent(w, 'a child');
  assert.equal((await ledger(w)).uses.length, 1, 'the count stays spent, as every refusal after the mint');
});
