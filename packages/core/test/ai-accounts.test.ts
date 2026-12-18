import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  AI_ACCOUNTS,
  aiAccountEnabledIn,
  aiAccountProblems,
  assertAiAccount,
  classifyAiAccountsChange,
  readAiAccounts,
  withAiAccount,
} from '../src/ai-accounts.ts';
import { type Config, ConfigStore, classifyChange, emptyConfig } from '../src/config.ts';
import { CommsError } from '../src/errors.ts';
import { tempDir } from './helpers/temp.ts';

/*
 * AI accounts (design 2026-11-06-workspaces WS4, WS8, WS10, WS27): which workspaces each may be used in. The reader reads
 * what it does not understand as enabled nowhere, and enabling is a loosening. `acme` and `northwind` are made-up
 * organisations.
 */

function withAi(aiAccounts: unknown): Config {
  return { ...emptyConfig(2), aiAccounts } as Config;
}

/** The refusal `assertAiAccount` gives, and nothing that names a workspace. */
function isNotEnabled(error: unknown): boolean {
  assert.ok(error instanceof CommsError);
  assert.equal(error.code, 'APPROVAL_VOID');
  assert.deepEqual(error.details, { reason: 'AI_ACCOUNT_NOT_ENABLED', kind: 'ai-account' });
  return true;
}

test('the accounts are the design’s, each with its kind, and only Laya is hidden', () => {
  assert.deepEqual(
    AI_ACCOUNTS.map(({ id, kind }) => [id, kind]),
    [
      ['claude', 'subscription'],
      ['codex', 'subscription'],
      ['typesafe', 'key'],
      ['openrouter', 'key'],
      ['vercel', 'key'],
      ['openai', 'key'],
      ['anthropic', 'key'],
      ['ollama', 'local'],
      ['laya', 'local'],
    ],
  );
  assert.deepEqual(
    AI_ACCOUNTS.filter(({ hidden }) => hidden === true).map(({ id }) => id),
    ['laya'],
  );
});

test('a new account is enabled nowhere', () => {
  const config = emptyConfig(2);
  assert.equal(readAiAccounts(config).size, 0);
  for (const { id } of AI_ACCOUNTS) assert.equal(aiAccountEnabledIn(config, id, 'acme'), false, id);
  assert.equal(aiAccountEnabledIn(withAi({ claude: { in: 'all' } }), 'openrouter', 'acme'), false);
});

test('all covers a workspace added later', () => {
  const before = withAi({ openrouter: { in: 'all' } });
  assert.equal(aiAccountEnabledIn(before, 'openrouter', 'northwind'), true);
  const after = { ...before, tenants: { northwind: { label: 'Northwind', createdAt: '2026-11-06T00:00:00.000Z' } } };
  assert.equal(aiAccountEnabledIn(after, 'openrouter', 'northwind'), true);
});

test('only the ones ticked', () => {
  const config = withAi({ openrouter: { in: ['acme'] } });
  assert.equal(aiAccountEnabledIn(config, 'openrouter', 'acme'), true);
  assert.equal(aiAccountEnabledIn(config, 'openrouter', 'northwind'), false);
  assert.deepEqual(readAiAccounts(config).get('openrouter'), { in: ['acme'] });
});

test('unreadable reads as nowhere, and never throws', () => {
  for (const bad of ['all', 7, null, [], { in: 7 }, { in: 'some' }, { in: ['NOT A WORD'] }, { in: ['acme', 7] }]) {
    const config = withAi({ openrouter: bad });
    assert.equal(aiAccountEnabledIn(config, 'openrouter', 'acme'), false, JSON.stringify(bad));
    assert.equal(readAiAccounts(config).has('openrouter'), false, JSON.stringify(bad));
    assert.throws(() => assertAiAccount(config, { tenant: 'acme', account: 'openrouter' }), isNotEnabled);
  }
  for (const bad of ['all', 7, null, [{ openrouter: { in: 'all' } }]]) {
    const config = withAi(bad);
    assert.equal(readAiAccounts(config).size, 0, JSON.stringify(bad));
    assert.equal(aiAccountEnabledIn(config, 'openrouter', 'acme'), false, JSON.stringify(bad));
  }
});

test('a mixed list reads as nowhere: a word this release cannot read may be a later one’s limit', () => {
  const config = withAi({ openrouter: { in: ['acme', 'NOT A WORD'] } });
  assert.equal(aiAccountEnabledIn(config, 'openrouter', 'acme'), false);
});

