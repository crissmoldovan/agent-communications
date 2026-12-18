import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import {
  type ApprovalRecord,
  CommsError,
  OTHER_WORKSPACE_FLAG,
  type TakeCaller,
  type TakeHolder,
  updateCheckPath,
} from '@agentcomms/core';
import type { SendInput } from '../src/compose/message.ts';
import { ResendContext } from '../src/context.ts';
import { beginSendApproval, executeSend, finishSendApproval, prepareSend } from '../src/operations/send.ts';
import { takeMessage } from '../src/operations/take.ts';
import { type Harness, newHarness } from './support/harness.ts';

/*
 * The preflight, in Resend (design 2026-11-06-workspaces WS36): a session working on a message of one workspace, about to
 * send from an account of another, is told so first, and it takes the person's yes. When they match, nothing changes by a
 * byte. Everything runs against the loopback fake with fake keys, a temporary home and synthetic sessions: nothing
 * reaches Resend, and nothing reads the real home.
 */

let harness: Harness;
afterEach(async () => {
  await harness?.close();
});

const RECEIVED = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const THERE = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const MESSAGE_ID = 'invoice-7@client.test';
const LINE = 'This session is working on a message in northwind. This would send from acme/resend, in acme.';
const BOTH = 'This session is working on messages in acme and northwind. This would send from acme/resend, in acme.';
const UNREAD =
  "Agent Comms couldn't read a record of what sessions on this computer are working on, so this send needs your yes. Agent Comms doctor names the record and says how to clear it.";
const SECURITY = 'A security fix is out (99.0.0): update first, or approve to send anyway';

const ALICE: TakeHolder = {
  key: 'aaaaaaaaaaaaaaaa',
  grouped: true,
  process: 'a1a1a1a1a1a1',
  sessionId: '11111111-2222-4333-8444-555555555555',
  parent: null,
  folder: '/example/home/work/acme-site',
  client: { name: 'claude-code', version: '2.1.0' },
};

interface World {
  readonly acme: string;
  readonly northwind: string;
}

async function ready(sendPolicy: 'chat' | 'never' = 'chat'): Promise<World> {
  harness = await newHarness();
  const acme = await harness.addAccount({ name: 'acme/resend', mode: 'send', sendPolicy });
  const northwind = await harness.addAccount({ name: 'northwind/resend', mode: 'send', sendPolicy: 'chat' });
  harness.fake.received = [
    {
      id: RECEIVED,
      from: 'David Park <david@client.test>',
      to: ['hello@acme.test'],
      subject: 'Invoice 7',
      text: 'Could you resend invoice 7?',
      message_id: `<${MESSAGE_ID}>`,
    },
  ];
  return { acme: acme.id, northwind: northwind.id };
}

/** A context for one session — or, `null`, the person at their own terminal. */
function as(caller: TakeCaller, surface: 'mcp' | 'cli' = 'mcp'): ResendContext {
  return new ResendContext({
    core: harness.core,
    env: harness.env,
    fetch: harness.fake.fetch,
    throttle: { intervalMs: 0 },
    surface,
    platform: 'darwin',
    takeIdentity: async () => caller,
  });
}

const fresh = (over: Partial<SendInput> = {}): SendInput => ({
  from: 'Acme <hello@acme.test>',
  to: ['david@client.test'],
  subject: 'A new thing',
  text: 'Here it is.',
  ...over,
});

const reply = (over: Partial<SendInput> = {}): SendInput =>
  fresh({ subject: 'Re: Invoice 7', inReplyTo: `<${MESSAGE_ID}>`, ...over });

async function workingInNorthwind(world: World): Promise<void> {
  await harness.core.takes.take({ channel: 'resend', accountId: world.northwind, id: THERE, thread: null }, ALICE);
}

function breakTheStore(): void {
  const takes = join(harness.core.paths.stateDir, 'takes');
  rmSync(takes, { recursive: true, force: true });
  mkdirSync(harness.core.paths.stateDir, { recursive: true });
  writeFileSync(takes, 'not a folder');
}

async function recordOf(approvalId: string): Promise<ApprovalRecord> {
  const stored = await harness.core.approvals.get(approvalId);
  assert.equal(stored?.form, 'v2');
  return (stored as { record: ApprovalRecord }).record;
}

