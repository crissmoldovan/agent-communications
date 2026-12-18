import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CommsError, UNLABELLED_PREVIEW_LINE } from '@agentcomms/core';
import { GmailContext } from '../src/context.ts';
import { identityOfFrom, shownFrom } from '../src/domain/agent-label.ts';
import { createDraft } from '../src/operations/drafts.ts';
import { executeSend, prepareSend } from '../src/operations/send.ts';
import type { FakeAccount, FakeMessage } from './support/fake-google.ts';
import { type Harness, newHarness, setAgentLabel } from './support/harness.ts';

/**
 * The label's icon on Gmail (design 2026-10-15-agent-label, L7 and L8; the owner's decision, 2026-11-16): it leads the
 * From name — `"🤖 Jo Example (agent)" <jo@example.test>` — encoded by the composer as any name is, bound by the
 * approval with the rest of the From (G3), and written into a draft from before it at prepare (G2). Mail always keeps
 * the name: the From line is the only place its recipients see it, so no name-once switch reaches it.
 */

async function connected(
  sendAs: FakeAccount['sendAs'] = [
    { sendAsEmail: 'jo@example.test', displayName: 'Jo Example', isDefault: true, isPrimary: true },
  ],
): Promise<{ harness: Harness; context: GmailContext }> {
  const harness = await newHarness({ accounts: [{ sub: 'sub-1', email: 'jo@example.test', sendAs }] });
  await harness.connectInbox({ alias: 'work', email: 'jo@example.test', sub: 'sub-1', sendPolicy: 'chat' });
  // Escalation is about who receives a message; these tests are about who it is from.
  await harness.core.config.update(
    (config) => ({ ...config, defaults: { ...config.defaults, riskEscalation: false } }),
    { consent: { kind: 'loosening-consent', paths: ['defaults.riskEscalation'] } },
  );
  return { harness, context: new GmailContext({ core: harness.core, env: harness.env }) };
}

/** A saved draft's From header as Gmail holds it: RFC 2047-encoded, as the composer writes any name that is not ASCII. */
function rawFrom(harness: Harness, draftId: string): string {
  const draft = harness.google.accounts.get('sub-1')?.drafts?.[draftId];
  const headers = (draft?.message.payload as { headers?: Array<{ name: string; value: string }> } | undefined)?.headers;
  return headers?.find((header) => header.name.toLowerCase() === 'from')?.value ?? '';
}

/** …and as a person reads it: decoded, the name quoted where it needs to be. */
const storedFrom = (harness: Harness, draftId: string): string => shownFrom(rawFrom(harness, draftId));

const draft = (context: GmailContext) =>
  createDraft(context, 'work', { to: ['sam@partner.test'], subject: 'Tuesday', text: 'Yes.' });

test('the icon leads the From name of an agent draft, and goes out so (L7, G1)', async () => {
  const { harness, context } = await connected();
  await setAgentLabel(harness, { icon: '🤖' });
  const written = await draft(context);
  assert.equal(written.identity, 'agent');
  assert.equal(written.from, '"🤖 Jo Example (agent)" <jo@example.test>');
  assert.equal(storedFrom(harness, written.draftId), '"🤖 Jo Example (agent)" <jo@example.test>');
  // Encoded whole, its parentheses inside the encoded word: no mail client can read `(agent)` as a comment and drop it.
  assert.equal(rawFrom(harness, written.draftId), '=?UTF-8?Q?=F0=9F=A4=96_Jo_Example_=28agent=29?= <jo@example.test>');
  assert.match(written.preview.split('\n')[0] ?? '', /^Sent as 🤖 Jo Example \(agent\)/);

  // The draft already fits its identity, so prepare leaves it as it is, and the approval binds that From.
  const prepared = await prepareSend(context, 'work', written.draftId);
  assert.equal(prepared.fromRewritten, false, 'an encoded name read back as one that does not fit');
  assert.match(prepared.preview, /^From: +"🤖 Jo Example \(agent\)" <jo@example\.test>$/m);
  const sent = await executeSend(context, 'work', { approvalId: prepared.approvalId });
  const message = harness.google.accounts.get('sub-1')?.messages?.[sent.sentMessageId ?? ''] as FakeMessage;
  const headers = (message.payload as { headers: Array<{ name: string; value: string }> }).headers;
  assert.equal(
    shownFrom(headers.find((header) => header.name === 'From')?.value),
    '"🤖 Jo Example (agent)" <jo@example.test>',
  );
});

