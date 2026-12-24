import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  type AppOriginCheck,
  asV2,
  DESKTOP_RELEASE_IDENTIFIER,
  type DesktopOrigin,
  desktopAppOrigin,
} from '@agentcomms/core';
import { startedBy } from '../../../test/helpers/desktop-origins.mjs';
import { GmailContext } from '../src/context.ts';
import { createDraft, updateDraft } from '../src/operations/drafts.ts';
import { executeSend, prepareSend } from '../src/operations/send.ts';
import type { FakeMessage } from './support/fake-google.ts';
import { type Harness, newHarness, tempDir } from './support/harness.ts';
import { cli, connect, wire } from './support/surfaces.ts';

/*
 * A send an agent prepared, approved in the desktop app on a Mac (0.37.0, screens rework §8, DA18): Gmail's `approve
 * <id> --app-show` reads the draft again and renders the preview the terminal prints, with its code; `--app-answer
 * <digest>` takes the code the person typed there, on stdin, and approves through the terminal's own function,
 * `approvedVia: 'app'`. Each only in a process the app started — core's `desktopAppOrigin`, which these tests hand in.
 * Approving sends nothing: `executeSend` is still the one place mail leaves, here against the fake Google. Every name is
 * made up.
 */

const ATTESTED = async (): Promise<DesktopOrigin> => ({
  ok: true,
  build: 'release',
  identifier: DESKTOP_RELEASE_IDENTIFIER,
});
const UNATTESTED = async (): Promise<DesktopOrigin> => ({ ok: false, reason: 'unattested-platform' });
const NOT_THE_APP = async (): Promise<DesktopOrigin> => ({ ok: false, reason: 'not-agent-comms', parent: 'sh' });

async function confirmMailbox(): Promise<{ harness: Harness; context: GmailContext }> {
  const harness = await newHarness({
    accounts: [
      {
        sub: 'sub-1',
        email: 'ana@acme.example',
        sendAs: [{ sendAsEmail: 'ana@acme.example', displayName: 'Ana Example', isDefault: true, isPrimary: true }],
      },
    ],
  });
  await harness.connectInbox({ alias: 'work', email: 'ana@acme.example', sub: 'sub-1', sendPolicy: 'confirm' });
  await harness.core.config.update(
    (config) => ({ ...config, defaults: { ...config.defaults, riskEscalation: false } }),
    { consent: { kind: 'loosening-consent', paths: ['defaults.riskEscalation'] } },
  );
  return { harness, context: new GmailContext({ core: harness.core, env: harness.env }) };
}

async function prepared(context: GmailContext): Promise<{ draftId: string; approvalId: string }> {
  const draft = await createDraft(context, 'work', {
    to: ['jo@example.com'],
    subject: 'The figures you asked for',
    text: 'Hi Jo, here are the October figures.',
    signature: false,
  });
  const ready = await prepareSend(context, 'work', draft.draftId);
  return { draftId: draft.draftId, approvalId: ready.approvalId };
}

interface Shown {
  kind: string;
  digest: string;
  preview: string;
  challenge: string | null;
}

async function show(
  harness: Harness,
  approvalId: string,
  origin: AppOriginCheck = ATTESTED,
  env: NodeJS.ProcessEnv = {},
) {
  return cli(harness, ['approve', approvalId, '--app-show', '--json'], { appOrigin: origin, env });
}

async function answer(
  harness: Harness,
  approvalId: string,
  digest: string,
  code: string,
  origin: AppOriginCheck = ATTESTED,
  env: NodeJS.ProcessEnv = {},
) {
  return cli(harness, ['approve', approvalId, '--app-answer', digest, '--json'], {
    appOrigin: origin,
    env,
    stdin: JSON.stringify({ code }),
    endStdin: true,
  });
}

const sends = (harness: Harness) => harness.google.requests.filter((request) => request.path.endsWith('/send')).length;

async function recordOf(harness: Harness, approvalId: string) {
  return asV2(await harness.core.approvals.get(approvalId));
}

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

