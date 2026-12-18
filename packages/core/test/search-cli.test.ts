import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import type { DesktopOrigin } from '../src/desktop-origin.ts';
import { captureForSearch, resetCaptureForTests } from '../src/search/capture.ts';
import { runMain } from './helpers/main-in-process.ts';
import { MAIL, QWEN_LOCAL, type SearchMachine, SLACK, searchMachine, startFakeOllama } from './helpers/search.ts';

/*
 * `agentcomms search …` at the surface (design 2026-10-26-local-search §8): each command's JSON, the loosenings shown
 * first and approved — at a terminal, or by the attested app with `--app-approval` — the tightenings at once, and the
 * options only `search` reads refused elsewhere. A temporary home, a secret store in memory, stand-ins for tmutil and
 * fdesetup, and a fake Ollama on loopback; no keychain, no network.
 */

const ATTESTED = async (): Promise<DesktopOrigin> => ({
  ok: true,
  build: 'release',
  identifier: 'com.cueplusplus.agentcomms',
});
const UNATTESTED = async (): Promise<DesktopOrigin> => ({ ok: false, reason: 'unattested-platform' });

async function cli(machine: SearchMachine, words: string[], appOrigin?: () => Promise<DesktopOrigin>, stdin?: string) {
  const run = await runMain(['--json', ...words], machine.env, process.platform, {
    search: machine.deps,
    ...(appOrigin === undefined ? {} : { appOrigin }),
    ...(stdin === undefined
      ? {}
      : { streams: { stdout: process.stdout, stderr: process.stderr, stdin: Readable.from([stdin]) } }),
  });
  return {
    ...run,
    envelope: run.json() as { ok: boolean; data?: Record<string, unknown>; error?: Record<string, unknown> },
  };
}

function config(machine: SearchMachine): { search?: { enabled?: string; accounts?: string[]; model?: unknown } } {
  return JSON.parse(readFileSync(join(machine.configDir, 'config.json'), 'utf8'));
}

/** What the desktop app does: the command without an approval, for the preview and its id; then with `--app-approval`. */
async function fromTheApp(machine: SearchMachine, words: string[], origin = ATTESTED) {
  const first = await cli(machine, words, origin);
  assert.equal(first.code, 10, first.stdout);
  const error = first.envelope.error as { code: string; details: { approvalId: string; preview: string } };
  assert.equal(error.code, 'APPROVAL_PENDING');
  const second = await cli(machine, [...words, '--app-approval', error.details.approvalId], origin);
  return { preview: error.details.preview, second };
}

test('search on is a loosening: shown first, approved in the app, and the folder made private and left out of backups', async () => {
  const machine = searchMachine();
  const { preview, second } = await fromTheApp(machine, ['search', 'on']);
  assert.match(preview, /keeping the words of messages on this machine/u);
  assert.match(preview, /Activity keeps no message’s words, and this does/u);
  // What is encrypted, said as it is (review 2026-10-27, M2): no "encrypted" for what was not.
  assert.match(preview, /the text encrypted, the words index as keyed hashes/u);
  assert.match(preview, /the text encrypted, the words as keyed hashes/u);
  assert.equal(second.code, 0, second.stdout);
  assert.equal((second.envelope.data as { on: boolean }).on, true);
  assert.equal(config(machine).search?.enabled, 'on');
  assert.ok(machine.calls.some((call) => call.program === '/usr/bin/tmutil' && call.args[0] === 'addexclusion'));
  assert.ok(machine.secrets.values.has('search-index'), 'the key is made before anything is kept');
  // Off applies at once, from anywhere.
  const off = await cli(machine, ['search', 'off']);
  assert.equal(off.code, 0);
  assert.equal(config(machine).search?.enabled, 'off');
});

test('where nothing attests the app, a loosening is approved at the terminal instead, and nothing changes', async () => {
  const machine = searchMachine();
  const { second } = await fromTheApp(machine, ['search', 'on'], UNATTESTED);
  assert.equal(second.code, 10);
  assert.equal((second.envelope.error as { details: { reason: string } }).details.reason, 'ORIGIN_UNATTESTED');
  assert.equal(config(machine).search?.enabled, undefined);
});