test('an unknown account id is never enabled', () => {
  const config = withAi({ nope: { in: 'all' } });
  assert.equal(aiAccountEnabledIn(config, 'nope', 'acme'), false);
  assert.throws(() => assertAiAccount(config, { tenant: 'acme', account: 'nope' }), isNotEnabled);
  // A name on Object's prototype is no account either, however the file spells it.
  const inherited = withAi(JSON.parse('{"__proto__":{"in":"all"},"constructor":{"in":"all"}}'));
  for (const account of ['__proto__', 'constructor', 'toString']) {
    assert.equal(aiAccountEnabledIn(inherited, account, 'acme'), false, account);
  }
});

test('a tenant that is no word is covered by nothing, not even all', () => {
  const config = withAi({ openrouter: { in: 'all' } });
  for (const word of ['', 'NOT A WORD', '__proto__', 'acme/gmail']) {
    assert.equal(aiAccountEnabledIn(config, 'openrouter', word), false, word);
    assert.throws(() => assertAiAccount(config, { tenant: word, account: 'openrouter' }), isNotEnabled);
  }
});

test('a null tenant is refused', () => {
  const config = withAi({ claude: { in: 'all' } });
  assert.throws(() => assertAiAccount(config, { tenant: null, account: 'claude' }), isNotEnabled);
});

test('an enabled account passes', () => {
  const config = withAi({ claude: { in: ['acme'] }, openrouter: { in: 'all' } });
  assert.doesNotThrow(() => assertAiAccount(config, { tenant: 'acme', account: 'claude' }));
  assert.doesNotThrow(() => assertAiAccount(config, { tenant: 'northwind', account: 'openrouter' }));
});

test('the refusal names no workspace', () => {
  const config = withAi({ claude: { in: ['northwind'] } });
  let caught: unknown;
  try {
    assertAiAccount(config, { tenant: 'acme', account: 'claude' });
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof CommsError);
  const said = `${caught.message} ${caught.hint ?? ''} ${JSON.stringify(caught.details)}`;
  for (const word of ['acme', 'northwind', 'claude']) assert.equal(said.includes(word), false, word);
});

test('enabling is a loosening', () => {
  const moves: readonly [unknown, unknown][] = [
    [{ in: [] }, { in: ['acme'] }],
    [{ in: ['acme'] }, { in: 'all' }],
    [{ in: ['acme'] }, { in: ['acme', 'northwind'] }],
    [undefined, { in: ['acme'] }],
    [undefined, { in: 'all' }],
    // What cannot be read counted as nowhere, so reading it now is enabling it.
    ['all', { in: 'all' }],
  ];
  for (const [was, now] of moves) {
    const before = withAi(was === undefined ? {} : { openrouter: was });
    const after = withAi({ openrouter: now });
    const found = classifyAiAccountsChange(before, after);
    assert.deepEqual(
      found.map(({ path }) => path),
      ['aiAccounts.openrouter'],
      JSON.stringify([was, now]),
    );
    assert.deepEqual(classifyChange(before, after).loosened, ['aiAccounts.openrouter'], JSON.stringify([was, now]));
  }
});

test('a loosening says what it moved between', () => {
  assert.deepEqual(
    classifyAiAccountsChange(withAi({ openrouter: { in: ['acme'] } }), withAi({ openrouter: { in: 'all' } })),
    [{ path: 'aiAccounts.openrouter', before: ['acme'], after: 'all' }],
  );
  assert.deepEqual(classifyAiAccountsChange(withAi({}), withAi({ openrouter: { in: ['acme'] } })), [
    { path: 'aiAccounts.openrouter', before: [], after: ['acme'] },
  ]);
});

test('an id this release does not know is judged too: a later release may honour what it says', () => {
  assert.deepEqual(
    classifyAiAccountsChange(withAi({}), withAi({ nope: { in: 'all' } })).map(({ path }) => path),
    ['aiAccounts.nope'],
  );
});

test('taking out is not', () => {
  const moves: readonly [unknown, unknown][] = [
    [{ in: 'all' }, { in: ['acme'] }],
    [{ in: ['acme'] }, { in: [] }],
    [{ in: ['acme', 'northwind'] }, { in: ['northwind'] }],
    [{ in: 'all' }, undefined],
    [{ in: ['acme'] }, 'cannot be read'],
    [{ in: ['acme'] }, { in: ['acme'] }],
  ];
  for (const [was, now] of moves) {
    const before = withAi({ openrouter: was });
    const after = withAi(now === undefined ? {} : { openrouter: now });
    assert.deepEqual(classifyAiAccountsChange(before, after), [], JSON.stringify([was, now]));
  }
  // The same list in another order, or a word said twice, enables nothing more.
  assert.deepEqual(
    classifyAiAccountsChange(
      withAi({ openrouter: { in: ['acme', 'northwind'] } }),
      withAi({ openrouter: { in: ['northwind', 'acme', 'acme'] } }),
    ),
    [],
  );
});

