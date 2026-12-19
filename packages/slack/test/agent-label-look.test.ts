import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { type CommsError, UNLABELLED_PREVIEW_LINE as UNLABELLED } from '@agentcomms/core';
import { prepareDraftPost, prepareEdit, sendEdit, sendPost } from '../src/operations/post.ts';
import { readChannel } from '../src/operations/read.ts';
import { openWorkspace } from '../src/operations/session.ts';
import { type SlackRequest, type SlackWorld, startFakeSlack, type WorldRoom } from './support/fake-slack.ts';
import { newHarness } from './support/harness.ts';

/**
 * How a Slack act's label looks (design 2026-10-15-agent-label, L7 and L8; the owner's decision, 2026-11-16): the
 * label's icon leads the phrase wherever it goes — the app post's `username`, the fallback's words and notification, an
 * edit's new words — and a workspace whose name-once switch is off leaves the name out of what the person's token
 * posts, since Slack shows the name beside it already: `🤖 (agent): …`. The app's own post keeps the name: its
 * `username` is the only place a reader sees who the agent is for. Everything runs against the fake's workspace.
 */

const PHOTO = 'https://avatars.example.test/u0001-192.png';
const USER = 'Bearer fake-user-token-0';
const BOT = 'Bearer fake-bot-token-0';

function rooms(): Record<string, WorldRoom> {
  return {
    C1: { name: 'eng', members: ['U0001', 'U2'] },
    D1: { is_im: true, user: 'U2', members: ['U0001', 'U2'] },
  };
}

async function labelled(
  t: TestContext,
  options: { agentLabel?: Record<string, unknown>; users?: SlackWorld['users'] } = {},
) {
  const harness = await newHarness();
  const account = await harness.addWorkspace({
    alias: 'acme',
    mode: 'send',
    identity: 'agent',
    bot: { userId: 'U0BOT0001' },
  });
  const fake = await startFakeSlack();
  t.after(() => fake.close());
  const world: SlackWorld = fake.world({
    users: options.users ?? {
      U0001: { display_name: '', real_name: 'Jo Example', image_192: PHOTO },
      U0BOT0001: { real_name: 'Acme Agent', is_bot: true },
    },
    rooms: rooms(),
  });
  const context = harness.context({ platform: 'darwin' });
  const w = { harness, context, fake, world, slack: { fetch: fake.fetch }, accountId: account.id };
  if (options.agentLabel) await setLabel(w, options.agentLabel);
  return w;
}

type Labelled = Awaited<ReturnType<typeof labelled>>;

/** The label settings, as `label` writes them — with the consent a loosening needs once the core judges it. */
async function setLabel(w: { harness: Labelled['harness'] }, agentLabel: Record<string, unknown>): Promise<void> {
  await w.harness.core.config.update((config) => ({ ...config, agentLabel }), {
    consent: {
      kind: 'loosening-consent',
      paths: [
        'agentLabel.icon',
        'agentLabel.slackStyles',
        'agentLabel.name',
        'agentLabel.slackIcons',
        'agentLabel.show',
        'agentLabel.accounts',
      ],
    },
  });
}

/** The name once off for this workspace, with the label's icon, as `label --repeat-name off` leaves them. */
const nameOff = (w: Labelled, icon: string | null = '🤖') =>
  setLabel(w, { ...(icon === null ? {} : { icon }), repeatName: { [w.accountId]: false } });

const calls = (w: Labelled, method: string): SlackRequest[] =>
  w.fake.requests.filter((request) => request.method === method);

const prepare = (w: Labelled, channel: string, text = 'shipping in ten minutes') =>
  prepareDraftPost(w.context, 'acme', { channel, text }, w.slack);

async function post(w: Labelled, channel: string, text = 'shipping in ten minutes') {
  const prepared = await prepare(w, channel, text);
  await sendPost(
    w.context,
    'acme',
    { draftId: prepared.draftId, approvalId: prepared.approvalId, expectChannel: channel },
    w.slack,
  );
  return prepared;
}

/** The words a post made as the person went out with: `text`, and the one section, which must say the same. */
function words(sent: SlackRequest | undefined): string | undefined {
  const text = sent?.params.get('text') ?? undefined;
  assert.deepEqual(JSON.parse(sent?.params.get('blocks') ?? '[]'), [
    { type: 'section', text: { type: 'mrkdwn', text } },
  ]);
  return text;
}

