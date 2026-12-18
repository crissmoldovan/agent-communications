import assert from 'node:assert/strict';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { desktopLayaCommands } from '../scripts/verify-events-phase-e2-tests.mjs';
import { tempDir } from './helpers/temp-dir.mjs';

/*
 * E2's `desktop-two-laya-calls` rule read the calls' names: a Laya call in the app's Rust named outside `EventsJudge…`,
 * `JudgeModelRemove` building `judge model remove`, passed it (tried 2026-11-07). The rule now reads what the app's
 * production Rust builds too, and these try that reading on copies of the app's Rust sources.
 */

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const RUST = 'apps/desktop/src-tauri/src';

/** From 0.37.0 the window also turns Laya on, through judge setup's attested path (screens rework §8). */
const THE_THREE = [
  'apps/desktop/src-tauri/src/allowlist.rs: judge kind disable laya',
  'apps/desktop/src-tauri/src/allowlist.rs: judge model status',
  'apps/desktop/src-tauri/src/allowlist.rs: judge setup laya',
  'apps/desktop/src-tauri/src/terminal.rs: judge kind enable laya',
];

/** The app's Rust sources in a folder of their own, with `file` changed by `edit`. */
async function withEdit(file, edit) {
  const root = await tempDir('e2-desktop-laya-');
  cpSync(join(ROOT, RUST), join(root, RUST), { recursive: true });
  const path = join(root, RUST, file);
  writeFileSync(path, edit(readFileSync(path, 'utf8')));
  return root;
}

/** `added`, put after `anchor`, which must be there once. */
function after(source, anchor, added) {
  assert.equal(source.split(anchor).length, 2, `the source has ${JSON.stringify(anchor)} once`);
  return source.replace(anchor, `${anchor}${added}`);
}

/** `added`, as production code just above the file's test module. */
function aboveTests(source, added) {
  const tests = /^#\[cfg\(test\)\]\nmod tests \{/m;
  assert.match(source, tests, 'the source has its test module');
  return source.replace(tests, (module) => `${added}\n\n${module}`);
}

test('the app builds four Laya commands: status, disable and judge setup from the window, and enable at the terminal', () => {
  assert.deepEqual(desktopLayaCommands(ROOT), THE_THREE);
});

test('a Laya call under another name is found by what it builds, however the words are written', async () => {
  const thirds = [
    {
      // The edit the names alone passed: a variant, and its words.
      file: 'allowlist.rs',
      edit: (source) =>
        after(
          after(source, '    JudgesList {},\n', '    JudgeModelRemove {},\n'),
          '            Call::JudgesList {} => events(&["judges", "list"]),\n',
          '            Call::JudgeModelRemove {} => events(&["judge", "model", "remove"]),\n',
        ),
      found: 'apps/desktop/src-tauri/src/allowlist.rs: judge model remove',
    },
    {
      file: 'terminal.rs',
      edit: (source) =>
        aboveTests(
          source,
          'fn third() -> Vec<String> {\n    vec!["judge".to_string(), "model".to_string(), "remove".to_string()]\n}',
        ),
      found: 'apps/desktop/src-tauri/src/terminal.rs: judge model remove',
    },
    {
      // Turning Laya on from the window, which only the terminal may.
      file: 'allowlist.rs',
      edit: (source) =>
        aboveTests(source, 'fn third() -> Vec<String> {\n    events(&["judge", "kind", "enable", "laya"])\n}'),
      found: 'apps/desktop/src-tauri/src/allowlist.rs: judge kind enable laya',
    },
    {
      file: 'search.rs',
      edit: (source) =>
        aboveTests(source, 'fn third(word: &str) -> Vec<String> {\n    events(&["judge", "model", word])\n}'),
      found: 'apps/desktop/src-tauri/src/search.rs: judge model ?',
    },
    {
      file: 'tenants.rs',
      edit: (source) => aboveTests(source, 'const KIND: &str = "laya";'),
      found: 'apps/desktop/src-tauri/src/tenants.rs: "laya" outside a judge command',
    },
  ];
  for (const { file, edit, found } of thirds) {
    const commands = desktopLayaCommands(await withEdit(file, edit));
    assert.ok(commands.includes(found), `${found}: ${commands.join('; ')}`);
    assert.notDeepEqual(commands, THE_THREE);
  }
});

test('a Laya command in a comment, a sentence or the test module is no call, and a quote character hides none', async () => {
  const root = await withEdit('allowlist.rs', (source) =>
    [
      // Before the real commands: a `"` read as a string's start would hide them.
      "const QUOTE: char = '\"';",
      '// events(&["judge", "model", "remove"]) is not built here',
      '/* nor events(&["judge", "kind", "enable", "laya"]) */',
      'const NOTE: &str = "run judge model remove at your terminal";',
      source,
      '    #[test]',
      '    fn later() { let _ = ["judge", "model", "remove"]; }',
    ].join('\n'),
  );
  assert.deepEqual(desktopLayaCommands(root), THE_THREE);
});
