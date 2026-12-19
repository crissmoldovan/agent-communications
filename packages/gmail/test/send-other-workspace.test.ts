import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  type ApprovalRecord,
  CommsError,
  type Config,
  OTHER_WORKSPACE_FLAG,
  publicApproval,
  type TakeHolder,
  updateCheckPath,
} from '@agentcomms/core';
import { GmailContext } from '../src/context.ts';
import { createDraft, replyDraft } from '../src/operations/drafts.ts';
import { beginApproval, executeSend, finishApproval, prepareSend } from '../src/operations/send.ts';
import { takeMessage } from '../src/operations/take.ts';
import { DRAFT_SEND_PATH, type FakeMessage } from './support/fake-google.ts';
import { type Harness, migrateNamesForTest, newHarness } from './support/harness.ts';

/** New in 0.38 and built on macOS: the take store reads no session parent there (§12), so an unreadable record takes another path. Windows follows after 0.38. */
const WINDOWS_LATER =
  process.platform === 'win32' &&
  'new in 0.38, Windows after it: the take store reads no session parent there (§12), so an unreadable record takes another path.';

/*
 * The preflight, in Gmail (design 2026-11-06-workspaces WS36): a session working on a message of one workspace, about to
 * send from a mailbox of another, is told so first, and it takes the person's yes. When they match, nothing changes by a
 * byte. Everything runs against the fake Google with a temporary home: nothing is sent anywhere. Two sessions are two
 * Claude Code session ids, as two windows are, and the message in the other workspace is a take written straight into
 * this harness's store.
 */

const ALICE = '11111111-1111-4111-8111-111111111111';
const ACME = 'acc_AAAAAAAAAAAAAAAA';
const ACME_MESSAGE = { channel: 'slack' as const, accountId: ACME, id: 'C1/1700000000.000100', thread: null };
const LINE = 'This session is working on a message in acme. This would send from northwind/gmail, in northwind.';
const BOTH =
  'This session is working on messages in acme and northwind. This would send from northwind/gmail, in northwind.';
const UNREAD =
  "Agent Comms couldn't read a record of what sessions on this computer are working on, so this send needs your yes. Agent Comms doctor names the record and says how to clear it.";
const SECURITY = 'A security fix is out (99.0.0): update first, or approve to send anyway';

function inbound(id: string, messageId: string): FakeMessage {
  return {
    id,
    threadId: `t_${id}`,
    labelIds: ['INBOX'],
    internalDate: String(Date.parse('2026-11-06T09:00:00Z')),
    payload: {
      partId: '',
      mimeType: 'text/plain',
      headers: [
        { name: 'From', value: 'Sam Lee <sam@partner.test>' },
        { name: 'To', value: 'Jo Example <jo@example.test>' },
        { name: 'Subject', value: 'Tuesday' },
        { name: 'Message-ID', value: messageId },
      ],
      body: { size: 5, data: Buffer.from('Hello', 'utf8').toString('base64url') },
    },
  };
}

interface World {
  harness: Harness;
  id: string;
  alice: GmailContext;
  /** The person at their own terminal: a command with no window and no session id. */
  person: GmailContext;
  sends: () => number;
}

/** `northwind/gmail`, this mailbox, and `acme/slack`, an account of another workspace. */
async function world(
  options: { sendPolicy?: 'chat' | 'confirm' | 'never'; escalation?: boolean } = {},
): Promise<World> {
  const harness = await newHarness({
    accounts: [
      {
        sub: 'sub-1',
        email: 'jo@example.test',
        messages: { m1: inbound('m1', '<m1@mail.partner.test>') },
        sendAs: [{ sendAsEmail: 'jo@example.test', displayName: 'Jo Example', isDefault: true, isPrimary: true }],
      },
    ],
  });
  await harness.connectInbox({
    alias: 'work',
    email: 'jo@example.test',
    sub: 'sub-1',
    sendPolicy: options.sendPolicy ?? 'chat',
  });
  await migrateNamesForTest(harness, ['work=northwind/gmail']);
  await harness.core.config.update(
    (config): Config => ({
      ...config,
      defaults: { ...config.defaults, riskEscalation: options.escalation === true },
      accounts: {
        ...config.accounts,
        'acme/slack': {
          id: ACME,
          platform: 'slack',
          workspace: 'T_ACME',
          userId: 'U_ME',
          tier: 'read',
          grantedScopes: [],
          secretRef: `slack/token/${ACME}`,
          createdAt: '2026-11-06T09:00:00.000Z',
        } as never,
      },
    }),
    { consent: { kind: 'loosening-consent', paths: ['defaults.riskEscalation'] } },
  );
  const id = (await harness.core.config.load()).inboxes['northwind/gmail']?.id as string;
  return {
    harness,
    id,
    alice: new GmailContext({
      core: harness.core,
      env: { ...harness.env, CLAUDE_CODE_SESSION_ID: ALICE },
      surface: 'mcp',
    }),
    person: new GmailContext({ core: harness.core, env: harness.env, surface: 'cli' }),
    sends: () => harness.google.requests.filter((request) => request.path === DRAFT_SEND_PATH).length,
  };
}

