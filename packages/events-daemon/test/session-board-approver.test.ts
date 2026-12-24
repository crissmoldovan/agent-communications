import assert from 'node:assert/strict';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { CommsError, desktopAppOrigin, openCore } from '@agentcomms/core';
import { startedBy } from '../../../test/helpers/desktop-origins.mjs';
import { run } from '../src/cli/program.ts';
import { EventControlClient } from '../src/control/client.ts';
import { SESSION_BOARD_APPROVAL_ORIGIN } from '../src/domain/judge-setup.ts';
import { dryRun, RULE, rule, withLaneOwner } from './support/lane-harness.ts';
import { WINDOWS_SKIP } from './support/short-temp.ts';

/*
 * Session Board's app answers the event service's two approvals (0.39.0, #126): `rule approve` and `collection approve`,
 * for the digest it showed. The service records which app it was, and takes that app for nothing else, whatever a client
 * asks of it: the CLI refuses first (`desktop-origin-callers.test.ts`), and here the service does too.
 */

const APPROVAL_EXIT = new CommsError('APPROVAL_REQUIRED', 'x').exitCode;

/** The CLI as Session Board's app starts it: a pipe, `--json`, and core's own check over a stand-in for codesign. */
async function fromSessionBoard(stateDir: string, args: readonly string[]) {
  const stdin = Object.assign(new PassThrough(), { isTTY: false });
  stdin.end('');
  const stdout = Object.assign(new PassThrough(), { isTTY: false });
  const stderr = Object.assign(new PassThrough(), { isTTY: false });
  let out = '';
  let err = '';
  stdout.on('data', (chunk) => {
    out += chunk;
  });
  stderr.on('data', (chunk) => {
    err += chunk;
  });
  const code = await run(['--state-dir', stateDir, '--config-dir', join(stateDir, '..', 'config'), '--json', ...args], {
    env: {},
    desktopOrigin: startedBy('session-board', desktopAppOrigin),
    streams: { stdin, stdout, stderr },
  });
  await new Promise((resolve) => setImmediate(resolve));
  return { code, out, err };
}

interface Planned {
  readonly approvalId: string;
  readonly binding: { readonly digest: string };
}

test('a workflow and the event service are approved from Session Board’s app, and recorded and audited as its', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withLaneOwner(async (harness) => {
    const { stateDir } = harness;
    const core = openCore({ pathOverrides: { stateDir, configDir: join(stateDir, '..', 'config') } });
    const recorded = async (approvalId: string) =>
      (await core.approvals.list()).flatMap((entry) =>
        entry.form === 'v2' && entry.record.approvalId === approvalId
          ? [[entry.record.state, entry.record.approvedVia, entry.record.approvedBy]]
          : [],
      )[0];
    await harness.control.request('target-add', { document: dryRun });
    await harness.control.request('rule-create', { document: rule(1, [dryRun]) });
    const approve = async (words: readonly string[], planned: Planned) => {
      const args = [...words, planned.approvalId, '--digest'];
      // What another digest would switch on was never shown: it stays the person's to approve.
      const other = await fromSessionBoard(stateDir, [...args, '0'.repeat(64)]);
      assert.notEqual(other.code, 0, other.out);
      const ran = await fromSessionBoard(stateDir, [...args, planned.binding.digest]);
      assert.equal(ran.code, 0, ran.err);
      assert.equal((JSON.parse(ran.out) as { approvedBy: string }).approvedBy, 'session-board');
      assert.deepEqual(await recorded(planned.approvalId), ['used', 'app', 'session-board']);
    };
    const ruleOn = (await harness.control.request('rule-enable', { ruleId: RULE, version: 1 })) as Planned;
    await approve(['workflow', 'approve'], ruleOn);
    const serviceOn = (await harness.control.request('enable-all')) as Planned;
    await approve(['collection', 'approve'], serviceOn);

    const lines = (await core.audit.tail({ limit: 100 })).filter((line) =>
      ['events.ruleApprove', 'events.enableAllApprove'].includes(line.operation),
    );
    assert.deepEqual(
      lines.map((line) => [line.operation, line.outcome, line.surface, line.ids?.approvedBy, line.ids?.originCheck]),
      ['events.ruleApprove', 'events.enableAllApprove'].flatMap((operation) => [
        [operation, 'refused', 'app', 'session-board', 'claimed'],
        [operation, 'ok', 'app', 'session-board', 'claimed'],
      ]),
    );
  });
});

test('the event service takes Session Board’s app for none of the person’s own acts, whatever a client asks as it', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withLaneOwner(async (harness) => {
    const { stateDir } = harness;
    const board = new EventControlClient({ stateDir, clientName: SESSION_BOARD_APPROVAL_ORIGIN });
    const id = 'made-up';
    const asked: readonly (readonly [string, Record<string, unknown>])[] = [
      ['judge-setup', { kind: 'local-endpoint', url: 'http://127.0.0.1:9' }],
      ['laya-setup', { kind: 'laya' }],
      ['provider-key-set', { provider: 'typesafe', secret: 'made-up-value' }],
      ['provider-key-remove', { provider: 'typesafe' }],
      ['integration-set', { integration: 'agent-sessions', relayPort: 45555 }],
      ['integration-folders-ticket', { integration: 'agent-sessions' }],
      ['subscriber-approve', { approvalId: `ap_${'0'.repeat(26)}`, digest: '0'.repeat(64) }],
      ['runs-list', {}],
      ['run-show', { runId: id }],
      ['run-cancel', { runId: id }],
      ['workflow-cases-list', { ruleId: id }],
      ['workflow-describe', { words: 'made up' }],
      ['rule-analyse', { ruleId: id }],
      ['workflow-find', { workspace: 'personal', words: 'made up' }],
      ['workflow-findings-list', { workspace: 'personal' }],
      ['projects-list', {}],
      ['project-scan', {}],
      ['delivery-resend', { deliveryId: id }],
      ['relay-sessions-list', {}],
      ['tenant-adopt-apply', {}],
      ['linear-connection-remove', { id }],
      ['ai-accounts-uses', { account: 'claude' }],
    ];
    const said: string[] = [];
    for (const [operation, args] of asked) {
      const error = await board.request(operation, args).then(
        (answer) => ({ code: `answered ${JSON.stringify(answer)}` }),
        (refused: unknown) => refused as { code?: string; message?: string },
      );
      if (error.code !== 'APPROVAL_REQUIRED')
        said.push(`${operation}: ${String(error.code)} ${String((error as { message?: string }).message)}`);
    }
    assert.deepEqual(said, []);
    // And through the CLI the refusal is the same, before the service is asked at all.
    const refused = await fromSessionBoard(stateDir, [
      'subscriber',
      'approve',
      `ap_${'0'.repeat(26)}`,
      '--digest',
      '0',
    ]);
    assert.equal(refused.code, APPROVAL_EXIT, refused.err);
  });
});