test('accounts add and model set are loosenings; accounts remove and model none apply at once', async () => {
  const ollama = await startFakeOllama([QWEN_LOCAL]);
  try {
    const machine = searchMachine({ enabled: 'on', accounts: [] });
    const added = await fromTheApp(machine, ['search', 'accounts', 'add', MAIL.alias]);
    assert.match(added.preview, /the accounts whose messages Search keeps: none → acme\/gmail/u);
    assert.equal(added.second.code, 0, added.second.stdout);
    assert.deepEqual(config(machine).search?.accounts, [MAIL.id]);
    const model = await fromTheApp(machine, ['search', 'model', 'set', ollama.address]);
    assert.match(model.preview, /not set → qwen3-embedding:0\.6b at http:\/\/127\.0\.0\.1:/u);
    assert.match(model.preview, /the vectors it makes are kept unencrypted/u);
    assert.equal(model.second.code, 0, model.second.stdout);
    assert.equal((model.second.envelope.data as { next: string }).next, 'ollama pull qwen3-embedding:0.6b');
    const removed = await cli(machine, ['search', 'accounts', 'remove', MAIL.alias]);
    assert.equal(removed.code, 0, removed.stdout);
    assert.deepEqual(config(machine).search?.accounts, []);
    const none = await cli(machine, ['search', 'model', 'none']);
    assert.equal(none.code, 0);
    assert.equal(config(machine).search?.model, null);
    // An unknown account, and one Search cannot keep.
    assert.equal((await cli(machine, ['search', 'accounts', 'add', 'nobody/gmail'])).code, 66);
    assert.equal((await cli(machine, ['search', 'accounts', 'add', 'acme/whatsapp'])).code, 64);
  } finally {
    await ollama.close();
  }
});

test('accounts add takes several: one approval for the set, whatever order they are named in', async () => {
  const machine = searchMachine({ enabled: 'on', accounts: [] });
  // Named twice and in one order; claimed in another: the set is what the approval binds.
  const first = await cli(machine, ['search', 'accounts', 'add', MAIL.alias, SLACK.alias, MAIL.alias], ATTESTED);
  assert.equal(first.code, 10, first.stdout);
  const pending = first.envelope.error as { code: string; details: { approvalId: string; preview: string } };
  assert.equal(pending.code, 'APPROVAL_PENDING');
  assert.match(pending.details.preview, /Keep the words of new messages agents read in acme\/slack, acme\/gmail/u);
  assert.match(pending.details.preview, /the accounts whose messages Search keeps: none → acme\/slack, acme\/gmail/u);
  assert.deepEqual(config(machine).search?.accounts ?? [], [], 'nothing is kept before it is approved');
  const second = await cli(
    machine,
    ['search', 'accounts', 'add', SLACK.alias, MAIL.alias, '--app-approval', pending.details.approvalId],
    ATTESTED,
  );
  assert.equal(second.code, 0, second.stdout);
  assert.deepEqual(
    (second.envelope.data as { accounts: { alias: string }[] }).accounts.map((account) => account.alias).sort(),
    [MAIL.alias, SLACK.alias],
  );
  assert.deepEqual(config(machine).search?.accounts, [SLACK.id, MAIL.id]);
  // Spent: the same approval keeps nothing more.
  const again = await cli(
    machine,
    ['search', 'accounts', 'add', SLACK.alias, MAIL.alias, '--app-approval', pending.details.approvalId],
    ATTESTED,
  );
  assert.notEqual(again.code, 0, again.stdout);
});