/** This session, as a take in another account holds it: it is the session id that matches, as for any window. */
const ALICE_ELSEWHERE: TakeHolder = {
  key: 'aaaaaaaaaaaaaaaa',
  grouped: true,
  process: 'a1a1a1a1a1a1',
  sessionId: ALICE,
  parent: null,
  folder: '/example/home/work/acme-site',
  client: null,
};

async function draftOf(context: GmailContext): Promise<string> {
  const draft = await createDraft(context, 'northwind/gmail', {
    to: ['sam@partner.test'],
    subject: 'Tuesday',
    text: 'Tuesday works for me.',
  });
  return draft.draftId;
}

async function workingInAcme(w: World): Promise<void> {
  await w.harness.core.takes.take(ACME_MESSAGE, ALICE_ELSEWHERE);
}

async function recordOf(w: World, approvalId: string): Promise<ApprovalRecord> {
  const stored = await w.harness.core.approvals.get(approvalId);
  assert.equal(stored?.form, 'v2');
  return (stored as { record: ApprovalRecord }).record;
}

/** A preview with what differs between two prepares taken out: the approval's id, and the draft's. */
function normalised(preview: string, draftId: string): string {
  return preview.replaceAll(/ap_[A-Za-z0-9]+/gu, 'ap_').replaceAll(draftId, 'draft');
}

test('a crossing adds the flag and raises to confirm, with riskEscalation off too', async () => {
  const w = await world({ escalation: false });
  await workingInAcme(w);
  const prepared = await prepareSend(w.alice, 'northwind/gmail', await draftOf(w.alice));
  assert.ok(prepared.riskFlags.includes(OTHER_WORKSPACE_FLAG));
  assert.equal(prepared.effectivePolicy, 'confirm', 'the live policy is chat: the flag raised it');
  assert.equal(prepared.policy, 'chat');
  assert.match(prepared.preview, /Policy: confirm/u);
  assert.match(prepared.nextStep, /terminal/u);
  assert.equal(w.sends(), 0);
});

test('with riskEscalation on, it joins the flags risk escalation raises, and raises the send alike', async () => {
  const w = await world({ escalation: true });
  await workingInAcme(w);
  const prepared = await prepareSend(w.alice, 'northwind/gmail', await draftOf(w.alice));
  assert.equal(prepared.riskFlags[0], OTHER_WORKSPACE_FLAG);
  assert.equal(prepared.effectivePolicy, 'confirm');
});

test('its line is first in the preview, before a security line', async () => {
  const w = await world();
  await workingInAcme(w);
  w.harness.env.AGENT_COMMS_UPDATE_CHECK = 'on';
  w.harness.env.npm_config_registry = 'http://127.0.0.1:9/';
  const stateDir = w.harness.core.paths.stateDir;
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
  const alice = new GmailContext({
    core: w.harness.core,
    env: { ...w.harness.env, CLAUDE_CODE_SESSION_ID: ALICE },
    surface: 'mcp',
  });
  const prepared = await prepareSend(alice, 'northwind/gmail', await draftOf(alice));
  const lines = prepared.preview.split('\n');
  assert.equal(lines[0], LINE);
  assert.equal(lines[1], SECURITY);
  assert.match(prepared.preview, /SEND PREVIEW/u, 'the preview is all there below them');
});

