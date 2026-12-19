import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertLoopbackSeal } from '../../../test/helpers/loopback-seal-preload.mjs';
import type { CanonicalFullRuleDocument } from '../src/domain/activation-documents.ts';
import { knowsSender, runMessageOf, senderOf, threadPointers } from '../src/runtime/workflow/run-message.ts';

assertLoopbackSeal();

/*
 * Who sent a run's message, for a flow that starts or finds a native session (design 2026-11-21 §5.2): the channel's
 * id for them, and whether the channel vouches for it. Made-up messages only.
 */

function rule(type: string, kinds: readonly string[]): CanonicalFullRuleDocument {
  const steps = Object.fromEntries(kinds.map((kind, at) => [`s${at}`, { kind, in: { project: 'route' } }]));
  return {
    event: { type, version: 1 },
    flow: { version: 1, start: 's0', steps },
  } as unknown as CanonicalFullRuleDocument;
}

const GMAIL = rule('gmail.message.received', ['start-session']);
const gmail = (authentication: Record<string, unknown>) => ({
  messageId: 'm1',
  threadId: 't1',
  from: { address: 'Jo@Example.com', name: 'Jo Example' },
  authentication,
});
const PASSED = { evaluatedBy: 'mx.google.com', dmarc: 'pass', aligned: true };

test('a Gmail sender is verified only when Google’s own results say DMARC passed, aligned', () => {
  assert.deepEqual(senderOf(GMAIL, gmail(PASSED)), { id: 'jo@example.com', verified: true });
  for (const auth of [
    { ...PASSED, dmarc: 'fail' },
    { ...PASSED, aligned: false },
    { ...PASSED, aligned: null },
    { ...PASSED, evaluatedBy: 'mx.attacker.example' },
    { evaluatedBy: null, dmarc: null, aligned: null },
  ])
    assert.equal(senderOf(GMAIL, gmail(auth))?.verified, false, JSON.stringify(auth));
  assert.equal(senderOf(GMAIL, { ...gmail(PASSED), from: null }), null);
  assert.deepEqual(runMessageOf(GMAIL, gmail(PASSED)), {
    id: 'm1',
    thread: 't1',
    sender: { id: 'jo@example.com', verified: true },
  });
});

test('a Slack user id is vouched for; a website form through Resend never is', () => {
  const slack = rule('slack.message.posted', ['find-session']);
  assert.deepEqual(senderOf(slack, { author: { userId: 'U0123ABCD', external: false } }), {
    id: 'U0123ABCD',
    verified: true,
  });
  // A Slack Connect guest from another organisation is not one of this workspace's own.
  assert.deepEqual(senderOf(slack, { author: { userId: 'U0999GUEST', external: true } }), {
    id: 'U0999GUEST',
    verified: false,
  });
  assert.equal(senderOf(slack, { author: { userId: 'U0123ABCD' } })?.verified, false, 'unknown is not verified');
  assert.equal(senderOf(slack, { author: { botId: 'B1' } }), null);
  const resend = rule('resend.email.received', ['start-session']);
  assert.deepEqual(senderOf(resend, { from: { address: 'form@example.com' }, authentication: PASSED }), {
    id: 'form@example.com',
    verified: false,
  });
});

test('only a flow that starts or finds a session keeps the sender’s fields', () => {
  assert.equal(knowsSender(GMAIL), true);
  assert.ok(threadPointers(GMAIL).includes('/authentication/dmarc'));
  assert.ok(threadPointers(GMAIL).includes('/from/address'));
  const plain = rule('gmail.message.received', ['condition']);
  assert.equal(knowsSender(plain), false);
  assert.deepEqual(threadPointers(plain), []);
  assert.equal(runMessageOf(plain, gmail(PASSED)), undefined);
  assert.deepEqual(threadPointers(rule('slack.message.posted', ['start-session'])), [
    '/threadTs',
    '/author/userId',
    '/author/external',
  ]);
});
