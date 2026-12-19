import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, posix, relative, sep } from 'node:path';
import { test } from 'node:test';
import * as ts from 'typescript/unstable/ast';
import { createVirtualFileSystem } from 'typescript/unstable/fs';
import { API as TypeScriptAPI } from 'typescript/unstable/sync';

/*
 * `AiKeys` is the only reader of an AI key (design 2026-11-06-workspaces WS20.4, §5.3). The guard is on the slot, not on a
 * helper's name: nothing else may pass `provider-key` or `judge-key` to `readLiveGenerations`. Read from the syntax tree of
 * every source file, so a comment or a string cannot satisfy it, and a call written another way cannot get round it: any
 * mention of the method that is not a plain call is a finding of its own.
 *
 * Every call is classified by its file and by what it asks for, so the count has to balance. Before this guard there were
 * 14 calls and 1 definition: 10 key readers and 4 discards. `AiKeys` took 8 of those readers into 3, which leaves 9 calls,
 * and `linearKey` is the tenth.
 *
 * The same goes for a Linear connection's key (WS20.4): only the function `linearKey` may pass `linear-key`, and it passes
 * nothing else but an app connection's tokens, `linear-app` (design 2026-11-26-linear-app-connect D5), which only it may
 * pass too: one call of each, so 11 calls in all.
 *
 * Three ways round this a review measured (keys review, finding 8), each held below: a file allowed one slot reading
 * another, so a reader's `owner` is held as well as its purpose; another caller of `copyForJudgeSetup`, which gives any
 * provider's key to whoever asks, with no workspace; and a reader this scan did not read, by a computed name or in a `.mts`
 * file. These are future accidents a guard can see, not a boundary: `const f = s[name]; f()` is not flagged, as nearly 300
 * reads in this source look the same with no type to tell them apart.
 */

const SOURCE = join(import.meta.dirname, '../src');
const ROOT = '/guard';
const CONFIG = `${ROOT}/tsconfig.json`;

/** The slots an AI key is kept in. */
const AI_KEY_PURPOSES: ReadonlySet<string> = new Set(['provider-key', 'judge-key']);

/** A Linear connection's slots — its key, or its Linear app's tokens — and the one function that may read them. */
const LINEAR_KEY_PURPOSE = 'linear-key';
const LINEAR_APP_PURPOSE = 'linear-app';
const LINEAR_PURPOSES: ReadonlySet<string> = new Set([LINEAR_KEY_PURPOSE, LINEAR_APP_PURPOSE]);
const LINEAR_KEY_READER = { file: 'runtime/linear-connections.ts', within: 'linearKey' } as const;

/** The owner a reader's call names, as `Call.owner` says it, when it may name only one. */
const OLD_LINEAR_SLOT = 'provider:linear';

/** Who may pass one of those slots, why, and the one owner they may ask for, when they may ask for only one. */
const KEY_READERS: Readonly<Record<string, { readonly why: string; readonly owner?: string }>> = {
  'runtime/ai-keys.ts': { why: 'the one reader of an AI key' },
  // Until Task 4.7: Linear's key is no AI account, and `linearKey` replaces these two.
  'runtime/linear-dispatcher.ts': { why: "Linear's key, for one delivery", owner: OLD_LINEAR_SLOT },
  'runtime/linear-integration.ts': { why: "Linear's key, to read what it sees", owner: OLD_LINEAR_SLOT },
};

/** The guard's one named exception's method: any provider's key, with no workspace. Only this file may call it. */
const COPY = 'copyForJudgeSetup';
const COPY_CALLER = 'runtime/b3-secret-control.ts';

/** Calls through a computed name in this source, each by its file and name: no secret store is either of them. */
const COMPUTED_CALLS: readonly string[] = [
  'domain/describe-brief.ts: PLACEHOLDERS[slot]',
  'runtime/laya/tar.ts: source[Symbol.asyncIterator]',
];

/**
 * Calls that read a slot that is not an AI key, each by its file and what its `owner` names. `object-secret-readiness.ts`
 * is the one whose purpose is a variable, because it checks any object's slots: it only asks whether a generation exists,
 * and keeps nothing it reads.
 */
const DISCARDS: readonly { readonly file: string; readonly owner: string | null; readonly purpose: string | null }[] = [
  { file: 'runtime/owner.ts', owner: 'target', purpose: null },
  { file: 'runtime/owner.ts', owner: 'subscriber', purpose: null },
  { file: 'runtime/sse-server.ts', owner: null, purpose: 'sse-bearer' },
  { file: 'runtime/object-secret-readiness.ts', owner: null, purpose: null },
];

