import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import { asV2, CommsError, UNLABELLED_PREVIEW_LINE } from '@agentcomms/core';
import type { SendInput } from '../src/compose/message.ts';
import { beginSendApproval, executeSend, prepareSend } from '../src/operations/send.ts';
import { type Harness, newHarness, setAgentLabel } from './support/harness.ts';

/**
 * R1 (design 2026-10-15-agent-label §6): for identity `agent`, prepare composes From from L1 — the caller's name, or
 * the core's name setting when the caller gave only an address, followed by ` (<word>)`; for `me`, From is as the
 * caller gave it. The preview shows it, and the approval binds it. Every send here goes to the loopback fake, with a
 * fake key.
 */

let harness: Harness;
afterEach(async () => {
  await harness?.close();
});

const email = (over: Partial<SendInput> = {}): SendInput => ({
  from: 'Acme <hello@acme.test>',
  to: ['sam@partner.test'],
  subject: 'Phase 2 plan',
  text: 'Hi Sam, the plan is attached to the thread.',
  ...over,
});

async function ready(): Promise<void> {
  harness = await newHarness();
  await harness.addAccount({ name: 'acme/resend', mode: 'send' });
}

/** The From Resend was asked to send from, by the one send that reached the fake. */
function sentFrom(): string {
  const sends = harness.fake.sends();
  assert.equal(sends.length, 1, 'exactly one send reached the fake');
  return String((JSON.parse(sends[0]?.body ?? '{}') as { from?: unknown }).from);
}

const firstLine = (preview: string): string => preview.split('\n')[0] ?? '';

test('an agent send carries the caller’s name and the word, shown in the preview and sent as shown', async () => {
  await ready();
  const context = harness.context('mcp');
  const prepared = await prepareSend(context, 'acme/resend', email());
  assert.equal(prepared.identity, 'agent');
  assert.match(firstLine(prepared.preview), /^Sent as Acme \(agent\)/, 'the first line states the identity');
  assert.match(prepared.preview, /^From: +"Acme \(agent\)" <hello@acme\.test>$/m);

  await executeSend(context, 'acme/resend', { approvalId: prepared.approvalId });
  assert.equal(sentFrom(), '"Acme (agent)" <hello@acme.test>', 'what Resend was given is what the preview showed');
});

test('a bare address takes the core’s name; with neither, prepare refuses naming `label name` and prepares nothing', async () => {
  await ready();
  const context = harness.context('mcp');
  await setAgentLabel(harness, { name: 'Jo Example' });
  const named = await prepareSend(context, 'acme/resend', email({ from: 'hello@acme.test' }));
  assert.match(named.preview, /^From: +"Jo Example \(agent\)" <hello@acme\.test>$/m);

  await setAgentLabel(harness, {});
  const before = (await harness.core.approvals.list()).length;
  await assert.rejects(prepareSend(context, 'acme/resend', email({ from: 'hello@acme.test' })), (error: unknown) => {
    assert.ok(error instanceof CommsError);
    assert.equal(error.code, 'USAGE');
    assert.match(`${error.message} ${error.hint ?? ''}`, /`label name`/);
    return true;
  });
  assert.equal((await harness.core.approvals.list()).length, before, 'no approval was prepared');
  assert.equal(harness.fake.sends().length, 0);
});

test('the word is the person’s, a name already labelled is not labelled twice, and over 100 characters is refused', async () => {
  await ready();
  const context = harness.context('mcp');
  await setAgentLabel(harness, { word: 'minion' });
  const minion = await prepareSend(context, 'acme/resend', email());
  assert.match(minion.preview, /^From: +"Acme \(minion\)" <hello@acme\.test>$/m);
  const twice = await prepareSend(context, 'acme/resend', email({ from: '"Acme (minion)" <hello@acme.test>' }));
  assert.match(twice.preview, /^From: +"Acme \(minion\)" <hello@acme\.test>$/m);

  // 92 characters and " (minion)" is 101: refused, never cut short.
  await assert.rejects(
    prepareSend(context, 'acme/resend', email({ from: `${'A'.repeat(92)} <hello@acme.test>` })),
    (error: unknown) => {
      assert.ok(error instanceof CommsError);
      assert.equal(error.code, 'USAGE');
      assert.match(error.message, /100 characters/);
      return true;
    },
  );
});

test('`as: "me"` sends From as the caller gave it, and the preview’s first line says it is unlabelled', async () => {
  await ready();
  const context = harness.context('mcp');
  const prepared = await prepareSend(context, 'acme/resend', { ...email(), as: 'me' });
  assert.equal(prepared.identity, 'me');
  assert.equal(firstLine(prepared.preview), UNLABELLED_PREVIEW_LINE);
  assert.match(prepared.preview, /^From: +Acme <hello@acme\.test>$/m);
  await executeSend(context, 'acme/resend', { approvalId: prepared.approvalId });
  assert.equal(sentFrom(), 'Acme <hello@acme.test>');

  await assert.rejects(
    prepareSend(context, 'acme/resend', { ...email(), as: 'robot' }),
    (error: unknown) => error instanceof CommsError && error.code === 'USAGE',
  );
});

