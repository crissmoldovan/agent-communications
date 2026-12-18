import assert from 'node:assert/strict';
import { test } from 'node:test';
import { holdsLikelySecret, PRIVATE_KEY_BLOCK, SECRET_PATTERNS } from '../src/index.ts';

/*
 * What a likely secret looks like (native sessions design 2026-11-21 §5.3): one list, read by verify:skills and by the
 * event service's summary check. Every secret-shaped string here is put together at run time from made-up parts, so
 * the repository's own scan never sees one in this file.
 */

const dashes = '-'.repeat(5);
const header = (kind: string) => `${dashes}BEGIN ${kind}${dashes}`;

test('a summary that holds a key, a token or a credential assignment is held', () => {
  for (const text of [
    `Here is the key:\n${header('OPENSSH PRIVATE KEY')}\nb3BlbnNzaC1rZXk=`,
    `${header('PGP PRIVATE KEY BLOCK')}`,
    `${header('ENCRYPTED PRIVATE KEY')}`,
    `${header('PRIVATE KEY')}`,
    `the token is ${'gh'}${'p_'}${'a1B2'.repeat(6)}`,
    `use ${'sk'}-${'Zz9'.repeat(8)} for it`,
    `password: "${'hunter2'.repeat(2)}"`,
    `{"${'refresh'}_token": "${'1//0'}${'q'.repeat(32)}"}`,
    // The shapes the security review of the native sessions found missed, each made up at run time.
    `the key: ${['sk', 'ant', 'api03', 'A'.repeat(40)].join('-')}`,
    ['xoxb', '1234567890', 'abcdefghijABCDEFGHIJ'].join('-'),
    ['xoxp', '1234567890', '0987654321', 'abcdefghij'].join('-'),
    `id ${'AKIA'}${'ABCDEFGHIJKLMNOP'}`,
    ['sk', 'live', 'B'.repeat(24)].join('_'),
    ['rk', 'live', 'C'.repeat(24)].join('_'),
    `${'API'}_KEY=${'q'.repeat(30)}`,
    `export ${'DATABASE'}_PASSWORD=${'Zx9'.repeat(8)}`,
  ])
    assert.equal(holdsLikelySecret(text), true, text.slice(0, 30));
});

test('an ordinary summary, and placeholders, pass', () => {
  for (const text of [
    'Quoted 3 items for Jo Example; the client asked about delivery dates.',
    'Set token = "not-a-real-secret" in the example.',
    'The API key lives in the keychain, never in the repository.',
    'BEGIN and END of the private key section were discussed.',
    // A variable named for a secret, read from somewhere else: never a value.
    'GH_TOKEN=$GITHUB_TOKEN npm publish',
    `const token = started.token; API_KEY=${'$'}{API_KEY}`,
    `${'API'}_KEY=not-a-real-secret`,
    'the task-like sk-ant mention and xoxb- prefix alone',
  ])
    assert.equal(holdsLikelySecret(text), false, text);
  assert.ok(SECRET_PATTERNS.length >= 9);
  assert.equal(PRIVATE_KEY_BLOCK.test(header('RSA PUBLIC KEY')), false);
});