interface Call {
  readonly file: string;
  /** The purpose when it is written as a string, else null. */
  readonly purpose: string | null;
  /**
   * The owner's `kind` when it is an object literal saying so; `provider:<id>` when it is `providerSecretOwner` of a literal,
   * and `provider:?` of anything else; otherwise null.
   */
  readonly owner: string | null;
  /** The function declaration it is written in, when it is in one. */
  readonly within: string | null;
}

interface Scan {
  readonly calls: readonly Call[];
  /** Any reference to the method other than calling it: a way of calling it no scan of calls would see. */
  readonly stray: readonly string[];
  readonly definitions: readonly string[];
  /** The file of each call of `copyForJudgeSetup`. */
  readonly copies: readonly string[];
  /** Each call through a computed name, as `<file>: <the callee>`. Such a call can be any method, this one included. */
  readonly computed: readonly string[];
}

function parsed(files: readonly { readonly path: string; readonly text: string }[]) {
  const api = new TypeScriptAPI({
    fs: createVirtualFileSystem({
      [CONFIG]: JSON.stringify({
        compilerOptions: { noLib: true, noResolve: true },
        files: files.map((file) => file.path),
      }),
      ...Object.fromEntries(files.map((file) => [posix.join(ROOT, file.path), file.text])),
    }),
  });
  try {
    const snapshot = api.updateSnapshot({ openProjects: [CONFIG] });
    try {
      const project = snapshot.getProject(CONFIG);
      assert.ok(project);
      assert.deepEqual(project.program.getSyntacticDiagnostics(), [], 'the audit reads valid syntax');
      return files.map((file) => {
        const tree = project.program.getSourceFile(posix.join(ROOT, file.path));
        assert.ok(tree);
        return { path: file.path, tree };
      });
    } finally {
      snapshot.dispose();
    }
  } finally {
    api.close();
  }
}

const METHOD = 'readLiveGenerations';

function propertyOf(object: ts.ObjectLiteralExpression, name: string): ts.Node | undefined {
  for (const property of object.properties) {
    if (ts.isPropertyAssignment(property) && ts.isIdentifier(property.name) && property.name.text === name)
      return property.initializer;
    if (ts.isShorthandPropertyAssignment(property) && ts.isIdentifier(property.name) && property.name.text === name)
      return property.name;
  }
  return undefined;
}

function literal(node: ts.Node | undefined): string | null {
  return node !== undefined && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    ? node.text
    : null;
}

/** What a reader's `owner` says, as `Call.owner` keeps it. */
function ownerSaid(owner: ts.Node | undefined): string | null {
  if (owner === undefined) return null;
  if (ts.isObjectLiteralExpression(owner)) return literal(propertyOf(owner, 'kind'));
  if (
    ts.isCallExpression(owner) &&
    ts.isIdentifier(owner.expression) &&
    owner.expression.text === 'providerSecretOwner'
  )
    return `provider:${literal(owner.arguments[0]) ?? '?'}`;
  return null;
}

