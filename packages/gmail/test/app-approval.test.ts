import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DESKTOP_RELEASE_IDENTIFIER, type DesktopOrigin } from '@agentcomms/core';
import { SCOPES } from '../src/auth/scopes.ts';
import { type Harness, newHarness } from './support/harness.ts';
import { cli, pendingApproval } from './support/surfaces.ts';

/*
 * The desktop app's own approval in Gmail's CLI (screens rework §9): `--app-approval <id>`, as core's commands take it.
 * The app prepares the change with `--json` and no terminal, shows its preview, and on the person's press runs the same
 * command with the approval it was given: on macOS only when the app itself started the command (core's
 * `desktopAppOrigin`), which these tests hand in, since a test is never the signed app. Refused to an agent's shell,
 * where nothing attests the app, beside `--approval`, and on a finish. Every mailbox is made up.
 */

const ATTESTED = async (): Promise<DesktopOrigin> => ({
  ok: true,
  build: 'release',
  identifier: DESKTOP_RELEASE_IDENTIFIER,
});
const UNATTESTED = async (): Promise<DesktopOrigin> => ({ ok: false, reason: 'unattested-platform' });
const NOT_THE_APP = async (): Promise<DesktopOrigin> => ({ ok: false, reason: 'not-agent-comms', parent: 'sh' });

async function mailbox(tier: 'read' | 'organize' = 'organize'): Promise<Harness> {
  const harness = await newHarness({ accounts: [{ sub: 'sub-1', email: 'ana@acme.example' }] });
  await harness.connectInbox({
    alias: 'work',
    email: 'ana@acme.example',
    sub: 'sub-1',
    scopes: tier === 'read' ? [SCOPES.gmailReadonly] : [SCOPES.gmailModify],
    tier,
  });
  return harness;
}

/** How the approval `approvalId` was approved, from the shared store. */
async function approvedVia(harness: Harness, approvalId: string): Promise<string | undefined> {
  const record = (await harness.core.approvals.list()).find(
    (one) => one.form === 'v2' && one.record.approvalId === approvalId,
  );
  assert.ok(record, `approval ${approvalId} is there`);
  return record.form === 'v2' ? record.record.approvedVia : undefined;
}

test('signing in again with more access starts from the app once the person approved it there', async () => {
  const harness = await mailbox('read');
  const words = ['inbox', 'reauth', 'work', '--tier', 'organize', '--start', '--json'];
  const approvalId = pendingApproval(await cli(harness, words));
  const started = await cli(harness, [...words, '--app-approval', approvalId], { appOrigin: ATTESTED });
  assert.equal(started.code, 0, started.stdout + started.stderr);
  const flow = started.envelope<{ flowId: string; authUrl: string }>().data;
  assert.ok(flow?.authUrl, started.stdout);
  assert.equal(await approvedVia(harness, approvalId), 'app');
  // Finished as the app finishes it, so the listener does not wait out its life after the test.
  await fetch(harness.google.consent(flow.authUrl, { sub: 'sub-1' }));
  const finished = await cli(harness, ['inbox', 'reauth', 'work', '--finish', flow.flowId, '--wait', '10', '--json']);
  assert.equal(finished.code, 0, finished.stdout);
  assert.equal((await harness.core.config.load()).inboxes.work?.tier, 'organize');
});

test("the app's approval is refused where nothing attests the app, to a parent that is not it, and to an agent", async () => {
  const harness = await mailbox('read');
  const words = ['inbox', 'reauth', 'work', '--tier', 'organize', '--start', '--json'];
  for (const [origin, env, reason] of [
    [UNATTESTED, {}, 'ORIGIN_UNATTESTED'],
    [NOT_THE_APP, {}, 'not-agent-comms'],
    [ATTESTED, { CLAUDECODE: '1' }, undefined],
  ] as const) {
    const approvalId = pendingApproval(await cli(harness, words));
    const refused = await cli(harness, [...words, '--app-approval', approvalId], { appOrigin: origin, env });
    assert.equal(refused.code, 10, refused.stdout);
    const error = refused.envelope().error;
    assert.equal(error?.code, 'APPROVAL_REQUIRED', refused.stdout);
    if (reason !== undefined) assert.equal(error?.details?.reason, reason);
    assert.notEqual(await approvedVia(harness, approvalId), 'app');
    assert.equal((await harness.core.config.load()).inboxes.work?.tier, 'read', 'nothing changed');
  }
});

test("the app's approval never rides with --approval, and a finish takes neither", async () => {
  const harness = await mailbox('read');
  const words = ['inbox', 'reauth', 'work', '--tier', 'organize', '--start', '--json'];
  const approvalId = pendingApproval(await cli(harness, words));
  const both = await cli(harness, [...words, '--approval', approvalId, '--app-approval', approvalId], {
    appOrigin: ATTESTED,
  });
  assert.equal(both.code, 64, both.stdout);
  const finish = await cli(
    harness,
    ['inbox', 'reauth', 'work', '--finish', 'fl_AAAAAAAAAAAAAAAAAAAAAA', '--app-approval', approvalId, '--json'],
    { appOrigin: ATTESTED },
  );
  assert.equal(finish.code, 64, finish.stdout);
  assert.match(finish.envelope().error?.message ?? '', /--finish collects a sign-in already started/);
  // Adding a mailbox asks no approval, so its command has no such option at all.
  const add = await cli(harness, ['inbox', 'add', 'home', '--start', '--app-approval', approvalId, '--json']);
  assert.equal(add.code, 64, add.stdout);
});

test('a looser send or change policy is made from the app once approved there, and a tighter one at once', async () => {
  const harness = await mailbox();
  const never = await cli(harness, ['inbox', 'policy', 'work', '--send', 'never', '--change', 'confirm', '--json']);
  assert.equal(never.code, 0, never.stdout);
  for (const words of [
    ['inbox', 'policy', 'work', '--send', 'chat', '--json'],
    ['inbox', 'policy', 'work', '--change', 'chat', '--json'],
  ]) {
    const approvalId = pendingApproval(await cli(harness, words));
    const made = await cli(harness, [...words, '--app-approval', approvalId], { appOrigin: ATTESTED });
    assert.equal(made.code, 0, made.stdout);
    assert.equal(await approvedVia(harness, approvalId), 'app');
  }
  const inbox = (await harness.core.config.load()).inboxes.work;
  assert.deepEqual([inbox?.sendPolicy, inbox?.changePolicy], ['chat', 'chat']);
});

test('disconnecting a mailbox is approved in the app, and refused there where nothing attests it', async () => {
  const harness = await mailbox();
  const words = ['inbox', 'remove', 'work', '--json'];
  const first = pendingApproval(await cli(harness, words));
  const refused = await cli(harness, [...words, '--app-approval', first], { appOrigin: UNATTESTED });
  assert.equal(refused.code, 10, refused.stdout);
  assert.equal(refused.envelope().error?.details?.reason, 'ORIGIN_UNATTESTED');
  assert.ok((await harness.core.config.load()).inboxes.work, 'still connected');
  const approvalId = pendingApproval(await cli(harness, words));
  const removed = await cli(harness, [...words, '--app-approval', approvalId], { appOrigin: ATTESTED });
  assert.equal(removed.code, 0, removed.stdout);
  assert.equal((await harness.core.config.load()).inboxes.work, undefined);
  assert.equal(await approvedVia(harness, approvalId), 'app');
});