test('a rule on @domain applies only when every recipient is in it, under a confirm policy too', async () => {
  harness = await newHarness();
  await harness.addAccount({ name: 'acme/resend', mode: 'send', sendPolicy: 'confirm' });
  const context = harness.context('mcp');
  await setAgentLabel(harness, { rules: [{ account: 'acme/resend', conversation: '@partner.test', as: 'me' }] });

  const inside = await prepareSend(context, 'acme/resend', email({ cc: ['ana@partner.test'] }));
  assert.equal(inside.identity, 'me');
  assert.equal(firstLine(inside.preview), UNLABELLED_PREVIEW_LINE);
  // The person's approval at the terminal is shown the same first line, and binds the same From.
  const prompt = await beginSendApproval(context, inside.approvalId);
  assert.equal(firstLine(prompt.preview), UNLABELLED_PREVIEW_LINE);

  const mixed = await prepareSend(context, 'acme/resend', email({ bcc: ['someone@elsewhere.test'] }));
  assert.equal(mixed.identity, 'agent', 'one recipient outside the domain and the rule does not apply');
  assert.match(mixed.preview, /^From: +"Acme \(agent\)" <hello@acme\.test>$/m);
  assert.match(firstLine((await beginSendApproval(context, mixed.approvalId)).preview), /^Sent as Acme \(agent\)/);
});

test('the approval binds the From: a stored message whose From lost its label is refused, and nothing is sent', async () => {
  await ready();
  const context = harness.context('mcp');
  const prepared = await prepareSend(context, 'acme/resend', email());
  const record = asV2(await harness.core.approvals.get(prepared.approvalId));
  assert.ok(record);
  const file = join(harness.core.paths.stateDir, 'resend', 'prepared', `${record.draftId}.json`);
  const stored = JSON.parse(readFileSync(file, 'utf8')) as { message: { from: string } };
  assert.equal(stored.message.from, '"Acme (agent)" <hello@acme.test>');
  stored.message.from = 'Acme <hello@acme.test>';
  writeFileSync(file, JSON.stringify(stored));

  await assert.rejects(
    executeSend(context, 'acme/resend', { approvalId: prepared.approvalId }),
    (error: unknown) => error instanceof CommsError && error.code === 'APPROVAL_VOID',
  );
  assert.equal(harness.fake.sends().length, 0, 'nothing reached the fake');
});

test("a rule that recorded this account's id applies, and one that recorded another account's id does not", async () => {
  harness = await newHarness();
  await harness.addAccount({ name: 'acme/resend', mode: 'send' });
  const context = harness.context('mcp');
  const id = (await harness.core.config.load()).accounts['acme/resend']?.id;
  assert.ok(id);
  await setAgentLabel(harness, { rules: [{ account: 'acme/resend', accountId: id, as: 'me' }] });
  assert.equal((await prepareSend(context, 'acme/resend', email())).identity, 'me');
  await setAgentLabel(harness, { rules: [{ account: 'acme/resend', accountId: 'acc_ZZZZZZZZZZZZZZZZ', as: 'me' }] });
  assert.equal((await prepareSend(context, 'acme/resend', email())).identity, 'agent');
});

// ── The label's icon (L7, L8; the owner's decision, 2026-11-16) ────────────────────────────────────────────────────

test('the icon leads the From name, shown in the preview, bound, and sent as shown (L7)', async () => {
  await ready();
  const context = harness.context('mcp');
  await setAgentLabel(harness, { name: 'Jo Example', icon: '👩🏽‍💻' });
  const prepared = await prepareSend(context, 'acme/resend', email());
  // The preview makes every joiner visible, as it does every hidden character: the person approves the exact bytes.
  assert.match(firstLine(prepared.preview), /^Sent as 👩🏽<U\+200D>💻 Acme \(agent\)/);
  assert.match(prepared.preview, /^From: +"👩🏽<U\+200D>💻 Acme \(agent\)" <hello@acme\.test>$/m);
  await executeSend(context, 'acme/resend', { approvalId: prepared.approvalId });
  assert.equal(sentFrom(), '"👩🏽‍💻 Acme (agent)" <hello@acme.test>', 'the joined emoji went whole');
});

test('the icon counts toward the 100 characters, and a name that no longer fits is refused, not cut (L7)', async () => {
  await ready();
  const context = harness.context('mcp');
  await setAgentLabel(harness, { name: 'Jo Example', icon: '🤖' });
  const name = 'A'.repeat(92);
  await assert.rejects(
    prepareSend(context, 'acme/resend', email({ from: `${name} <hello@acme.test>` })),
    (error: unknown) => {
      assert.ok(error instanceof CommsError);
      assert.equal(error.code, 'USAGE');
      assert.match(error.message, /100 characters/);
      return true;
    },
  );
  assert.equal(harness.fake.sends().length, 0);
});