/** What this set of files does with `readLiveGenerations`, by syntax. Comments, strings and types mean nothing here. */
function scan(files: readonly { readonly path: string; readonly text: string }[]): Scan {
  const calls: Call[] = [];
  const stray: string[] = [];
  const definitions: string[] = [];
  const copies: string[] = [];
  const computed: string[] = [];
  const texts = new Map(files.map(({ path, text }) => [path, text]));
  for (const { path, tree } of parsed(files)) {
    let within: string | null = null;
    const visit = (node: ts.Node): void => {
      if (ts.isTypeNode(node) || ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
      if (ts.isFunctionDeclaration(node)) {
        const outer = within;
        within = node.name?.text ?? null;
        node.forEachChild(visit);
        within = outer;
        return;
      }
      if (
        ts.isCallExpression(node) &&
        ts.isElementAccessExpression(node.expression) &&
        literal(node.expression.argumentExpression) === null
      ) {
        const { pos, end } = node.expression;
        computed.push(`${path}: ${(texts.get(path) ?? '').slice(pos, end).trim()}`);
      }
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        if (node.expression.name.text === COPY) {
          copies.push(path);
          visit(node.expression.expression);
          for (const each of node.arguments) visit(each);
          return;
        }
        if (node.expression.name.text === METHOD) {
          const [argument] = node.arguments;
          const object = argument !== undefined && ts.isObjectLiteralExpression(argument) ? argument : null;
          calls.push({
            file: path,
            purpose: object === null ? null : literal(propertyOf(object, 'purpose')),
            owner: object === null ? null : ownerSaid(propertyOf(object, 'owner')),
            within,
          });
          // The call's own name is accounted for: visit what it is called on and its arguments.
          visit(node.expression.expression);
          for (const each of node.arguments) visit(each);
          return;
        }
      }
      if (ts.isMethodDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === METHOD) {
        definitions.push(path);
        node.forEachChild(visit);
        return;
      }
      // Its own definition is not a way of reaching it.
      if (ts.isMethodDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === COPY) {
        node.forEachChild(visit);
        return;
      }
      for (const held of [METHOD, COPY]) {
        if (ts.isPropertyAccessExpression(node) && node.name.text === held)
          stray.push(`${path}: a reference to ${held}`);
        if (ts.isElementAccessExpression(node) && literal(node.argumentExpression) === held)
          stray.push(`${path}: an element access of ${held}`);
        if (ts.isBindingElement(node)) {
          const named = node.propertyName ?? node.name;
          if (named !== undefined && ts.isIdentifier(named) && named.text === held)
            stray.push(`${path}: ${held} destructured`);
        }
        if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === held)
          stray.push(`${path}: ${held} re-exposed`);
        if (ts.isShorthandPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === held)
          stray.push(`${path}: ${held} re-exposed`);
      }
      node.forEachChild(visit);
    };
    visit(tree);
  }
  return { calls, stray, definitions, copies, computed };
}

/** Every finding the guard makes of a scan: empty is clean. */
function findings(result: Scan): string[] {
  const problems: string[] = [...result.stray];
  for (const file of result.copies)
    if (file !== COPY_CALLER) problems.push(`${file} calls ${COPY}: only B3SecretControl may`);
  for (const call of result.computed)
    if (!COMPUTED_CALLS.includes(call)) problems.push(`${call}: a call through a computed name`);
  for (const call of result.calls) {
    if (call.file === LINEAR_KEY_READER.file) {
      if (call.purpose === null || !LINEAR_PURPOSES.has(call.purpose))
        problems.push(`${call.file} reads ${call.purpose}: it reads only linear-key and linear-app`);
      else if (call.within !== LINEAR_KEY_READER.within)
        problems.push(`${call.file} reads ${call.purpose} outside linearKey`);
      continue;
    }
    if (call.purpose !== null && LINEAR_PURPOSES.has(call.purpose)) {
      problems.push(`${call.file} reads ${call.purpose}: only linearKey may`);
      continue;
    }
    const allowed = Object.hasOwn(KEY_READERS, call.file) ? KEY_READERS[call.file]?.owner : undefined;
    if (allowed !== undefined && call.owner !== allowed) {
      problems.push(`${call.file} reads ${call.owner ?? 'an owner this guard cannot read'}: it reads only ${allowed}`);
      continue;
    }
    if (Object.hasOwn(KEY_READERS, call.file) && (call.purpose === null || !AI_KEY_PURPOSES.has(call.purpose))) {
      problems.push(`${call.file} reads a slot this guard has not classified`);
      continue;
    }
    const known =
      Object.hasOwn(KEY_READERS, call.file) ||
      DISCARDS.some(
        (discard) =>
          discard.file === call.file &&
          discard.owner === call.owner &&
          discard.purpose === call.purpose &&
          !(call.purpose !== null && AI_KEY_PURPOSES.has(call.purpose)),
      );
    if (!known) {
      problems.push(
        call.purpose !== null && AI_KEY_PURPOSES.has(call.purpose)
          ? `${call.file} reads ${call.purpose}: only AiKeys may`
          : `${call.file} reads a slot this guard has not classified`,
      );
    }
  }
  return problems;
}

async function sourceFiles(
  source: string = SOURCE,
): Promise<readonly { readonly path: string; readonly text: string }[]> {
  const found: { path: string; text: string }[] = [];
  const walk = async (folder: string): Promise<void> => {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const at = join(folder, entry.name);
      if (entry.isDirectory()) await walk(at);
      else if (/\.[cm]?ts$/u.test(entry.name))
        found.push({ path: relative(source, at).split(sep).join('/'), text: await readFile(at, 'utf8') });
    }
  };
  await walk(source);
  return found;
}

const sources = await sourceFiles();
const real = scan(sources);