test('a send is read again from its draft and shown in the app with its code, approved there, and sent only by its send', async () => {
  const { harness, context } = await confirmMailbox();
  const { draftId, approvalId } = await prepared(context);
  const shown = await show(harness, approvalId);
  assert.equal(shown.code, 0, shown.stdout + shown.stderr);
  const data = shown.envelope<Shown>().data as Shown;
  assert.equal(data.kind, 'send');
  assert.match(data.challenge ?? '', /^[A-Z]{4}$/);
  assert.equal(data.digest, (await recordOf(harness, approvalId))?.contentDigest);
  // The terminal's own preview, whole, inside the envelope.
  assert.match(data.preview, /^<untrusted-content boundary="[^"]+" field="preview">\n/);
  assert.match(data.preview, /SEND PREVIEW/);
  assert.match(data.preview, /jo@example\.com/);
  assert.match(data.preview, /The figures you asked for/);
  assert.equal((await recordOf(harness, approvalId))?.state, 'pending');
  // A Gmail send's preview never holds its code: shown again, the same text with a new code.
  const again = (await show(harness, approvalId)).envelope<Shown>().data as Shown;
  assertPreviewCarriesNoCode(data, again);
  data.challenge = again.challenge;

  const approved = await answer(harness, approvalId, data.digest, (data.challenge as string).toLowerCase());
  assert.equal(approved.code, 0, approved.stdout + approved.stderr);
  assert.deepEqual(approved.envelope().data, { approvalId, kind: 'send', state: 'approved' });
  const record = await recordOf(harness, approvalId);
  assert.equal(record?.state, 'approved');
  assert.equal(record?.approvedVia, 'app');
  assert.equal(sends(harness), 0, 'approving sends nothing');

  const audit = await harness.core.audit.tail({ limit: 100 });
  const approveLine = audit.find(
    (line) => line.operation === 'send.approve' && [line.ids?.approvalIds].flat()[0] === approvalId,
  );
  assert.equal(approveLine?.surface, 'app');
  assert.equal(approveLine?.approvedBy, 'desktop-app');
  assert.equal(approveLine?.reason, 'approved via app');

  assert.equal(record?.approvedBy, 'desktop-app');

  const sent = await executeSend(context, 'work', { draftId, approvalId });
  assert.ok(sent.sentMessageId);
  assert.equal(sends(harness), 1);
});

test("a send approved in Session Board's app is recorded and audited as approved there, and sent as any other", async () => {
  const { harness, context } = await confirmMailbox();
  const { draftId, approvalId } = await prepared(context);
  const board = startedBy('session-board', desktopAppOrigin);
  const data = (await show(harness, approvalId, board)).envelope<Shown>().data as Shown;
  assert.match(data.preview, /The figures you asked for/);
  const approved = await answer(harness, approvalId, data.digest, data.challenge as string, board);
  assert.equal(approved.code, 0, approved.stdout + approved.stderr);
  const record = await recordOf(harness, approvalId);
  assert.deepEqual([record?.state, record?.approvedVia, record?.approvedBy], ['approved', 'app', 'session-board']);
  const line = (await harness.core.audit.tail({ limit: 100 })).find((each) => each.operation === 'send.approve');
  assert.deepEqual([line?.surface, line?.approvedBy], ['app', 'session-board']);
  assert.equal(sends(harness), 0, 'approving sends nothing');
  await executeSend(context, 'work', { draftId, approvalId });
  assert.equal(sends(harness), 1);
});

test('neither step runs for an agent, an MCP server, where nothing attests the app, or for another parent', async () => {
  const { harness, context } = await confirmMailbox();
  const { approvalId } = await prepared(context);
  const digest = (await recordOf(harness, approvalId))?.contentDigest as string;
  for (const [origin, env, reason] of [
    [ATTESTED, { CLAUDECODE: '1' }, 'AGENT_MARKER'],
    [ATTESTED, { AGENTCOMMS_MCP_SERVER: 'gmail' }, 'MCP_SERVER_PROCESS'],
    [UNATTESTED, {}, 'ORIGIN_UNATTESTED'],
    [NOT_THE_APP, {}, 'not-agent-comms'],
  ] as const) {
    for (const run of [
      await show(harness, approvalId, origin, env),
      await answer(harness, approvalId, digest, 'ABCD', origin, env),
    ]) {
      assert.equal(run.code, 10, run.stdout);
      const error = run.envelope().error;
      assert.equal(error?.code, 'APPROVAL_REQUIRED', run.stdout);
      assert.equal(error?.details?.reason, reason);
      assert.ok(!run.stdout.includes('October figures'), 'nothing of the message reaches a refusal');
    }
  }
  const record = await recordOf(harness, approvalId);
  assert.equal(record?.state, 'pending');
  assert.equal(record?.challengeHash, undefined, 'no code was issued');
  assert.equal(sends(harness), 0);
});