test('the flag and line are in the approval record, and on what a list shows', async () => {
  const w = await world();
  await workingInAcme(w);
  const prepared = await prepareSend(w.alice, 'northwind/gmail', await draftOf(w.alice));
  const record = await recordOf(w, prepared.approvalId);
  assert.deepEqual(record.riskFlags, [OTHER_WORKSPACE_FLAG]);
  assert.equal(record.otherWorkspaceLine, LINE);
  assert.equal(record.requiredPolicy, 'confirm');
  assert.equal(record.route, 'confirm');
  const { stored, outcome } = await w.harness.core.approvals.inspect(prepared.approvalId, {
    kind: 'send',
    owner: w.id,
  });
  assert.equal(publicApproval(stored, outcome).otherWorkspaceLine, LINE, 'the app reads it from here');
  // What it says, for the app's "What it says": its start on the record, enveloped where the app's own list shows it,
  // and nowhere else — the list is every agent's (the security review of feat/0.37-left2, finding 1).
  assert.equal(record.bodyExcerpt, 'Tuesday works for me.');
  assert.match(
    publicApproval(stored, outcome, { bodyExcerpt: true }).bodyExcerpt ?? '',
    /^<untrusted-content [^>]*field="body"[\s\S]*Tuesday works/u,
  );
  assert.equal(Object.hasOwn(publicApproval(stored, outcome), 'bodyExcerpt'), false, 'not by default');
});

test('the person’s terminal shows the line first, and their yes lets the session send it, once', async () => {
  const w = await world();
  await workingInAcme(w);
  const prepared = await prepareSend(w.alice, 'northwind/gmail', await draftOf(w.alice));
  const prompt = await beginApproval(w.person, prepared.approvalId);
  assert.equal(prompt.preview.split('\n')[0], LINE, 'from the record: the person is no session');
  assert.equal(prompt.effectivePolicy, 'confirm');
  await finishApproval(w.person, prepared.approvalId, prompt.challenge);
  assert.ok((await executeSend(w.alice, 'northwind/gmail', { approvalId: prepared.approvalId })).sentMessageId);
  assert.equal(w.sends(), 1, 'it was shown the line, so the claim lets it go');
});

test('an agent cannot claim it under chat', async () => {
  const w = await world({ sendPolicy: 'chat' });
  await workingInAcme(w);
  const prepared = await prepareSend(w.alice, 'northwind/gmail', await draftOf(w.alice));
  await assert.rejects(executeSend(w.alice, 'northwind/gmail', { approvalId: prepared.approvalId }), {
    code: 'APPROVAL_PENDING',
  });
  assert.equal(w.sends(), 0);
  assert.equal((await recordOf(w, prepared.approvalId)).state, 'pending', 'the person can still say yes');
});

test('under never nothing sends', async () => {
  const w = await world({ sendPolicy: 'never' });
  await workingInAcme(w);
  const draftId = await draftOf(w.alice);
  await assert.rejects(prepareSend(w.alice, 'northwind/gmail', draftId), { code: 'POLICY_NEVER' });
  assert.equal(w.sends(), 0);
});

test('a matching send: not one byte of its preview changed', async () => {
  const w = await world();
  const first = await draftOf(w.alice);
  const plain = await prepareSend(w.alice, 'northwind/gmail', first);
  // Holding a message in this workspace, by hand-off: a new message answers nothing, and there is nothing to say.
  await w.harness.core.takes.recordHandOff({
    message: { channel: 'gmail', accountId: w.id, id: 'm1', thread: null },
    to: { sessionId: ALICE, key: null, parent: null, folder: null, client: null },
    at: Date.now(),
  });
  const second = await draftOf(w.alice);
  const matching = await prepareSend(w.alice, 'northwind/gmail', second);
  assert.equal(normalised(matching.preview, second), normalised(plain.preview, first));
  assert.deepEqual(matching.riskFlags, []);
  assert.equal(matching.effectivePolicy, 'chat');
  const record = await recordOf(w, matching.approvalId);
  assert.equal(record.otherWorkspaceLine, undefined, 'and no line on the record');
  assert.equal(Object.hasOwn(record, 'otherWorkspaceLine'), false);
  assert.equal(Object.hasOwn(record, 'bodyExcerpt'), false, 'nor what it says');
  assert.equal(record.route, 'chat');
  // It goes on a yes in the chat, as it did.
  assert.ok((await executeSend(w.alice, 'northwind/gmail', { approvalId: matching.approvalId })).sentMessageId);
  assert.equal(w.sends(), 1);
});

