import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  AGENT_LABEL_WORDS,
  type AgentLabelRule,
  type AgentLabelSettings,
  accountLabelLook,
  beginsAsAgentLabelled,
  classifyAgentLabelChange,
  fallbackLabelLine,
  fallbackTextPrefix,
  iconMarksAlone,
  isLabelIcon,
  labelIconProblem,
  labelPhrase,
  labelShowOf,
  labelValuesOf,
  newLabelIconProblem,
  readAgentLabelSettings,
  repeatsName,
  resolveIdentity,
  SLACK_STYLES,
  slackStyleOf,
} from '../src/agent-label.ts';

test('L2: the word list is fixed, in this order, with agent first', () => {
  assert.deepEqual([...AGENT_LABEL_WORDS], ['agent', 'assistant', 'twin', 'minion', 'bot', 'fake', 'AI']);
});

test('L1: the phrase is the name and the word in parentheses, never labelled twice', () => {
  assert.equal(labelPhrase('Cristian Moldovan', 'agent', 80), 'Cristian Moldovan (agent)');
  assert.equal(labelPhrase('Cristian Moldovan (twin)', 'twin', 80), 'Cristian Moldovan (twin)');
  assert.equal(labelPhrase('Acme Billing', 'AI', 100), 'Acme Billing (AI)');
});

test('L2: a phrase over the platform limit is refused, naming the limit, and never cut short', () => {
  assert.throws(() => labelPhrase('x'.repeat(75), 'assistant', 80), /80 characters/u);
});

test('L2: a name with parentheses, address characters or a hidden character is refused', () => {
  for (const name of [
    'Cristian (me)',
    'a<b',
    'a@b',
    'a,b',
    'a;b',
    'a:b',
    'a"b',
    'a\\b',
    'Cris‮tian',
    'Cris​tian',
    '',
    ' Cris',
    'Cris ',
  ]) {
    assert.throws(() => labelPhrase(name, 'agent', 80), /name/u, JSON.stringify(name));
  }
});

const settings = (rules: readonly AgentLabelRule[]): AgentLabelSettings => ({ rules });

test('L3: the message wins over a rule, a rule over the default, and the default is agent', () => {
  const s = settings([{ account: 'cue/slack', as: 'me' }]);
  assert.deepEqual(resolveIdentity(undefined, { account: 'cue/slack', kind: 'post' }), {
    identity: 'agent',
    source: 'default',
  });
  assert.deepEqual(resolveIdentity(s, { account: 'cue/slack', kind: 'post' }), {
    identity: 'me',
    source: 'rule',
    rule: { account: 'cue/slack', as: 'me' },
  });
  assert.deepEqual(resolveIdentity(s, { account: 'cue/slack', kind: 'post', requested: 'agent' }), {
    identity: 'agent',
    source: 'message',
  });
  assert.equal(resolveIdentity(undefined, { account: 'cue/slack', kind: 'post', requested: 'me' }).identity, 'me');
  assert.equal(resolveIdentity(s, { account: 'rgc/slack', kind: 'post' }).identity, 'agent', 'another account');
});

test('L4: the most specific matching rule wins: conversation and kinds, then conversation, then kinds, then the account', () => {
  const s = settings([
    { account: 'cue/slack', as: 'me' },
    { account: 'cue/slack', kinds: ['reaction'], as: 'agent' },
    { account: 'cue/slack', conversation: 'C1', as: 'agent' },
    { account: 'cue/slack', conversation: 'C1', kinds: ['reply'], as: 'me' },
  ]);
  const at = (kind: 'post' | 'reply' | 'reaction', channel: string) =>
    resolveIdentity(s, { account: 'cue/slack', kind, slack: { channel } }).identity;
  assert.equal(at('post', 'C2'), 'me', 'the bare account rule');
  assert.equal(at('reaction', 'C2'), 'agent', 'kinds beat the bare rule');
  assert.equal(at('post', 'C1'), 'agent', 'a conversation beats kinds');
  assert.equal(at('reply', 'C1'), 'me', 'a conversation with kinds beats a conversation');
});

test('L4: between equally specific rules, agent wins', () => {
  const s = settings([
    { account: 'cue/slack', conversation: 'C1', as: 'me' },
    { account: 'cue/slack', conversation: 'C1', as: 'agent' },
  ]);
  assert.equal(resolveIdentity(s, { account: 'cue/slack', kind: 'post', slack: { channel: 'C1' } }).identity, 'agent');
});

test('L4: a Slack rule names a channel, or the person a direct message is with', () => {
  const s = settings([{ account: 'cue/slack', conversation: 'U123', as: 'me' }]);
  assert.equal(
    resolveIdentity(s, { account: 'cue/slack', kind: 'post', slack: { channel: 'D9', dmWith: 'U123' } }).identity,
    'me',
  );
  assert.equal(
    resolveIdentity(s, { account: 'cue/slack', kind: 'post', slack: { channel: 'D8', dmWith: 'U456' } }).identity,
    'agent',
  );
});

test('L4: a mail rule matches only when every recipient matches its address or @domain, ignoring case', () => {
  const s = settings([{ account: 'cue/gmail', conversation: '@Acme.com', as: 'me' }]);
  const at = (recipients: string[]) =>
    resolveIdentity(s, { account: 'cue/gmail', kind: 'send', mail: { recipients } }).identity;
  assert.equal(at(['ana@acme.com', 'BOB@ACME.COM']), 'me');
  assert.equal(at(['ana@acme.com', 'eve@other.com']), 'agent', 'one recipient outside the rule');
  assert.equal(at([]), 'agent', 'no recipient matches nothing');
  assert.equal(at(['ana@sub.acme.com']), 'agent', 'a subdomain is a different domain');
  const exact = settings([{ account: 'cue/gmail', conversation: 'ana@acme.com', as: 'me' }]);
  assert.equal(
    resolveIdentity(exact, { account: 'cue/gmail', kind: 'reply', mail: { recipients: ['Ana@Acme.com'] } }).identity,
    'me',
  );
});