test('a set of accounts changed after its approval was prepared voids it, and keeps nothing', async () => {
  const machine = searchMachine({ enabled: 'on', accounts: [] });
  const first = await cli(machine, ['search', 'accounts', 'add', MAIL.alias, SLACK.alias], ATTESTED);
  assert.equal(first.code, 10, first.stdout);
  const { approvalId } = (first.envelope.error as { details: { approvalId: string } }).details;
  const fewer = await cli(machine, ['search', 'accounts', 'add', MAIL.alias, '--app-approval', approvalId], ATTESTED);
  assert.notEqual(fewer.code, 0, fewer.stdout);
  assert.equal((fewer.envelope.error as { code: string }).code, 'APPROVAL_VOID');
  assert.deepEqual(config(machine).search?.accounts ?? [], []);
  // Void for the set it was prepared for too: it has to be prepared again.
  const same = await cli(
    machine,
    ['search', 'accounts', 'add', MAIL.alias, SLACK.alias, '--app-approval', approvalId],
    ATTESTED,
  );
  assert.notEqual(same.code, 0, same.stdout);
  assert.deepEqual(config(machine).search?.accounts ?? [], []);
});

test('accounts add refuses the whole set when one account is unknown or not kept by Search; remove takes one', async () => {
  const machine = searchMachine({ enabled: 'on', accounts: [] });
  const unknown = await cli(machine, ['search', 'accounts', 'add', MAIL.alias, 'nobody/gmail']);
  assert.equal(unknown.code, 66, unknown.stdout);
  assert.match(String((unknown.envelope.error as { message: string }).message), /nobody\/gmail/u);
  assert.equal((await cli(machine, ['search', 'accounts', 'add', SLACK.alias, 'acme/whatsapp'])).code, 64);
  assert.equal((await cli(machine, ['search', 'accounts', 'add', 'acme/resend', MAIL.alias])).code, 64);
  assert.equal((await cli(machine, ['search', 'accounts', 'remove', MAIL.alias, SLACK.alias])).code, 64);
  assert.equal((await cli(machine, ['search', 'accounts', 'add'])).code, 64);
  assert.deepEqual(config(machine).search?.accounts ?? [], []);
});

test('accounts add with one account is as it was: its own summary, preview and rerun', async () => {
  const machine = searchMachine({ enabled: 'on', accounts: [] });
  const first = await cli(machine, ['search', 'accounts', 'add', MAIL.alias]);
  assert.equal(first.code, 10, first.stdout);
  const error = first.envelope.error as { message: string; hint: string; details: { preview: string } };
  assert.equal(
    error.message,
    'this change needs approval first: Keep the words of new messages agents read in acme/gmail on this machine, to search them',
  );
  assert.match(error.details.preview, /the accounts whose messages Search keeps: none → acme\/gmail — /u);
  assert.match(error.hint, /search accounts add acme\/gmail --approval ap_/u);
});

