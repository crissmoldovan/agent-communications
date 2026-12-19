import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import {
  AGENT_LABEL_WORDS,
  agentLabelOf,
  MAIL_CONVERSATION_PATTERN,
  SLACK_CONVERSATION_PATTERN,
} from '../src/agent-label.ts';
import { type GatedOutcome, gatedChange } from '../src/change-flow.ts';
import type { Config } from '../src/config.ts';
import { type Core, openCore } from '../src/core.ts';
import { CommsError } from '../src/errors.ts';
import { CORE_CALLER } from '../src/handoffs.ts';
import { createCoreMcpServer } from '../src/mcp/server.ts';
import { renameEntry } from '../src/names.ts';
import * as labelModule from '../src/operations/label.ts';
import {
  type LabelApplyRequest,
  type LabelChangeRequest,
  labelApply,
  labelApplyPreview,
  labelChange,
  labelReport,
} from '../src/operations/label.ts';
import { auditTail, listApprovals } from '../src/operations/maintenance.ts';
import { tempDir } from './helpers/temp.ts';

/*
 * Task A2 of the agent label (design 2026-10-15-agent-label, L5 and L6): `agentcomms label` and `comms_label`, one
 * operation. With no change it shows the word, the name, every rule and, for each account and kind, who a message
 * appears to come from; a change goes through the one change flow — a loosening is shown and approved first, a
 * tightening applies at once.
 *
 * Every test runs against a temporary home and config directory, with synthetic accounts; nothing reads the real ones
 * and nothing talks to a channel.
 */

const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const NODE_FLAGS = ['--experimental-strip-types', '--disable-warning=ExperimentalWarning'];
const CREATED = '2026-09-20T00:00:00.000Z';

const inbox = {
  id: 'ibx_AAAAAAAAAAAAAAAA',
  provider: 'gmail',
  email: 'jo@acme.test',
  identity: 'oidc',
  client: 'desktop',
  tier: 'send',
  contacts: false,
  grantedScopes: [],
  secretRef: 'gmail:refresh:ibx_AAAAAAAAAAAAAAAA',
  internalDomains: ['acme.test'],
  createdAt: CREATED,
};
const slack = {
  id: 'acc_AAAAAAAAAAAAAAAA',
  platform: 'slack',
  workspace: 'T_ACME',
  userId: 'U_AAAA',
  tier: 'send',
  mode: 'send',
  grantedScopes: [],
  secretRef: 'slack:token:acc_AAAAAAAAAAAAAAAA',
  createdAt: CREATED,
};
const whatsapp = {
  id: 'acc_BBBBBBBBBBBBBBBB',
  platform: 'whatsapp',
  workspace: 'local',
  userId: 'me',
  tier: 'read',
  mode: 'read',
  grantedScopes: [],
  secretRef: 'whatsapp:none:acc_BBBBBBBBBBBBBBBB',
  createdAt: CREATED,
};

interface Machine {
  env: Record<string, string>;
  core: Core;
}

function machine(agentLabel?: unknown, extra: Record<string, unknown> = {}): Machine {
  const home = tempDir('comms-label-');
  const configDir = join(home, 'config');
  mkdirSync(configDir);
  const body = {
    version: 2,
    inboxes: { 'acme/gmail': inbox },
    accounts: { 'acme/slack': slack, 'acme/whatsapp': whatsapp },
    ...(agentLabel === undefined ? {} : { agentLabel }),
    ...extra,
  };
  writeFileSync(join(configDir, 'config.json'), `${JSON.stringify(body, null, 2)}\n`);
  const env = {
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, 'AppData', 'Roaming'),
    PATH: join(home, 'bin'),
    AGENT_COMMS_CONFIG_DIR: configDir,
    NO_COLOR: '1',
    AGENT_COMMS_CLIENT_CLI_DIRS: '',
    AGENT_COMMS_UPDATE_CHECK: 'off',
  };
  // Opened as core's own CLI and server open it, so what it names is located (CUE-403).
  return { env, core: openCore({ env, caller: CORE_CALLER }) };
}

/**
 * One change through the flow, as the core server runs it: the first call, or the claim with `approvalId`. Async, so a
 * request refused before anything is planned rejects as every other refusal does.
 */
async function run(m: Machine, request: LabelChangeRequest, approvalId?: string) {
  return gatedChange(m.core, labelChange(m.core, request, 'mcp'), { surface: 'mcp', channel: 'core', approvalId });
}

/** The prepared change of an outcome that waits for the person, or a failure saying what happened instead. */
function waiting<T>(outcome: GatedOutcome<T>) {
  assert.equal(outcome.status, 'approval-required', 'this change waits for the person');
  if (outcome.status !== 'approval-required') throw new Error('unreachable');
  return outcome.prepared;
}

function applied<T>(outcome: GatedOutcome<T>): T {
  assert.equal(outcome.status, 'applied', 'this change applies at once');
  if (outcome.status !== 'applied') throw new Error('unreachable');
  return outcome.result;
}

function usage(code: string, pattern: RegExp) {
  return (error: unknown) => {
    assert.ok(error instanceof CommsError, String(error));
    assert.equal(error.code, code, error.message);
    assert.match(`${error.message} ${error.hint ?? ''}`, pattern);
    return true;
  };
}

const labelOf = async (m: Machine) => agentLabelOf(await m.core.config.load());

test('show: with no change it asks nobody, and says who each kind of message appears to come from', async () => {
  const m = machine({
    word: 'twin',
    name: 'Jo Example',
    rules: [
      { account: 'acme/slack', kinds: ['reaction'], as: 'me' },
      { account: 'acme/slack', conversation: 'C0ACME', as: 'me' },
    ],
    slackIcons: { [slack.id]: ':jo-agent:' },
  });
  const report = await labelReport(m.core);
  assert.equal(report.word, 'twin');
  assert.deepEqual(report.words, [...AGENT_LABEL_WORDS]);
  assert.equal(report.name, 'Jo Example');
  assert.deepEqual(
    report.rules.map((rule) => [rule.text, rule.matches]),
    [
      ['acme/slack for reaction: me', true],
      ['acme/slack in C0ACME: me', true],
    ],
  );
  const gmail = report.accounts.find((account) => account.account === 'acme/gmail');
  assert.ok(gmail, 'the mailbox is listed');
  assert.equal(gmail.phrase, 'Jo Example (twin)');
  assert.deepEqual(
    gmail.kinds.map((kind) => [kind.kind, kind.identity, kind.source]),
    [
      ['send', 'agent', 'default'],
      ['reply', 'agent', 'default'],
    ],
  );
  assert.match(gmail.kinds[0]?.appearsAs ?? '', /\(twin\)/);
  const workspace = report.accounts.find((account) => account.account === 'acme/slack');
  assert.ok(workspace, 'the workspace is listed');
  assert.deepEqual(
    workspace.kinds.map((kind) => [kind.kind, kind.identity]),
    [
      ['post', 'agent'],
      ['reply', 'agent'],
      ['reaction', 'me'],
      ['edit', 'agent'],
      ['file', 'agent'],
    ],
  );
  const reaction = workspace.kinds.find((kind) => kind.kind === 'reaction');
  assert.equal(reaction?.rule, 'acme/slack for reaction: me');
  assert.match(reaction?.appearsAs ?? '', /as you, with no label/);
  assert.deepEqual(workspace.conversations, ['acme/slack in C0ACME: me']);
  assert.deepEqual(workspace.icon, { emoji: ':jo-agent:' });
  // WhatsApp sends nothing itself, so nothing it does is labelled.
  const local = report.accounts.find((account) => account.account === 'acme/whatsapp');
  assert.deepEqual(local?.kinds, []);
  assert.deepEqual(await listApprovals(m.core), [], 'showing prepared nothing');
});

test('show: an empty configuration reads as the word agent, no name and no rules', async () => {
  const m = machine();
  const report = await labelReport(m.core);
  assert.equal(report.word, 'agent');
  assert.equal(report.name, null);
  assert.deepEqual(report.rules, []);
  const workspace = report.accounts.find((account) => account.account === 'acme/slack');
  assert.equal(workspace?.phrase, null, 'no name setting: the channel’s own name, or a refusal');
  assert.ok(workspace?.kinds.every((kind) => kind.identity === 'agent' && kind.source === 'default'));
  assert.deepEqual(workspace?.icon, { photo: true });
});

test('word: a new word is shown first, with the phrase recipients will see, and applied with the approval', async () => {
  const m = machine({ name: 'Jo Example' });
  const prepared = waiting(await run(m, { word: 'twin' }));
  assert.match(prepared.preview, /Jo Example \(twin\)/);
  assert.match(prepared.preview, /acme\/gmail/);
  assert.match(prepared.preview, /the word after your name in the agent label: agent → twin/);
  assert.equal((await labelOf(m)).word, undefined, 'nothing is written before the approval');
  const result = applied(await run(m, { word: 'twin' }, prepared.approvalId));
  assert.equal(result.changed, true);
  assert.equal(result.word, 'twin');
  assert.equal((await labelOf(m)).word, 'twin');
  // The same word again changes nothing, and asks nobody.
  const again = applied(await run(m, { word: 'twin' }));
  assert.equal(again.changed, false);
});

test('word: a word off the list is refused, naming the seven', async () => {
  const m = machine();
  for (const word of ['human', 'Agent', 'ai', '']) {
    await assert.rejects(
      run(m, { word }),
      usage('USAGE', /agent, assistant, twin, minion, bot, fake, AI/),
      JSON.stringify(word),
    );
  }
});

test('word: a word that would make the name’s label too long is refused, saying how to shorten the name', async () => {
  const m = machine({ name: 'x'.repeat(70) });
  await assert.rejects(run(m, { word: 'assistant' }), usage('USAGE', /80 characters[\s\S]*label name/));
});

test('name: set and cleared through the flow; a name with a parenthesis or hidden character is refused', async () => {
  const m = machine();
  const prepared = waiting(await run(m, { name: 'Jo Example' }));
  assert.match(prepared.preview, /Jo Example \(agent\)/);
  applied(await run(m, { name: 'Jo Example' }, prepared.approvalId));
  assert.equal((await labelOf(m)).name, 'Jo Example');
  const clearing = waiting(await run(m, { name: null }));
  applied(await run(m, { name: null }, clearing.approvalId));
  assert.equal((await labelOf(m)).name, undefined);
  for (const name of ['Jo (agent)', 'Jo <x>', 'Jo​Example', ' Jo', 'x'.repeat(75)]) {
    await assert.rejects(run(m, { name }), usage('USAGE', /name|characters/), JSON.stringify(name));
  }
});

test('rules: an agent rule, or removing a me rule, tightens and applies at once with no approval', async () => {
  const meRule = { account: 'acme/slack', kinds: ['reaction' as const], as: 'me' as const };
  const m = machine({ rules: [meRule] });
  const added = applied(
    await run(m, { addRule: { account: 'acme/slack', conversation: 'C0ACME', kinds: ['post'], as: 'agent' } }),
  );
  assert.equal(added.changed, true);
  assert.deepEqual((await labelOf(m)).rules, [
    meRule,
    { account: 'acme/slack', accountId: 'acc_AAAAAAAAAAAAAAAA', conversation: 'C0ACME', kinds: ['post'], as: 'agent' },
  ]);
  applied(await run(m, { removeRule: meRule }));
  assert.deepEqual((await labelOf(m)).rules, [
    { account: 'acme/slack', accountId: 'acc_AAAAAAAAAAAAAAAA', conversation: 'C0ACME', kinds: ['post'], as: 'agent' },
  ]);
  assert.deepEqual(await listApprovals(m.core), [], 'neither asked anybody');
});