test('L5: what loosens — a me rule added, an agent rule removed, the word, the name, an icon — and what tightens', () => {
  const me = { account: 'cue/slack', as: 'me' } as const;
  const agent = { account: 'cue/slack', conversation: 'C1', as: 'agent' } as const;
  const paths = (before: AgentLabelSettings | undefined, after: AgentLabelSettings | undefined) =>
    classifyAgentLabelChange(before, after).map((change) => change.path);
  assert.deepEqual(paths(undefined, { rules: [me] }), ['agentLabel.rules']);
  assert.deepEqual(paths({ rules: [agent] }, { rules: [] }), ['agentLabel.rules']);
  assert.deepEqual(paths({ rules: [me] }, { rules: [] }), [], 'removing a me rule tightens');
  assert.deepEqual(paths(undefined, { rules: [agent] }), [], 'adding an agent rule tightens');
  assert.deepEqual(paths(undefined, { word: 'twin' }), ['agentLabel.word']);
  assert.deepEqual(paths({ word: 'twin' }, undefined), ['agentLabel.word'], 'back to agent is still a change of word');
  assert.deepEqual(paths(undefined, { name: 'Cristian Moldovan' }), ['agentLabel.name']);
  assert.deepEqual(paths(undefined, { slackIcons: { acc_A: ':criss-agent:' } }), ['agentLabel.slackIcons']);
  assert.deepEqual(paths({ word: 'twin' }, { word: 'twin' }), [], 'nothing changed');
});

test('reading stored settings fails safe: an unknown word is agent, and a malformed rule list is ignored whole', () => {
  assert.deepEqual(readAgentLabelSettings(undefined), {});
  assert.equal(readAgentLabelSettings({ word: 'human' }).word, undefined);
  assert.equal(readAgentLabelSettings({ word: 'twin' }).word, 'twin');
  const broken = readAgentLabelSettings({
    rules: [
      { account: 'cue/slack', as: 'me' },
      { account: 'cue/slack', conversation: 'C1', as: 'nobody' },
    ],
  });
  assert.equal(broken.rules, undefined, 'one bad rule drops them all, so nothing is unlabelled by a rule');
  assert.equal(readAgentLabelSettings({ name: 'Cris (me)' }).name, undefined, 'an invalid name is no name');
  assert.deepEqual(readAgentLabelSettings({ slackIcons: { acc_A: ':ok:', acc_B: 'no colons' } }).slackIcons, {
    acc_A: ':ok:',
  });
});

test('S3: the fallback carries the phrase in its context line and at the front of its text', () => {
  assert.equal(fallbackLabelLine('Cristian Moldovan (agent)'), 'Sent by Cristian Moldovan (agent)');
  assert.equal(fallbackTextPrefix('Cristian Moldovan (agent)'), 'Cristian Moldovan (agent): ');
});

test('agentLabelOf reads a configuration that has no agentLabel as the defaults', async () => {
  const { agentLabelOf } = await import('../src/agent-label.ts');
  assert.deepEqual(agentLabelOf({}), {});
  assert.equal(agentLabelOf({ agentLabel: { word: 'minion' } }).word, 'minion');
});

test('a rule that recorded its account id never applies to another account given the same name later', () => {
  const s = settings([{ account: 'cue/slack', accountId: 'acc_OLD', as: 'me' }]);
  assert.equal(resolveIdentity(s, { account: 'cue/slack', accountId: 'acc_OLD', kind: 'post' }).identity, 'me');
  assert.equal(resolveIdentity(s, { account: 'cue/slack', accountId: 'acc_NEW', kind: 'post' }).identity, 'agent');
  assert.equal(
    resolveIdentity(s, { account: 'cue/slack', kind: 'post' }).identity,
    'agent',
    'an unknown id never matches',
  );
  assert.equal(readAgentLabelSettings({ rules: [{ account: 'a/b', accountId: 7, as: 'me' }] }).rules, undefined);
});

test('setting the word agent when none is stored changes nothing a recipient sees, so it is no loosening', () => {
  assert.deepEqual(classifyAgentLabelChange(undefined, { word: 'agent' }), []);
});

// ── A Slack workspace's style (the owner's decision, 2026-10-17) ─────────────────────────────────────────────────

test('Slack style: the styles are app and labelled, and a workspace with none recorded is app', () => {
  assert.deepEqual([...SLACK_STYLES], ['app', 'labelled']);
  assert.equal(slackStyleOf(undefined, 'acc_A'), 'app');
  assert.equal(slackStyleOf(readAgentLabelSettings(undefined), 'acc_A'), 'app');
  assert.equal(slackStyleOf(readAgentLabelSettings({ slackStyles: { acc_B: 'labelled' } }), 'acc_A'), 'app');
});