test('the JSON of status, query, people, person, show and index', async () => {
  const ollama = await startFakeOllama([QWEN_LOCAL]);
  try {
    const machine = searchMachine({
      enabled: 'on',
      accounts: [MAIL.id, SLACK.id],
      model: { address: ollama.address, name: QWEN_LOCAL.name },
    });
    resetCaptureForTests();
    await captureForSearch(
      machine.core,
      MAIL,
      [
        {
          channel: 'gmail',
          direction: 'in',
          sourceId: '18c00000000000d1',
          threadId: '18c00000000000d1',
          from: { address: 'david.park@acme.example', name: 'David Park' },
          subject: 'October invoice',
          text: 'Could you send me the invoice for October?',
          at: Date.parse('2026-10-26T09:00:00Z'),
          partial: false,
        },
      ],
      { secrets: machine.deps.secrets },
    );
    const index = await cli(machine, ['search', 'index', '--budget', '5']);
    assert.equal(index.code, 0, index.stdout);
    assert.deepEqual(Object.keys(index.envelope.data ?? {}).sort(), [
      'backups',
      'busy',
      'embedded',
      'inserted',
      'model',
      'ms',
      'pending',
      'pruned',
      'ran',
      'refused',
      'replaced',
      'stopped',
      'taken',
      'unchanged',
    ]);
    const status = await cli(machine, ['search', 'status']);
    assert.equal(status.code, 0, status.stdout);
    const shown = status.envelope.data as Record<string, unknown> & {
      kept: { messages: number };
      model: { state: string };
    };
    assert.equal(shown.on, true);
    assert.equal(shown.kept.messages, 1);
    assert.equal(shown.model.state, 'running');
    assert.equal(shown.backups, 'excluded');
    assert.equal(shown.diskEncryption, 'on');
    assert.equal(JSON.stringify(shown).includes('invoice'), false, 'status says nothing a message says');
    const query = await cli(machine, ['search', 'query', '--limit', '5', '--', 'invoice', 'October']);
    assert.equal(query.code, 0, query.stdout);
    const result = query.envelope.data as { mode: string; hits: Record<string, unknown>[] };
    assert.equal(result.mode, 'hybrid');
    assert.deepEqual(Object.keys(result.hits[0] ?? {}).sort(), [
      'account',
      'answeredBy',
      'at',
      'channel',
      'direction',
      'eventId',
      'excerpt',
      'flags',
      'from',
      'handle',
      'line',
      'partial',
      'person',
      'rank',
      'sourceId',
      'subject',
    ]);
    const people = await cli(machine, ['search', 'people']);
    const person = (people.envelope.data as { people: { id: string }[] }).people[0];
    assert.ok(person);
    assert.equal((await cli(machine, ['search', 'person', person.id])).code, 0);
    const show = await cli(machine, ['search', 'show', '18c00000000000d1']);
    assert.equal(show.code, 0);
    assert.equal((await cli(machine, ['search', 'label', person.id, 'David', 'Park'])).code, 0);
    assert.equal((await cli(machine, ['search', 'show', 'nothing-here'])).code, 66);
    // The doctor shows the content-free check.
    const doctor = await runMain(['doctor', '--json'], machine.env, process.platform, {
      search: machine.deps,
      keyring: null,
    });
    const checks = (doctor.json().data as { checks: { name: string; detail: string }[] }).checks;
    const search = checks.find((check) => check.name === 'search');
    assert.match(search?.detail ?? '', /^on for acme\/gmail, acme\/slack; 1 message kept for 30 days/u);
    assert.equal((search?.detail ?? '').includes('invoice'), false);
  } finally {
    await ollama.close();
  }
});