test('an icon changed after the preview changes nothing approved: what goes is the From the person saw (L7)', async () => {
  await ready();
  const context = harness.context('mcp');
  await setAgentLabel(harness, { name: 'Jo Example', icon: '🤖' });
  const prepared = await prepareSend(context, 'acme/resend', email());
  await setAgentLabel(harness, { name: 'Jo Example', icon: '👻' });
  await executeSend(context, 'acme/resend', { approvalId: prepared.approvalId });
  assert.equal(sentFrom(), '"🤖 Acme (agent)" <hello@acme.test>', 'the From was made again after the approval');
});

test('mail keeps the name whatever the name-once switch says (L8)', async () => {
  await ready();
  const context = harness.context('mcp');
  const id = Object.values((await harness.core.config.load()).accounts)[0]?.id ?? '';
  await setAgentLabel(harness, { name: 'Jo Example', icon: '🤖', repeatName: { [id]: false } });
  const prepared = await prepareSend(context, 'acme/resend', email());
  assert.match(prepared.preview, /^From: +"🤖 Acme \(agent\)" <hello@acme\.test>$/m);
});

// ── What the label shows (L9) ──────────────────────────────────────────────────────────────────────────────────────

/** An account's switches as `label show … --account` writes them (L9): each part `{ on }`. */
const switched = (parts: Record<string, boolean>) =>
  Object.fromEntries(Object.entries(parts).map(([part, on]) => [part, { on }]));

test('the account’s switches shape its From name, shown in the preview, bound, and sent as shown (L9, R1)', async () => {
  await ready();
  const context = harness.context('mcp');
  const id = Object.values((await harness.core.config.load()).accounts)[0]?.id ?? '';
  const cases: [Record<string, boolean>, string, string][] = [
    [{ word: false }, '"🤖 Acme" <hello@acme.test>', 'Sent as 🤖 Acme'],
    [{ name: false }, '"🤖 (agent)" <hello@acme.test>', 'Sent as 🤖 (agent)'],
    [{ name: false, word: false }, '"🤖" <hello@acme.test>', 'Sent as 🤖'],
    [{ icon: false }, '"Acme (agent)" <hello@acme.test>', 'Sent as Acme (agent)'],
  ];
  for (const [parts, from, line] of cases) {
    await setAgentLabel(harness, { icon: '🤖', accounts: { [id]: switched(parts) } });
    const prepared = await prepareSend(context, 'acme/resend', email());
    assert.equal(prepared.identity, 'agent', JSON.stringify(parts));
    assert.ok(firstLine(prepared.preview).startsWith(`${line}:`), firstLine(prepared.preview));
    const shown = prepared.preview.split('\n').find((row) => row.startsWith('From:'));
    assert.equal(shown?.replace(/^From: +/, ''), from, JSON.stringify(parts));
  }
  const prepared = await prepareSend(context, 'acme/resend', email());
  await executeSend(context, 'acme/resend', { approvalId: prepared.approvalId });
  assert.equal(sentFrom(), '"Acme (agent)" <hello@acme.test>');
});

test('the name off needs no name: a bare address with no label name is labelled with the word alone (L9)', async () => {
  await ready();
  const context = harness.context('mcp');
  await setAgentLabel(harness, { show: { name: false } });
  const prepared = await prepareSend(context, 'acme/resend', email({ from: 'hello@acme.test' }));
  assert.match(prepared.preview, /^From: +"\(agent\)" <hello@acme\.test>$/m);
  assert.match(firstLine(prepared.preview), /^Sent as \(agent\)/);
});

test('neither the word nor an icon: the account sends From as the caller gave it, unlabelled; `as: "agent"` is refused (L9)', async () => {
  await ready();
  const context = harness.context('mcp');
  await setAgentLabel(harness, { icon: '🤖', show: { word: false, icon: false } });
  const prepared = await prepareSend(context, 'acme/resend', email());
  assert.equal(prepared.identity, 'me');
  assert.equal(firstLine(prepared.preview), UNLABELLED_PREVIEW_LINE);
  assert.match(prepared.preview, /^From: +Acme <hello@acme\.test>$/m);
  await assert.rejects(prepareSend(context, 'acme/resend', { ...email(), as: 'agent' }), (error: unknown) => {
    assert.ok(error instanceof CommsError);
    assert.equal(error.code, 'USAGE');
    assert.equal((error.details as { reason?: string } | undefined)?.reason, 'label-switched-off');
    return true;
  });
  assert.equal(harness.fake.sends().length, 0);
});

test('the account’s own name, word and icon make its From name, its name over the caller’s (L9, R1)', async () => {
  await ready();
  const context = harness.context('mcp');
  const id = Object.values((await harness.core.config.load()).accounts)[0]?.id ?? '';
  await setAgentLabel(harness, {
    icon: '🤖',
    accounts: { [id]: { name: { value: 'Acme Ops' }, word: { value: 'bot' }, icon: { value: '👻' } } },
  });
  const prepared = await prepareSend(context, 'acme/resend', email());
  assert.match(prepared.preview, /^From: +"👻 Acme Ops \(bot\)" <hello@acme\.test>$/m);
  await executeSend(context, 'acme/resend', { approvalId: prepared.approvalId });
  assert.equal(sentFrom(), '"👻 Acme Ops (bot)" <hello@acme.test>');
});
