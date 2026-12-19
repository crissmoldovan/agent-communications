import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { DESKTOP_RELEASE_IDENTIFIER, type DesktopOrigin } from '@agentcomms/core';
import { type Harness, newHarness } from './support/harness.ts';

/*
 * The desktop app's own approval in Resend's CLI (screens rework §9): `--app-approval <id>` on `account remove` and
 * `account policy`, as core's commands take it. The app prepares the change with `--json` and no terminal, shows its
 * preview, and on the person's press runs the same command with the approval it was given: on macOS only when the app
 * itself started the command, which these tests hand in. A tightening applies at once and is never approved. Nothing
 * here sends: the key is the fake's, and so is Resend.
 */

const ATTESTED = async (): Promise<DesktopOrigin> => ({
  ok: true,
  build: 'release',
  identifier: DESKTOP_RELEASE_IDENTIFIER,
});
const UNATTESTED = async (): Promise<DesktopOrigin> => ({ ok: false, reason: 'unattested-platform' });

let harness: Harness;
afterEach(async () => {
  await harness?.close();
});

function pending(run: {
  code: number;
  stdout: string;
  json: () => { error?: { code: string; details?: Record<string, unknown> } };
}): string {
  assert.equal(run.code, 10, run.stdout);
  assert.equal(run.json().error?.code, 'APPROVAL_PENDING', run.stdout);
  return String(run.json().error?.details?.approvalId);
}

async function approvedVia(approvalId: string): Promise<string | undefined> {
  const record = (await harness.core.approvals.list()).find(
    (one) => one.form === 'v2' && one.record.approvalId === approvalId,
  );
  assert.ok(record, `approval ${approvalId} is there`);
  return record.form === 'v2' ? record.record.approvedVia : undefined;
}

test('a looser policy and send mode are made from the app once the person approved them there; a tighter one at once', async () => {
  harness = await newHarness();
  await harness.addAccount({ name: 'acme/resend', mode: 'read', sendPolicy: 'confirm', changePolicy: 'confirm' });
  for (const words of [
    ['account', 'policy', 'acme/resend', '--send', 'chat'],
    ['account', 'policy', 'acme/resend', '--mode', 'send'],
    ['account', 'policy', 'acme/resend', '--change', 'chat'],
  ]) {
    const approvalId = pending(await harness.cli(['--json', ...words]));
    const made = await harness.cli(['--json', ...words, '--app-approval', approvalId], { appOrigin: ATTESTED });
    assert.equal(made.code, 0, made.stdout);
    assert.equal(await approvedVia(approvalId), 'app');
  }
  const account = (await harness.context().accounts.require('acme/resend')).account;
  assert.deepEqual([account.sendPolicy, account.mode, account.changePolicy], ['chat', 'send', 'chat']);
  const tighter = await harness.cli(['--json', 'account', 'policy', 'acme/resend', '--send', 'never']);
  assert.equal(tighter.code, 0, tighter.stdout);
  assert.equal(harness.fake.sends().length, 0, 'nothing was sent');
});

test('disconnecting is approved in the app, and refused where nothing attests it, to an agent and beside --approval', async () => {
  harness = await newHarness();
  await harness.addAccount({ name: 'acme/resend', mode: 'read' });
  const words = ['--json', 'account', 'remove', 'acme/resend'];
  for (const [origin, env] of [
    [UNATTESTED, {}],
    [ATTESTED, { CLAUDECODE: '1' }],
  ] as const) {
    const approvalId = pending(await harness.cli(words));
    const refused = await harness.cli([...words, '--app-approval', approvalId], { appOrigin: origin, env });
    assert.equal(refused.code, 10, refused.stdout);
    assert.equal(refused.json().error?.code, 'APPROVAL_REQUIRED');
    assert.ok(await harness.context().accounts.find('acme/resend'), 'still connected');
  }
  const approvalId = pending(await harness.cli(words));
  const both = await harness.cli([...words, '--approval', approvalId, '--app-approval', approvalId], {
    appOrigin: ATTESTED,
  });
  assert.equal(both.code, 64, both.stdout);
  const removed = await harness.cli([...words, '--app-approval', approvalId], { appOrigin: ATTESTED });
  assert.equal(removed.code, 0, removed.stdout);
  assert.equal(await harness.context().accounts.find('acme/resend'), null);
  // A report takes no approval of either kind.
  const report = await harness.cli(['--json', 'account', 'policy', 'acme/resend', '--app-approval', approvalId]);
  assert.equal(report.code, 64, report.stdout);
});