test('Slack style: a value this release cannot read is app, the stronger disclosure', () => {
  const read = readAgentLabelSettings({ slackStyles: { acc_A: 'labelled', acc_B: 'app', acc_C: 'fancy', acc_D: 7 } });
  assert.deepEqual(read.slackStyles, { acc_A: 'labelled', acc_B: 'app' });
  assert.equal(slackStyleOf(read, 'acc_A'), 'labelled');
  assert.equal(slackStyleOf(read, 'acc_B'), 'app');
  assert.equal(slackStyleOf(read, 'acc_C'), 'app', 'an unknown style read as labelled');
  assert.equal(slackStyleOf(read, 'acc_D'), 'app');
  for (const raw of ['labelled', ['labelled'], null, 3]) {
    assert.equal(readAgentLabelSettings({ slackStyles: raw }).slackStyles, undefined, JSON.stringify(raw));
  }
  // A key the object inherits is no workspace's.
  assert.equal(slackStyleOf(read, 'constructor'), 'app');
});

test('Slack style: app to labelled loosens, labelled to app tightens (L5)', () => {
  const paths = (before: AgentLabelSettings | undefined, after: AgentLabelSettings | undefined) =>
    classifyAgentLabelChange(before, after).map((change) => change.path);
  assert.deepEqual(paths(undefined, { slackStyles: { acc_A: 'labelled' } }), ['agentLabel.slackStyles']);
  assert.deepEqual(paths({ slackStyles: { acc_A: 'app' } }, { slackStyles: { acc_A: 'labelled' } }), [
    'agentLabel.slackStyles',
  ]);
  assert.deepEqual(paths({ slackStyles: { acc_A: 'labelled' } }, undefined), [], 'back to app applies at once');
  assert.deepEqual(paths({ slackStyles: { acc_A: 'labelled' } }, { slackStyles: { acc_A: 'app' } }), []);
  assert.deepEqual(paths(undefined, { slackStyles: { acc_A: 'app' } }), [], 'app written down is the default');
  assert.deepEqual(paths({ slackStyles: { acc_A: 'labelled' } }, { slackStyles: { acc_A: 'labelled' } }), []);
  assert.deepEqual(
    paths({ slackStyles: { acc_A: 'labelled' } }, { slackStyles: { acc_B: 'labelled' } }),
    ['agentLabel.slackStyles'],
    'one workspace loosened beside another tightened still waits',
  );
  // What it moved between, workspace by workspace, as the preview shows it and the approval binds it.
  assert.deepEqual(
    classifyAgentLabelChange({ slackStyles: { acc_A: 'labelled' } }, { slackStyles: { acc_B: 'labelled' } }),
    [
      {
        path: 'agentLabel.slackStyles',
        was: { acc_A: 'labelled', acc_B: 'app' },
        now: { acc_A: 'app', acc_B: 'labelled' },
      },
    ],
  );
});

test('beginsAsAgentLabelled knows a labelled fallback by its start, for every label word, in any case', () => {
  for (const word of AGENT_LABEL_WORDS) {
    const phrase = labelPhrase('Jo Example', word, 80);
    assert.equal(beginsAsAgentLabelled(`${fallbackTextPrefix(phrase)}Got it`), true, word);
    assert.equal(beginsAsAgentLabelled(fallbackLabelLine(phrase)), true, `${word}, with no words`);
    assert.equal(beginsAsAgentLabelled(`${fallbackTextPrefix(phrase).toUpperCase()}GOT IT`), true, `${word}, upper`);
  }
  // Slack writes a name's & as &amp;.
  assert.equal(beginsAsAgentLabelled('Jo &amp; Co (agent): on it'), true);
  for (const text of [
    'Got it',
    'I asked the agent: done',
    'Jo (helper): hi',
    'Ask Jo (agent)',
    'Sent by Kim (minion)s',
  ]) {
    assert.equal(beginsAsAgentLabelled(text), false, text);
  }
});

// ── The label's icon and the name once (L7, L8; the owner's decision, 2026-11-16) ──────────────────────────────────

test('L7: an icon is exactly one emoji — a pictograph, with VS16, a skin tone or ZWJ joins, and nothing else', () => {
  for (const icon of ['🤖', '❤️', '❤', '👍🏽', '👩🏽‍💻', '🏳️‍🌈', '❤️‍🔥', '🧑🏻‍❤️‍💋‍🧑🏼', '©']) {
    assert.equal(labelIconProblem(icon), undefined, JSON.stringify(icon));
    assert.equal(isLabelIcon(icon), true, JSON.stringify(icon));
  }
  for (const icon of [
    '',
    ' ',
    'a',
    'AI',
    '1',
    '#️⃣', // a keycap begins with a digit
    '🇬🇧', // a flag is two regional indicators, not a pictograph
    '🤖🤖', // two emoji
    '🤖 ', // a space
    ' 🤖',
    '🤖a',
    '🏻', // a skin tone alone
    '‍🤖', // a joiner first
    '🤖‍', // a joiner last
    '🤖​', // a zero-width space
    '‮🤖', // a bidi override
    '🤖\u001b[31m', // an escape sequence
    '🏴\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}', // tag characters
    '\u{1FAFF}', // a pictograph code point no emoji has yet
    '👨‍👩‍👧‍👦‍👨‍👩‍👧‍👦', // a joined chain longer than one emoji
    7,
    null,
    undefined,
  ]) {
    assert.notEqual(labelIconProblem(icon), undefined, JSON.stringify(icon));
    assert.equal(isLabelIcon(icon), false, JSON.stringify(icon));
  }
});