test('rules: a me rule waits, and its preview says what each affected kind will now be', async () => {
  const m = machine();
  const rule = { account: 'acme/slack', kinds: ['post', 'reply'] as const, as: 'me' as const };
  const prepared = waiting(await run(m, { addRule: { ...rule, kinds: [...rule.kinds] } }));
  assert.match(prepared.preview, /acme\/slack, post: as your agent → as you, with no label/);
  assert.match(prepared.preview, /acme\/slack, reply: as your agent → as you, with no label/);
  assert.doesNotMatch(prepared.preview, /acme\/slack, reaction/, 'only the kinds it names');
  assert.deepEqual((await labelOf(m)).rules, undefined);
  applied(await run(m, { addRule: { ...rule, kinds: [...rule.kinds] } }, prepared.approvalId));
  assert.deepEqual((await labelOf(m)).rules, [
    { account: 'acme/slack', accountId: 'acc_AAAAAAAAAAAAAAAA', kinds: ['post', 'reply'], as: 'me' },
  ]);
});

test('rules: a rule replaces the rule for the same scope with the other identity, so it is never shadowed', async () => {
  const m = machine({ rules: [{ account: 'acme/slack', as: 'agent' }] });
  // Beside it, the bare `me` rule would lose every tie to the `agent` one and change nothing.
  const prepared = waiting(await run(m, { addRule: { account: 'acme/slack', as: 'me' } }));
  assert.match(prepared.preview, /acme\/slack, post: as your agent → as you, with no label/);
  const result = applied(await run(m, { addRule: { account: 'acme/slack', as: 'me' } }, prepared.approvalId));
  assert.match(result.note ?? '', /replaced/);
  assert.deepEqual((await labelOf(m)).rules, [{ account: 'acme/slack', accountId: 'acc_AAAAAAAAAAAAAAAA', as: 'me' }]);
  // And back, at once: the agent rule replaces the me rule, which is a tightening.
  applied(await run(m, { addRule: { account: 'acme/slack', as: 'agent' } }));
  assert.deepEqual((await labelOf(m)).rules, [
    { account: 'acme/slack', accountId: 'acc_AAAAAAAAAAAAAAAA', as: 'agent' },
  ]);
});

test('rules: what a rule names is checked against the account it is for', async () => {
  const m = machine();
  const cases: [LabelChangeRequest, string, RegExp][] = [
    [{ addRule: { account: 'acme/gmail', kinds: ['post'], as: 'me' } }, 'USAGE', /send, reply/],
    [{ addRule: { account: 'acme/slack', kinds: ['send'], as: 'me' } }, 'USAGE', /post, reply, reaction, edit, file/],
    [{ addRule: { account: 'acme/slack', conversation: 'general', as: 'me' } }, 'USAGE', /C…|channel/],
    [{ addRule: { account: 'acme/gmail', conversation: 'nobody', as: 'me' } }, 'USAGE', /address|@domain/],
    [{ addRule: { account: 'acme/whatsapp', as: 'me' } }, 'USAGE', /sends nothing/],
    [{ addRule: { account: 'acme/slack', as: 'nobody' as 'me' } }, 'USAGE', /agent or me/],
    [{ addRule: { account: 'acme/slack', kinds: [], as: 'me' } }, 'USAGE', /kinds/],
    [{ addRule: { account: 'gone/slack', as: 'me' } }, 'NOT_FOUND', /gone\/slack/],
  ];
  for (const [request, code, pattern] of cases) {
    await assert.rejects(run(m, request), usage(code, pattern), JSON.stringify(request));
  }
  // A mail rule's address is kept in lower case, as it is matched.
  applied(await run(m, { addRule: { account: 'acme/gmail', conversation: '@Acme.Test', as: 'agent' } }));
  assert.deepEqual((await labelOf(m)).rules, [
    { account: 'acme/gmail', accountId: 'ibx_AAAAAAAAAAAAAAAA', conversation: '@acme.test', as: 'agent' },
  ]);
});

test('Review focus 2: a rule naming a renamed or removed account matches nothing, is shown so, and can be removed', async () => {
  const m = machine({ rules: [{ account: 'acme/slack', as: 'me' }] });
  await m.core.config.update((c) => renameEntry(c, 'account', 'acme/slack', 'acme/slack-main'));
  const report = await labelReport(m.core);
  assert.deepEqual(
    report.rules.map((rule) => [rule.text, rule.matches]),
    [['acme/slack: me', false]],
  );
  const renamed = report.accounts.find((account) => account.account === 'acme/slack-main');
  assert.ok(
    renamed?.kinds.every((kind) => kind.identity === 'agent'),
    'the rule never follows a rename',
  );
  // A new rule for the old name is refused with the name it has now; the old rule is taken out as it is listed.
  await assert.rejects(
    run(m, { addRule: { account: 'acme/slack', as: 'me' } }),
    usage('NOT_FOUND', /acme\/slack-main/),
  );
  applied(await run(m, { removeRule: { account: 'acme/slack', as: 'me' } }));
  assert.equal((await labelOf(m)).rules, undefined, 'the last rule taken out takes the list with it');
  await assert.rejects(run(m, { removeRule: { account: 'acme/slack', as: 'me' } }), usage('NOT_FOUND', /rule/));
});

test('a rule records its account id, so an account connected later under a removed name never inherits it', async () => {
  const m = machine();
  applied(await run(m, { addRule: { account: 'acme/slack', kinds: ['reaction'], as: 'agent' } }));
  const stored = (await labelOf(m)).rules?.[0] as { accountId?: string } | undefined;
  assert.equal(stored?.accountId, 'acc_AAAAAAAAAAAAAAAA');
  const report = await labelReport(m.core);
  assert.deepEqual(
    report.rules.map((rule) => rule.matches),
    [true],
    'it matches the account it was added for',
  );
});

test('icon: an emoji name between colons is recorded for a Slack account through the flow; anything else is refused', async () => {
  const m = machine();
  await assert.rejects(
    run(m, { icon: { account: 'acme/slack', emoji: 'no-colons' } }),
    usage('USAGE', /:jo-agent:|colons/),
  );
  await assert.rejects(run(m, { icon: { account: 'acme/gmail', emoji: ':jo-agent:' } }), usage('USAGE', /Slack/));
  const prepared = waiting(await run(m, { icon: { account: 'acme/slack', emoji: ':jo-agent:' } }));
  assert.match(prepared.preview, /:jo-agent:/);
  applied(await run(m, { icon: { account: 'acme/slack', emoji: ':jo-agent:' } }, prepared.approvalId));
  // Keyed by the account's id, so it follows a rename and never another account.
  assert.deepEqual((await labelOf(m)).slackIcons, { [slack.id]: ':jo-agent:' });
  const clearing = waiting(await run(m, { icon: { account: 'acme/slack', emoji: null } }));
  applied(await run(m, { icon: { account: 'acme/slack', emoji: null } }, clearing.approvalId));
  assert.equal((await labelOf(m)).slackIcons, undefined);
});

test('every label change that waits names each account as the person knows it, never by its id', async () => {
  const m = machine({
    name: 'Jo Example',
    rules: [{ account: 'acme/slack', accountId: slack.id, conversation: 'C0ACME', as: 'agent' }],
    slackIcons: { [slack.id]: ':jo-agent:' },
  });
  const requests: LabelChangeRequest[] = [
    { word: 'twin' },
    { name: 'Jo' },
    { name: null },
    { addRule: { account: 'acme/slack', as: 'me' } },
    { addRule: { account: 'acme/gmail', conversation: '@acme.test', as: 'me' } },
    { removeRule: { account: 'acme/slack', conversation: 'C0ACME', as: 'agent' } },
    { icon: { account: 'acme/slack', emoji: ':jo-bot:' } },
    { icon: { account: 'acme/slack', emoji: null } },
    { style: { account: 'acme/slack', style: 'labelled' } },
  ];
  for (const request of requests) {
    const prepared = waiting(await run(m, request));
    assert.doesNotMatch(prepared.preview, /\b(?:acc|ibx)_[A-Za-z0-9]/, JSON.stringify(request));
    assert.doesNotMatch(prepared.preview, /\[object Object\]/, JSON.stringify(request));
  }
  const style = waiting(await run(m, { style: { account: 'acme/slack', style: 'labelled' } }));
  assert.match(style.preview, /how the agent’s Slack messages look in acme\/slack: app → labelled — /);
  const icon = waiting(await run(m, { icon: { account: 'acme/slack', emoji: ':jo-bot:' } }));
  assert.match(icon.preview, /the icon of the agent’s Slack posts in acme\/slack: :jo-agent: → :jo-bot: — /);
  const cleared = waiting(await run(m, { icon: { account: 'acme/slack', emoji: null } }));
  assert.match(cleared.preview, /the icon of the agent’s Slack posts in acme\/slack: :jo-agent: → your Slack photo/);
});

test('a label change approved for one workspace never lands on another that took its name between claim and write', async () => {
  // The values the store compares under its lock name a workspace as the person knows it, and the write looked the
  // workspace up by that name again. If the name came to denote another account meanwhile — the approved one removed,
  // another renamed to its name — the style, icon or rule landed on that other account, unasked. It is refused instead.
  const other = {
    ...slack,
    id: 'acc_CCCCCCCCCCCCCCCC',
    workspace: 'T_OTHER',
    secretRef: 'slack:token:acc_CCCCCCCCCCCCCCCC',
  };
  const requests: LabelChangeRequest[] = [
    { style: { account: 'acme/slack', style: 'labelled' } },
    { icon: { account: 'acme/slack', emoji: ':jo-agent:' } },
    { addRule: { account: 'acme/slack', as: 'me' } },
  ];
  for (const request of requests) {
    const m = machine({ name: 'Jo Example' }, { accounts: { 'acme/slack': slack, 'acme/slack-other': other } });
    const prepared = waiting(await run(m, request));
    const store = m.core.config as unknown as { update: (...args: unknown[]) => Promise<unknown> };
    const update = store.update.bind(store);
    let swapped = false;
    store.update = async (...args: unknown[]) => {
      if (!swapped) {
        swapped = true;
        // After the claim, before the write: the approved workspace goes, and the other takes its name.
        await update((config: Config) => {
          const next = structuredClone(config) as Config & { accounts: Record<string, unknown> };
          delete next.accounts['acme/slack'];
          return renameEntry(next, 'account', 'acme/slack-other', 'acme/slack');
        });
      }
      return update(...args);
    };
    await assert.rejects(
      run(m, request, prepared.approvalId),
      usage('LOOSENING_REFUSED', /not the change that was approved.*acme\/slack/),
      JSON.stringify(request),
    );
    const label = await labelOf(m);
    assert.equal(label.slackStyles, undefined, `${JSON.stringify(request)}: a style landed on another workspace`);
    assert.equal(label.slackIcons, undefined, `${JSON.stringify(request)}: an icon landed on another workspace`);
    assert.equal(label.rules, undefined, `${JSON.stringify(request)}: a rule landed on another workspace`);
  }
});

// ── A Slack workspace's style (the owner's decision, 2026-10-17) ─────────────────────────────────────────────────

const LABELLED = { style: { account: 'acme/slack', style: 'labelled' } } as const;
const APP = { style: { account: 'acme/slack', style: 'app' } } as const;

test('style: every Slack workspace is app until the person chooses otherwise, and the report says so', async () => {
  const report = await labelReport(machine().core);
  const workspace = report.accounts.find((account) => account.account === 'acme/slack');
  assert.equal(workspace?.style, 'app');
  // A mailbox, or an account that sends nothing through these tools, has no Slack style.
  assert.equal(report.accounts.find((account) => account.account === 'acme/gmail')?.style, undefined);
  assert.equal(report.accounts.find((account) => account.account === 'acme/whatsapp')?.style, undefined);
});

/** The Slack workspace with its agent app's bot user recorded, as a send sign-in with the agent app leaves it. */
const withApp = { ...slack, botUserId: 'U0AGENTAPP' };