test('in both, answering a message it took from that account: nothing changes, at the prepare and at the claim', async () => {
  const w = await world();
  await workingInAcme(w);
  await takeMessage(w.alice, 'northwind/gmail', 'm1', {});
  const draft = await replyDraft(w.alice, 'northwind/gmail', 'm1', { text: 'Tuesday works.' });
  const prepared = await prepareSend(w.alice, 'northwind/gmail', draft.draftId);
  assert.deepEqual(prepared.riskFlags, []);
  assert.doesNotMatch(prepared.preview, /working on/u);
  assert.equal(prepared.effectivePolicy, 'chat');
  assert.ok((await executeSend(w.alice, 'northwind/gmail', { approvalId: prepared.approvalId })).sentMessageId);
  assert.equal(w.sends(), 1);
});

test('in both, answering a message handed over and never taken: Gmail is asked what it answers, at the claim too', async () => {
  const w = await world();
  await workingInAcme(w);
  await w.harness.core.takes.recordHandOff({
    message: { channel: 'gmail', accountId: w.id, id: 'm1', thread: null },
    to: { sessionId: ALICE, key: null, parent: null, folder: null, client: null },
    at: Date.now(),
  });
  assert.equal(await w.harness.core.takes.recordsIn(w.id), false, 'no take record is in this mailbox');
  const draft = await replyDraft(w.alice, 'northwind/gmail', 'm1', { text: 'Tuesday works.' });
  const prepared = await prepareSend(w.alice, 'northwind/gmail', draft.draftId);
  assert.deepEqual(prepared.riskFlags, []);
  assert.ok((await executeSend(w.alice, 'northwind/gmail', { approvalId: prepared.approvalId })).sentMessageId);
  assert.equal(w.sends(), 1);
});

test('in both, a new message: the preflight, naming both', async () => {
  const w = await world();
  await workingInAcme(w);
  await takeMessage(w.alice, 'northwind/gmail', 'm1', {});
  const prepared = await prepareSend(w.alice, 'northwind/gmail', await draftOf(w.alice));
  assert.equal(prepared.preview.split('\n')[0], BOTH);
  assert.ok(prepared.riskFlags.includes(OTHER_WORKSPACE_FLAG));
});

test('a crossing that appeared since the prepare refuses at the claim: void, "prepare it again", and nothing sent', async () => {
  const w = await world();
  const draftId = await draftOf(w.alice);
  const prepared = await prepareSend(w.alice, 'northwind/gmail', draftId);
  assert.deepEqual(prepared.riskFlags, []);
  await workingInAcme(w);
  await assert.rejects(
    executeSend(w.alice, 'northwind/gmail', { approvalId: prepared.approvalId }),
    (error: unknown) => {
      assert.ok(error instanceof CommsError);
      assert.equal(error.code, 'APPROVAL_VOID');
      assert.match(error.message, /nothing was sent/u);
      assert.match(error.hint ?? '', /prepare it again/iu);
      assert.equal((error.details?.approval as { state: string } | undefined)?.state, 'revoked');
      return true;
    },
  );
  assert.equal(w.sends(), 0, 'nothing was sent');
  assert.equal((await recordOf(w, prepared.approvalId)).state, 'revoked', 'and the approval cannot be used again');
  // Prepared again, it says so, and it goes to the person.
  const again = await prepareSend(w.alice, 'northwind/gmail', draftId);
  assert.equal(again.preview.split('\n')[0], LINE);
  assert.equal(again.effectivePolicy, 'confirm');
});

test('a crossing since the person’s yes refuses too: what they approved did not say it', async () => {
  const w = await world({ sendPolicy: 'confirm' });
  const prepared = await prepareSend(w.alice, 'northwind/gmail', await draftOf(w.alice));
  const prompt = await beginApproval(w.person, prepared.approvalId);
  await finishApproval(w.person, prepared.approvalId, prompt.challenge);
  await workingInAcme(w);
  await assert.rejects(executeSend(w.alice, 'northwind/gmail', { approvalId: prepared.approvalId }), {
    code: 'APPROVAL_VOID',
  });
  assert.equal(w.sends(), 0);
});

