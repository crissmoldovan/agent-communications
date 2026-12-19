import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkKills, findKillSites, ROOT } from '../scripts/check-kills.mjs';

/*
 * The kill scan (`scripts/check-kills.mjs`, the owner's rule, 2026-11-27). Every fixture here is text handed to the
 * scanner: nothing is run, and nothing is signalled. The fixtures are put together from pieces so that this file holds
 * no site of its own.
 */

const PK = ['process', 'kill'].join('.');
const GROUP_GUARD = ['signal', 'GroupOf'].join('');
const BY_NAME = ['p', 'kill'].join('');
const SHELL_KILL = ['kill', '-s', 'KILL', '--', '"-$G"'].join(' ');

function scan(files, sites = []) {
  return checkKills({
    root: '/fixture',
    files: Object.keys(files),
    allowlist: { sites },
    read: (path) => files[path],
  });
}

test('an unlisted group kill by a computed target fails the scan, naming its file and line', () => {
  const { problems, sites } = scan({ 'packages/x/src/stop.ts': `const g = read();\n${PK}(-g, 'SIGKILL');\n` });
  assert.equal(sites.length, 1);
  assert.equal(sites[0]?.kind, 'process-kill');
  assert.equal(problems.length, 1);
  assert.match(problems[0] ?? '', /^packages\/x\/src\/stop\.ts:2: process-kill is not listed/u);
});

test('a listed site passes; a listed site that is gone, or found more often than listed, fails', () => {
  const file = { 'packages/x/test/a.test.ts': `${PK}(child.pid, 'SIGTERM');\n${PK}(child.pid, 'SIGTERM');\n` };
  const listed = { path: 'packages/x/test/a.test.ts', code: `${PK}(child.pid`, reason: 'its own child, by its pid' };
  assert.deepEqual(scan(file, [{ ...listed, count: 2 }]).problems, []);
  assert.match(scan(file, [listed]).problems.join('\n'), /is listed for 1 site\(s\) and matches 2/u);
  assert.match(scan({}, [listed]).problems.join('\n'), /is listed for 1 site\(s\) and matches 0/u);
  assert.match(
    scan(file, [{ ...listed, count: 2, reason: '' }]).problems.join('\n'),
    /gives no reason/u,
    'every entry says why',
  );
});

test('a probe, a ChildProcess’s own kill and a comment are not sites', () => {
  const text = [
    `${PK}(pid, 0);`,
    "child.kill('SIGKILL');",
    'child.kill();',
    `// ${PK}(-1, 'SIGKILL') in a comment`,
    ` * ${PK}(-pgid) in a doc comment`,
  ].join('\n');
  assert.deepEqual(findKillSites('packages/x/src/a.ts', text), []);
});

test('every other way to send a signal is found', () => {
  const kinds = (path, text) => findKillSites(path, text).map((site) => site.kind);
  assert.deepEqual(kinds('a.ts', `const k = ${PK};`), ['process-kill-value']);
  assert.deepEqual(kinds('a.ts', `const { ${'kill'} } = ${'process'};`), ['process-kill-value']);
  assert.deepEqual(kinds('a.ts', `host.${'kill'}(host.pid, signal);`), ['target-kill']);
  assert.deepEqual(kinds('a.ts', `spawnSync('/bin/sh', ['-c', '${SHELL_KILL}']);`), ['shell-kill']);
  assert.deepEqual(kinds('a.ts', `const body = \`#!/bin/sh\n${['kill', '-9', '$$'].join(' ')}\n\`;`), ['shell-kill']);
  assert.deepEqual(kinds('a.mjs', `execFile('/bin/${'kill'}', ['-9', pid]);`), ['kill-program']);
  assert.deepEqual(kinds('a.ts', `${GROUP_GUARD}(leader, 'SIGKILL');`), ['guarded']);
  assert.deepEqual(kinds('x.rs', 'unsafe { libc::killpg(group, libc::SIGKILL) };'), ['rust-kill']);
  assert.deepEqual(kinds('x.rs', 'unsafe { libc::kill(pid, 0) };'), [], 'a probe');
  assert.deepEqual(kinds('x.rs', `Command::new("${'kill'}").arg(pid);`), ['kill-program']);
  assert.deepEqual(kinds('x.rs', 'let _ = signal_group_of(leader, Signal::Kill);'), ['guarded']);
  assert.deepEqual(kinds('x.rs', 'let _ = child.kill();'), []);
  assert.deepEqual(kinds('scripts/stop.sh', `${'kill'} -TERM "$pid"`), ['shell-kill']);
  assert.deepEqual(kinds('scripts/stop.sh', `# ${'kill'} -TERM "$pid"`), []);
});

test('stopping by name fails, listed or not', () => {
  const path = 'scripts/clean.mjs';
  const text = `spawnSync('${BY_NAME}', ['-f', 'node']);\n`;
  const { problems } = scan({ [path]: text }, [{ path, code: BY_NAME, reason: 'a reason that is long enough' }]);
  assert.ok(problems.some((problem) => /stops processes by name/u.test(problem)));
});

test('this repository’s tree: every site is listed with its reason, and every listed site is there', () => {
  const { problems, sites } = checkKills({ root: ROOT });
  assert.deepEqual(problems, []);
  assert.ok(sites.length > 0);
});