test('the JSON of search add, aka and apart, and search person’s profile (discover people design §7, §8)', async () => {
  const machine = searchMachine({ enabled: 'on', accounts: [MAIL.id, SLACK.id] });
  resetCaptureForTests();
  await captureForSearch(
    machine.core,
    MAIL,
    [
      {
        channel: 'gmail',
        direction: 'in',
        sourceId: '18c0000000000da1',
        threadId: '18c0000000000da1',
        from: { address: 'dana@reyes.example', name: 'Dana Reyes' },
        subject: 'Launch page',
        text: 'Can we move the review to Thursday?',
        at: Date.now() - 60_000,
        partial: false,
      },
    ],
    { secrets: machine.deps.secrets },
  );
  assert.equal((await cli(machine, ['search', 'index', '--budget', '0'])).code, 0);
  const linear = 'linear:0f6c1a2e-3b4d-4c5e-8f90-a1b2c3d4e5f6/1b2c3d4e-5f60-4718-8a9b-0c1d2e3f4a5b';
  const request = {
    label: 'Mira Okafor',
    identities: [
      { handle: 'email:mira@okafor.example', name: 'Mira Okafor', place: MAIL.id, count: 4 },
      { handle: linear, name: 'Mira', place: 'lnc_AcmeLinear00000A', count: 2 },
    ],
  };
  const added = await cli(machine, ['search', 'add', '-', '--workspace', 'acme'], undefined, JSON.stringify(request));
  assert.equal(added.code, 0, added.stdout);
  const kept = added.envelope.data as { person: string; created: boolean; added: string[]; already: string[] };
  assert.deepEqual(Object.keys(kept).sort(), ['added', 'already', 'created', 'person']);
  assert.equal(kept.created, true);
  assert.deepEqual(kept.added, ['email:mira@okafor.example', linear]);
  // Taken again: the same handles are hers already.
  const again = await cli(
    machine,
    ['search', 'add', '-', '--workspace', 'acme'],
    undefined,
    JSON.stringify({ to: kept.person, identities: request.identities }),
  );
  assert.deepEqual((again.envelope.data as { already: string[] }).already, ['email:mira@okafor.example', linear]);
  // One another person holds: CONFLICT, as BAD_DATA's exit.
  const people = await cli(machine, ['search', 'people']);
  const dana = (people.envelope.data as { people: { id: string; handles: { handle: string }[] }[] }).people.find(
    (person) => person.handles.some((handle) => handle.handle === 'email:dana@reyes.example'),
  );
  assert.ok(dana);
  const taken = await cli(
    machine,
    ['search', 'add', '-', '--workspace', 'acme'],
    undefined,
    JSON.stringify({ to: kept.person, identities: [{ handle: 'email:dana@reyes.example', place: MAIL.id, count: 1 }] }),
  );
  assert.equal(taken.code, 65, taken.stdout);
  assert.equal((taken.envelope.error as { code: string }).code, 'CONFLICT');
  assert.equal((taken.envelope.error as { details: { reason: string } }).details.reason, 'HANDLE_TAKEN');
  // Seen in another workspace's account: USAGE, with the reason, and nothing kept.
  const elsewhere = await cli(
    machine,
    ['search', 'add', '-', '--workspace', 'personal'],
    undefined,
    JSON.stringify({ identities: [{ handle: 'email:noor@hale.example', place: MAIL.id, count: 1 }] }),
  );
  assert.equal(elsewhere.code, 64, elsewhere.stdout);
  const outside = elsewhere.envelope.error as { code: string; details: Record<string, unknown> };
  assert.equal(outside.code, 'USAGE');
  assert.deepEqual(outside.details, { reason: 'PLACE_NOT_IN_WORKSPACE', workspace: 'personal', place: MAIL.id });

  // Also known as.
  const aka = await cli(machine, ['search', 'aka', kept.person, '--add', 'Mira from Quarry']);
  assert.equal(aka.code, 0, aka.stdout);
  const names = aka.envelope.data as { person: string; aka: { name: string; from: string; hidden: boolean }[] };
  assert.deepEqual(Object.keys(names).sort(), ['aka', 'person']);
  assert.deepEqual(
    names.aka.map((entry) => [entry.from, entry.hidden]),
    [
      ['mail', false],
      ['linear', false],
      ['you', false],
    ],
  );
  assert.equal(names.aka[2]?.name, 'Mira from Quarry');
  assert.equal((await cli(machine, ['search', 'aka', kept.person, '--hide', 'Mira'])).code, 0);
  assert.equal((await cli(machine, ['search', 'aka', kept.person, '--show', 'Mira'])).code, 0);
  assert.equal((await cli(machine, ['search', 'aka', kept.person, '--remove', 'Mira from Quarry'])).code, 0);
  assert.equal((await cli(machine, ['search', 'aka', kept.person, '--remove', 'Mira'])).code, 64);

  // Kept apart: Not them by default, separated when said; listed, a person's, and forgotten.
  const apart = await cli(machine, ['search', 'apart', 'email:dana@reyes.example', linear]);
  assert.equal(apart.code, 0, apart.stdout);
  const pairs = (apart.envelope.data as { pairs: Record<string, unknown>[] }).pairs;
  assert.deepEqual(Object.keys(pairs[0] ?? {}).sort(), ['a', 'aKey', 'at', 'b', 'bKey', 'why']);
  assert.deepEqual([pairs[0]?.aKey, pairs[0]?.bKey], ['email:dana@reyes.example', linear]);
  assert.equal(pairs[0]?.why, 'not-them');
  const separated = await cli(machine, ['search', 'apart', linear, 'email:dana@reyes.example', '--why', 'separated']);
  assert.equal((separated.envelope.data as { pairs: { why: string }[] }).pairs[0]?.why, 'separated');
  const listed = await cli(machine, ['search', 'apart', '--list', '--person', kept.person]);
  assert.equal((listed.envelope.data as { pairs: unknown[] }).pairs.length, 1);

  // search person: the profile — identities by provider, Also known as, pairs kept apart — and where they were seen.
  const person = await cli(machine, ['search', 'person', kept.person]);
  assert.equal(person.code, 0, person.stdout);
  const profile = (person.envelope.data as { person: Record<string, unknown> }).person;
  for (const key of ['identities', 'aka', 'apart', 'places', 'accounts']) assert.ok(key in profile, key);
  const identity = (profile.identities as Record<string, unknown>[])[0] ?? {};
  assert.deepEqual(Object.keys(identity).sort(), ['handle', 'key', 'name', 'provider', 'seenIn', 'workspace']);
  assert.deepEqual(profile.places, [MAIL.id, 'lnc_AcmeLinear00000A']);
  const listedPerson = (
    (await cli(machine, ['search', 'people'])).envelope.data as { people: { id: string; aka: string[] }[] }
  ).people.find((each) => each.id === kept.person);
  assert.equal(listedPerson?.aka.length, 2);

  // Joining two people a pair is kept apart between asks first: KEPT_APART, as BAD_DATA's exit, with how many.
  const asked = await cli(machine, ['search', 'link', kept.person, dana.id]);
  assert.equal(asked.code, 65, asked.stdout);
  const refusal = asked.envelope.error as { code: string; message: string; details: Record<string, unknown> };
  assert.equal(refusal.code, 'KEPT_APART');
  assert.deepEqual(refusal.details, { reason: 'KEPT_APART', count: 1 });
  assert.equal(refusal.message.includes('dana@'), false);

  const forgot = await cli(machine, ['search', 'apart', '--forget', 'email:dana@reyes.example', linear]);
  assert.equal(forgot.code, 0, forgot.stdout);
  assert.deepEqual((forgot.envelope.data as { pairs: unknown[] }).pairs, []);
  assert.equal((await cli(machine, ['search', 'apart', '--forget', 'email:dana@reyes.example', linear])).code, 66);

  // Kept apart again, and joined anyway with --forget-apart: one person, and no pair left between them.
  assert.equal((await cli(machine, ['search', 'apart', 'email:dana@reyes.example', linear])).code, 0);
  const joined = await cli(machine, ['search', 'link', kept.person, dana.id, '--forget-apart']);
  assert.equal(joined.code, 0, joined.stdout);
  assert.deepEqual(
    ((await cli(machine, ['search', 'apart', '--list'])).envelope.data as { pairs: unknown[] }).pairs,
    [],
  );
});