test('a crossing joins study.flags and raises to confirm, its line beside taken', async () => {
  const world = await ready();
  await workingInNorthwind(world);
  const prepared = await prepareSend(as(ALICE), 'acme/resend', fresh());
  assert.ok(prepared.riskFlags.includes(OTHER_WORKSPACE_FLAG));
  assert.equal(prepared.effectivePolicy, 'confirm', 'the live policy is chat: the flag raised it');
  assert.equal(prepared.policy, 'chat');
  assert.equal(prepared.preview.split('\n')[0], LINE, 'first in the preview');
  assert.match(prepared.preview, /Policy: confirm \(other-workspace\)/u);
  assert.match(prepared.nextStep, /own terminal/u);
  const record = await recordOf(prepared.approvalId);
  assert.ok(record.riskFlags.includes(OTHER_WORKSPACE_FLAG), 'the flag is in the record');
  assert.equal(record.otherWorkspaceLine, LINE, 'and the line');
  assert.match(record.bodyExcerpt ?? '', /^Here it is\./u, 'and the start of what it says, for the app');
  assert.equal(record.route, 'confirm');
});

test('with risk escalation off too, and before a security line', async () => {
  const world = await ready();
  await workingInNorthwind(world);
  await harness.core.config.update(
    (config) => ({ ...config, defaults: { ...config.defaults, riskEscalation: false } }),
    { consent: { kind: 'loosening-consent', paths: ['defaults.riskEscalation'] } },
  );
  harness.env.AGENT_COMMS_UPDATE_CHECK = 'on';
  harness.env.npm_config_registry = 'http://127.0.0.1:9/';
  const stateDir = harness.core.paths.stateDir;
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(
    updateCheckPath(stateDir),
    JSON.stringify({
      lastChecked: new Date().toISOString(),
      latest: '99.0.0',
      behind: true,
      release: { version: '99.0.0', security: true, needsDecision: false },
    }),
  );
  const prepared = await prepareSend(as(ALICE), 'acme/resend', fresh());
  assert.equal(prepared.effectivePolicy, 'confirm');
  assert.deepEqual(prepared.preview.split('\n').slice(0, 2), [LINE, SECURITY]);
});

test('an agent cannot claim it under chat, and only executeSend reaches Resend', async () => {
  const world = await ready();
  await workingInNorthwind(world);
  const prepared = await prepareSend(as(ALICE), 'acme/resend', fresh());
  await assert.rejects(executeSend(as(ALICE), 'acme/resend', { approvalId: prepared.approvalId }), {
    code: 'APPROVAL_PENDING',
  });
  assert.equal(harness.fake.sends().length, 0);
  assert.equal((await recordOf(prepared.approvalId)).state, 'pending', 'the person can still say yes');
});

test('under never nothing sends', async () => {
  const world = await ready('never');
  await workingInNorthwind(world);
  await assert.rejects(prepareSend(as(ALICE), 'acme/resend', fresh()), { code: 'POLICY_NEVER' });
  assert.equal(harness.fake.sends().length, 0);
});

test('the person’s terminal shows the line first, and their yes lets the session send it, once', async () => {
  const world = await ready();
  await workingInNorthwind(world);
  const prepared = await prepareSend(as(ALICE), 'acme/resend', fresh());
  const person = as(null, 'cli');
  const prompt = await beginSendApproval(person, prepared.approvalId);
  assert.equal(prompt.preview.split('\n')[0], LINE, 'from the record: the person is no session');
  await finishSendApproval(person, prepared.approvalId, prompt.challenge);
  await executeSend(as(ALICE), 'acme/resend', { approvalId: prepared.approvalId });
  assert.equal(harness.fake.sends().length, 1, 'it was shown the line, so the claim lets it go');
});