test('a draft edited after it was shown voids the approval, a wrong code is refused, and a wrong digest voids it', async () => {
  const { harness, context } = await confirmMailbox();
  {
    const { draftId, approvalId } = await prepared(context);
    const data = (await show(harness, approvalId)).envelope<Shown>().data as Shown;
    const wrong = await answer(harness, approvalId, data.digest, 'ZZZZ');
    assert.equal(wrong.envelope().error?.code, 'APPROVAL_REQUIRED', wrong.stdout);
    assert.equal((await recordOf(harness, approvalId))?.state, 'pending', 'one wrong code leaves it waiting');
    await updateDraft(context, 'work', draftId, { text: 'Hi Jo, here are different figures.' });
    const edited = await answer(harness, approvalId, data.digest, data.challenge as string);
    assert.equal(edited.envelope().error?.code, 'APPROVAL_VOID', edited.stdout);
    assert.equal((await recordOf(harness, approvalId))?.state, 'revoked');
  }
  {
    const { approvalId } = await prepared(context);
    const data = (await show(harness, approvalId)).envelope<Shown>().data as Shown;
    const other = await answer(harness, approvalId, 'e'.repeat(64), data.challenge as string);
    assert.equal(other.envelope().error?.code, 'APPROVAL_VOID', other.stdout);
    const record = await recordOf(harness, approvalId);
    assert.equal(record?.state, 'revoked');
    assert.equal(record?.approvedVia, undefined);
  }
  assert.equal(sends(harness), 0);
});

function base64url(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64url');
}

const MESSAGE: FakeMessage = {
  id: 'm1',
  threadId: 'm1',
  labelIds: ['INBOX'],
  internalDate: String(Date.parse('2026-11-15T09:00:00Z')),
  payload: {
    partId: '',
    mimeType: 'multipart/mixed',
    headers: [
      { name: 'From', value: 'David Example <david@example.com>' },
      { name: 'Subject', value: 'The plan' },
    ],
    parts: [
      { partId: '0', mimeType: 'text/plain', body: { size: 2, data: base64url('hi') } },
      {
        partId: '1',
        mimeType: 'application/pdf',
        filename: 'plan.pdf',
        headers: [{ name: 'Content-Disposition', value: 'attachment; filename="plan.pdf"' }],
        body: { size: 10, attachmentId: 'a1' },
      },
    ],
  },
};

test("a download's question is answered in the app through Gmail's approve, and its id alone then saves there", async () => {
  const harness = await newHarness({
    accounts: [
      { sub: 'sub-1', email: 'ana@acme.example', messages: { m1: MESSAGE }, attachments: { a1: 'plan bytes' } },
    ],
  });
  await harness.connectInbox({ alias: 'work', email: 'ana@acme.example', sub: 'sub-1' });
  await harness.core.config.update((config) => {
    const work = config.inboxes.work;
    assert.ok(work);
    return { ...config, inboxes: { ...config.inboxes, work: { ...work, changePolicy: 'confirm' } } };
  });
  const home = tempDir('agent-gmail-home-');
  harness.env.HOME = home;
  harness.env.USERPROFILE = home;
  const cwd = tempDir('agent-gmail-cwd-');
  const { call, close } = await connect({ core: harness.core, env: harness.env, cwd });
  try {
    const asked = wire(await call('gmail_attachment_download', { inbox: 'work', messageIds: ['m1'] }));
    const choiceId = String(asked.choiceId);
    const shown = await show(harness, choiceId);
    assert.equal(shown.code, 0, shown.stdout);
    const data = shown.envelope<Shown & { places: { choice: string; path?: string }[] }>().data;
    assert.equal(data?.kind, 'download');
    assert.match(data?.preview ?? '', /plan\.pdf/);
    assert.deepEqual(
      data?.places.map((place) => place.choice),
      ['downloads', 'current', 'other'],
    );
    const answered = await cli(harness, ['approve', choiceId, '--app-answer', String(data?.digest), '--json'], {
      appOrigin: ATTESTED,
      stdin: '{"choice":"current"}',
      endStdin: true,
    });
    assert.equal(answered.code, 0, answered.stdout);
    const saved = wire(await call('gmail_attachment_download', { inbox: 'work', messageIds: ['m1'], choiceId }));
    assert.equal(saved.folder, cwd);
    assert.deepEqual((await readdir(cwd)).sort(), ['plan.pdf']);
    assert.deepEqual(await readdir(join(home, 'Downloads')).catch(() => []), []);
    const audit = (await harness.core.audit.tail({ inbox: 'work' })).filter(
      (entry) => entry.operation === 'attachments.download',
    );
    assert.match(audit.at(-1)?.reason ?? '', /\(current, answered in app\)/);
  } finally {
    await close();
  }
});