test('a person at a terminal: nothing changes, whatever a session is working on', async () => {
  const w = await world();
  await workingInAcme(w);
  const draftId = await draftOf(w.person);
  const prepared = await prepareSend(w.person, 'northwind/gmail', draftId);
  assert.deepEqual(prepared.riskFlags, []);
  assert.doesNotMatch(prepared.preview, /working on/u);
  assert.equal(prepared.effectivePolicy, 'chat');
  assert.ok((await executeSend(w.person, 'northwind/gmail', { approvalId: prepared.approvalId })).sentMessageId);
  assert.equal(w.sends(), 1);
});

const CANNOT_TELL =
  "Agent Comms can't tell which session this is, and a message of another workspace was handed to a session on this computer, so this send needs your yes.";

/** An agent's shell that joined no window and has no session id: not the person, and no session anything can match. */
function agentShell(w: World): GmailContext {
  return new GmailContext({ core: w.harness.core, env: { ...w.harness.env, CLAUDECODE: '1' }, surface: 'cli' });
}

test('F2: an agent’s shell that is no session, with a hand-off in another workspace: up to the person, naming nothing', async () => {
  const w = await world();
  await w.harness.core.takes.recordHandOff({
    message: ACME_MESSAGE,
    to: { sessionId: ALICE, key: null, parent: null, folder: null, client: null },
    at: Date.now(),
  });
  const shell = agentShell(w);
  const prepared = await prepareSend(shell, 'northwind/gmail', await draftOf(shell));
  assert.equal(prepared.preview.split('\n')[0], CANNOT_TELL);
  assert.ok(prepared.riskFlags.includes(OTHER_WORKSPACE_FLAG));
  assert.equal(prepared.effectivePolicy, 'confirm');
  assert.doesNotMatch(prepared.preview.split('\n')[0] ?? '', /acme/u, 'nothing of the other workspace');
  await assert.rejects(executeSend(shell, 'northwind/gmail', { approvalId: prepared.approvalId }), {
    code: 'APPROVAL_PENDING',
  });
  assert.equal(w.sends(), 0);
});

test('F2: the same shell with no hand-off elsewhere: nothing changes', async () => {
  const w = await world();
  const shell = agentShell(w);
  const prepared = await prepareSend(shell, 'northwind/gmail', await draftOf(shell));
  assert.deepEqual(prepared.riskFlags, []);
  assert.equal(prepared.effectivePolicy, 'chat');
  assert.ok((await executeSend(shell, 'northwind/gmail', { approvalId: prepared.approvalId })).sentMessageId);
  assert.equal(w.sends(), 1);
});

test('F2: a hand-off elsewhere says nothing to the person at their terminal', async () => {
  const w = await world();
  await w.harness.core.takes.recordHandOff({
    message: ACME_MESSAGE,
    to: { sessionId: ALICE, key: null, parent: null, folder: null, client: null },
    at: Date.now(),
  });
  const prepared = await prepareSend(w.person, 'northwind/gmail', await draftOf(w.person));
  assert.deepEqual(prepared.riskFlags, []);
  assert.equal(prepared.effectivePolicy, 'chat');
});

test('Review Focus 4: the store can’t be read at the prepare: up to confirm, with its line, and it does not crash', async () => {
  const w = await world();
  const takes = join(w.harness.core.paths.stateDir, 'takes');
  rmSync(takes, { recursive: true, force: true });
  mkdirSync(w.harness.core.paths.stateDir, { recursive: true });
  writeFileSync(takes, 'not a folder');
  const prepared = await prepareSend(w.alice, 'northwind/gmail', await draftOf(w.alice));
  assert.equal(prepared.preview.split('\n')[0], UNREAD);
  assert.ok(prepared.riskFlags.includes(OTHER_WORKSPACE_FLAG));
  assert.equal(prepared.effectivePolicy, 'confirm');
  assert.equal((await recordOf(w, prepared.approvalId)).otherWorkspaceLine, UNREAD);
  await assert.rejects(executeSend(w.alice, 'northwind/gmail', { approvalId: prepared.approvalId }), {
    code: 'APPROVAL_PENDING',
  });
  assert.equal(w.sends(), 0, 'never waved through');
});