test('a matching send is unchanged byte for byte', async () => {
  const world = await ready();
  const alice = as(ALICE);
  const plain = await prepareSend(alice, 'acme/resend', fresh());
  await harness.core.takes.take({ channel: 'resend', accountId: world.acme, id: RECEIVED, thread: null }, ALICE);
  const matching = await prepareSend(alice, 'acme/resend', fresh());
  const normal = (preview: string) => preview.replaceAll(/ap_[A-Za-z0-9]+/gu, 'ap_');
  assert.equal(normal(matching.preview), normal(plain.preview));
  assert.deepEqual(matching.riskFlags, plain.riskFlags);
  assert.equal(matching.effectivePolicy, plain.effectivePolicy);
  assert.equal(Object.hasOwn(await recordOf(matching.approvalId), 'otherWorkspaceLine'), false);
  assert.equal(Object.hasOwn(await recordOf(matching.approvalId), 'bodyExcerpt'), false, 'nor what it says');
});

test('a matching send still goes, on a yes in the chat', async () => {
  await ready();
  const alice = as(ALICE);
  const prepared = await prepareSend(alice, 'acme/resend', fresh());
  assert.equal(prepared.effectivePolicy, 'chat');
  await executeSend(alice, 'acme/resend', { approvalId: prepared.approvalId });
  assert.equal(harness.fake.sends().length, 1);
});

test('a crossing since the prepare refuses at the claim', async () => {
  const world = await ready();
  const alice = as(ALICE);
  const prepared = await prepareSend(alice, 'acme/resend', fresh());
  assert.equal(prepared.effectivePolicy, 'chat');
  await workingInNorthwind(world);
  await assert.rejects(executeSend(alice, 'acme/resend', { approvalId: prepared.approvalId }), (error: unknown) => {
    assert.ok(error instanceof CommsError);
    assert.equal(error.code, 'APPROVAL_VOID');
    assert.match(error.message, /nothing was sent/u);
    assert.match(error.hint ?? '', /prepare it again/iu);
    assert.equal((error.details?.approval as { state: string } | undefined)?.state, 'revoked');
    return true;
  });
  assert.equal(harness.fake.sends().length, 0, 'nothing was sent');
  assert.equal((await recordOf(prepared.approvalId)).state, 'revoked');
  // Prepared again, it says so.
  const again = await prepareSend(alice, 'acme/resend', fresh());
  assert.equal(again.preview.split('\n')[0], LINE);
});

test('in both, a reply to an email it took, from that account: nothing changes, at the prepare and at the claim', async () => {
  const world = await ready();
  const alice = as(ALICE);
  await workingInNorthwind(world);
  await takeMessage(alice, 'acme/resend', RECEIVED, { step: 'take' });
  const prepared = await prepareSend(alice, 'acme/resend', reply());
  assert.deepEqual(prepared.riskFlags, []);
  assert.doesNotMatch(prepared.preview, /working on/u);
  assert.match(prepared.preview, /Taken by this session/u);
  await executeSend(alice, 'acme/resend', { approvalId: prepared.approvalId });
  assert.equal(harness.fake.sends().length, 1);
});

test('in both, a reply to an email handed over and never taken: Resend is asked which it answers', async () => {
  const world = await ready();
  const alice = as(ALICE);
  await workingInNorthwind(world);
  await harness.core.takes.recordHandOff({
    message: { channel: 'resend', accountId: world.acme, id: RECEIVED, thread: null },
    to: { sessionId: ALICE.sessionId, key: null, parent: null, folder: null, client: null },
    at: Date.now(),
  });
  const prepared = await prepareSend(alice, 'acme/resend', reply());
  assert.deepEqual(prepared.riskFlags, []);
  await executeSend(alice, 'acme/resend', { approvalId: prepared.approvalId });
  assert.equal(harness.fake.sends().length, 1);
});

test('in both, a reply to some other email than the one handed over: it is still a crossing', async () => {
  const world = await ready();
  const alice = as(ALICE);
  await workingInNorthwind(world);
  await harness.core.takes.recordHandOff({
    message: { channel: 'resend', accountId: world.acme, id: RECEIVED, thread: null },
    to: { sessionId: ALICE.sessionId, key: null, parent: null, folder: null, client: null },
    at: Date.now(),
  });
  const prepared = await prepareSend(alice, 'acme/resend', reply({ inReplyTo: '<another@client.test>' }));
  assert.equal(prepared.preview.split('\n')[0], BOTH);
  assert.ok(prepared.riskFlags.includes(OTHER_WORKSPACE_FLAG));
});