function storeWith(aiAccounts: unknown): { store: ConfigStore; path: string } {
  const dir = tempDir('comms-ai-accounts-');
  const path = join(dir, 'config.json');
  writeFileSync(path, `${JSON.stringify({ ...emptyConfig(2), aiAccounts }, null, 2)}\n`);
  return { store: new ConfigStore(dir), path };
}

test('config.update refuses enabling with no consent, and takes it with the one path', async () => {
  for (const [was, now] of [
    [{}, { openrouter: { in: ['acme'] } }],
    [{}, { openrouter: { in: 'all' } }],
    [{ openrouter: { in: ['acme'] } }, { openrouter: { in: 'all' } }],
  ] as const) {
    const { store, path } = storeWith(was);
    const bytes = readFileSync(path, 'utf8');
    await assert.rejects(
      () => store.update((c) => ({ ...c, aiAccounts: now })),
      (error: unknown) => error instanceof CommsError && error.code === 'LOOSENING_REFUSED',
    );
    assert.equal(readFileSync(path, 'utf8'), bytes, 'nothing is written');
    await store.update((c) => ({ ...c, aiAccounts: now }), {
      consent: { kind: 'loosening-consent', paths: ['aiAccounts.openrouter'] },
    });
    assert.deepEqual((JSON.parse(readFileSync(path, 'utf8')) as Config).aiAccounts, now);
  }
});

test('consent for another account does not cover this one', async () => {
  const { store } = storeWith({});
  await assert.rejects(
    () =>
      store.update((c) => ({ ...c, aiAccounts: { openrouter: { in: 'all' } } }), {
        consent: { kind: 'loosening-consent', paths: ['aiAccounts.anthropic'] },
      }),
    (error: unknown) => error instanceof CommsError && error.code === 'LOOSENING_REFUSED',
  );
});

test('config.update takes a taking-out with no consent', async () => {
  const { store, path } = storeWith({ openrouter: { in: 'all' }, anthropic: { in: ['acme'] } });
  await store.update((c) => ({ ...c, aiAccounts: { openrouter: { in: ['acme'] }, anthropic: { in: [] } } }));
  assert.deepEqual((JSON.parse(readFileSync(path, 'utf8')) as Config).aiAccounts, {
    openrouter: { in: ['acme'] },
    anthropic: { in: [] },
  });
});

test('withAiAccount writes one account and leaves the others, and null takes it out', () => {
  const config = withAi({ claude: { in: ['acme'] }, later: { in: 'somewhere', more: true } });
  const written = withAiAccount(config, 'openrouter', { in: 'all' });
  assert.deepEqual(written.aiAccounts, {
    claude: { in: ['acme'] },
    later: { in: 'somewhere', more: true },
    openrouter: { in: 'all' },
  });
  assert.deepEqual(withAiAccount(written, 'openrouter', null).aiAccounts, config.aiAccounts);
  assert.deepEqual(withAiAccount(config, 'openrouter', { in: ['acme', 'northwind', 'acme'] }).aiAccounts, {
    ...(config.aiAccounts as object),
    openrouter: { in: ['acme', 'northwind'] },
  });
});

test('withAiAccount refuses a value that would not read back, and will not write over what it cannot read', () => {
  const config = withAi({});
  for (const account of ['nope', '__proto__']) {
    assert.throws(
      () => withAiAccount(config, account, { in: 'all' }),
      (error: unknown) => error instanceof CommsError && error.code === 'USAGE',
    );
  }
  assert.throws(
    () => withAiAccount(config, 'openrouter', { in: ['NOT A WORD'] }),
    (error: unknown) => error instanceof CommsError && error.code === 'USAGE',
  );
  for (const bad of ['all', 7, [1]]) {
    assert.throws(
      () => withAiAccount(withAi(bad), 'openrouter', { in: 'all' }),
      (error: unknown) => error instanceof CommsError && error.code === 'CONFIG',
    );
  }
});

test('doctor is told what was read as nowhere', () => {
  assert.deepEqual(aiAccountProblems(emptyConfig(2)), []);
  assert.deepEqual(aiAccountProblems(withAi({ claude: { in: ['acme'] }, openrouter: { in: 'all' } })), []);
  assert.equal(aiAccountProblems(withAi('all')).length, 1);
  const problems = aiAccountProblems(withAi({ claude: { in: 7 }, nope: { in: 'all' } }));
  assert.equal(problems.length, 2);
  assert.match(problems[0] as string, /claude/u);
  assert.match(problems[1] as string, /nope/u);
});