test('L7: the icon leads the phrase, counts toward the limit, and a phrase that no longer fits is refused, not cut', () => {
  assert.equal(labelPhrase('Jo Example', 'agent', 80, { icon: '🤖' }), '🤖 Jo Example (agent)');
  assert.equal(labelPhrase('Jo Example (agent)', 'agent', 80, { icon: '🤖' }), '🤖 Jo Example (agent)');
  assert.equal(labelPhrase('🤖 Jo Example', 'agent', 80, { icon: '🤖' }), '🤖 Jo Example (agent)', 'not led twice');
  assert.equal(labelPhrase('Jo Example', 'agent', 80, {}), 'Jo Example (agent)', 'no icon: as before');
  // 72 characters and ` (agent)` fit 80 exactly; the icon and its space push it over.
  const name = 'x'.repeat(72);
  assert.equal([...labelPhrase(name, 'agent', 80)].length, 80);
  assert.throws(
    () => labelPhrase(name, 'agent', 80, { icon: '🤖' }),
    (error: Error & { hint?: string }) =>
      /longer than this platform's 80 characters/u.test(error.message) && /label --icon none/u.test(error.hint ?? ''),
  );
  assert.throws(() => labelPhrase('Jo', 'agent', 80, { icon: 'AI' }), /not one emoji/u, 'an icon is checked here too');
});

test('L8: with no name, the label is the icon and the word only', () => {
  assert.equal(labelPhrase(null, 'agent', 80, { icon: '🤖' }), '🤖 (agent)');
  assert.equal(labelPhrase(null, 'twin', 80), '(twin)');
  assert.equal(fallbackTextPrefix(labelPhrase(null, 'agent', 80, { icon: '🤖' })), '🤖 (agent): ');
});

test('L7, L8, L9: what loosens — the icon taken away or changed — and what applies at once, a name left out too', () => {
  const paths = (before: AgentLabelSettings | undefined, after: AgentLabelSettings | undefined) =>
    classifyAgentLabelChange(before, after).map((change) => change.path);
  assert.deepEqual(paths(undefined, { icon: '🤖' }), [], 'an icon added where there was none only adds');
  assert.deepEqual(paths({ icon: '🤖' }, undefined), ['agentLabel.icon'], 'taken away');
  assert.deepEqual(paths({ icon: '🤖' }, { icon: '👻' }), ['agentLabel.icon'], 'changed for another');
  assert.deepEqual(paths({ icon: '🤖' }, { icon: '🤖' }), []);
  assert.deepEqual(classifyAgentLabelChange({ icon: '🤖' }, { icon: '👻' }), [
    { path: 'agentLabel.icon', was: '🤖', now: '👻' },
  ]);
  // L9: the name once is the name's switch, and the name is never the mark: left out or repeated, it applies at once.
  assert.deepEqual(paths(undefined, { repeatName: { acc_A: false } }), [], 'name left out');
  assert.deepEqual(paths({ repeatName: { acc_A: false } }, undefined), [], 'repeated again applies at once');
  assert.deepEqual(paths({ repeatName: { acc_A: false } }, { repeatName: { acc_B: false } }), []);
});

test('L7, L8: reading stored settings fails safe — an icon that is not one emoji is none, a switch not off is on', () => {
  assert.equal(readAgentLabelSettings({ icon: '🤖' }).icon, '🤖');
  for (const icon of ['AI', '🤖🤖', '‮🤖', 7, ['🤖']]) {
    assert.equal(readAgentLabelSettings({ icon }).icon, undefined, JSON.stringify(icon));
  }
  const read = readAgentLabelSettings({ repeatName: { acc_A: false, acc_B: true, acc_C: 'off', acc_D: 0 } });
  assert.deepEqual(read.repeatName, { acc_A: false });
  assert.equal(repeatsName(read, 'acc_A'), false);
  for (const id of ['acc_B', 'acc_C', 'acc_D', 'acc_E', 'constructor']) assert.equal(repeatsName(read, id), true, id);
  for (const raw of [false, [false], null, 'off']) {
    assert.equal(readAgentLabelSettings({ repeatName: raw }).repeatName, undefined, JSON.stringify(raw));
  }
  assert.equal(repeatsName(undefined, 'acc_A'), true, 'nothing set repeats the name');
});

test('beginsAsAgentLabelled knows a label led by an icon, and one with no name, as a labelled fallback', () => {
  for (const word of AGENT_LABEL_WORDS) {
    for (const phrase of [
      labelPhrase('Jo Example', word, 80, { icon: '🤖' }),
      labelPhrase(null, word, 80, { icon: '🤖' }),
      labelPhrase(null, word, 80),
    ]) {
      assert.equal(beginsAsAgentLabelled(`${fallbackTextPrefix(phrase)}Got it`), true, phrase);
      assert.equal(beginsAsAgentLabelled(fallbackLabelLine(phrase)), true, `${phrase}, with no words`);
    }
  }
  for (const text of ['(agent) said hi', 'Ask (agent)', '(helper): hi', '🤖 hello']) {
    assert.equal(beginsAsAgentLabelled(text), false, text);
  }
});

// ── L9: which parts of the label show ──────────────────────────────────────────────────────────────────────────────