test('in both, a new email: the preflight, naming both', async () => {
  const world = await ready();
  const alice = as(ALICE);
  await workingInNorthwind(world);
  await takeMessage(alice, 'acme/resend', RECEIVED, { step: 'take' });
  const prepared = await prepareSend(alice, 'acme/resend', fresh());
  assert.equal(prepared.preview.split('\n')[0], BOTH);
});

test('a person at a terminal: nothing changes', async () => {
  const world = await ready();
  await workingInNorthwind(world);
  const person = as(null, 'cli');
  const prepared = await prepareSend(person, 'acme/resend', fresh());
  assert.deepEqual(prepared.riskFlags, []);
  assert.doesNotMatch(prepared.preview, /working on/u);
  await executeSend(person, 'acme/resend', { approvalId: prepared.approvalId });
  assert.equal(harness.fake.sends().length, 1);
});

test('F2: an agent’s shell that is no session, with a hand-off in another workspace: up to the person, naming nothing', async () => {
  const world = await ready();
  await harness.core.takes.recordHandOff({
    message: { channel: 'resend', accountId: world.northwind, id: THERE, thread: null },
    to: { sessionId: ALICE.sessionId, key: null, parent: null, folder: null, client: null },
    at: Date.now(),
  });
  const shell = as({ unmatched: true, marker: 'CLAUDECODE' }, 'cli');
  const prepared = await prepareSend(shell, 'acme/resend', fresh());
  assert.equal(
    prepared.preview.split('\n')[0],
    "Agent Comms can't tell which session this is, and a message of another workspace was handed to a session on this computer, so this send needs your yes.",
  );
  assert.equal(prepared.effectivePolicy, 'confirm');
  assert.ok(prepared.riskFlags.includes(OTHER_WORKSPACE_FLAG));
  await assert.rejects(executeSend(shell, 'acme/resend', { approvalId: prepared.approvalId }), {
    code: 'APPROVAL_PENDING',
  });
  assert.equal(harness.fake.sends().length, 0);
});

test('F2: the same shell with none elsewhere: nothing changes', async () => {
  await ready();
  const shell = as({ unmatched: true, marker: 'CLAUDECODE' }, 'cli');
  const prepared = await prepareSend(shell, 'acme/resend', fresh());
  assert.deepEqual(prepared.riskFlags, []);
  assert.equal(prepared.effectivePolicy, 'chat');
});

test('Review Focus 4: the store can’t be read at the prepare: up to confirm, with its line, and it does not crash', async () => {
  await ready();
  breakTheStore();
  const alice = as(ALICE);
  const prepared = await prepareSend(alice, 'acme/resend', fresh());
  assert.equal(prepared.preview.split('\n')[0], UNREAD);
  assert.equal(prepared.effectivePolicy, 'confirm');
  assert.equal((await recordOf(prepared.approvalId)).otherWorkspaceLine, UNREAD);
  await assert.rejects(executeSend(alice, 'acme/resend', { approvalId: prepared.approvalId }), {
    code: 'APPROVAL_PENDING',
  });
  assert.equal(harness.fake.sends().length, 0, 'never waved through');
});

/** Another session, on the same computer: a session id of its own, and a window of its own. */
const BOB: TakeHolder = {
  ...ALICE,
  key: 'bbbbbbbbbbbbbbbb',
  process: 'b2b2b2b2b2b2',
  sessionId: '22222222-3333-4444-8555-666666666666',
};

test('F10: another session working elsewhere is refused at this one’s approval and doesn’t void it: this one can still send', async () => {
  const world = await ready();
  const alice = as(ALICE);
  const prepared = await prepareSend(alice, 'acme/resend', fresh());
  const before = await recordOf(prepared.approvalId);
  assert.equal(before.preparedSessionId, ALICE.sessionId, 'the approval says which session prepared it');
  await harness.core.takes.take({ channel: 'resend', accountId: world.northwind, id: THERE, thread: null }, BOB);
  await assert.rejects(executeSend(as(BOB), 'acme/resend', { approvalId: prepared.approvalId }), (error: unknown) => {
    assert.ok(error instanceof CommsError);
    assert.equal(error.code, 'APPROVAL_REQUIRED');
    assert.equal(error.details?.reason, 'not-the-preparer');
    assert.match(error.message, /nothing was sent/u);
    assert.doesNotMatch(`${error.message} ${error.hint}`, /northwind/u, 'nothing of the other workspace');
    return true;
  });
  assert.equal(harness.fake.sends().length, 0);
  assert.equal((await recordOf(prepared.approvalId)).state, before.state, 'nothing was voided');
  await executeSend(alice, 'acme/resend', { approvalId: prepared.approvalId });
  assert.equal(harness.fake.sends().length, 1);
});