test('search add reads one JSON request on stdin, and its words, aka’s and apart’s are refused when they are wrong', async () => {
  const machine = searchMachine({ enabled: 'on', accounts: [MAIL.id] });
  for (const [words, stdin] of [
    [['search', 'add'], undefined],
    [['search', 'add', 'request.json'], undefined],
    [['search', 'add', '-', 'more'], undefined],
    [['search', 'add', '-', '--workspace', 'acme'], ''],
    [['search', 'add', '-', '--workspace', 'acme'], 'not json'],
    [['search', 'add', '-', '--workspace', 'acme'], JSON.stringify({ identities: [] })],
    [['search', 'add', '-', '--workspace', 'acme', '--why', 'not-them'], JSON.stringify({ identities: [] })],
    // The workspace in view, named once and only with --workspace (discover people design §3).
    [
      ['search', 'add', '-'],
      JSON.stringify({ identities: [{ handle: 'email:noor@hale.example', place: MAIL.id, count: 1 }] }),
    ],
    [
      ['search', 'add', '-', '--workspace', 'acme'],
      JSON.stringify({
        workspace: 'acme',
        identities: [{ handle: 'email:noor@hale.example', place: MAIL.id, count: 1 }],
      }),
    ],
    [
      ['search', 'add', '-', '--workspace', 'Acme Corp'],
      JSON.stringify({ identities: [{ handle: 'email:noor@hale.example', place: MAIL.id, count: 1 }] }),
    ],
    [['search', 'people', '--workspace', 'acme'], undefined],
    [['search', 'aka'], undefined],
    [['search', 'aka', 'p_0000000000000000000000000A', '--add', 'Dana', '--hide', 'Dee'], undefined],
    [['search', 'aka', 'p_0000000000000000000000000A', '--why', 'not-them'], undefined],
    [['search', 'apart', 'email:dana@reyes.example'], undefined],
    [['search', 'apart', 'email:dana@reyes.example', 'email:mira@okafor.example', '--why', 'maybe'], undefined],
    [['search', 'apart', '--list', 'email:dana@reyes.example'], undefined],
    [['search', 'apart', '--list', '--why', 'separated'], undefined],
    [
      ['search', 'apart', '--forget', 'email:dana@reyes.example', 'email:mira@okafor.example', '--why', 'separated'],
      undefined,
    ],
    [
      [
        'search',
        'apart',
        'email:dana@reyes.example',
        'email:mira@okafor.example',
        '--person',
        'p_0000000000000000000000000A',
      ],
      undefined,
    ],
  ] as const) {
    const run = await cli(machine, [...words], undefined, stdin);
    assert.equal(run.code, 64, `${words.join(' ')} <<< ${String(stdin)}: ${run.stdout}`);
  }
});