/** Another session, on the same computer: a session id of its own, and a window of its own. */
const BOB = '22222222-2222-4222-8222-222222222222';
const BOB_ELSEWHERE: TakeHolder = {
  ...ALICE_ELSEWHERE,
  key: 'bbbbbbbbbbbbbbbb',
  process: 'b2b2b2b2b2b2',
  sessionId: BOB,
};

function bobOf(w: World): GmailContext {
  return new GmailContext({
    core: w.harness.core,
    env: { ...w.harness.env, CLAUDE_CODE_SESSION_ID: BOB },
    surface: 'mcp',
  });
}

test('F10: another session working elsewhere is refused at this one’s approval and doesn’t void it: this one can still send', async () => {
  const w = await world();
  const prepared = await prepareSend(w.alice, 'northwind/gmail', await draftOf(w.alice));
  const before = await recordOf(w, prepared.approvalId);
  assert.equal(before.preparedSessionId, ALICE, 'the approval says which session prepared it');
  await w.harness.core.takes.take(ACME_MESSAGE, BOB_ELSEWHERE);
  await assert.rejects(
    executeSend(bobOf(w), 'northwind/gmail', { approvalId: prepared.approvalId }),
    (error: unknown) => {
      assert.ok(error instanceof CommsError);
      assert.equal(error.code, 'APPROVAL_REQUIRED');
      assert.equal(error.details?.reason, 'not-the-preparer');
      assert.match(error.message, /nothing was sent/u);
      assert.doesNotMatch(`${error.message} ${error.hint}`, /acme/u, 'nothing of the other workspace');
      return true;
    },
  );
  assert.equal(w.sends(), 0);
  assert.equal((await recordOf(w, prepared.approvalId)).state, before.state, 'nothing was voided');
  assert.ok((await executeSend(w.alice, 'northwind/gmail', { approvalId: prepared.approvalId })).sentMessageId);
  assert.equal(w.sends(), 1);
});

test('F10: an approval the person prepared names no session, and a session working elsewhere can’t void it', async () => {
  const w = await world();
  const prepared = await prepareSend(w.person, 'northwind/gmail', await draftOf(w.person));
  const before = await recordOf(w, prepared.approvalId);
  assert.equal(Object.hasOwn(before, 'preparedSessionId'), false);
  assert.equal(Object.hasOwn(before, 'preparedSessionKey'), false);
  await workingInAcme(w);
  await assert.rejects(executeSend(w.alice, 'northwind/gmail', { approvalId: prepared.approvalId }), {
    code: 'APPROVAL_REQUIRED',
  });
  assert.equal((await recordOf(w, prepared.approvalId)).state, before.state);
  assert.equal(w.sends(), 0);
});

test('F8: the store can’t be read at the claim: refused, the approval as it was, and the next prepare goes to the person', async () => {
  const w = await world();
  const draftId = await draftOf(w.alice);
  const prepared = await prepareSend(w.alice, 'northwind/gmail', draftId);
  const before = (await recordOf(w, prepared.approvalId)).state;
  const takes = join(w.harness.core.paths.stateDir, 'takes');
  rmSync(takes, { recursive: true, force: true });
  writeFileSync(takes, 'not a folder');
  await assert.rejects(
    executeSend(w.alice, 'northwind/gmail', { approvalId: prepared.approvalId }),
    (error: unknown) => {
      assert.ok(error instanceof CommsError);
      assert.equal(error.code, 'TRANSIENT');
      assert.match(error.message, /nothing was sent/u);
      assert.match(error.message, /could not be read/u);
      assert.doesNotMatch(error.message, /started working/u, 'no message arrived');
      assert.match(error.hint ?? '', /doctor/u);
      return true;
    },
  );
  assert.equal(w.sends(), 0);
  assert.equal((await recordOf(w, prepared.approvalId)).state, before, 'nothing was voided');
  const again = await prepareSend(w.alice, 'northwind/gmail', draftId);
  assert.equal(again.preview.split('\n')[0], UNREAD);
});