test('F8: the store can’t be read at the claim: refused, the approval as it was, and the next prepare goes to the person', async () => {
  await ready();
  const alice = as(ALICE);
  const prepared = await prepareSend(alice, 'acme/resend', fresh());
  const before = (await recordOf(prepared.approvalId)).state;
  breakTheStore();
  await assert.rejects(executeSend(alice, 'acme/resend', { approvalId: prepared.approvalId }), (error: unknown) => {
    assert.ok(error instanceof CommsError);
    assert.equal(error.code, 'TRANSIENT');
    assert.match(error.message, /nothing was sent/u);
    assert.match(error.message, /could not be read/u);
    assert.doesNotMatch(error.message, /started working/u, 'no message arrived');
    assert.match(error.hint ?? '', /doctor/u);
    return true;
  });
  assert.equal(harness.fake.sends().length, 0);
  assert.equal((await recordOf(prepared.approvalId)).state, before, 'nothing was voided');
  const again = await prepareSend(alice, 'acme/resend', fresh());
  assert.equal(again.preview.split('\n')[0], UNREAD);
});

test('F8: a brief read error doesn’t burn a yes: the same approval sends once the store reads again', async () => {
  await ready();
  const alice = as(ALICE);
  const prepared = await prepareSend(alice, 'acme/resend', fresh());
  breakTheStore();
  await assert.rejects(executeSend(alice, 'acme/resend', { approvalId: prepared.approvalId }), { code: 'TRANSIENT' });
  rmSync(join(harness.core.paths.stateDir, 'takes'));
  await executeSend(alice, 'acme/resend', { approvalId: prepared.approvalId });
  assert.equal(harness.fake.sends().length, 1);
});

test('F8: a caller that can’t be told apart since the prepare is refused, and doesn’t void: only a real crossing does', async () => {
  const world = await ready();
  const shell = as({ unmatched: true, marker: 'CLAUDECODE' }, 'cli');
  const prepared = await prepareSend(shell, 'acme/resend', fresh());
  const before = (await recordOf(prepared.approvalId)).state;
  const message = { channel: 'resend' as const, accountId: world.northwind, id: THERE, thread: null };
  await harness.core.takes.recordHandOff({
    message,
    to: { sessionId: ALICE.sessionId, key: null, parent: null, folder: null, client: null },
    at: Date.now(),
  });
  await assert.rejects(executeSend(shell, 'acme/resend', { approvalId: prepared.approvalId }), (error: unknown) => {
    assert.ok(error instanceof CommsError);
    assert.equal(error.code, 'APPROVAL_REQUIRED');
    assert.equal(error.details?.reason, 'cannot-tell');
    assert.doesNotMatch(`${error.message} ${error.hint}`, /northwind/u, 'nothing of the other workspace');
    return true;
  });
  assert.equal(harness.fake.sends().length, 0);
  assert.equal((await recordOf(prepared.approvalId)).state, before);
  await harness.core.takes.endHandOff(message, { sessionId: ALICE.sessionId, key: null });
  await executeSend(shell, 'acme/resend', { approvalId: prepared.approvalId });
  assert.equal(harness.fake.sends().length, 1);
});

test('Review Focus 4: a reply with the store unreadable: up to confirm too, since no take can name it, and it does not crash', async () => {
  await ready();
  breakTheStore();
  const alice = as(ALICE);
  const prepared = await prepareSend(alice, 'acme/resend', reply());
  assert.equal(prepared.preview.split('\n')[0], UNREAD);
  assert.equal(prepared.effectivePolicy, 'confirm');
  assert.equal(harness.fake.sends().length, 0);
});