test('L9: the phrase with each part on or off, and never one with neither the word nor an icon', () => {
  assert.equal(labelPhrase('Name', 'agent', 80, { icon: '🤖' }), '🤖 Name (agent)');
  assert.equal(labelPhrase('Name', 'agent', 80), 'Name (agent)');
  assert.equal(labelPhrase(null, 'agent', 80, { icon: '🤖' }), '🤖 (agent)');
  assert.equal(labelPhrase(null, 'agent', 80), '(agent)');
  assert.equal(labelPhrase('Name', null, 80, { icon: '🤖' }), '🤖 Name');
  assert.equal(labelPhrase(null, null, 80, { icon: '🤖' }), '🤖');
  // After review: with the word off the icon always leads, so the label differs from a name that begins with it.
  assert.equal(labelPhrase('🤖 Name', null, 80, { icon: '🤖' }), '🤖 🤖 Name');
  for (const name of ['Name', null]) {
    assert.throws(
      () => labelPhrase(name, null, 80),
      (error: Error & { details?: { reason?: string } }) => error.details?.reason === 'label-unmarked',
      String(name),
    );
  }
  // An app post's name has its mark beside it — the APP tag and the picture — so it may be the name alone; never empty.
  assert.equal(labelPhrase('Name', null, 80, { markBeside: true }), 'Name');
  assert.throws(
    () => labelPhrase(null, null, 80, { markBeside: true }),
    (error: Error & { details?: { reason?: string } }) => error.details?.reason === 'label-empty',
  );
  // A Slack account's own emoji may lead the words, as Slack draws it there; anything else that is not one emoji may not.
  assert.equal(labelPhrase('Name', 'agent', 80, { icon: ':jo-agent:' }), ':jo-agent: Name (agent)');
  // After review: with the word off, an emoji by its Slack name, or a symbol that can read as text, marks nothing.
  for (const icon of [':jo-agent:', '™', '✔']) {
    assert.throws(
      () => labelPhrase('Name', null, 80, { icon }),
      (error: Error & { details?: { reason?: string } }) => error.details?.reason === 'label-unmarked',
      icon,
    );
  }
  assert.equal(labelPhrase('Name', 'agent', 80, { icon: '™' }), '™ Name (agent)', 'a stored symbol, with the word');
  assert.throws(() => labelPhrase('Name', null, 80, { icon: ':Jo Agent:' }), /not one emoji/u);
  assert.throws(() => labelPhrase('Name', 'robot' as never, 80), /not one of the label's words/u);
  // Refused, never cut, with the word off as with it on.
  assert.throws(() => labelPhrase('x'.repeat(79), null, 80, { icon: '🤖' }), /80 characters/u);
});

test('L9: an account’s switch beats the default’s, which beats on; a Slack workspace’s name once reads as its name off', () => {
  const settings: AgentLabelSettings = {
    show: { word: false },
    accounts: { acc_A: { word: { on: true }, icon: { on: false } }, acc_B: { name: { on: false } } },
    repeatName: { acc_C: false, acc_A: false },
  };
  assert.deepEqual(labelShowOf(settings, undefined), { name: true, word: false, icon: true });
  assert.deepEqual(labelShowOf(settings, 'acc_A', 'slack'), { name: false, word: true, icon: false });
  assert.deepEqual(labelShowOf(settings, 'acc_B', 'slack'), { name: false, word: false, icon: true });
  assert.deepEqual(labelShowOf(settings, 'acc_C', 'slack'), { name: false, word: false, icon: true });
  assert.deepEqual(
    labelShowOf(settings, 'acc_C', 'gmail'),
    { name: true, word: false, icon: true },
    'mail never read it',
  );
  assert.equal(
    repeatsName({ accounts: { acc_C: { name: { on: true } } }, repeatName: { acc_C: false } }, 'acc_C'),
    true,
  );
  assert.deepEqual(labelShowOf(undefined, 'acc_Z'), { name: true, word: true, icon: true });
  assert.deepEqual(labelShowOf({ accounts: { acc_A: { word: { on: false } } } }, 'constructor'), {
    name: true,
    word: true,
    icon: true,
  });
});

test('L9: an account’s look — a Slack workspace’s own emoji first, and labelled only with the word or an icon set', () => {
  const settings: AgentLabelSettings = { icon: '🤖', slackIcons: { acc_S: ':jo-agent:', acc_M: ':x:' } };
  assert.equal(accountLabelLook(settings, { id: 'acc_S', platform: 'slack' }).icon, ':jo-agent:');
  assert.equal(accountLabelLook(settings, { id: 'acc_M', platform: 'gmail' }).icon, '🤖', 'mail never takes one');
  assert.equal(accountLabelLook(settings, { id: 'acc_S' }).icon, '🤖', 'no platform: the default icon only');
  const off = { ...settings, accounts: { acc_S: { icon: { on: false } } } };
  assert.equal(accountLabelLook(off, { id: 'acc_S', platform: 'slack' }).icon, undefined);
  // Icon on with none set is no icon: with the word off, the label has no mark.
  assert.equal(accountLabelLook({ show: { word: false } }, { id: 'acc_X', platform: 'gmail' }).labelled, false);
  assert.equal(accountLabelLook({ show: { word: false }, icon: '🤖' }, { id: 'acc_X' }).labelled, true);
  const own = { show: { word: false }, slackIcons: { acc_S: ':jo-agent:' } };
  assert.equal(
    accountLabelLook(own, { id: 'acc_S', platform: 'slack' }).labelled,
    false,
    'its emoji is the workspace’s',
  );
  assert.equal(accountLabelLook(own, { id: 'acc_S', platform: 'resend' }).labelled, false);
  assert.equal(
    accountLabelLook({ show: { name: false } }, { id: 'acc_X' }).labelled,
    true,
    'the name is never the mark',
  );
});

test('L9: an account with neither the word nor an icon goes as you, from its switches; `as: "agent"` there is refused', () => {
  const query = { account: 'acme/slack', accountId: 'acc_A', platform: 'slack', kind: 'post' as const };
  const off: AgentLabelSettings = { accounts: { acc_A: { word: { on: false } } } };
  assert.deepEqual(resolveIdentity(off, query), { identity: 'me', source: 'switches' });
  const rule: AgentLabelRule = { account: 'acme/slack', as: 'agent' };
  assert.deepEqual(resolveIdentity({ ...off, rules: [rule] }, query), { identity: 'me', source: 'switches', rule });
  const me: AgentLabelRule = { account: 'acme/slack', as: 'me' };
  assert.deepEqual(resolveIdentity({ ...off, rules: [me] }, query), { identity: 'me', source: 'rule', rule: me });
  assert.deepEqual(resolveIdentity(off, { ...query, requested: 'me' }), { identity: 'me', source: 'message' });
  assert.throws(
    () => resolveIdentity(off, { ...query, requested: 'agent' }),
    (error: Error & { code?: string; details?: { reason?: string } }) =>
      error.code === 'USAGE' && error.details?.reason === 'label-switched-off',
  );
  // Another account follows the defaults, which show the word: labelled.
  assert.deepEqual(resolveIdentity(off, { ...query, accountId: 'acc_B' }), { identity: 'agent', source: 'default' });
  // After review: with the word off, the workspace's emoji by its Slack name is no mark — its image is the workspace's.
  const emoji: AgentLabelSettings = { ...off, slackIcons: { acc_A: ':jo-agent:' } };
  assert.deepEqual(resolveIdentity(emoji, query), { identity: 'me', source: 'switches' });
  // Nor is a stored icon that can read as text; one that shows as an emoji is.
  assert.equal(resolveIdentity({ ...off, icon: '™' }, query).identity, 'me');
  assert.equal(resolveIdentity({ ...off, icon: '🤖' }, query).identity, 'agent');
});

test('L9: what waits — the word or the icon switched off, by default or on an account — and what applies at once', () => {
  const paths = (before: AgentLabelSettings | undefined, after: AgentLabelSettings | undefined) =>
    classifyAgentLabelChange(before, after).map((change) => change.path);
  assert.deepEqual(paths(undefined, { show: { word: false } }), ['agentLabel.show']);
  assert.deepEqual(
    paths(undefined, { show: { icon: false } }),
    ['agentLabel.show'],
    'off with no icon set still waits',
  );
  assert.deepEqual(paths(undefined, { show: { name: false } }), [], 'the name is never the mark');
  assert.deepEqual(paths({ show: { word: false, icon: false } }, undefined), [], 'on again applies at once');
  assert.deepEqual(paths(undefined, { accounts: { acc_A: { word: { on: false } } } }), ['agentLabel.accounts']);
  assert.deepEqual(paths(undefined, { accounts: { acc_A: { icon: { on: false } } } }), ['agentLabel.accounts']);
  assert.deepEqual(paths(undefined, { accounts: { acc_A: { name: { on: false }, word: { on: true } } } }), []);
  assert.deepEqual(
    paths({ accounts: { acc_A: { word: { on: false } } } }, undefined),
    [],
    'back to defaults that show it',
  );
  // Back to defaults that leave the word out is the word switched off there: it waits.
  assert.deepEqual(
    classifyAgentLabelChange(
      { show: { word: false }, accounts: { acc_A: { word: { on: true } } } },
      { show: { word: false } },
    ),
    [{ path: 'agentLabel.accounts', was: { acc_A: 'word on' }, now: { acc_A: 'word off' } }],
  );
  // Beside a change that waits, every account the change moves is said, the ones it tightens too.
  assert.deepEqual(
    classifyAgentLabelChange(
      { accounts: { acc_A: { icon: { on: false } } } },
      { accounts: { acc_A: { icon: { on: true } }, acc_B: { word: { on: false }, name: { on: false } } } },
    ),
    [
      {
        path: 'agentLabel.accounts',
        was: { acc_A: 'icon off', acc_B: 'name on, word on' },
        now: { acc_A: 'icon on', acc_B: 'name off, word off' },
      },
    ],
  );
  assert.deepEqual(classifyAgentLabelChange({ show: { icon: false } }, { show: { word: false } }), [
    { path: 'agentLabel.show', was: { word: 'on', icon: 'off' }, now: { word: 'off', icon: 'on' } },
  ]);
  // Writing down what is already so changes nothing.
  assert.deepEqual(
    paths({ show: { word: false } }, { show: { word: false }, accounts: { acc_A: { word: { on: false } } } }),
    [],
  );
});

test('L9: stored switches and values read toward on — anything an account holds that cannot be read shows it all', () => {
  assert.deepEqual(readAgentLabelSettings({ show: { name: false, word: 'off', icon: true } }).show, { name: false });
  assert.equal(readAgentLabelSettings({ show: 'off' }).show, undefined);
  const all = { name: { on: true }, word: { on: true }, icon: { on: true } };
  const read = readAgentLabelSettings({
    show: { word: false },
    accounts: {
      acc_A: { word: { on: 'no' }, icon: { on: false } },
      acc_B: false,
      acc_C: {},
      acc_D: { word: false },
      acc_E: { word: { value: 'robot' }, icon: { on: false } },
      acc_F: { icon: { value: 'AI' } },
      acc_G: { name: { value: 'Jo (me)' } },
      acc_H: { name: { on: false, value: 'Jo Ops' }, word: { value: 'twin' }, icon: { value: '👻' }, extra: 1 },
      acc_I: { icon: { value: ':jo-agent:' } },
    },
  });
  assert.deepEqual(read.accounts, {
    acc_A: all,
    acc_B: all,
    acc_D: all,
    acc_E: all,
    acc_F: all,
    acc_G: all,
    acc_H: { name: { on: false, value: 'Jo Ops' }, word: { value: 'twin' }, icon: { value: '👻' } },
    acc_I: { icon: { value: ':jo-agent:' } },
  });
  assert.deepEqual(read.show, { word: false });
  // A record of accounts that cannot be read cannot say which account holds what: every part reads on everywhere.
  for (const accounts of [false, ['acc_A'], 'acc_A']) {
    const unread = readAgentLabelSettings({ show: { word: false, icon: false }, accounts });
    assert.equal(unread.show, undefined, JSON.stringify(accounts));
    assert.equal(unread.accounts, undefined, JSON.stringify(accounts));
  }
});

test('L9: an account’s own values fall back to the defaults part by part, its own name first', () => {
  const settings: AgentLabelSettings = {
    name: 'Jo Example',
    word: 'twin',
    icon: '🤖',
    slackIcons: { acc_S: ':jo-agent:' },
    accounts: {
      acc_A: { word: { value: 'bot' } },
      acc_B: { name: { value: 'Jo Ops' }, icon: { value: '👻', on: false } },
      acc_S: { icon: { value: '👻' } },
      acc_T: { icon: { value: ':ops-agent:' } },
    },
  };
  assert.deepEqual(labelValuesOf(settings, 'acc_A', 'gmail'), {
    name: 'Jo Example',
    ownName: false,
    word: 'bot',
    icon: '🤖',
  });
  assert.deepEqual(labelValuesOf(settings, 'acc_B', 'gmail'), {
    name: 'Jo Ops',
    ownName: true,
    word: 'twin',
    icon: '👻',
  });
  const b = accountLabelLook(settings, { id: 'acc_B', platform: 'gmail' });
  assert.equal(b.name, 'Jo Ops', 'its own name leads over the channel’s');
  assert.equal(b.icon, undefined, 'its own icon, switched off');
  assert.equal(accountLabelLook(settings, { id: 'acc_A', platform: 'gmail' }).name, undefined, 'the channel’s own');
  assert.equal(labelValuesOf(settings, 'acc_S', 'slack').icon, '👻', 'its own icon over its emoji from before L9');
  assert.equal(labelValuesOf(settings, 'acc_T', 'slack').icon, ':ops-agent:');
  assert.equal(labelValuesOf(settings, 'acc_T', 'gmail').icon, '🤖', 'an emoji by its name draws in Slack only');
  assert.equal(labelValuesOf(settings, 'acc_Z', 'slack').word, 'twin');
});

test('L9: an account’s own values are judged as the defaults’ are — new text waits, an icon where there was none does not', () => {
  const paths = (before: AgentLabelSettings | undefined, after: AgentLabelSettings | undefined) =>
    classifyAgentLabelChange(before, after).map((change) => change.path);
  const own = (entry: Record<string, unknown>): AgentLabelSettings => ({ accounts: { acc_A: entry } });
  assert.deepEqual(paths(undefined, own({ name: { value: 'Jo Ops' } })), ['agentLabel.accounts'], 'a name of its own');
  assert.deepEqual(paths(own({ name: { value: 'Jo Ops' } }), own({ name: { value: 'Jo Two' } })), [
    'agentLabel.accounts',
  ]);
  assert.deepEqual(paths(undefined, own({ word: { value: 'twin' } })), ['agentLabel.accounts'], 'a word of its own');
  assert.deepEqual(paths(undefined, own({ word: { value: 'agent' } })), [], 'the word it had already');
  assert.deepEqual(paths(undefined, own({ icon: { value: '👻' } })), [], 'an icon where there was none only adds');
  assert.deepEqual(paths({ icon: '🤖' }, { icon: '🤖', ...own({ icon: { value: '👻' } }) }), ['agentLabel.accounts']);
  assert.deepEqual(paths(own({ icon: { value: '👻' } }), undefined), ['agentLabel.accounts'], 'its icon taken away');
  assert.deepEqual(
    paths(
      { slackIcons: { acc_A: ':jo-agent:' } },
      { slackIcons: { acc_A: ':jo-agent:' }, ...own({ icon: { value: '👻' } }) },
    ),
    ['agentLabel.accounts'],
    'an icon of its own in place of its emoji from before L9 changes its icon',
  );
  // Back to the defaults is judged by what it then shows: its own word taken away waits; its own icon on, then off.
  assert.deepEqual(paths(own({ word: { value: 'twin' } }), undefined), ['agentLabel.accounts']);
  assert.deepEqual(paths(own({ name: { on: false } }), undefined), [], 'only the name switched back on');
  assert.deepEqual(classifyAgentLabelChange(own({ word: { value: 'twin', on: true } }), { show: { word: false } }), [
    { path: 'agentLabel.show', was: { word: 'on' }, now: { word: 'off' } },
    {
      path: 'agentLabel.accounts',
      was: { acc_A: 'word on, the word is twin' },
      now: { acc_A: 'word off, the word is agent' },
    },
  ]);
});

test('L9: a label with no word is known as a labelled fallback, led by one emoji or a Slack emoji’s name', () => {
  for (const phrase of [
    labelPhrase('Jo Example', null, 80, { icon: '🤖' }),
    labelPhrase(null, null, 80, { icon: '🤖' }),
    labelPhrase('Jo Example', null, 80, { icon: '👩🏽‍💻' }),
    ':jo-agent: Jo Example',
    ':jo-agent:',
  ]) {
    assert.equal(beginsAsAgentLabelled(`${fallbackTextPrefix(phrase)}Got it`), true, phrase);
    assert.equal(beginsAsAgentLabelled(fallbackLabelLine(phrase)), true, `${phrase}, with no words`);
  }
  for (const text of ['🤖 hello', 'Jo Example: hi', 'note: 🤖 later', ':jo-agent:x: hi']) {
    assert.equal(beginsAsAgentLabelled(text), false, text);
  }
});

// ── After the security review of L9 ────────────────────────────────────────────────────────────────────────────────

test('review: any change to an icon that is an emoji by its Slack name waits — it is the app post’s picture', () => {
  const paths = (before: AgentLabelSettings | undefined, after: AgentLabelSettings | undefined) =>
    classifyAgentLabelChange(before, after, ['acc_S']).map((change) => change.path);
  const own = (icon: Record<string, unknown>): AgentLabelSettings => ({ accounts: { acc_S: { icon } } });
  assert.deepEqual(
    paths(undefined, own({ value: ':ops-agent:' })),
    ['agentLabel.accounts'],
    'set where there was none',
  );
  assert.deepEqual(paths(own({ value: ':ops-agent:' }), own({ value: ':jo-agent:' })), ['agentLabel.accounts']);
  assert.deepEqual(paths(own({ value: ':ops-agent:' }), undefined), ['agentLabel.accounts'], 'taken away');
  assert.deepEqual(paths(own({ value: ':ops-agent:', on: false }), own({ value: ':ops-agent:' })), [
    'agentLabel.accounts',
  ]);
  assert.deepEqual(
    paths({ show: { icon: false }, slackIcons: { acc_S: ':jo-agent:' } }, { slackIcons: { acc_S: ':jo-agent:' } }),
    ['agentLabel.accounts'],
    'the default icon on, which shows a workspace’s emoji from before L9',
  );
  assert.deepEqual(paths(undefined, own({ value: '👻' })), [], 'one emoji where there was none still only adds');
});

test('review: the name off waits where it is the only attribution — a Slack workspace whose agent posts as the app', () => {
  const paths = (before: AgentLabelSettings | undefined, after: AgentLabelSettings | undefined, slack: string[]) =>
    classifyAgentLabelChange(before, after, slack).map((change) => change.path);
  const nameOff: AgentLabelSettings = { accounts: { acc_S: { name: { on: false } } } };
  assert.deepEqual(paths(undefined, nameOff, ['acc_S']), ['agentLabel.accounts']);
  assert.deepEqual(paths(undefined, { show: { name: false } }, ['acc_S']), ['agentLabel.accounts'], 'by the defaults');
  assert.deepEqual(paths(undefined, { repeatName: { acc_S: false } }, ['acc_S']), ['agentLabel.accounts']);
  assert.deepEqual(paths(undefined, nameOff, []), [], 'mail: the name off still applies at once');
  const labelled = { slackStyles: { acc_S: 'labelled' as const } };
  assert.deepEqual(paths(labelled, { ...labelled, ...nameOff }, ['acc_S']), [], 'labelled style: Slack shows the name');
  assert.deepEqual(paths(nameOff, undefined, ['acc_S']), [], 'on again applies at once');
});

test('review: an icon set from now on must show as an emoji; a stored symbol is still read', () => {
  for (const icon of ['™', '©', '®', '‼', '↔', '▪', '▫', '✔', 'ℹ', 'Ⓜ', '❤']) {
    assert.notEqual(newLabelIconProblem(icon), undefined, icon);
    assert.equal(labelIconProblem(icon), undefined, `${icon} is still read`);
    assert.equal(iconMarksAlone(icon), false, icon);
  }
  for (const icon of ['🤖', '❤️', '👩🏽‍💻', '🏳️‍🌈', '™️']) {
    assert.equal(newLabelIconProblem(icon), undefined, icon);
    assert.equal(iconMarksAlone(icon), true, icon);
  }
  assert.equal(iconMarksAlone(':jo-agent:'), false);
  assert.equal(readAgentLabelSettings({ icon: '™' }).icon, '™', 'an old stored symbol keeps working with the word on');
  assert.equal(accountLabelLook({ icon: '™' }, { id: 'acc_A' }).labelled, true);
  assert.equal(accountLabelLook({ icon: '™', show: { word: false } }, { id: 'acc_A' }).labelled, false);
  // An account whose only mark becomes one that marks nothing alone goes as you: that waits.
  assert.deepEqual(
    classifyAgentLabelChange(
      { show: { word: false }, accounts: { acc_A: { icon: { value: '👻' } } } },
      { show: { word: false }, accounts: { acc_A: { icon: { value: '™' } } } },
    ).map((change) => change.path),
    ['agentLabel.accounts'],
  );
});

test('review: a name holds no tab or line break, the defaults’ and an account’s alike', () => {
  for (const name of ['Jo\tExample', 'Jo\nExample', 'Jo\rExample', 'Jo\u2028Example']) {
    assert.throws(() => labelPhrase(name, 'agent', 80), /tab or a line break/u, JSON.stringify(name));
    assert.equal(readAgentLabelSettings({ name }).name, undefined, JSON.stringify(name));
    assert.deepEqual(
      readAgentLabelSettings({ accounts: { acc_A: { name: { value: name } } } }).accounts?.acc_A,
      { name: { on: true }, word: { on: true }, icon: { on: true } },
      JSON.stringify(name),
    );
  }
});