test('F8: a brief read error doesn’t burn a yes the person already gave: the same approval sends once it reads again', async () => {
  const w = await world({ sendPolicy: 'confirm' });
  const prepared = await prepareSend(w.alice, 'northwind/gmail', await draftOf(w.alice));
  const prompt = await beginApproval(w.person, prepared.approvalId);
  await finishApproval(w.person, prepared.approvalId, prompt.challenge);
  const takes = join(w.harness.core.paths.stateDir, 'takes');
  rmSync(takes, { recursive: true, force: true });
  writeFileSync(takes, 'not a folder');
  await assert.rejects(executeSend(w.alice, 'northwind/gmail', { approvalId: prepared.approvalId }), {
    code: 'TRANSIENT',
  });
  assert.equal(w.sends(), 0);
  assert.equal((await recordOf(w, prepared.approvalId)).state, 'approved');
  rmSync(takes);
  assert.ok((await executeSend(w.alice, 'northwind/gmail', { approvalId: prepared.approvalId })).sentMessageId);
  assert.equal(w.sends(), 1);
});

test('F8: a corrupt record since the prepare refuses the same way, and clearing it lets the same approval go', async () => {
  const w = await world();
  const prepared = await prepareSend(w.alice, 'northwind/gmail', await draftOf(w.alice));
  const folder = join(w.harness.core.paths.stateDir, 'takes', 'handoffs', ACME);
  mkdirSync(folder, { recursive: true });
  const record = join(folder, `${'a'.repeat(64)}.json`);
  writeFileSync(record, 'not a record');
  await assert.rejects(executeSend(w.alice, 'northwind/gmail', { approvalId: prepared.approvalId }), {
    code: 'TRANSIENT',
  });
  assert.equal(w.sends(), 0);
  rmSync(record);
  assert.ok((await executeSend(w.alice, 'northwind/gmail', { approvalId: prepared.approvalId })).sentMessageId);
  assert.equal(w.sends(), 1);
});

test('F8: a caller that can’t be told apart since the prepare is refused, and doesn’t void: only a real crossing does', async () => {
  const w = await world();
  const shell = agentShell(w);
  const prepared = await prepareSend(shell, 'northwind/gmail', await draftOf(shell));
  const before = (await recordOf(w, prepared.approvalId)).state;
  const session = { sessionId: ALICE, key: null, parent: null, folder: null, client: null };
  await w.harness.core.takes.recordHandOff({ message: ACME_MESSAGE, to: session, at: Date.now() });
  await assert.rejects(executeSend(shell, 'northwind/gmail', { approvalId: prepared.approvalId }), (error: unknown) => {
    assert.ok(error instanceof CommsError);
    assert.equal(error.code, 'APPROVAL_REQUIRED');
    assert.equal(error.details?.reason, 'cannot-tell');
    assert.match(error.hint ?? '', /prepare it again/iu);
    assert.doesNotMatch(`${error.message} ${error.hint}`, /acme/u, 'nothing of the other workspace');
    return true;
  });
  assert.equal(w.sends(), 0);
  assert.equal((await recordOf(w, prepared.approvalId)).state, before);
  await w.harness.core.takes.endHandOff(ACME_MESSAGE, { sessionId: ALICE, key: null });
  assert.ok((await executeSend(shell, 'northwind/gmail', { approvalId: prepared.approvalId })).sentMessageId);
  assert.equal(w.sends(), 1);
});

test('F9: a reply with the store unreadable stays refused, says the record could not be read, and points at the doctor', {
  skip: WINDOWS_LATER,
}, async () => {
  const w = await world();
  const draft = await replyDraft(w.alice, 'northwind/gmail', 'm1', { text: 'Tuesday works.' });
  const takes = join(w.harness.core.paths.stateDir, 'takes');
  rmSync(takes, { recursive: true, force: true });
  writeFileSync(takes, 'not a folder');
  await assert.rejects(prepareSend(w.alice, 'northwind/gmail', draft.draftId), (error: unknown) => {
    assert.ok(error instanceof CommsError, `a refusal, not the file system's words: ${String(error)}`);
    assert.equal(error.code, 'TAKE_UNREADABLE');
    assert.match(error.message, /could not be read/u);
    assert.doesNotMatch(`${error.message} ${error.hint}`, /another session/u);
    assert.match(error.hint ?? '', /doctor/u);
    return true;
  });
  assert.equal(w.sends(), 0);
});