test('a draft labelled before the icon was set is labelled again at prepare, its From alone rewritten (L7, G2)', async () => {
  const { harness, context } = await connected();
  const written = await draft(context);
  assert.equal(storedFrom(harness, written.draftId), '"Jo Example (agent)" <jo@example.test>');
  await setAgentLabel(harness, { icon: '🤖' });
  const prepared = await prepareSend(context, 'work', written.draftId);
  assert.equal(prepared.fromRewritten, true);
  assert.match(prepared.preview, /^From: +"🤖 Jo Example \(agent\)" <jo@example\.test>$/m);
  assert.equal(storedFrom(harness, written.draftId), '"🤖 Jo Example (agent)" <jo@example.test>');
});

test('mail keeps the name whatever the name-once switch says (L8)', async () => {
  const { harness, context } = await connected();
  const id = Object.values((await harness.core.config.load()).inboxes)[0]?.id ?? '';
  // Written by hand: the label operation refuses the switch for a mail account.
  await setAgentLabel(harness, { icon: '🤖', repeatName: { [id]: false } });
  const written = await draft(context);
  assert.equal(written.from, '"🤖 Jo Example (agent)" <jo@example.test>');
});

test('a send-as name that does not fit beside the icon gives way to the label name, else the draft is refused (L7)', async () => {
  const long = 'J'.repeat(92);
  const { harness, context } = await connected([
    { sendAsEmail: 'jo@example.test', displayName: long, isDefault: true, isPrimary: true },
  ]);
  await setAgentLabel(harness, { icon: '🤖' });
  await assert.rejects(draft(context), /longer than this platform's 100 characters/);
  await setAgentLabel(harness, { icon: '🤖', name: 'Jo' });
  assert.equal((await draft(context)).from, '"🤖 Jo (agent)" <jo@example.test>');
});

// ── What the label shows (L9) ──────────────────────────────────────────────────────────────────────────────────────

/** An account's switches as `label show … --account` writes them (L9): each part `{ on }`. */
const switched = (parts: Record<string, boolean>) =>
  Object.fromEntries(Object.entries(parts).map(([part, on]) => [part, { on }]));

/** The mailbox's stable id, which its switches are kept by. */
const inboxId = async (harness: Harness) => Object.values((await harness.core.config.load()).inboxes)[0]?.id ?? '';

test('the mailbox’s own switches shape its From name: word off, name off, and both with the icon (L9, G1)', async () => {
  const { harness, context } = await connected();
  const id = await inboxId(harness);
  const cases: [Record<string, boolean>, string][] = [
    [{ word: false }, '🤖 Jo Example <jo@example.test>'],
    [{ name: false }, '"🤖 (agent)" <jo@example.test>'],
    [{ name: false, word: false }, '🤖 <jo@example.test>'],
    [{ icon: false }, '"Jo Example (agent)" <jo@example.test>'],
  ];
  for (const [parts, from] of cases) {
    await setAgentLabel(harness, { icon: '🤖', accounts: { [id]: switched(parts) } });
    const written = await draft(context);
    assert.equal(written.identity, 'agent', JSON.stringify(parts));
    assert.equal(written.from, from, JSON.stringify(parts));
    assert.equal(storedFrom(harness, written.draftId), from, JSON.stringify(parts));
    assert.deepEqual(identityOfFrom(rawFrom(harness, written.draftId)).identity, 'agent', 'read back as labelled');
    assert.match(written.preview.split('\n')[0] ?? '', /^Sent as .*labelled in the From line/, JSON.stringify(parts));
  }
});

test('the defaults’ name off needs no name at all: no send-as name and no label name still labels (L9)', async () => {
  const { harness, context } = await connected([
    { sendAsEmail: 'jo@example.test', displayName: '', isDefault: true, isPrimary: true },
  ]);
  await setAgentLabel(harness, { show: { name: false } });
  assert.equal((await draft(context)).from, '"(agent)" <jo@example.test>');
});

test('neither the word nor an icon: the mailbox sends as you, its preview saying so; `as: "agent"` is refused (L9)', async () => {
  const { harness, context } = await connected();
  await setAgentLabel(harness, { icon: '🤖', show: { word: false, icon: false } });
  const written = await draft(context);
  assert.equal(written.identity, 'me');
  assert.equal(written.from, 'jo@example.test');
  assert.equal(written.preview.split('\n')[0], UNLABELLED_PREVIEW_LINE);
  await assert.rejects(
    createDraft(context, 'work', { to: ['sam@partner.test'], subject: 'Tuesday', text: 'Yes.', as: 'agent' }),
    (error: unknown) => {
      assert.ok(error instanceof CommsError);
      assert.equal(error.code, 'USAGE');
      assert.equal((error.details as { reason?: string } | undefined)?.reason, 'label-switched-off');
      return true;
    },
  );
});

test('a draft labelled before its word was switched off is labelled again at prepare, and the approval binds it (L9, G2)', async () => {
  const { harness, context } = await connected();
  const id = await inboxId(harness);
  await setAgentLabel(harness, { icon: '🤖' });
  const written = await draft(context);
  await setAgentLabel(harness, { icon: '🤖', accounts: { [id]: { word: { on: false } } } });
  const prepared = await prepareSend(context, 'work', written.draftId);
  assert.equal(prepared.fromRewritten, true);
  assert.match(prepared.preview, /^Sent as 🤖 Jo Example: labelled in the From line/m);
  assert.match(prepared.preview, /^From: +🤖 Jo Example <jo@example\.test>$/m);
  // And with both marks off, a draft labelled before goes as the person: its From written as the bare address.
  await setAgentLabel(harness, { icon: '🤖', accounts: { [id]: { word: { on: false }, icon: { on: false } } } });
  const unlabelled = await prepareSend(context, 'work', written.draftId);
  assert.equal(unlabelled.fromRewritten, true);
  assert.match(unlabelled.preview, new RegExp(`^${UNLABELLED_PREVIEW_LINE}$`, 'm'));
  assert.match(unlabelled.preview, /^From: +jo@example\.test$/m);
});

test('the mailbox’s own name, word and icon make its From name, its name over the send-as name (L9)', async () => {
  const { harness, context } = await connected();
  const id = await inboxId(harness);
  await setAgentLabel(harness, {
    icon: '🤖',
    accounts: { [id]: { name: { value: 'Jo Ops' }, word: { value: 'twin' }, icon: { value: '👻' } } },
  });
  assert.equal((await draft(context)).from, '"👻 Jo Ops (twin)" <jo@example.test>');
  // An emoji by its Slack name is no icon in mail: the default icon leads instead.
  await setAgentLabel(harness, { icon: '🤖', accounts: { [id]: { icon: { value: ':ops-agent:' } } } });
  assert.equal((await draft(context)).from, '"🤖 Jo Example (agent)" <jo@example.test>');
});

test('with the word off the icon always leads, so the From never reads as the person’s own name (after review)', async () => {
  const { harness, context } = await connected([
    { sendAsEmail: 'jo@example.test', displayName: '🤖 Jo Example', isDefault: true, isPrimary: true },
  ]);
  await setAgentLabel(harness, { icon: '🤖', show: { word: false } });
  const written = await draft(context);
  assert.equal(written.identity, 'agent');
  assert.equal(written.from, '🤖 🤖 Jo Example <jo@example.test>');
});
