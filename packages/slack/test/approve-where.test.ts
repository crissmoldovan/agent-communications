import assert from 'node:assert/strict';
import { test } from 'node:test';
import { beginApproval } from '../src/operations/approve.ts';
import { gateDepsFor } from '../src/operations/gate.ts';
import { prepareDraftPost } from '../src/operations/post.ts';
import { prepareReaction } from '../src/operations/send.ts';
import { say } from './support/ack.ts';
import { ENG, standingWorld } from './support/standing.ts';

/*
 * What a Slack act's approval says where it goes, for the words the desktop app has macOS show (0.37.0, DA18): the
 * conversation by the name Slack gives it, as the preview names it — never its id. A reaction's screen asks Slack
 * nothing, so it names none. Slack is the fake, through its injected fetch.
 */

test('a post’s approval names its conversation as Slack names it, and a reaction’s names none', async (t) => {
  const w = await standingWorld(t, { sendPolicy: 'confirm' });
  const post = await prepareDraftPost(w.context, 'acme', { channel: ENG, text: 'notes are up' }, w.slack);
  const prompt = await beginApproval(w.context, post.approvalId, w.slack);
  assert.equal(prompt.where, '#eng');
  assert.ok(!prompt.where?.includes(ENG), 'never the conversation’s id');
  const ts = say(w, { channel: ENG, user: 'U0ANA' });
  const reaction = await prepareReaction(await gateDepsFor(w.context, 'acme', w.slack), {
    channel: ENG,
    ts,
    name: 'eyes',
  });
  const reacted = await beginApproval(w.context, reaction.approvalId, w.slack);
  assert.equal(reacted.where, undefined);
});