// ── The icon (L7) ──────────────────────────────────────────────────────────────────────────────────────────────────

test('the icon leads the app post’s username (L7, S4)', async (t) => {
  const w = await labelled(t, { agentLabel: { icon: '🤖' } });
  const prepared = await post(w, 'C1');
  assert.equal(prepared.label?.route, 'app');
  assert.equal(prepared.label?.phrase, '🤖 Jo Example (agent)');
  assert.equal(prepared.preview.postingAs, '🤖 Jo Example (agent) · posted by the app Acme Agent');
  const [sent] = calls(w, 'chat.postMessage');
  assert.equal(sent?.authorization, BOT);
  assert.equal(sent?.params.get('username'), '🤖 Jo Example (agent)');
  assert.equal(sent?.params.get('text'), 'shipping in ten minutes', 'the app post’s words carry no label');
});

test('the icon leads the fallback’s words and notification, which read back as one message (L7, S3)', async (t) => {
  const w = await labelled(t, { agentLabel: { icon: '🤖' } });
  const prepared = await post(w, 'D1');
  assert.equal(prepared.label?.route, 'fallback');
  assert.equal(
    prepared.preview.postingAs,
    'Jo Example · labelled "🤖 Jo Example (agent):" at the start of the message · the app cannot post in a direct message between two people',
  );
  const [sent] = calls(w, 'chat.postMessage');
  assert.equal(sent?.authorization, USER);
  assert.equal(words(sent), '🤖 Jo Example (agent): shipping in ten minutes');
  const { call } = await openWorkspace(w.context, 'acme', w.slack);
  const [row] = (await readChannel(call, 'acme', 'D1')).rows;
  assert.equal(row?.message.mismatch, false, 'a label led by an emoji reads back as a mismatch');
  assert.match(row?.message.enveloped ?? '', /🤖 Jo Example \(agent\): shipping in ten minutes/);
});

test('a joined emoji is sent whole, its joiners and all (L7)', async (t) => {
  const w = await labelled(t, { agentLabel: { icon: '👩🏽‍💻' } });
  await post(w, 'D1');
  assert.equal(words(calls(w, 'chat.postMessage')[0]), '👩🏽‍💻 Jo Example (agent): shipping in ten minutes');
});