test('search’s own options are refused on every other command, and other commands’ options on search', async () => {
  const machine = searchMachine({ enabled: 'on', accounts: [MAIL.id] });
  for (const words of [
    ['activity', 'sessions', '--person', 'p_0000000000000000000000000A'],
    ['audit', 'tail', '--budget', '3'],
    ['doctor', '--confirm'],
    ['paths', '--all'],
    ['audit', 'tail', '--channel', 'gmail'],
    // `search aka`'s and `search apart`'s (discover people design).
    ['paths', '--list'],
    ['doctor', '--why', 'not-them'],
    ['audit', 'tail', '--forget'],
    ['paths', '--add', 'Dana'],
    ['doctor', '--hide', 'Dana'],
    ['paths', '--show', 'Dana'],
    ['paths', '--remove', 'Dana'],
    ['paths', '--forget-apart'],
  ]) {
    assert.equal((await cli(machine, words)).code, 64, words.join(' '));
  }
  for (const words of [
    ['search', 'status', '--budget', '3'],
    ['search', 'people', '--direction', 'in'],
    ['search', 'off', '--all'],
    ['search', 'query', 'invoice', '--kind', 'read'],
    ['search', 'delete', '--all'],
    ['search', 'delete', '--confirm'],
    ['search', 'nothing'],
    ['search', 'model', 'set'],
    ['search', 'status', '--list'],
    ['search', 'people', '--add', 'Dana'],
    ['search', 'person', 'p_0000000000000000000000000A', '--why', 'not-them'],
    ['search', 'unlink', 'email:dana@reyes.example', '--forget-apart'],
    ['search', 'apart', '--list', '--forget-apart'],
  ]) {
    assert.equal((await cli(machine, words)).code, 64, words.join(' '));
  }
  // `--channel` is query's too.
  assert.equal((await cli(machine, ['search', 'query', 'invoice', '--channel', 'gmail'])).code, 0);
  // The approval goes only with a change.
  assert.equal((await cli(machine, ['search', 'status', '--approval', 'ap_00000000000000000000000000'])).code, 64);
  assert.equal(
    (await cli(machine, ['search', 'query', 'x', '--app-approval', 'ap_00000000000000000000000000'])).code,
    64,
  );
});

test('the help names every search command, and the refusal is called a speed bump', async () => {
  const machine = searchMachine();
  const help = await runMain(['--help'], machine.env, process.platform);
  for (const line of [
    'search status',
    'search query <words…>',
    'search people',
    'search person <id>',
    'search show <sourceId>',
    'search index',
    'search rebuild',
    'search link <person> <person> [--forget-apart]',
    'search unlink <handle>',
    'search label <person> <name>',
    'search add -',
    'search aka <person> [--add <name> | --remove <name> | --hide <name> | --show <name>]',
    'search apart <handle> <handle> [--why not-them|separated]',
    'search apart --forget <handle> <handle> | --list [--person <id>]',
    'search on',
    'search off',
    'search accounts add <account>…',
    'search accounts remove <account>',
    'search model set <address>',
    'search model none',
    'search fill [--since <when>] [--confirm [--limit <n>]]',
    'search delete --all --confirm',
  ]) {
    assert.ok(help.stdout.includes(`  ${line}`), line);
  }
  assert.match(help.stdout, /a speed bump against\s+agents, not a boundary/u);
});