test('only AiKeys passes provider-key or judge-key to readLiveGenerations', () => {
  assert.deepEqual(findings(real), []);
  const readingKeys = real.calls.filter((call) => call.purpose !== null && AI_KEY_PURPOSES.has(call.purpose));
  assert.deepEqual(
    [...new Set(readingKeys.map(({ file }) => file))].sort(),
    ['runtime/ai-keys.ts', 'runtime/linear-dispatcher.ts', 'runtime/linear-integration.ts'],
    'every reader of a key slot is named',
  );
  // A control: a search that finds nothing would pass the checks above.
  assert.ok(sources.some((file) => file.path === 'runtime/ai-keys.ts'));
  assert.equal(readingKeys.filter(({ file }) => file === 'runtime/ai-keys.ts').length, 3, 'provider, judge, a copy');
});

test('only linearKey passes linear-key or linear-app to readLiveGenerations', () => {
  assert.deepEqual(
    real.calls.filter(({ purpose }) => purpose !== null && LINEAR_PURPOSES.has(purpose)),
    [
      { ...LINEAR_KEY_READER, purpose: LINEAR_KEY_PURPOSE, owner: null },
      { ...LINEAR_KEY_READER, purpose: LINEAR_APP_PURPOSE, owner: null },
    ],
  );
});