/** Who each kind of message on acme/slack appears to come from, for these settings and this account record. */
async function slackKinds(agentLabel: unknown, account: Record<string, unknown> = withApp) {
  const report = await labelReport(machine(agentLabel, { accounts: { 'acme/slack': account } }).core);
  const workspace = report.accounts.find((each) => each.account === 'acme/slack');
  return { workspace, said: new Map(workspace?.kinds.map((kind) => [kind.kind, kind.appearsAs])) };
}

test('style: the report says what each kind of message looks like under the workspace’s style, as Slack’s route sends it', async () => {
  const kinds = async (agentLabel: unknown) => (await slackKinds(agentLabel)).said;
  // labelled: every post, reply and file goes out as the person, its words beginning with the label; a reaction is made
  // as the person, with no label — the fallback route, wherever the room.
  const labelled = await kinds({ name: 'Jo Example', slackStyles: { [slack.id]: 'labelled' } });
  for (const kind of ['post', 'reply', 'file'] as const) {
    const said = labelled.get(kind) ?? '';
    assert.match(said, /^as you, .*beginning "<your name in Slack> \(agent\):"/, kind);
    assert.match(said, /"Jo Example \(agent\):" where Slack has no name for you/, kind);
    assert.doesNotMatch(said, /as your agent/, kind);
  }
  assert.match(labelled.get('post') ?? '', /in its words and its notification/);
  assert.match(labelled.get('post') ?? '', /with no APP tag/);
  assert.equal(labelled.get('reaction'), 'as you, with no label: a reaction carries no words');
  // An edit is made by whoever posted the message, whatever the style: the person's own, as them, its new words
  // labelled; one the app posted stays the app's. The report said every edit went out as the person.
  const edit = labelled.get('edit') ?? '';
  assert.match(
    edit,
    /^an edit of your own message goes out as you, its new words beginning "<your name in Slack> \(agent\):"/,
  );
  assert.match(edit, /"Jo Example \(agent\):" where Slack has no name for you/);
  assert.match(edit, /; an edit of a message the app posted stays the app’s$/);

  // app, the default: a reaction is the app's where it can post, and the person's, unlabelled, elsewhere — never a
  // phrase, which a reaction does not carry.
  const app = await kinds({ name: 'Jo Example' });
  assert.match(app.get('reaction') ?? '', /^as the app where it can post, .*; elsewhere as you, with no label/);
  assert.doesNotMatch(app.get('reaction') ?? '', /\(agent\)/);
  assert.match(app.get('post') ?? '', /^as your agent: <your name in Slack> \(agent\), or Jo Example \(agent\)/);
  assert.match(
    app.get('edit') ?? '',
    /^an edit of your own message goes out as you, .*; an edit of a message the app posted stays the app’s$/,
  );
  // A `me` rule still decides first, whatever the style.
  const me = await kinds({ slackStyles: { [slack.id]: 'labelled' }, rules: [{ account: 'acme/slack', as: 'me' }] });
  assert.ok([...me.values()].every((said) => said === 'as you, with no label'));
});