test('a Slack name that fits the 80 characters alone but not beside the icon is refused at prepare, not cut (L7)', async (t) => {
  const long = 'J'.repeat(72);
  const w = await labelled(t, {
    agentLabel: { icon: '🤖' },
    users: {
      U0001: { display_name: '', real_name: long, image_192: PHOTO },
      U0BOT0001: { real_name: 'Acme Agent', is_bot: true },
    },
  });
  await assert.rejects(prepare(w, 'C1'), (error: CommsError) => {
    assert.equal(error.code, 'USAGE');
    assert.match(error.message, /longer than this platform's 80 characters/);
    return true;
  });
  assert.deepEqual(calls(w, 'chat.postMessage'), [], 'nothing was posted');
});

// ── The name once (L8) ─────────────────────────────────────────────────────────────────────────────────────────────

test('name off: a post made as the person is labelled with the icon and the word only, and reads back whole (L8)', async (t) => {
  const w = await labelled(t);
  await nameOff(w);
  const prepared = await post(w, 'D1');
  assert.equal(prepared.label?.phrase, '🤖 (agent)');
  // The first line still says who it appears from: Slack shows the person's name beside it.
  assert.equal(
    prepared.preview.postingAs,
    'Jo Example · labelled "🤖 (agent):" at the start of the message · the app cannot post in a direct message between two people',
  );
  const [sent] = calls(w, 'chat.postMessage');
  assert.equal(sent?.authorization, USER);
  assert.equal(words(sent), '🤖 (agent): shipping in ten minutes');
  const { call } = await openWorkspace(w.context, 'acme', w.slack);
  const [row] = (await readChannel(call, 'acme', 'D1')).rows;
  assert.equal(row?.message.mismatch, false);
  assert.match(row?.message.enveloped ?? '', /🤖 \(agent\): shipping in ten minutes/);
});

test('name off with no icon: the word alone, in parentheses (L8)', async (t) => {
  const w = await labelled(t);
  await nameOff(w, null);
  await post(w, 'D1');
  assert.equal(words(calls(w, 'chat.postMessage')[0]), '(agent): shipping in ten minutes');
});

test('name off, as written before L9: it is the workspace’s name switch, so the app’s own post leaves it out too (L9)', async (t) => {
  const w = await labelled(t);
  await nameOff(w);
  const prepared = await post(w, 'C1');
  assert.equal(prepared.label?.route, 'app');
  assert.equal(calls(w, 'chat.postMessage')[0]?.params.get('username'), '🤖 (agent)');
  assert.equal(calls(w, 'chat.postMessage')[0]?.params.get('icon_url'), PHOTO, 'beside the person’s photo');
});

test('name off under the labelled style: every post the person’s token makes leaves the name out (L8, S2)', async (t) => {
  const w = await labelled(t);
  await setLabel(w, {
    icon: '🤖',
    repeatName: { [w.accountId]: false },
    slackStyles: { [w.accountId]: 'labelled' },
  });
  const prepared = await post(w, 'C1');
  assert.equal(prepared.label?.route, 'fallback');
  const [sent] = calls(w, 'chat.postMessage');
  assert.equal(sent?.authorization, USER);
  assert.equal(words(sent), '🤖 (agent): shipping in ten minutes');
});

test('name off: an agent’s edit of the person’s own message carries the icon and the word in its new words (L8, S5)', async (t) => {
  const w = await labelled(t);
  await nameOff(w);
  const ts = '1700000000.000100';
  w.world.messages.push({ channel: 'C1', ts, text: 'shiping soon', user: 'U0001', via: 'user' });
  const prepared = await prepareEdit(w.context, 'acme', { ts, channel: 'C1', text: 'shipping soon' }, w.slack);
  assert.match(prepared.preview.postingAs, /^Jo Example · labelled "🤖 \(agent\):" at the start of the new words/);
  await sendEdit(
    w.context,
    'acme',
    { draftId: prepared.draftId, approvalId: prepared.approvalId, expectChannel: 'C1', ts },
    w.slack,
  );
  const [sent] = calls(w, 'chat.update');
  assert.equal(sent?.authorization, USER);
  assert.equal(sent?.params.get('text'), '🤖 (agent): shipping soon');
});

test('name off: no post needs a name to label it, the person’s or the app’s (L8, L9)', async (t) => {
  const w = await labelled(t, {
    users: {
      U0001: { display_name: '', real_name: '', image_192: PHOTO },
      U0BOT0001: { real_name: 'Acme Agent', is_bot: true },
    },
  });
  await nameOff(w);
  const dm = await prepare(w, 'D1');
  assert.equal(dm.label?.phrase, '🤖 (agent)');
  assert.match(dm.preview.postingAs, /^you · labelled "🤖 \(agent\):" at the start of the message/);
  const room = await prepare(w, 'C1');
  assert.equal(room.label?.route, 'app');
  assert.equal(room.label?.phrase, '🤖 (agent)');
});

test('the look is bound: the name left out, or the icon changed, after the preview refuses the post', async (t) => {
  for (const change of [(w: Labelled) => nameOff(w), (w: Labelled) => setLabel(w, { icon: '👻' })]) {
    const w = await labelled(t, { agentLabel: { icon: '🤖' } });
    const prepared = await prepare(w, 'D1');
    assert.equal(prepared.label?.phrase, '🤖 Jo Example (agent)');
    await change(w);
    await assert.rejects(
      sendPost(
        w.context,
        'acme',
        { draftId: prepared.draftId, approvalId: prepared.approvalId, expectChannel: 'D1' },
        w.slack,
      ),
      (error: CommsError) => {
        assert.match(error.code, /APPROVAL_VOID|INTEGRITY|APPROVAL/);
        return true;
      },
    );
    assert.deepEqual(calls(w, 'chat.postMessage'), [], 'a post went out after its label changed');
  }
});

// ── What the label shows (L9) ──────────────────────────────────────────────────────────────────────────────────────

/** An account's switches as `label show … --account` writes them (L9): each part `{ on }`. */
const switched = (parts: Record<string, boolean>) =>
  Object.fromEntries(Object.entries(parts).map(([part, on]) => [part, { on }]));

/** An account's own switches, as `label show … --account` writes them. */
const shows = (w: Labelled, parts: Record<string, boolean>, extra: Record<string, unknown> = {}) =>
  setLabel(w, { ...extra, accounts: { [w.accountId]: switched(parts) } });

test('word off: the fallback’s words are the icon and the name, and read back as an agent’s (L9, S3)', async (t) => {
  const w = await labelled(t);
  await shows(w, { word: false }, { icon: '🤖' });
  const prepared = await post(w, 'D1');
  assert.equal(prepared.label?.identity, 'agent');
  assert.equal(prepared.label?.phrase, '🤖 Jo Example');
  assert.equal(words(calls(w, 'chat.postMessage')[0]), '🤖 Jo Example: shipping in ten minutes');
  const { call } = await openWorkspace(w.context, 'acme', w.slack);
  const [row] = (await readChannel(call, 'acme', 'D1')).rows;
  assert.equal(row?.message.mismatch, false);
});

test('word and name off: the icon alone leads the words (L9)', async (t) => {
  const w = await labelled(t);
  await setLabel(w, { icon: '🤖', show: { word: false, name: false } });
  await post(w, 'D1');
  assert.equal(words(calls(w, 'chat.postMessage')[0]), '🤖: shipping in ten minutes');
});

test('the workspace’s own emoji leads what goes out as the person, and is the app post’s picture (L9, S4)', async (t) => {
  const w = await labelled(t);
  await setLabel(w, { icon: '🤖', slackIcons: { [w.accountId]: ':jo-agent:' } });
  await post(w, 'D1');
  assert.equal(words(calls(w, 'chat.postMessage')[0]), ':jo-agent: Jo Example (agent): shipping in ten minutes');
  const app = await post(w, 'C1');
  assert.equal(app.label?.route, 'app');
  const sent = calls(w, 'chat.postMessage')[1];
  // Slack shows an emoji's name in a post's name as plain text, so the name is led by the label's icon.
  assert.equal(sent?.params.get('username'), '🤖 Jo Example (agent)');
  assert.equal(sent?.params.get('icon_emoji'), ':jo-agent:');
});

test('word off with only the workspace’s emoji by its Slack name: no mark, so it goes as you, said so (after review)', async (t) => {
  const w = await labelled(t);
  await setLabel(w, {
    slackIcons: { [w.accountId]: ':jo-agent:' },
    accounts: { [w.accountId]: { word: { on: false } } },
  });
  for (const channel of ['C1', 'D1']) {
    const prepared = await post(w, channel);
    assert.equal(prepared.label?.identity, 'me', channel);
    assert.equal(prepared.preview.postingAs, UNLABELLED, channel);
  }
  for (const sent of calls(w, 'chat.postMessage')) {
    assert.equal(sent.authorization, USER);
    assert.equal(sent.params.get('icon_emoji'), null);
    assert.equal(sent.params.get('text'), 'shipping in ten minutes');
  }
});

test('an app post’s preview line names its picture where it is an emoji the person chose (after review)', async (t) => {
  const w = await labelled(t);
  await setLabel(w, { slackIcons: { [w.accountId]: ':jo-agent:' } });
  const prepared = await prepare(w, 'C1');
  assert.equal(prepared.label?.route, 'app');
  assert.equal(
    prepared.preview.postingAs,
    'Jo Example (agent) · posted by the app Acme Agent · its picture :jo-agent:',
  );
});

test('icon off: no emoji leads the words, and the app post shows the plain photo, not the agent emoji (L9)', async (t) => {
  const w = await labelled(t);
  await setLabel(w, {
    icon: '🤖',
    slackIcons: { [w.accountId]: ':jo-agent:' },
    accounts: { [w.accountId]: { icon: { on: false } } },
  });
  await post(w, 'C1');
  const [sent] = calls(w, 'chat.postMessage');
  assert.equal(sent?.params.get('username'), 'Jo Example (agent)');
  assert.equal(sent?.params.get('icon_emoji'), null);
  assert.equal(sent?.params.get('icon_url'), PHOTO);
  await post(w, 'D1');
  assert.equal(words(calls(w, 'chat.postMessage')[1]), 'Jo Example (agent): shipping in ten minutes');
});

test('neither the word nor an icon: the workspace goes as the person, unlabelled, and the preview says so (L9)', async (t) => {
  const w = await labelled(t);
  // Icon on with none set is no icon: only the word was keeping the mark.
  await shows(w, { word: false });
  for (const channel of ['C1', 'D1']) {
    const prepared = await post(w, channel);
    assert.equal(prepared.label?.identity, 'me', channel);
    assert.equal(prepared.label?.route, 'person', channel);
    assert.equal(prepared.preview.postingAs, UNLABELLED, channel);
  }
  for (const sent of calls(w, 'chat.postMessage')) {
    assert.equal(sent.authorization, USER);
    assert.equal(sent.params.get('username'), null);
    assert.equal(sent.params.get('text'), 'shipping in ten minutes', 'no label in the words');
  }
});

test('neither the word nor an icon: a post that asks to be labelled as the agent is refused, not sent as you (L9)', async (t) => {
  const w = await labelled(t);
  await setLabel(w, { show: { word: false, icon: false } });
  await assert.rejects(
    prepareDraftPost(w.context, 'acme', { channel: 'C1', text: 'hi', as: 'agent' }, w.slack),
    (error: CommsError) => {
      assert.equal(error.code, 'USAGE');
      assert.equal((error.details as { reason?: string } | undefined)?.reason, 'label-switched-off');
      return true;
    },
  );
  assert.deepEqual(calls(w, 'chat.postMessage'), []);
});

test('the account’s own switch beats the default: a default word off is kept on where the account says so (L9)', async (t) => {
  const w = await labelled(t);
  await setLabel(w, { show: { word: false, icon: false }, accounts: { [w.accountId]: { word: { on: true } } } });
  const prepared = await post(w, 'D1');
  assert.equal(prepared.label?.identity, 'agent');
  assert.equal(words(calls(w, 'chat.postMessage')[0]), 'Jo Example (agent): shipping in ten minutes');
});

test('the switches are bound: the word switched off after the preview refuses the post (L9)', async (t) => {
  const w = await labelled(t, { agentLabel: { icon: '🤖' } });
  const prepared = await prepare(w, 'D1');
  assert.equal(prepared.label?.phrase, '🤖 Jo Example (agent)');
  await setLabel(w, { icon: '🤖', accounts: { [w.accountId]: { word: { on: false } } } });
  await assert.rejects(
    sendPost(
      w.context,
      'acme',
      { draftId: prepared.draftId, approvalId: prepared.approvalId, expectChannel: 'D1' },
      w.slack,
    ),
    (error: CommsError) => {
      assert.match(error.code, /APPROVAL_VOID|INTEGRITY|APPROVAL/);
      return true;
    },
  );
  assert.deepEqual(calls(w, 'chat.postMessage'), []);
});

test('an account’s own values: its name, word and icon lead its posts, the app’s and the fallback’s (L9)', async (t) => {
  const w = await labelled(t);
  await setLabel(w, {
    icon: '🤖',
    accounts: { [w.accountId]: { name: { value: 'Jo Ops' }, word: { value: 'twin' }, icon: { value: '👻' } } },
  });
  const app = await post(w, 'C1');
  assert.equal(app.label?.route, 'app');
  const [sent] = calls(w, 'chat.postMessage');
  assert.equal(sent?.params.get('username'), '👻 Jo Ops (twin)', 'its own name over Slack’s');
  assert.equal(sent?.params.get('icon_url'), PHOTO);
  await post(w, 'D1');
  assert.equal(words(calls(w, 'chat.postMessage')[1]), '👻 Jo Ops (twin): shipping in ten minutes');
});

test('an account’s own icon by its Slack name is the app post’s picture, and leads the fallback’s words (L9, S4)', async (t) => {
  const w = await labelled(t);
  await setLabel(w, { icon: '🤖', accounts: { [w.accountId]: { icon: { value: ':ops-agent:' } } } });
  await post(w, 'C1');
  const [sent] = calls(w, 'chat.postMessage');
  assert.equal(sent?.params.get('username'), '🤖 Jo Example (agent)');
  assert.equal(sent?.params.get('icon_emoji'), ':ops-agent:');
  await post(w, 'D1');
  assert.equal(words(calls(w, 'chat.postMessage')[1]), ':ops-agent: Jo Example (agent): shipping in ten minutes');
});
