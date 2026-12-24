import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { asV2, DESKTOP_RELEASE_IDENTIFIER, type DesktopOrigin, desktopAppOrigin } from '@agentcomms/core';
import { startedBy } from '../../../test/helpers/desktop-origins.mjs';
import { executeSend, prepareSend } from '../src/operations/send.ts';
import { FULL, type Harness, newHarness } from './support/harness.ts';

/*
 * An email an agent prepared, approved in the desktop app on a Mac (0.37.0, screens rework §8, DA18): Resend's `approve
 * <id> --app-show` reads the prepared message back as the terminal's `approve` does and renders its preview with a code;
 * `--app-answer <digest>` takes the code the person typed there, on stdin, `approvedVia: 'app'`. Each only in a process
 * the app started (core's `desktopAppOrigin`, handed in here). Approving sends nothing: `executeSend` is still the one
 * place Resend is asked, and Resend is the fake's. Every address is made up.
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

/**
 * The preview `--app-show` gives the app never holds the code it issued (0.37.0, DA18): shown again with a new code,
 * the preview is the same text inside its envelope, so no code is in it; a code it holds anyway is the message's own
 * words, there with either code.
 */
function assertPreviewCarriesNoCode(
  first: { readonly preview: string; readonly challenge: string | null },
  again: { readonly preview: string; readonly challenge: string | null },
): void {
  const inside = (preview: string) =>
    preview.replace(/^<untrusted-content [^>]*>\n([\s\S]*)\n<\/untrusted-content boundary="[^"]*">$/u, '$1');
  assert.equal(inside(again.preview), inside(first.preview), 'the same preview, whichever code was issued with it');
  for (const shown of [first, again]) {
    const other = shown === first ? again : first;
    const code = shown.challenge ?? '';
    assert.match(code, /^[A-Z]{4}$/u);
    assert.ok(
      !shown.preview.includes(code) || (code !== other.challenge && other.preview.includes(code)),
      'the preview holds no code',
    );
    assert.doesNotMatch(shown.preview, /type the code|code to approve/iu);
  }
}

for (const [app, origin, approvedBy, inWords] of [
  ['the Agent Comms app', ATTESTED, 'desktop-app', 'the desktop app'],
  ['the Session Board app', startedBy('session-board', desktopAppOrigin), 'session-board', 'the Session Board app'],
] as const) {
  test(`an email under confirm is shown in the app with its code, approved there, and sent only by executeSend — ${app}`, async () => {
    harness = await newHarness();
    await harness.addAccount({ name: 'acme/resend', mode: 'send', sendPolicy: 'confirm' });
    const context = harness.context('cli');
    const prepared = await prepareSend(context, 'acme/resend', {
      from: 'Acme <hello@acme.test>',
      to: ['sam@northwind.example'],
      subject: 'Your receipt',
      text: 'Thanks for your order.',
    });
    const { approvalId } = prepared;

    const unattested = await harness.cli(['--json', 'approve', approvalId, '--app-show'], { appOrigin: UNATTESTED });
    assert.equal(unattested.json().error?.code, 'APPROVAL_REQUIRED', unattested.stdout);
    assert.equal(unattested.json().error?.details?.reason, 'ORIGIN_UNATTESTED');

    const shown = await harness.cli(['--json', 'approve', approvalId, '--app-show'], { appOrigin: origin });
    assert.equal(shown.code, 0, shown.stdout + shown.stderr);
    const data = shown.json().data as { kind: string; digest: string; preview: string; challenge: string };
    assert.equal(data.kind, 'send');
    assert.match(data.preview, /sam@northwind\.example/);
    assert.match(data.challenge, /^[A-Z]{4}$/);
    // A Resend email's preview never holds its code: shown again, the same text with a new code.
    const again = (await harness.cli(['--json', 'approve', approvalId, '--app-show'], { appOrigin: origin })).json()
      .data as { preview: string; challenge: string };
    assertPreviewCarriesNoCode(data, again);
    data.challenge = again.challenge;

    const approved = await harness.cli(['--json', 'approve', approvalId, '--app-answer', data.digest], {
      appOrigin: origin,
      stdin: JSON.stringify({ code: data.challenge }),
    });
    assert.equal(approved.code, 0, approved.stdout + approved.stderr);
    const record = asV2(await harness.core.approvals.get(approvalId));
    assert.equal(record?.approvedVia, 'app');
    assert.equal(record?.approvedBy, approvedBy);
    assert.equal(harness.fake.sends().length, 0, 'approving sends nothing');
    const lines = (await harness.audit()).filter(
      (line) => line.operation === 'resend.send.approve' && line.approvalId === approvalId,
    );
    assert.deepEqual(
      lines.map((line) => [line.surface, line.approvedBy, line.reason]),
      [['app', approvedBy, `approved in ${inWords}`]],
    );

    await executeSend(context, 'acme/resend', { approvalId });
    assert.equal(harness.fake.sends().length, 1);
  });
}

test('a key typed in the app comes on stdin, only from the app itself, and adds the account; never echoed', async () => {
  harness = await newHarness();
  const words = ['--json', 'account', 'add', 'larkspur/resend', '--key-stdin'];
  for (const [origin, env, reason] of [
    [UNATTESTED, {}, 'ORIGIN_UNATTESTED'],
    [ATTESTED, { CLAUDECODE: '1' }, 'AGENT_MARKER'],
    [ATTESTED, { AGENTCOMMS_MCP_SERVER: 'resend' }, 'MCP_SERVER_PROCESS'],
  ] as const) {
    const refused = await harness.cli(words, { appOrigin: origin, env, stdin: FULL });
    assert.notEqual(refused.code, 0, refused.stdout);
    assert.equal(refused.json().error?.details?.reason, reason, refused.stdout);
    assert.ok(!(refused.stdout + refused.stderr).includes(FULL), 'the key is never echoed');
  }
  const listed = await harness.cli(['--json', 'account', 'list']);
  assert.ok(!listed.stdout.includes('larkspur/resend'), 'nothing was added');

  const notAKey = await harness.cli(words, { appOrigin: ATTESTED, stdin: 'not-a-key' });
  assert.equal(notAKey.json().error?.code, 'BAD_DATA', notAKey.stdout);

  const added = await harness.cli(words, { appOrigin: ATTESTED, stdin: `${FULL}\n` });
  assert.equal(added.code, 0, added.stdout + added.stderr);
  assert.ok(!(added.stdout + added.stderr).includes(FULL), 'the key is never echoed');
  const lines = (await harness.audit()).filter((line) => line.operation === 'resend.key.app');
  assert.deepEqual(
    lines.map((line) => [line.outcome, line.approvedBy ?? null]),
    [
      ['refused', 'desktop-app (unattested)'],
      ['refused', null],
      ['refused', null],
      // The one that was not a key was read, from the app, then refused for its shape.
      ['ok', 'desktop-app'],
      ['ok', 'desktop-app'],
    ],
  );
  assert.ok(
    lines.every((line) => !JSON.stringify(line).includes(FULL)),
    'no audit line holds the key',
  );
});