test('style: where the workspace’s app cannot post from this machine, the report says every agent message goes as you', async () => {
  // The Slack route never acts as the app without its bot user and token: a workspace an organisation connected with no
  // agent app, one signed in before the app, one connected to read, one whose app token Slack revoked. Under `app` the
  // report still said a reaction was the app's where it could post, and a post went out "as your agent".
  const cases: [string, Record<string, unknown>, RegExp][] = [
    ['no agent app on this machine', slack, /this workspace's app has no bot token on this machine yet/],
    ['connected to read', { ...slack, tier: 'read', mode: 'read' }, /this workspace is connected to read/],
    [
      'its app token revoked',
      { ...slack, appTokenRevoked: { at: CREATED, slackError: 'token_revoked' } },
      /this workspace's app token was revoked, and no new one is on this machine yet/,
    ],
    ['a bot user that is not one', { ...slack, botUserId: 'not a user' }, /no bot token on this machine yet/],
  ];
  for (const [what, account, reason] of cases) {
    for (const style of ['app', 'labelled'] as const) {
      const agentLabel = {
        name: 'Jo Example',
        ...(style === 'labelled' ? { slackStyles: { [slack.id]: 'labelled' } } : {}),
      };
      const { workspace, said } = await slackKinds(agentLabel, account);
      const where = `${what}, ${style}`;
      assert.equal(workspace?.appRoute, false, where);
      assert.match(workspace?.note ?? '', reason, where);
      assert.match(workspace?.note ?? '', /every agent message goes out as you/, where);
      assert.equal(said.get('reaction'), 'as you, with no label: a reaction carries no words', where);
      for (const kind of ['post', 'reply', 'file'] as const) {
        assert.match(
          said.get(kind) ?? '',
          /^as you, beginning "<your name in Slack> \(agent\):" in its words and its notification, with no APP tag/,
          `${where}: ${kind}`,
        );
      }
      assert.match(
        said.get('edit') ?? '',
        /^an edit of your own message goes out as you, .*; a message the app posted cannot be edited from here until its app can post again$/,
        where,
      );
      for (const line of said.values()) assert.doesNotMatch(line, /as the app|as your agent|stays the app/, where);
    }
  }
  // With the app's bot user recorded, the route is the app's where it can post.
  assert.equal((await slackKinds({})).workspace?.appRoute, true);
  assert.equal((await slackKinds({})).workspace?.note, undefined);
  // And the command says so beside the style.
  const m = machine({}, { accounts: { 'acme/slack': slack } });
  const shown = spawnSync(process.execPath, [...NODE_FLAGS, CLI, 'label'], { encoding: 'utf8', env: m.env });
  assert.equal(shown.status, 0, shown.stderr);
  assert.match(
    shown.stdout,
    /style {4}app — but its app cannot post from this machine, so every agent message goes out as you/,
  );
});

test('style: labelled waits for a yes, its preview naming what it trades; it is recorded by the account’s id', async () => {
  const m = machine({ name: 'Jo Example' });
  const prepared = waiting(await run(m, LABELLED));
  assert.match(prepared.preview, /trades Slack’s own APP tag, which no one can fake, for words in the message/);
  assert.match(
    prepared.preview,
    /acme\/slack: every post, reply and file .*as you, beginning "<your name in Slack> \(agent\):/,
  );
  assert.match(prepared.preview, /acme\/slack: reactions .*as you, with no label/);
  assert.equal((await labelOf(m)).slackStyles, undefined, 'nothing is written before the approval');
  const result = applied(await run(m, LABELLED, prepared.approvalId));
  assert.equal(result.change, 'style');
  assert.equal(result.changed, true);
  assert.deepEqual((await labelOf(m)).slackStyles, { [slack.id]: 'labelled' });
  assert.equal(result.accounts.find((account) => account.account === 'acme/slack')?.style, 'labelled');
  // The same again changes nothing, and asks nobody.
  const again = applied(await run(m, LABELLED));
  assert.equal(again.changed, false);
  assert.match(again.note ?? '', /labelled already/);
});

test('style: back to app tightens, and applies at once with no approval', async () => {
  const m = machine({ slackStyles: { [slack.id]: 'labelled' } });
  const result = applied(await run(m, APP));
  assert.equal(result.changed, true);
  assert.equal((await labelOf(m)).slackStyles, undefined, 'app is the default, so nothing is kept for it');
  assert.equal(result.accounts.find((account) => account.account === 'acme/slack')?.style, 'app');
  assert.deepEqual(await listApprovals(m.core), [], 'a tightening asked somebody');
  const again = applied(await run(m, APP));
  assert.equal(again.changed, false);
  // A style this release cannot read is app already; choosing app writes over it, at once.
  const unread = machine({ slackStyles: { [slack.id]: 'fancy' } });
  assert.match((await labelReport(unread.core)).ignored.join('\n'), /acme\/slack.*"fancy".*app/);
  applied(await run(unread, APP));
  assert.equal((await labelOf(unread)).slackStyles, undefined);
  assert.deepEqual((await labelReport(unread.core)).ignored, []);
});

test('style: only a Slack workspace has one, and it is app or labelled', async () => {
  const m = machine();
  const cases: [LabelChangeRequest, string, RegExp][] = [
    [{ style: { account: 'acme/gmail', style: 'labelled' } }, 'USAGE', /acme\/gmail is not a Slack workspace/],
    [{ style: { account: 'acme/whatsapp', style: 'labelled' } }, 'USAGE', /acme\/whatsapp is not a Slack workspace/],
    [{ style: { account: 'acme/slack', style: 'fancy' } }, 'USAGE', /app or labelled/],
    [{ style: { account: 'acme/slack' } as never }, 'USAGE', /app or labelled/],
    [{ style: { account: '', style: 'labelled' } }, 'USAGE', /Slack workspace/],
    [{ style: { account: 'gone/slack', style: 'labelled' } }, 'NOT_FOUND', /gone\/slack/],
    [{ style: { account: 'acme/slack', style: 'labelled' }, word: 'twin' } as never, 'USAGE', /one change at a time/],
  ];
  for (const [request, code, pattern] of cases) {
    await assert.rejects(run(m, request), usage(code, pattern), JSON.stringify(request));
  }
  assert.equal((await labelOf(m)).slackStyles, undefined);
});

test('style: label style and comms_label `style` are the one change, and the report shows it on both', async () => {
  const m = machine();
  const { call, close } = await connect(m);
  try {
    const asked = await call(LABELLED);
    assert.equal(asked.structuredContent?.approvalRequired, true, JSON.stringify(asked.structuredContent));
    assert.match(String(asked.structuredContent?.preview), /APP tag/);
    const pending = cli(m, ['label', 'style', 'acme/slack', 'labelled']);
    assert.equal(pending.status, 10, pending.stderr);
    assert.match(pending.stdout, /trades Slack’s own APP tag/);
    const claimed = await call({ ...LABELLED, approvalId: asked.structuredContent?.approvalId });
    assert.equal(claimed.structuredContent?.applied, true, JSON.stringify(claimed.structuredContent));
    assert.deepEqual((await labelOf(m)).slackStyles, { [slack.id]: 'labelled' });

    const shown = cli(m, ['label']);
    assert.equal(shown.status, 0, shown.stderr);
    assert.match(shown.stdout, /acme\/slack \(Slack\)[\s\S]*style +labelled/);
    const stray = await call({ style: { account: 'acme/slack', style: 'app', styel: 'x' } });
    assert.equal(stray.isError, true, 'a misspelt key inside the style is refused, not dropped');

    const back = cli(m, ['label', 'style', 'acme/slack', 'app', '--json']);
    assert.equal(back.status, 0, back.stderr);
    assert.equal(back.json().data.changed, true);
    assert.equal((await labelOf(m)).slackStyles, undefined);
    for (const args of [
      ['label', 'style', 'acme/slack'],
      ['label', 'style', 'acme/slack', 'app', 'extra'],
    ]) {
      const wrong = cli(m, args);
      assert.notEqual(wrong.status, 0, args.join(' '));
      assert.match(wrong.stderr, /label style <account> app\|labelled/);
    }
  } finally {
    await close();
  }
});

test('a me rule for an account whose change policy is confirm is approved at a terminal', async () => {
  const m = machine(undefined, {
    accounts: { 'acme/slack': { ...slack, changePolicy: 'confirm' }, 'acme/whatsapp': whatsapp },
  });
  const prepared = waiting(await run(m, { addRule: { account: 'acme/slack', as: 'me' } }));
  assert.equal(prepared.policy, 'confirm');
  await assert.rejects(run(m, { addRule: { account: 'acme/slack', as: 'me' } }, prepared.approvalId));
  assert.equal((await labelOf(m)).rules, undefined, 'an agent cannot claim it without the person');
});

test('each change appears in the audit, as other changes do', async () => {
  const m = machine();
  const prepared = waiting(await run(m, { word: 'minion' }));
  applied(await run(m, { word: 'minion' }, prepared.approvalId));
  applied(await run(m, { addRule: { account: 'acme/slack', as: 'agent' } }));
  const records = await auditTail(m.core, { limit: 20 });
  const operations = records.map((record) => `${record.operation} ${record.outcome}`);
  assert.deepEqual(operations, ['change.prepare ok', 'change.claim ok', 'label.word ok', 'label.rule.add ok']);
  const rule = records.at(-1);
  assert.equal(rule?.alias, 'acme/slack');
  assert.equal(rule?.inboxId, slack.id);
  assert.equal(rule?.surface, 'mcp');
});

// ── Both surfaces ─────────────────────────────────────────────────────────────────────────────────────────────────

interface ToolResult {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
}

async function connect(m: Machine) {
  const { server } = await createCoreMcpServer({ core: m.core, env: m.env, keyring: null });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0' });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  const call = async (args: Record<string, unknown> = {}) =>
    (await client.callTool({ name: 'comms_label', arguments: args })) as ToolResult;
  return { call, close: () => Promise.all([client.close(), server.close()]) };
}

function cli(m: Machine, args: string[]) {
  const result = spawnSync(process.execPath, [...NODE_FLAGS, CLI, ...args], { encoding: 'utf8', env: m.env });
  return { ...result, json: () => JSON.parse(result.stdout.trim().split('\n')[0] ?? '') };
}

test('comms_label and the label command show the same thing, and a change from either is the one flow', async () => {
  const m = machine({ name: 'Jo Example' });
  const { call, close } = await connect(m);
  try {
    const shown = await call();
    assert.notEqual(shown.isError, true, JSON.stringify(shown.structuredContent));
    assert.deepEqual(shown.structuredContent, JSON.parse(JSON.stringify(await labelReport(m.core))));
    const byCommand = cli(m, ['label', '--json']);
    assert.equal(byCommand.status, 0, byCommand.stderr);
    assert.deepEqual(byCommand.json().data, shown.structuredContent);

    const asked = await call({ word: 'twin' });
    assert.equal(asked.structuredContent?.approvalRequired, true, JSON.stringify(asked.structuredContent));
    assert.match(String(asked.structuredContent?.preview), /Jo Example \(twin\)/);
    const claimed = await call({ word: 'twin', approvalId: asked.structuredContent?.approvalId });
    assert.equal(claimed.structuredContent?.applied, true, JSON.stringify(claimed.structuredContent));
    assert.equal((await labelOf(m)).word, 'twin');

    const both = await call({ word: 'bot', name: 'Jo' });
    assert.equal(both.isError, true);
    assert.match(JSON.stringify(both.structuredContent), /one change at a time/);
    const report = await call({ approvalId: 'ap_00000000000000000000000000' });
    assert.equal(report.isError, true, 'showing takes no approval');
    const stray = await call({ addRule: { account: 'acme/slack', as: 'me', conversaton: 'C0ACME' } });
    assert.equal(stray.isError, true, 'a misspelt key inside a rule is refused, not dropped');

    // The command, from anything but a person at a terminal, prints the preview and exits 10 with the approval id.
    const pending = cli(m, ['label', 'rule', 'add', 'acme/slack', '--kinds', 'post,reply', '--as', 'me']);
    assert.equal(pending.status, 10, pending.stderr);
    assert.match(pending.stdout, /acme\/slack, post: as your agent → as you, with no label/);
    assert.match(pending.stderr, /APPROVAL_PENDING|needs approval/);
  } finally {
    await close();
  }
});

test('the conversation grammars are exported from the label operation, as the desktop app reads them', () => {
  // `apps/desktop/src/test/grammar.test.ts` checks the app's own grammars against these two, by these names: the very
  // patterns a rule's conversation is checked with here, not copies of them.
  const exported = labelModule as Record<string, unknown>;
  assert.equal(exported.SLACK_CONVERSATION, SLACK_CONVERSATION_PATTERN);
  assert.equal(exported.MAIL_CONVERSATION, MAIL_CONVERSATION_PATTERN);
});

// ── The label's icon and the name once (L7, L8; the owner's decision, 2026-11-16) ──────────────────────────────────

test('label icon: added where there was none it applies at once, and leads the label on every account', async () => {
  const m = machine({ name: 'Jo Example' });
  const result = applied(await run(m, { labelIcon: '🤖' }));
  assert.equal(result.changed, true);
  assert.equal(result.icon, '🤖');
  assert.equal((await labelOf(m)).icon, '🤖');
  const gmail = result.accounts.find((account) => account.account === 'acme/gmail');
  assert.equal(gmail?.phrase, '🤖 Jo Example (agent)');
  assert.match(gmail?.kinds[0]?.appearsAs ?? '', /🤖 <your name in Gmail> \(agent\), or 🤖 Jo Example \(agent\)/);
  const workspace = result.accounts.find((account) => account.account === 'acme/slack');
  assert.match(workspace?.kinds[0]?.appearsAs ?? '', /beginning "🤖 <your name in Slack> \(agent\):"/);
  assert.deepEqual(await listApprovals(m.core), [], 'nothing waited');
  const again = applied(await run(m, { labelIcon: '🤖' }));
  assert.equal(again.changed, false);
  assert.match(again.note ?? '', /begins with 🤖 already/);
  const audit = await auditTail(m.core, { limit: 5 });
  assert.equal(audit.at(-1)?.operation, 'label.labelIcon');
});

test('label icon: taken away or changed it waits, and its preview shows each account now → after', async () => {
  const m = machine({ name: 'Jo Example', icon: '🤖' });
  const changed = waiting(await run(m, { labelIcon: '👻' }));
  assert.match(changed.preview, /the emoji that leads the agent label: 🤖 → 👻 — /);
  assert.match(
    changed.preview,
    /acme\/gmail: From "🤖 <your name in Gmail> \(agent\)" → From "👻 <your name in Gmail> \(agent\)"/,
  );
  assert.match(
    changed.preview,
    /acme\/slack: as you, beginning "🤖 <your name in Slack> \(agent\):" → as you, beginning "👻 <your name in Slack> \(agent\):"/,
  );
  assert.doesNotMatch(changed.preview, /acme\/whatsapp/, 'what labels nothing is not listed');
  applied(await run(m, { labelIcon: '👻' }, changed.approvalId));
  assert.equal((await labelOf(m)).icon, '👻');

  const removed = waiting(await run(m, { labelIcon: null }));
  assert.match(removed.preview, /the emoji that leads the agent label: 👻 → not set — /);
  assert.match(
    removed.preview,
    /acme\/gmail: From "👻 <your name in Gmail> \(agent\)" → From "<your name in Gmail> \(agent\)"/,
  );
  applied(await run(m, { labelIcon: null }, removed.approvalId));
  assert.equal((await labelOf(m)).icon, undefined);
  assert.equal((await labelReport(m.core)).icon, null);
});

test('label icon: anything but one emoji is refused, and so is an icon the name setting no longer fits beside', async () => {
  const m = machine({ name: 'x'.repeat(72) });
  for (const icon of ['AI', '🤖🤖', ' 🤖', '🇬🇧', '‮🤖', 'none', '', 7]) {
    await assert.rejects(run(m, { labelIcon: icon as string }), usage('USAGE', /one emoji/), JSON.stringify(icon));
  }
  await assert.rejects(run(m, { labelIcon: '🤖' }), usage('USAGE', /longer than this platform's 80 characters/));
  assert.equal((await labelOf(m)).icon, undefined, 'nothing was written');
  // And the other way: with an icon set, a name that only fitted without it is refused.
  const led = machine({ icon: '🤖' });
  await assert.rejects(run(led, { name: 'y'.repeat(72) }), usage('USAGE', /80 characters[\s\S]*label --icon none/));
  // A stored icon this release cannot read is said, and counts as none.
  const unread = machine({ icon: 'AI' });
  const report = await labelReport(unread.core);
  assert.equal(report.icon, null);
  assert.deepEqual(report.ignored, ['icon: it is not one emoji, so no icon leads the label']);
});

const REPEAT_OFF = { repeatName: { account: 'acme/slack', on: false } } as const;
const REPEAT_ON = { repeatName: { account: 'acme/slack', on: true } } as const;

test('repeat name: off waits where the agent posts as the app — the name is its only attribution; on applies at once', async () => {
  const m = machine({ icon: '🤖' });
  const prepared = waiting(await run(m, REPEAT_OFF));
  assert.match(prepared.preview, /what the agent label shows in acme\/slack: name on → name off — /);
  assert.doesNotMatch(prepared.preview, /\bacc_[A-Za-z0-9]/, 'the workspace by its name, never its id');
  const off = applied(await run(m, REPEAT_OFF, prepared.approvalId));
  assert.equal(off.changed, true);
  assert.equal((await labelOf(m)).repeatName, undefined, 'new writes use the new field');
  assert.deepEqual(
    (await labelOf(m)).accounts,
    { [slack.id]: { name: { on: false } } },
    'recorded by the account’s id',
  );
  const report = await labelReport(m.core);
  const workspace = report.accounts.find((account) => account.account === 'acme/slack');
  assert.equal(workspace?.repeatName, false);
  assert.match(workspace?.kinds[0]?.appearsAs ?? '', /beginning "🤖 \(agent\):"/);
  assert.match(workspace?.kinds.find((kind) => kind.kind === 'edit')?.appearsAs ?? '', /beginning "🤖 \(agent\):"/);
  const gmail = report.accounts.find((account) => account.account === 'acme/gmail');
  assert.equal(gmail?.repeatName, undefined, 'mail has no name-once switch');
  assert.match(gmail?.kinds[0]?.appearsAs ?? '', /🤖 <your name in Gmail> \(agent\)/, 'mail keeps its own name');

  const back = applied(await run(m, REPEAT_ON));
  assert.equal(back.changed, true);
  assert.deepEqual((await labelOf(m)).accounts, { [slack.id]: { name: { on: true } } }, 'said on, kept on');
  const already = applied(await run(m, REPEAT_ON));
  assert.equal(already.changed, false);
  assert.match(already.note ?? '', /repeated in acme\/slack already/);
});

test('repeat name: only a Slack workspace has the switch; mail’s name is `label show name` for it', async () => {
  const m = machine();
  const cases: [LabelChangeRequest, string, RegExp][] = [
    [{ repeatName: { account: 'acme/gmail', on: false } }, 'USAGE', /mail account: --repeat-name is Slack's switch/],
    [{ repeatName: { account: 'acme/gmail', on: true } }, 'USAGE', /label show name off --account acme\/gmail/],
    [{ repeatName: { account: 'acme/whatsapp', on: false } }, 'USAGE', /acme\/whatsapp is not a Slack workspace/],
    [{ repeatName: { account: 'gone/slack', on: false } }, 'NOT_FOUND', /gone\/slack/],
    [{ repeatName: { account: 'acme/slack' } } as never, 'USAGE', /on or off/],
    [{ repeatName: { account: 'acme/slack', on: 'off' } } as never, 'USAGE', /on or off/],
    [{ repeatName: { account: '', on: false } }, 'USAGE', /Slack workspace/],
    [{ ...REPEAT_OFF, labelIcon: '🤖' } as never, 'USAGE', /one change at a time/],
  ];
  for (const [request, code, pattern] of cases) {
    await assert.rejects(run(m, request), usage(code, pattern), JSON.stringify(request));
  }
  assert.equal((await labelOf(m)).repeatName, undefined);
  // A stored switch this release cannot read is said, and repeats the name.
  const unread = machine({ repeatName: { [slack.id]: 'no' } });
  assert.deepEqual((await labelReport(unread.core)).ignored, [
    'repeatName: acme/slack has a value that is not off, so its label repeats your name',
  ]);
  // One written before L9 still reads as that workspace's name off, and the report says it is its own.
  const legacy = await labelReport(machine({ repeatName: { [slack.id]: false } }).core);
  const workspace = legacy.accounts.find((account) => account.account === 'acme/slack');
  assert.equal(workspace?.repeatName, false);
  assert.deepEqual(workspace?.own, { name: { on: false } });
  assert.deepEqual(workspace?.show, { name: false, word: true, icon: true });
});

test('icon and name once: the command and comms_label are the one change, through the one flow', async () => {
  const m = machine({ name: 'Jo Example' });
  const { call, close } = await connect(m);
  try {
    // Added at once from the command, and the report on both sides says so.
    const added = cli(m, ['label', '--icon', '🤖', '--json']);
    assert.equal(added.status, 0, added.stderr);
    assert.equal(added.json().data.changed, true);
    assert.equal(added.json().data.icon, '🤖');
    const shown = cli(m, ['label']);
    assert.match(shown.stdout, /^Icon: 🤖 — the emoji that leads the label$/m);
    assert.match(shown.stdout, /acme\/slack \(Slack\)[\s\S]*name +repeated in the label/);
    assert.deepEqual((await call()).structuredContent?.icon, '🤖');

    // Taken away from the tool: it waits; the command prints the same preview and exits 10.
    const asked = await call({ labelIcon: null });
    assert.equal(asked.structuredContent?.approvalRequired, true, JSON.stringify(asked.structuredContent));
    assert.match(String(asked.structuredContent?.preview), /the emoji that leads the agent label: 🤖 → not set/);
    const pending = cli(m, ['label', '--icon', 'none']);
    assert.equal(pending.status, 10, pending.stderr);
    assert.match(pending.stdout, /the emoji that leads the agent label: 🤖 → not set/);
    const claimed = await call({ labelIcon: null, approvalId: asked.structuredContent?.approvalId });
    assert.equal(claimed.structuredContent?.applied, true, JSON.stringify(claimed.structuredContent));
    assert.equal((await labelOf(m)).icon, undefined);

    // The name once: off waits where the agent posts as the app, on either side; on applies at once.
    const stray = await call({ repeatName: { account: 'acme/slack', on: false, acount: 'x' } });
    assert.equal(stray.isError, true, 'a misspelt key inside the switch is refused, not dropped');
    const off = await call({ repeatName: { account: 'acme/slack', on: false } });
    assert.equal(off.structuredContent?.approvalRequired, true, JSON.stringify(off.structuredContent));
    const offByCommand = cli(m, ['label', '--repeat-name', 'off', '--account', 'acme/slack']);
    assert.equal(offByCommand.status, 10, offByCommand.stderr);
    const offClaimed = await call({
      repeatName: { account: 'acme/slack', on: false },
      approvalId: off.structuredContent?.approvalId,
    });
    assert.equal(offClaimed.structuredContent?.applied, true, JSON.stringify(offClaimed.structuredContent));
    assert.match(cli(m, ['label']).stdout, /name +left out of the label/);
    const on = cli(m, ['label', '--repeat-name', 'on', '--account', 'acme/slack', '--json']);
    assert.equal(on.status, 0, on.stderr);
    assert.equal(on.json().data.changed, true);
    assert.equal((await labelOf(m)).repeatName, undefined);

    // What the command refuses before anything runs.
    for (const [args, pattern] of [
      [['label', '--repeat-name', 'off'], /label --repeat-name on\|off --account <account>/],
      [['label', '--repeat-name', 'maybe', '--account', 'acme/slack'], /label --repeat-name on\|off --account/],
      [['label', '--icon', '🤖', '--repeat-name', 'on', '--account', 'acme/slack'], /one change at a time/],
      [['label', '--icon', '🤖', 'extra'], /label --icon <emoji\|none>/],
      [['label', '--icon', '🤖', '--kinds', 'post'], /the label --icon command takes no --kinds/],
      [['label', 'word', 'twin', '--icon', '🤖'], /the label word command takes no --icon/],
      [
        ['label', '--account', 'acme/slack'],
        /--account goes with label show, word, name, --icon and --repeat-name only/,
      ],
      [
        ['label', 'style', 'acme/slack', 'app', '--account', 'acme/slack'],
        /--account goes with label show, word, name, --icon and --repeat-name only/,
      ],
      [['behaviour', '--icon', '🤖'], /--icon is an option of the label command only/],
      [['label', '--repeat-name', 'off', '--account', 'acme/gmail'], /label show name off --account acme\/gmail/],
    ] as const) {
      const wrong = cli(m, [...args]);
      assert.notEqual(wrong.status, 0, args.join(' '));
      assert.match(wrong.stderr, pattern, args.join(' '));
    }
    assert.equal((await labelOf(m)).icon, undefined, 'none of them wrote anything');
  } finally {
    await close();
  }
});

// ── What the label shows (L9) ──────────────────────────────────────────────────────────────────────────────────────

const WORD_OFF_SLACK = { show: { account: 'acme/slack', word: false } } as const;

test('show: the report gives the defaults and each labelled account’s switches, its own ones apart', async () => {
  const m = machine({ show: { icon: false }, accounts: { [inbox.id]: { word: { on: false }, icon: { on: true } } } });
  const report = await labelReport(m.core);
  assert.deepEqual(report.show, { name: true, word: true, icon: false });
  const gmail = report.accounts.find((account) => account.account === 'acme/gmail');
  assert.deepEqual(gmail?.show, { name: true, word: false, icon: true });
  assert.deepEqual(gmail?.own, { word: { on: false }, icon: { on: true } });
  assert.equal(gmail?.labelled, false, 'its icon is on, but none is set');
  assert.equal(gmail?.kinds[0]?.identity, 'me');
  assert.equal(gmail?.kinds[0]?.source, 'switches');
  assert.match(gmail?.note ?? '', /neither the word nor an icon/);
  const slackView = report.accounts.find((account) => account.account === 'acme/slack');
  assert.deepEqual(slackView?.show, { name: true, word: true, icon: false });
  assert.deepEqual(slackView?.own, {});
  assert.equal(slackView?.labelled, true);
  const whatsappView = report.accounts.find((account) => account.account === 'acme/whatsapp');
  assert.equal(whatsappView?.show, undefined, 'what labels nothing has no switches');
});

test('show: the word off on one account waits, its preview showing that account now → after, by its name', async () => {
  const m = machine({ name: 'Jo Example', icon: '🤖' });
  const prepared = waiting(await run(m, WORD_OFF_SLACK));
  assert.match(prepared.preview, /what the agent label shows in acme\/slack: word on → word off — /);
  assert.match(
    prepared.preview,
    /acme\/slack: as you, beginning "🤖 <your name in Slack> \(agent\):" → as you, beginning "🤖 <your name in Slack>:"/,
  );
  assert.doesNotMatch(prepared.preview, /acme\/gmail:/, 'an account the change leaves as it was is not listed');
  assert.doesNotMatch(prepared.preview, /\bacc_[A-Za-z0-9]/, 'the account by its name, never its id');
  applied(await run(m, WORD_OFF_SLACK, prepared.approvalId));
  assert.deepEqual(
    (await labelOf(m)).accounts,
    { [slack.id]: { word: { on: false } } },
    'recorded by the account’s id',
  );
  const again = applied(await run(m, WORD_OFF_SLACK));
  assert.equal(again.changed, false);
  assert.match(again.note ?? '', /shows that on acme\/slack already/);
  // On again applies at once.
  const on = applied(await run(m, { show: { account: 'acme/slack', word: true } }));
  assert.equal(on.changed, true);
  assert.deepEqual((await labelOf(m)).accounts, { [slack.id]: { word: { on: true } } }, 'said on, kept on');
  assert.deepEqual(await listApprovals(m.core, { state: 'pending' }), [], 'nothing waits');
});

test('show: the last mark switched off sends the account as you — said in the preview, and in its report', async () => {
  const m = machine({ name: 'Jo Example' });
  const prepared = waiting(await run(m, { show: { word: false } }));
  assert.match(prepared.preview, /what the agent label shows by default: word on → word off — /);
  assert.match(prepared.preview, /acme\/gmail: From "<your name in Gmail> \(agent\)" → as you, with no label/);
  assert.match(
    prepared.preview,
    /acme\/slack: as you, beginning "<your name in Slack> \(agent\):" → as you, with no label/,
  );
  assert.match(prepared.preview, /goes out as you, with no label/);
  const result = applied(await run(m, { show: { word: false } }, prepared.approvalId));
  assert.deepEqual((await labelOf(m)).show, { word: false });
  for (const account of result.accounts.filter((each) => each.show !== undefined)) {
    assert.equal(account.labelled, false, account.account);
    assert.ok(
      account.kinds.every(
        (kind) => kind.identity === 'me' && kind.source === 'switches' && /with no label/.test(kind.appearsAs),
      ),
      account.account,
    );
  }
  // An icon set later puts the mark back, at once.
  const icon = applied(await run(m, { labelIcon: '🤖' }));
  assert.ok(icon.accounts.filter((each) => each.show !== undefined).every((each) => each.labelled));
});

test('show: the name either way, and any part on, apply at once — but the name off where the app posts waits', async () => {
  const m = machine({ name: 'Jo Example', icon: '🤖' });
  // The defaults' name off reaches acme/slack, whose agent posts as the app: the name is its only attribution.
  const asked = waiting(await run(m, { show: { name: false } }));
  assert.match(asked.preview, /what the agent label shows in acme\/slack: name on → name off/);
  applied(await run(m, { show: { name: false } }, asked.approvalId));
  // On mail, the name off applies at once.
  applied(await run(m, { show: { account: 'acme/gmail', name: false } }));
  applied(await run(m, { show: { account: 'acme/gmail', name: true } }));
  assert.deepEqual(await labelOf(m).then((label) => [label.show, label.accounts]), [
    { name: false },
    { [inbox.id]: { name: { on: true } } },
  ]);
  const report = await labelReport(m.core);
  const gmail = report.accounts.find((account) => account.account === 'acme/gmail');
  assert.equal(gmail?.phrase, '🤖 Jo Example (agent)');
  const slackView = report.accounts.find((account) => account.account === 'acme/slack');
  assert.equal(slackView?.phrase, '🤖 (agent)', 'with the name off, no name is needed');
  assert.equal(slackView?.repeatName, false);
  // Back to the defaults, where they show as much, applies at once; where they show less, it waits.
  applied(await run(m, { show: { account: 'acme/gmail', name: null } }));
  assert.equal((await labelOf(m)).accounts, undefined);
  applied(await run(m, { show: { word: false } }, waiting(await run(m, { show: { word: false } })).approvalId));
  applied(await run(m, { show: { account: 'acme/gmail', word: true } }));
  waiting(await run(m, { show: { account: 'acme/gmail', word: null } }));
});

test('show: an approval for one switch is not one for another, and is bound to the account it named', async () => {
  const m = machine({ icon: '🤖' });
  const prepared = waiting(await run(m, WORD_OFF_SLACK));
  await assert.rejects(run(m, { show: { account: 'acme/slack', icon: false } }, prepared.approvalId));
  await assert.rejects(run(m, { show: { account: 'acme/gmail', word: false } }, prepared.approvalId));
  assert.equal((await labelOf(m)).accounts, undefined, 'nothing was written');
});

test('show: what it refuses — no part, a part it does not know, a value that is not on or off, an account it cannot label', async () => {
  const m = machine();
  const cases: [unknown, string, RegExp][] = [
    [{ show: {} }, 'USAGE', /name, word or icon/],
    [{ show: { account: 'acme/slack' } }, 'USAGE', /name, word or icon/],
    [{ show: { colour: false } }, 'USAGE', /no part called "colour"/],
    [{ show: { word: 'off' } }, 'USAGE', /on or off/],
    [{ show: { account: '', word: false } }, 'USAGE', /account by its name/],
    [{ show: { account: 'acme/whatsapp', word: false } }, 'USAGE', /sends nothing through these tools/],
    [{ show: { account: 'gone/slack', word: false } }, 'NOT_FOUND', /gone\/slack/],
    [{ show: 'off' }, 'USAGE', /name, word or icon/],
    [{ ...WORD_OFF_SLACK, word: 'twin' }, 'USAGE', /one change at a time/],
  ];
  for (const [request, code, pattern] of cases) {
    await assert.rejects(run(m, request as LabelChangeRequest), usage(code, pattern), JSON.stringify(request));
  }
  // Stored switches this release cannot read are said, each with what it counts as: shown.
  const unread = machine({
    show: { word: 'no' },
    accounts: {
      [slack.id]: 'off',
      [inbox.id]: { icon: { on: 1 } },
      acc_GONEGONEGONEGONE: { word: { value: 'robot' } },
    },
  });
  assert.deepEqual((await labelReport(unread.core)).ignored, [
    'show: the word is neither on nor off, so it shows',
    'accounts: acme/slack cannot be read whole, so every part of its label shows, with the defaults',
    'accounts: acme/gmail cannot be read whole, so every part of its label shows, with the defaults',
    'accounts: acc_GONEGONEGONEGONE cannot be read whole, so every part of its label shows, with the defaults',
  ]);
  assert.deepEqual((await labelReport(machine({ accounts: [] }).core)).ignored, [
    'accounts: it cannot be read, so every part of the label shows on every account, whatever the defaults say',
  ]);
});

test('show: label show and comms_label `show` are the one change, through the one flow', async () => {
  const m = machine({ name: 'Jo Example', icon: '🤖' });
  const { call, close } = await connect(m);
  try {
    // Off waits on both sides, with the same preview; the command exits 10.
    const asked = await call({ show: { account: 'acme/slack', word: false } });
    assert.equal(asked.structuredContent?.approvalRequired, true, JSON.stringify(asked.structuredContent));
    const pending = cli(m, ['label', 'show', 'word', 'off', '--account', 'acme/slack']);
    assert.equal(pending.status, 10, pending.stderr);
    assert.match(pending.stdout, /what the agent label shows in acme\/slack: word on → word off/);
    const stray = await call({ show: { account: 'acme/slack', word: false, wrod: false } });
    assert.equal(stray.isError, true, 'a misspelt part is refused, not dropped');
    const done = await call({
      show: { account: 'acme/slack', word: false },
      approvalId: asked.structuredContent?.approvalId,
    });
    assert.equal(done.structuredContent?.applied, true, JSON.stringify(done.structuredContent));
    const shown = cli(m, ['label']);
    assert.match(shown.stdout, /^Shows: name on, word on, icon on — by default/m);
    assert.match(shown.stdout, /acme\/slack \(Slack\)[\s\S]*shows +name on, word off, icon on — its own: word/);
    // Several parts at once, and back to the defaults, from the command.
    const on = cli(m, ['label', 'show', 'word', 'on', 'icon', 'on', '--account', 'acme/slack', '--json']);
    assert.equal(on.status, 0, on.stderr);
    assert.deepEqual((await labelOf(m)).accounts, { [slack.id]: { word: { on: true }, icon: { on: true } } });
    const reset = cli(m, ['label', 'show', 'reset', '--account', 'acme/slack', '--json']);
    assert.equal(reset.status, 0, reset.stderr);
    assert.equal((await labelOf(m)).accounts, undefined);
    // The defaults' name off reaches acme/slack's app posts, so it waits; approved, it is written.
    const defaults = cli(m, ['label', 'show', 'name', 'off']);
    assert.equal(defaults.status, 10, defaults.stderr);
    const nameOff = await call({ show: { name: false } });
    assert.equal(nameOff.structuredContent?.approvalRequired, true, JSON.stringify(nameOff.structuredContent));
    await call({ show: { name: false }, approvalId: nameOff.structuredContent?.approvalId });
    assert.deepEqual((await labelOf(m)).show, { name: false });
    assert.equal(cli(m, ['label', 'show', 'name', 'default', '--json']).status, 0);
    assert.equal((await labelOf(m)).show, undefined, 'default in the defaults is on');

    for (const [args, pattern] of [
      [['label', 'show'], /usage: label show <name\|word\|icon> on\|off\|default/],
      [['label', 'show', 'word'], /usage: label show/],
      [['label', 'show', 'word', 'maybe'], /usage: label show/],
      [['label', 'show', 'colour', 'off'], /no part called "colour"/],
      [['label', 'show', 'word', 'off', 'word', 'on'], /the word is named twice/],
      [['label', 'show', 'reset'], /reset is for one account/],
      [['label', 'show', 'word', 'off', '--kinds', 'post'], /the label show command takes no --kinds/],
    ] as const) {
      const wrong = cli(m, [...args]);
      assert.notEqual(wrong.status, 0, args.join(' '));
      assert.match(wrong.stderr, pattern, args.join(' '));
    }
  } finally {
    await close();
  }
});

test('show: beside a part switched off, one switched on applies at once, and the preview says it is done', async () => {
  const m = machine({ icon: '🤖', accounts: { [slack.id]: { word: { on: false } } } });
  const request = { show: { account: 'acme/slack', word: true, icon: false } } as const;
  const prepared = waiting(await run(m, request));
  // The word is on already, before anything is approved; the icon waits.
  assert.deepEqual((await labelOf(m)).accounts, { [slack.id]: { word: { on: true } } });
  assert.match(prepared.preview, /done already/i);
  assert.match(prepared.preview, /What the agent label shows on acme\/slack: word on/);
  assert.match(prepared.preview, /what the agent label shows in acme\/slack: icon on → icon off — /);
  assert.doesNotMatch(prepared.preview, /word on → word off/);
  const done = (await auditTail(m.core, { limit: 5 })).find((entry) => entry.operation === 'label.show');
  assert.equal(done?.reason, 'acme/slack: word on', 'the part done at once is in the audit before the approval');
  // The claim finds the word done, writes the icon, and nothing else.
  const result = applied(await run(m, request, prepared.approvalId));
  assert.equal(result.changed, true);
  assert.deepEqual((await labelOf(m)).accounts, { [slack.id]: { word: { on: true }, icon: { on: false } } });
  // Said no, the part that only added stays: it needed nobody.
  const n = machine({ icon: '🤖', accounts: { [slack.id]: { word: { on: false } } } });
  waiting(await run(n, request));
  assert.deepEqual((await labelOf(n)).accounts, { [slack.id]: { word: { on: true } } });
});

// ── An account's own values (L9, the owner's update of 2026-11-17) ─────────────────────────────────────────────────

test('values: an account’s own word waits, shown as that account’s look now → after, and kept by its id', async () => {
  const m = machine({ name: 'Jo Example', icon: '🤖' });
  const request = { values: { account: 'acme/gmail', word: 'twin' } } as const;
  const prepared = waiting(await run(m, request));
  assert.match(prepared.preview, /what the agent label shows in acme\/gmail: the word is agent → the word is twin — /);
  assert.match(
    prepared.preview,
    /acme\/gmail: From "🤖 <your name in Gmail> \(agent\)" → From "🤖 <your name in Gmail> \(twin\)"/,
  );
  assert.doesNotMatch(prepared.preview, /acme\/slack:/);
  const result = applied(await run(m, request, prepared.approvalId));
  assert.deepEqual((await labelOf(m)).accounts, { [inbox.id]: { word: { value: 'twin' } } });
  const gmail = result.accounts.find((account) => account.account === 'acme/gmail');
  assert.deepEqual(gmail?.values, { name: 'Jo Example', word: 'twin', icon: '🤖' });
  assert.deepEqual(gmail?.own, { word: { value: 'twin' } });
  assert.equal(gmail?.phrase, '🤖 Jo Example (twin)');
  const slackView = result.accounts.find((account) => account.account === 'acme/slack');
  assert.deepEqual(
    slackView?.values,
    { name: 'Jo Example', word: 'agent', icon: '🤖' },
    'the others keep the defaults',
  );
  // Back to the defaults' word waits too: the word changes.
  waiting(await run(m, { values: { account: 'acme/gmail', word: null } }));
});

test('values: an account’s own name leads over the channel’s name for you, and waits', async () => {
  const m = machine({ name: 'Jo Example' });
  const prepared = waiting(await run(m, { values: { account: 'acme/slack', name: 'Jo Ops' } }));
  assert.match(prepared.preview, /the name is Jo Example → the name is Jo Ops/);
  assert.match(
    prepared.preview,
    /acme\/slack: as you, beginning "<your name in Slack> \(agent\):" → as you, beginning "Jo Ops \(agent\):"/,
  );
  const result = applied(await run(m, { values: { account: 'acme/slack', name: 'Jo Ops' } }, prepared.approvalId));
  const slackView = result.accounts.find((account) => account.account === 'acme/slack');
  assert.equal(slackView?.phrase, 'Jo Ops (agent)');
  assert.match(slackView?.kinds[0]?.appearsAs ?? '', /beginning "Jo Ops \(agent\):"/);
  await assert.rejects(run(m, { values: { account: 'acme/slack', name: 'Jo (Ops)' } }), usage('USAGE', /parenthesis/));
  await assert.rejects(
    run(m, { values: { account: 'acme/slack', name: 'x'.repeat(75) } }),
    usage('USAGE', /longer than this platform's 80 characters/),
  );
});

test('values: an account’s own icon where there was none applies at once; changed, it waits; a Slack emoji name is Slack’s', async () => {
  const m = machine({ name: 'Jo Example' });
  applied(await run(m, { values: { account: 'acme/gmail', icon: '👻' } }));
  assert.deepEqual((await labelOf(m)).accounts, { [inbox.id]: { icon: { value: '👻' } } });
  const changed = waiting(await run(m, { values: { account: 'acme/gmail', icon: '🦊' } }));
  assert.match(changed.preview, /the icon is 👻 → the icon is 🦊/);
  waiting(await run(m, { values: { account: 'acme/gmail', icon: null } }));
  await assert.rejects(
    run(m, { values: { account: 'acme/gmail', icon: ':jo-agent:' } }),
    usage('USAGE', /not a Slack workspace/),
  );
  // An emoji by its Slack name is the app post's picture: even where there was no icon, it waits (after review).
  const picture = waiting(await run(m, { values: { account: 'acme/slack', icon: ':jo-agent:' } }));
  assert.match(picture.preview, /the icon is not set → the icon is :jo-agent:/);
  for (const [request, code, pattern] of [
    [{ values: { account: 'acme/gmail', icon: 'AI' } }, 'USAGE', /one emoji/],
    [{ values: { account: 'acme/gmail', word: 'robot' } }, 'USAGE', /not one of the label's words/],
    [{ values: { account: 'acme/gmail' } }, 'USAGE', /name, word or icon/],
    [{ values: { word: 'twin' } }, 'USAGE', /name the account/],
    [{ values: { account: 'acme/whatsapp', word: 'twin' } }, 'USAGE', /sends nothing through these tools/],
    [{ values: { account: 'acme/gmail', colour: 'red' } }, 'USAGE', /no part called "colour"/],
  ] as const) {
    await assert.rejects(run(m, request as LabelChangeRequest), usage(code, pattern), JSON.stringify(request));
  }
});

test('values: an icon where there was none applies at once beside a word that waits', async () => {
  const m = machine({ name: 'Jo Example' });
  const request = { values: { account: 'acme/gmail', icon: '👻', word: 'twin' } } as const;
  const prepared = waiting(await run(m, request));
  assert.deepEqual((await labelOf(m)).accounts, { [inbox.id]: { icon: { value: '👻' } } }, 'the icon is in already');
  assert.match(prepared.preview, /The agent label on acme\/gmail: the icon 👻/);
  applied(await run(m, request, prepared.approvalId));
  assert.deepEqual((await labelOf(m)).accounts, { [inbox.id]: { icon: { value: '👻' }, word: { value: 'twin' } } });
});

test('reset: an account back to the defaults is judged by what it then shows', async () => {
  const m = machine({ icon: '🤖', accounts: { [inbox.id]: { name: { on: false } } } });
  // Only its name switched back on: it applies at once.
  applied(await run(m, { reset: { account: 'acme/gmail' } }));
  assert.equal((await labelOf(m)).accounts, undefined);
  // Its own word, its emoji before L9 and its name once before L9, all taken away: the word changes, so it waits.
  const n = machine({
    icon: '🤖',
    slackIcons: { [slack.id]: ':jo-agent:' },
    repeatName: { [slack.id]: false },
    accounts: { [slack.id]: { word: { value: 'twin' } } },
  });
  const prepared = waiting(await run(n, { reset: { account: 'acme/slack' } }));
  assert.match(prepared.preview, /name off, the word is twin → name on, the word is agent/);
  assert.match(prepared.preview, /the icon of the agent’s Slack posts in acme\/slack: :jo-agent: → your Slack photo/);
  applied(await run(n, { reset: { account: 'acme/slack' } }, prepared.approvalId));
  const label = await labelOf(n);
  assert.deepEqual([label.accounts, label.slackIcons, label.repeatName], [undefined, undefined, undefined]);
  assert.match(applied(await run(n, { reset: { account: 'acme/slack' } })).note ?? '', /follows the defaults already/);
});

test('values and reset: label word, name, --icon and show reset with --account, and comms_label, are the one change', async () => {
  const m = machine({ name: 'Jo Example' });
  const { call, close } = await connect(m);
  try {
    const asked = await call({ values: { account: 'acme/slack', word: 'twin' } });
    assert.equal(asked.structuredContent?.approvalRequired, true, JSON.stringify(asked.structuredContent));
    const pending = cli(m, ['label', 'word', 'twin', '--account', 'acme/slack']);
    assert.equal(pending.status, 10, pending.stderr);
    assert.match(pending.stdout, /the word is agent → the word is twin/);
    const done = await call({
      values: { account: 'acme/slack', word: 'twin' },
      approvalId: asked.structuredContent?.approvalId,
    });
    assert.equal(done.structuredContent?.applied, true, JSON.stringify(done.structuredContent));
    const icon = cli(m, ['label', '--icon', '👻', '--account', 'acme/gmail', '--json']);
    assert.equal(icon.status, 0, icon.stderr);
    assert.deepEqual((await labelOf(m)).accounts?.[inbox.id], { icon: { value: '👻' } });
    assert.equal(cli(m, ['label', 'name', 'Jo Ops', '--account', 'acme/gmail']).status, 10);
    assert.equal(cli(m, ['label', 'word', 'default', '--account', 'acme/slack']).status, 10);
    assert.equal(cli(m, ['label', '--icon', 'default', '--account', 'acme/gmail']).status, 10, 'its icon taken away');
    assert.equal(cli(m, ['label', 'name', '--clear', '--account', 'acme/gmail', '--json']).status, 0, 'none to clear');
    const reset = await call({ reset: { account: 'acme/slack' } });
    assert.equal(reset.structuredContent?.approvalRequired, true, JSON.stringify(reset.structuredContent));
    const byCommand = cli(m, ['label', 'show', 'reset', '--account', 'acme/slack']);
    assert.equal(byCommand.status, 10, byCommand.stderr);
    for (const [args, pattern] of [
      [['label', '--icon', 'none', '--account', 'acme/gmail'], /label show icon off --account acme\/gmail/],
      [['label', 'rule', 'add', 'acme/slack', '--as', 'me', '--account', 'acme/slack'], /--account goes with/],
    ] as const) {
      const wrong = cli(m, [...args]);
      assert.notEqual(wrong.status, 0, args.join(' '));
      assert.match(wrong.stderr, pattern, args.join(' '));
    }
  } finally {
    await close();
  }
});

test('custom: an account given a label of its own keeps it, empty, until reset — at once, from the command and the tool', async () => {
  const m = machine({ name: 'Jo Example', accounts: { [slack.id]: { word: { value: 'twin' } } } });
  /** What is stored for each account, as written: an empty record is one. */
  const records = async () => ((await m.core.config.load()).agentLabel as { accounts?: unknown } | undefined)?.accounts;
  const customs = async () =>
    Object.fromEntries((await labelReport(m.core)).accounts.map((each) => [each.account, each.custom]));
  // On first read: the workspace with its own word is custom; the mailbox is not; WhatsApp labels nothing.
  assert.deepEqual(await customs(), { 'acme/gmail': false, 'acme/slack': true, 'acme/whatsapp': undefined });

  // Made custom: an empty record, applied at once, since nothing that goes out changes.
  const done = applied(await run(m, { custom: { account: 'acme/gmail' } }));
  assert.equal(done.changed, true);
  assert.deepEqual(await records(), { [slack.id]: { word: { value: 'twin' } }, [inbox.id]: {} });
  assert.equal((await customs())['acme/gmail'], true);
  assert.deepEqual(done.accounts.find((each) => each.account === 'acme/gmail')?.own, {});
  assert.match(applied(await run(m, { custom: { account: 'acme/gmail' } })).note ?? '', /of its own already/);

  // A part set and set back: the record stays, so the account stays custom.
  applied(await run(m, { show: { account: 'acme/gmail', name: false } }));
  applied(await run(m, { show: { account: 'acme/gmail', name: null } }));
  assert.deepEqual(((await records()) as Record<string, unknown>)[inbox.id], {});
  // Reset takes it away whole, at once where nothing goes out otherwise.
  applied(await run(m, { reset: { account: 'acme/gmail' } }));
  assert.deepEqual(await records(), { [slack.id]: { word: { value: 'twin' } } });
  assert.equal((await customs())['acme/gmail'], false);

  // The command and the tool are the one change; an account that labels nothing has none to give.
  const { call, close } = await connect(m);
  try {
    const byCommand = cli(m, ['label', 'custom', 'acme/gmail', '--json']);
    assert.equal(byCommand.status, 0, byCommand.stderr);
    assert.equal((await customs())['acme/gmail'], true);
    applied(await run(m, { reset: { account: 'acme/gmail' } }));
    const byTool = await call({ custom: { account: 'acme/gmail' } });
    assert.equal(byTool.structuredContent?.applied, true, JSON.stringify(byTool.structuredContent));
    assert.equal((await customs())['acme/gmail'], true);
    for (const [args, pattern] of [
      [['label', 'custom'], /usage: label custom <account>/],
      [['label', 'custom', 'acme/gmail', 'acme/slack'], /usage: label custom <account>/],
      [['label', 'custom', 'acme/gmail', '--account', 'acme/gmail'], /--account goes with/],
      [['label', 'custom', 'acme/whatsapp'], /sends nothing through these tools/],
    ] as const) {
      const wrong = cli(m, [...args]);
      assert.notEqual(wrong.status, 0, args.join(' '));
      assert.match(wrong.stderr, pattern, args.join(' '));
    }
  } finally {
    await close();
  }
  const audit = (await auditTail(m.core, { limit: 20 })).filter((entry) => entry.operation === 'label.custom');
  assert.deepEqual(
    audit.map((entry) => entry.reason),
    ['acme/gmail: a label of its own', 'acme/gmail: a label of its own', 'acme/gmail: a label of its own'],
  );
});

// ── After the security review of L9 ────────────────────────────────────────────────────────────────────────────────

test('review: an icon that can show as text is refused from now on; a name with a tab or line break too', async () => {
  const m = machine({ name: 'Jo Example' });
  for (const request of [
    { labelIcon: '™' },
    { labelIcon: '✔' },
    { values: { account: 'acme/gmail', icon: '©' } },
  ] as const) {
    await assert.rejects(run(m, request), usage('USAGE', /can show as plain text/), JSON.stringify(request));
  }
  applied(await run(m, { labelIcon: '❤️' }));
  for (const request of [{ name: 'Jo\tExample' }, { values: { account: 'acme/gmail', name: 'Jo\nOps' } }] as const) {
    await assert.rejects(run(m, request), usage('USAGE', /tab or a line break/), JSON.stringify(request));
  }
});

test('review: with the word off, a Slack emoji by its name marks nothing — that workspace goes as you, approved first', async () => {
  const m = machine({ slackIcons: { [slack.id]: ':jo-agent:' } });
  const prepared = waiting(await run(m, { show: { account: 'acme/slack', word: false } }));
  assert.match(
    prepared.preview,
    /acme\/slack: as you, beginning ":jo-agent: <your name in Slack> \(agent\):" → as you, with no label/,
  );
  const result = applied(await run(m, { show: { account: 'acme/slack', word: false } }, prepared.approvalId));
  const workspace = result.accounts.find((account) => account.account === 'acme/slack');
  assert.equal(workspace?.labelled, false);
  assert.ok(workspace?.kinds.every((kind) => kind.identity === 'me' && kind.source === 'switches'));
});

test('look: the report gives each labelled account its label as it goes out, the channel’s own name standing in it', async () => {
  // Every part on, no name of the account's own: the channel's own name for the person stands in the words.
  const plain = await labelReport(
    machine({ name: 'Jo Example', icon: '🤖' }, { accounts: { 'acme/slack': withApp } }).core,
  );
  const gmail = plain.accounts.find((account) => account.account === 'acme/gmail');
  assert.deepEqual(gmail?.look, { phrase: '🤖 <your name in Gmail> (agent)', yourName: '<your name in Gmail>' });
  const app = plain.accounts.find((account) => account.account === 'acme/slack');
  assert.deepEqual(app?.look, {
    phrase: '🤖 <your name in Slack> (agent)',
    yourName: '<your name in Slack>',
    app: { phrase: '🤖 <your name in Slack> (agent)', picture: null },
  });
  assert.equal(
    plain.accounts.find((account) => account.account === 'acme/whatsapp')?.look,
    undefined,
    'what labels nothing has no look',
  );

  // An account's own values and switches: its own name leads, so nothing stands in for the channel's; the name off
  // leaves it out; a Slack emoji by its name is the app post's picture, and the default icon leads the app's name.
  const own = await labelReport(
    machine(
      {
        icon: '🤖',
        accounts: {
          [inbox.id]: { name: { value: 'Jo Ops' }, word: { value: 'twin' } },
          [slack.id]: { name: { on: false }, icon: { value: ':jo-agent:' } },
        },
      },
      { accounts: { 'acme/slack': withApp } },
    ).core,
  );
  assert.deepEqual(own.accounts.find((account) => account.account === 'acme/gmail')?.look, {
    phrase: '🤖 Jo Ops (twin)',
  });
  assert.deepEqual(own.accounts.find((account) => account.account === 'acme/slack')?.look, {
    phrase: ':jo-agent: (agent)',
    app: { phrase: '🤖 (agent)', picture: ':jo-agent:' },
  });

  // As the person in Slack, by its style or with no agent app here: no app post. With neither mark, no label at all.
  const labelled = await labelReport(
    machine({ slackStyles: { [slack.id]: 'labelled' } }, { accounts: { 'acme/slack': withApp } }).core,
  );
  assert.equal(labelled.accounts.find((account) => account.account === 'acme/slack')?.look?.app, undefined);
  const noApp = await labelReport(machine({}).core);
  assert.equal(noApp.accounts.find((account) => account.account === 'acme/slack')?.look?.app, undefined);
  const unmarked = await labelReport(machine({ accounts: { [inbox.id]: { word: { on: false } } } }).core);
  assert.deepEqual(unmarked.accounts.find((account) => account.account === 'acme/gmail')?.look, { phrase: null });
});

// ── Several changes, one review (L10, 2026-11-18) ──────────────────────────────────────────────────────────────────

/** A batch through the flow, as the core server runs it: the first call, or the claim with `approvalId`. */
async function runBatch(m: Machine, changes: LabelChangeRequest[], approvalId?: string) {
  const request: LabelApplyRequest = { changes };
  return gatedChange(m.core, labelApply(m.core, request, 'mcp'), { surface: 'mcp', channel: 'core', approvalId });
}

test('apply: a batch with a loosening is one preview and one approval; what only adds applies at once beside it', async () => {
  const m = machine({ name: 'Jo Example', icon: '🤖' });
  const batch: LabelChangeRequest[] = [
    { show: { word: false } },
    { custom: { account: 'acme/slack' } },
    { values: { account: 'acme/gmail', word: 'twin' } },
  ];
  const preview = await labelApplyPreview(m.core, { changes: batch });
  assert.equal(preview.approvalRequired, true);
  assert.deepEqual(
    preview.steps.map((step) => [step.change, step.account, step.waits]),
    [
      ['show', null, true],
      ['custom', 'acme/slack', false],
      ['values', 'acme/gmail', true],
    ],
  );
  assert.equal((await labelOf(m)).accounts, undefined, 'a dry run writes nothing');

  const prepared = waiting(await runBatch(m, batch));
  /** What is stored for each account, as written: an empty record is one. */
  const records = async () => ((await m.core.config.load()).agentLabel as { accounts?: unknown } | undefined)?.accounts;
  // One approval for the whole set, and what only adds is written already.
  assert.equal((await listApprovals(m.core)).length, 1);
  assert.deepEqual(await records(), { [slack.id]: {} });
  assert.equal((await labelOf(m)).show, undefined, 'the word stays on until the batch is approved');
  assert.match(prepared.preview, /done already/i);
  assert.match(prepared.preview, /its own, following the defaults/);
  assert.match(prepared.preview, /What the agent label shows by default: word off/);
  assert.match(prepared.preview, /The agent label on acme\/gmail: the word twin/);

  const result = applied(await runBatch(m, batch, prepared.approvalId));
  assert.equal(result.change, 'apply');
  assert.equal(result.changed, true);
  assert.deepEqual((await labelOf(m)).show, { word: false });
  assert.deepEqual(await records(), { [slack.id]: {}, [inbox.id]: { word: { value: 'twin' } } });
});

test('apply: a batch that only adds applies at once, whole, and asks nobody', async () => {
  const m = machine({ name: 'Jo Example', show: { icon: false } });
  const batch: LabelChangeRequest[] = [
    { show: { icon: true } },
    { custom: { account: 'acme/slack' } },
    { values: { account: 'acme/slack', icon: '🦉' } },
  ];
  assert.equal((await labelApplyPreview(m.core, { changes: batch })).approvalRequired, false);
  const result = applied(await runBatch(m, batch));
  assert.equal(result.changed, true);
  assert.deepEqual(
    result.steps.map((step) => step.waits),
    [false, false, false],
  );
  const label = await labelOf(m);
  assert.equal(label.show, undefined);
  assert.deepEqual(label.accounts, { [slack.id]: { icon: { value: '🦉' } } });
  assert.equal((await listApprovals(m.core)).length, 0);
  // Applied at once, it takes no approval.
  await assert.rejects(runBatch(m, batch, 'ap_00000000000000000000000000'), usage('USAGE', /needs no approval/));
});

test('apply: the approval is bound to the exact set — another set, or one value changed, is refused and writes nothing', async () => {
  const batch: LabelChangeRequest[] = [{ show: { word: false } }, { values: { account: 'acme/gmail', word: 'twin' } }];
  for (const other of [
    [{ show: { word: false } }, { values: { account: 'acme/gmail', word: 'bot' } }],
    [{ show: { word: false } }],
    [...batch, { values: { account: 'acme/slack', word: 'twin' } }],
    [{ show: { icon: false } }, { values: { account: 'acme/gmail', word: 'twin' } }],
  ] as LabelChangeRequest[][]) {
    const m = machine({ name: 'Jo Example', icon: '🤖' });
    const prepared = waiting(await runBatch(m, batch));
    const before = await m.core.config.load();
    await assert.rejects(runBatch(m, other, prepared.approvalId), JSON.stringify(other));
    assert.deepEqual(await m.core.config.load(), before, `${JSON.stringify(other)} wrote nothing`);
  }
  // A single change of it is not the batch either.
  const one = machine({ name: 'Jo Example', icon: '🤖' });
  const asked = waiting(await runBatch(one, batch));
  await assert.rejects(run(one, { show: { word: false } }, asked.approvalId));
  assert.equal((await labelOf(one)).show, undefined);
  // The exact set claims it.
  const m = machine({ name: 'Jo Example', icon: '🤖' });
  const prepared = waiting(await runBatch(m, batch));
  applied(await runBatch(m, batch, prepared.approvalId));
  assert.deepEqual((await labelOf(m)).show, { word: false });
});

test('apply: what it refuses — nothing, a change it does not take, one thing changed twice, a bad value', async () => {
  const m = machine({ name: 'Jo Example' });
  await assert.rejects(runBatch(m, []), usage('USAGE', /one or more/));
  await assert.rejects(
    runBatch(m, [{ addRule: { account: 'acme/slack', as: 'me' } }]),
    usage('USAGE', /change 1: a addRule change goes on its own/),
  );
  await assert.rejects(
    runBatch(m, [{ show: { word: false } }, { show: { word: true, icon: false } }]),
    usage('USAGE', /changes 1 and 2 both change the defaults/),
  );
  await assert.rejects(
    runBatch(m, [{ values: { account: 'acme/slack', word: 'twin' } }, { reset: { account: 'acme/slack' } }]),
    usage('USAGE', /changes 1 and 2 both change acme\/slack's label/),
  );
  await assert.rejects(
    runBatch(m, [{ custom: { account: 'acme/slack' } }, { word: 'robot' }]),
    usage('USAGE', /change 2: /),
  );
  await assert.rejects(runBatch(m, [{ word: 'twin', name: 'Jo' } as LabelChangeRequest]), usage('USAGE', /change 1:/));
  assert.equal(agentLabelOf(await m.core.config.load()).accounts, undefined, 'nothing was written');
});

test('apply: label apply and comms_label `apply` are the one batch, and --dry-run and dryRun only read', async () => {
  const m = machine({ name: 'Jo Example', icon: '🤖' });
  const { call, close } = await connect(m);
  try {
    const dry = cli(m, ['label', 'apply', 'show.word=off', 'acme/slack:custom', '--dry-run', '--json']);
    assert.equal(dry.status, 0, dry.stderr);
    assert.equal(dry.json().data.approvalRequired, true);
    const dryTool = await call({
      apply: [{ show: { word: false } }, { custom: { account: 'acme/slack' } }],
      dryRun: true,
    });
    assert.deepEqual(dryTool.structuredContent, dry.json().data);
    assert.equal((await labelOf(m)).accounts, undefined, 'neither dry run wrote anything');

    const pending = cli(m, ['label', 'apply', 'show.word=off', 'acme/gmail:name=Jo Ops', 'acme/slack:custom']);
    assert.equal(pending.status, 10, pending.stderr);
    assert.match(pending.stdout, /What the agent label shows by default: word off/);
    assert.match(pending.stdout, /The agent label on acme\/gmail: the name Jo Ops/);
    const asked = await call({
      apply: [
        { show: { word: false } },
        { values: { account: 'acme/gmail', name: 'Jo Ops' } },
        { custom: { account: 'acme/slack' } },
      ],
    });
    assert.equal(asked.structuredContent?.approvalRequired, true, JSON.stringify(asked.structuredContent));
    const claimed = await call({
      apply: [
        { show: { word: false } },
        { values: { account: 'acme/gmail', name: 'Jo Ops' } },
        { custom: { account: 'acme/slack' } },
      ],
      approvalId: asked.structuredContent?.approvalId,
    });
    assert.equal(claimed.structuredContent?.applied, true, JSON.stringify(claimed.structuredContent));
    assert.deepEqual((await labelOf(m)).show, { word: false });

    for (const wrong of [
      ['label', 'apply'],
      ['label', 'apply', 'show.colour=off'],
      ['label', 'apply', 'acme/slack:icon=none'],
      ['label', 'apply', 'custom'],
      ['label', 'apply', 'style=labelled'],
      ['label', 'word', 'twin', '--dry-run'],
      ['label', 'apply', 'show.word=off', '--account', 'acme/slack'],
    ]) {
      const refused = cli(m, wrong);
      assert.equal(refused.status, 64, `${wrong.join(' ')}: ${refused.stderr}`);
    }
    const mixed = await call({ word: 'twin', apply: [{ show: { word: true } }] });
    assert.equal(mixed.isError, true, 'apply holds every change of a batch');
  } finally {
    await close();
  }
});

// ── After the security review of the batch (2026-11-18) ────────────────────────────────────────────────────────────

test('apply review: parts that only add alone but loosen together wait, and the dry run says the same as the call', async () => {
  const m = machine({ name: 'Jo Example', slackStyles: { [slack.id]: 'labelled' } });
  const batch: LabelChangeRequest[] = [
    { show: { account: 'acme/slack', name: false } },
    { style: { account: 'acme/slack', style: 'app' } },
  ];
  const preview = await labelApplyPreview(m.core, { changes: batch });
  assert.equal(preview.approvalRequired, true);
  assert.deepEqual(
    preview.steps.map((step) => step.waits),
    [true, true],
  );
  const prepared = waiting(await runBatch(m, batch));
  // The approval carries each change's words, as the dry run does.
  assert.match(prepared.preview, /What the agent label shows on acme\/slack: name off/);
  assert.deepEqual(prepared.effects.slice(0, 2), preview.effects.slice(0, 2));
  assert.deepEqual((await labelOf(m)).accounts, undefined, 'nothing applied before the approval');
});

test('apply review: a Slack workspace back to the app with its name off waits, alone or in a batch', async () => {
  const m = machine({
    name: 'Jo Example',
    slackStyles: { [slack.id]: 'labelled' },
    accounts: { [slack.id]: { name: { on: false } } },
  });
  waiting(await run(m, { style: { account: 'acme/slack', style: 'app' } }));
  waiting(await runBatch(m, [{ style: { account: 'acme/slack', style: 'app' } }]));
  // With the name on, back to the app only tightens.
  const n = machine({ name: 'Jo Example', slackStyles: { [slack.id]: 'labelled' } });
  applied(await run(n, { style: { account: 'acme/slack', style: 'app' } }));
});

test('apply review: a claim for another set is refused before anything of it is written', async () => {
  const m = machine({ name: 'Jo Example', icon: '🤖' });
  const approved: LabelChangeRequest[] = [{ show: { word: false } }, { custom: { account: 'acme/slack' } }];
  const prepared = waiting(await runBatch(m, approved));
  const before = await m.core.config.load();
  await assert.rejects(
    runBatch(m, [...approved, { custom: { account: 'acme/gmail' } }], prepared.approvalId),
    usage('APPROVAL_VOID', /not set agentLabel\.accounts the way that was approved/),
  );
  assert.deepEqual(await m.core.config.load(), before, 'the other set’s custom was not written');
});

test('apply review: the pending result names each part that waits and the lines it binds, for the app', async () => {
  const m = machine({ name: 'Jo Example', icon: '🤖' });
  const pending = cli(m, [
    'label',
    'apply',
    'show.word=off',
    'acme/gmail:name=Someone Else',
    'acme/slack:custom',
    '--json',
  ]);
  assert.equal(pending.status, 10, pending.stderr);
  const details = pending.json().error.details;
  assert.deepEqual(details.labelWaits, [
    'What the agent label shows by default: word off',
    'The agent label on acme/gmail: the name Someone Else',
  ]);
  const dry = cli(m, [
    'label',
    'apply',
    'show.word=off',
    'acme/gmail:name=Someone Else',
    'acme/slack:custom',
    '--dry-run',
    '--json',
  ]);
  assert.deepEqual(details.labelEffects, dry.json().data.effects);
});