test('the sweep balances: 11 calls and 1 definition, 7 key readers and 4 discards, each classified by file', () => {
  assert.equal(real.calls.length, 11);
  assert.deepEqual(real.definitions, ['store/event-secrets.ts']);
  const keyReaders = real.calls.filter(({ file }) => Object.hasOwn(KEY_READERS, file));
  assert.equal(keyReaders.length, 5);
  assert.equal(real.calls.filter(({ file }) => file === LINEAR_KEY_READER.file).length, 2);
  const discards = real.calls.filter(
    ({ file }) => !Object.hasOwn(KEY_READERS, file) && file !== LINEAR_KEY_READER.file,
  );
  assert.equal(discards.length, DISCARDS.length);
  for (const discard of DISCARDS) {
    assert.equal(
      discards.filter(
        ({ file, owner, purpose }) => file === discard.file && owner === discard.owner && purpose === discard.purpose,
      ).length,
      1,
      JSON.stringify(discard),
    );
  }
  // A plain text search must agree, or the scan is missing a way of writing the call.
  const mentions = sources.flatMap(({ text }) => text.match(/\.readLiveGenerations\(/gu) ?? []);
  assert.equal(mentions.length, real.calls.length);
  const secrets = sources.find(({ path }) => path === 'store/event-secrets.ts');
  assert.match(secrets?.text ?? '', /readLiveGenerations\(/u, 'the definition is where it is said to be');
});

const FIXTURE = (body: string) => [{ path: 'runtime/second-reader.ts', text: body }];

test('the guard fires: a second reader of a provider key', () => {
  const found = findings(
    scan(
      FIXTURE(
        "export const read = (s: any, c: any) => s.readLiveGenerations({ owner: {}, purpose: 'provider-key', cipher: c });",
      ),
    ),
  );
  assert.deepEqual(found, ['runtime/second-reader.ts reads provider-key: only AiKeys may']);
});

test('the guard fires: a second reader of a judge key, in a file allowed something else', () => {
  const found = findings(
    scan([
      {
        path: 'runtime/owner.ts',
        text: "export const read = (s: any, c: any) => s.readLiveGenerations({ owner: { kind: 'target' }, purpose: 'judge-key', cipher: c });",
      },
    ]),
  );
  assert.deepEqual(found, ['runtime/owner.ts reads judge-key: only AiKeys may']);
});

test('the guard fires: a second reader of a Linear connection’s key, anywhere', () => {
  const body = (purpose: string, wrap = (call: string) => `export const read = (s: any, c: any) => ${call};`) =>
    wrap(`s.readLiveGenerations({ owner: {}, purpose: '${purpose}', cipher: c })`);
  assert.deepEqual(findings(scan(FIXTURE(body('linear-key')))), [
    'runtime/second-reader.ts reads linear-key: only linearKey may',
  ]);
  // A file allowed to read another key, and the file linearKey is in, outside it.
  assert.deepEqual(findings(scan([{ path: 'runtime/ai-keys.ts', text: body('linear-key') }])), [
    'runtime/ai-keys.ts reads linear-key: only linearKey may',
  ]);
  assert.deepEqual(findings(scan([{ path: 'runtime/linear-connections.ts', text: body('linear-key') }])), [
    'runtime/linear-connections.ts reads linear-key outside linearKey',
  ]);
  const inFunction = (name: string, purpose: string) =>
    body(purpose, (call) => `export function ${name}(s: any, c: any) { return ${call}; }`);
  assert.deepEqual(
    findings(scan([{ path: 'runtime/linear-connections.ts', text: inFunction('somethingElse', 'linear-key') }])),
    ['runtime/linear-connections.ts reads linear-key outside linearKey'],
  );
  assert.deepEqual(
    findings(scan([{ path: 'runtime/linear-connections.ts', text: inFunction('linearKey', 'provider-key') }])),
    ['runtime/linear-connections.ts reads provider-key: it reads only linear-key and linear-app'],
  );
  assert.deepEqual(
    findings(scan([{ path: 'runtime/linear-connections.ts', text: inFunction('linearKey', 'linear-key') }])),
    [],
  );
  // An app connection's tokens (design 2026-11-26-linear-app-connect D5): linearKey's alone too.
  assert.deepEqual(findings(scan(FIXTURE(body('linear-app')))), [
    'runtime/second-reader.ts reads linear-app: only linearKey may',
  ]);
  assert.deepEqual(findings(scan([{ path: 'runtime/linear-dispatcher.ts', text: body('linear-app') }])), [
    'runtime/linear-dispatcher.ts reads linear-app: only linearKey may',
  ]);
  assert.deepEqual(
    findings(scan([{ path: 'runtime/linear-connections.ts', text: inFunction('renewLinearApp', 'linear-app') }])),
    ['runtime/linear-connections.ts reads linear-app outside linearKey'],
  );
  assert.deepEqual(
    findings(scan([{ path: 'runtime/linear-connections.ts', text: inFunction('linearKey', 'linear-app') }])),
    [],
  );
});

test('the guard fires: a purpose in a variable, or an argument that is not a literal', () => {
  const variable = findings(
    scan(
      FIXTURE(
        'export const read = (s: any, purpose: any, c: any) => s.readLiveGenerations({ owner: {}, purpose, cipher: c });',
      ),
    ),
  );
  assert.deepEqual(variable, ['runtime/second-reader.ts reads a slot this guard has not classified']);
  const whole = findings(scan(FIXTURE('export const read = (s: any, args: any) => s.readLiveGenerations(args);')));
  assert.deepEqual(whole, ['runtime/second-reader.ts reads a slot this guard has not classified']);
});

test('the guard fires: the method taken away to be called under another name', () => {
  for (const body of [
    'export const read = (s: any) => { const f = s.readLiveGenerations; return f; };',
    "export const read = (s: any) => s['readLiveGenerations'];",
    'export const read = (s: any) => { const { readLiveGenerations: f } = s; return f; };',
    'export const read = (s: any) => { const { readLiveGenerations } = s; return readLiveGenerations; };',
  ]) {
    assert.ok(findings(scan(FIXTURE(body))).length > 0, body);
  }
});

test('a reader named for one owner reads that owner, and nothing else', () => {
  assert.deepEqual(
    real.calls
      .filter(({ file }) => KEY_READERS[file]?.owner !== undefined)
      .map(({ file, owner }) => [file, owner])
      .sort(),
    [
      ['runtime/linear-dispatcher.ts', OLD_LINEAR_SLOT],
      ['runtime/linear-integration.ts', OLD_LINEAR_SLOT],
    ],
  );
  const reading = (owner: string, purpose = 'provider-key') =>
    `export const read = (s: any, c: any) => s.readLiveGenerations({ owner: ${owner}, purpose: '${purpose}', cipher: c });`;
  for (const file of ['runtime/linear-integration.ts', 'runtime/linear-dispatcher.ts']) {
    assert.deepEqual(findings(scan([{ path: file, text: reading("providerSecretOwner('linear')") }])), [], file);
    assert.deepEqual(
      findings(scan([{ path: file, text: reading("providerSecretOwner('openrouter')") }])),
      [`${file} reads provider:openrouter: it reads only ${OLD_LINEAR_SLOT}`],
      file,
    );
    assert.deepEqual(
      findings(scan([{ path: file, text: reading('providerSecretOwner(which)') }])),
      [`${file} reads provider:?: it reads only ${OLD_LINEAR_SLOT}`],
      file,
    );
    assert.deepEqual(
      findings(scan([{ path: file, text: reading('someone') }])),
      [`${file} reads an owner this guard cannot read: it reads only ${OLD_LINEAR_SLOT}`],
      file,
    );
    // Its one owner, with another slot.
    assert.deepEqual(
      findings(scan([{ path: file, text: reading("providerSecretOwner('linear')", 'judge-key') }])),
      [],
      `${file}: the purpose is the other check's`,
    );
  }
  // A reader with no one owner still reads only key slots.
  assert.deepEqual(findings(scan([{ path: 'runtime/ai-keys.ts', text: reading('owner', 'sse-bearer') }])), [
    'runtime/ai-keys.ts reads a slot this guard has not classified',
  ]);
});

test('only B3SecretControl calls copyForJudgeSetup, in the two places it does', () => {
  assert.deepEqual(real.copies, [COPY_CALLER, COPY_CALLER], 'the judge’s copy, and adoption’s read of the old slot');
  assert.deepEqual(
    findings(scan([{ path: COPY_CALLER, text: 'export const a = (k: any) => k.copyForJudgeSetup({});' }])),
    [],
  );
  assert.deepEqual(
    findings(scan(FIXTURE("export const a = (k: any) => k.copyForJudgeSetup({ provider: 'anthropic' });"))),
    ['runtime/second-reader.ts calls copyForJudgeSetup: only B3SecretControl may'],
  );
  for (const body of [
    'export const a = (k: any) => { const f = k.copyForJudgeSetup; return f; };',
    "export const a = (k: any) => k['copyForJudgeSetup'];",
    'export const a = (k: any) => { const { copyForJudgeSetup: f } = k; return f; };',
    'export const a = (copyForJudgeSetup: any) => ({ copyForJudgeSetup });',
  ])
    assert.ok(findings(scan(FIXTURE(body))).length > 0, body);
  // Its own definition is no call, and a type names none.
  assert.deepEqual(
    findings(
      scan(
        FIXTURE(
          "export class K { copyForJudgeSetup() { return null; } }\nexport type P = Pick<K, 'copyForJudgeSetup'>;",
        ),
      ),
    ),
    [],
  );
});

test('a call through a computed name is flagged: it can be any method, and no scan of names would see it', () => {
  assert.deepEqual(real.computed, COMPUTED_CALLS, 'each one in this source, by name, so a new one is looked at');
  const built =
    'const word = ["readLive", "Generations"].join("");\nexport const a = (s: any, owner: any, c: any) => s[word]({ owner, purpose: "x", cipher: c });';
  assert.deepEqual(findings(scan(FIXTURE(built))), [
    'runtime/second-reader.ts: s[word]: a call through a computed name',
  ]);
  assert.deepEqual(
    findings(scan([{ path: 'domain/describe-brief.ts', text: 'export const a = (P: any, s: any) => P[s]();' }])),
    ['domain/describe-brief.ts: P[s]: a call through a computed name'],
  );
  // A read of an array or a record is no such call: nearly 300 in this source.
  assert.deepEqual(findings(scan(FIXTURE('export const a = (r: any, k: any) => r[k];'))), []);
  // A literal name is already the other checks'.
  assert.deepEqual(findings(scan(FIXTURE("export const a = (r: any) => r['anything']();"))), []);
});

test('a reader in a .mts or .cts file is read like any other', async () => {
  for (const path of ['runtime/second-reader.mts', 'runtime/second-reader.cts'])
    assert.deepEqual(
      findings(
        scan([
          {
            path,
            text: "export const read = (s: any, c: any) => s.readLiveGenerations({ owner: {}, purpose: 'provider-key', cipher: c });",
          },
        ]),
      ),
      [`${path} reads provider-key: only AiKeys may`],
    );
  // And the walk reaches them: the one the real source goes through, on a folder of this test's own.
  const folder = await mkdtemp(join(tmpdir(), 'aev-guard-'));
  try {
    for (const name of ['plain.ts', 'module.mts', 'common.cts', 'data.json']) await writeFile(join(folder, name), '');
    assert.deepEqual((await sourceFiles(folder)).map(({ path }) => path).sort(), [
      'common.cts',
      'module.mts',
      'plain.ts',
    ]);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('words in a comment or a string are not a call, and a type names none', () => {
  const body = [
    "// s.readLiveGenerations({ purpose: 'provider-key' })",
    'export const words = "s.readLiveGenerations({ purpose: \'provider-key\' })";',
    "export type T = Pick<{ readLiveGenerations(): void }, 'readLiveGenerations'>;",
  ].join('\n');
  const result = scan(FIXTURE(body));
  assert.deepEqual(result.calls, []);
  assert.deepEqual(findings(result), []);
});
