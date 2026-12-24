import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ORIGIN_CALLERS, originProblems, originUses } from './helpers/desktop-origin-callers.mjs';
import { codeFiles, usesOf } from './helpers/origin-callers.mjs';

/*
 * What each app may do is one table, and it is all of it (0.39.0, #126): every place in the source that asks which app
 * started a command has its line in `desktop-origin-callers.mjs`, and takes Session Board's app exactly where the line
 * says so. Each package's `desktop-origin-callers.test.ts` runs the commands as each app would start them.
 */

const ROOT = fileURLToPath(new URL('../', import.meta.url));

test('every caller of the origin check is in the table, and takes the apps its line says', () => {
  assert.deepEqual(originProblems(originUses(usesOf)), []);
});

test("Session Board's app may only answer an approval the person was shown", () => {
  assert.deepEqual(
    ORIGIN_CALLERS.filter((row) => row.sessionBoard === 'yes').map((row) => [row.file.split('/')[1], row.runs]),
    [
      ...['core', 'gmail', 'slack', 'resend'].map((folder) => [
        folder,
        [
          ['approve', 'ap_00000000000000000000000000', '--app-show'],
          ['approve', 'ap_00000000000000000000000000', '--app-answer', '0'.repeat(64)],
        ],
      ]),
      ...['workflow', 'collection'].map((word) => [
        'events-daemon',
        [[word, 'approve', 'ap_00000000000000000000000000', '--digest', '0'.repeat(64)]],
      ]),
    ],
  );
});

test('only core’s check asks codesign who signed the app that started a command', () => {
  // A check of its own, beside `desktopAppOrigin`, would be a caller no table sees.
  const own = codeFiles().filter((file) => readFileSync(file, 'utf8').includes('com.crissmoldovan.session-board'));
  assert.deepEqual(
    own.map((file) => file.slice(ROOT.length).replaceAll('\\', '/')),
    ['packages/core/src/desktop-origin.ts'],
  );
});

test('a caller written later fails until it has its line, however it takes the check', () => {
  const root = mkdtempSync(join(tmpdir(), 'origin-callers-'));
  try {
    const folder = join(root, 'packages', 'later', 'src');
    mkdirSync(folder, { recursive: true });
    const found = (text) => {
      writeFileSync(join(folder, 'later.ts'), text);
      return originProblems(originUses(usesOf, root), []);
    };
    const said = (line, within, check, what = '') =>
      `not in the table: packages/later/src/later.ts:${line} (${within}, ${check}${what === '' ? '' : `, ${what}`})`;
    // Called, handed on as a value, renamed where it is imported, loaded by its name, and through a check of the CLIs'.
    assert.deepEqual(
      found(
        "import { desktopAppOrigin } from '@agentcomms/core';\nexport const later = async () => desktopAppOrigin({});",
      ),
      [said(2, 'later', 'desktopAppOrigin')],
    );
    assert.deepEqual(
      found('export function later(deps) {\n  return ask({ origin: deps.origin ?? desktopAppOrigin });\n}'),
      [said(2, 'later', 'desktopAppOrigin')],
    );
    assert.deepEqual(found("import { desktopAppOrigin as who } from '@agentcomms/core';\nexport const later = who;"), [
      said(1, '(the file)', 'desktopAppOrigin'),
    ]);
    assert.deepEqual(found("const later = lazy(() => import('@agentcomms/core'), 'desktopAppOrigin');"), [
      said(1, '(the file)', 'desktopAppOrigin'),
    ]);
    assert.deepEqual(found("async function run() {\n  await personSetupOrigin('send everything again');\n}"), [
      said(2, 'run', 'personSetupOrigin', 'send everything again'),
    ]);
    // Named only in a comment, a string or a type: not a caller.
    assert.deepEqual(
      found(
        "// desktopAppOrigin()\nimport type { desktopAppOrigin } from 'x';\nexport const later = 'the desktopAppOrigin';",
      ),
      [],
    );
    // In the table with one answer, and written with the other.
    const row = { file: 'packages/later/src/later.ts', within: 'later', check: 'desktopAppOrigin', what: '' };
    writeFileSync(join(folder, 'later.ts'), 'const later = () => desktopAppOrigin({ acceptSessionBoard: true });');
    const uses = originUses(usesOf, root);
    assert.match(originProblems(uses, [{ ...row, sessionBoard: 'no' }])[0], /^takes Session Board's app, and the/u);
    assert.deepEqual(originProblems(uses, [{ ...row, sessionBoard: 'yes' }]), []);
    assert.match(
      originProblems(uses, [{ ...row, sessionBoard: 'yes', uses: 2 }])[0],
      /^2 in the table, 1 in the source/u,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
