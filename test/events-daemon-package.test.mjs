import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PACKAGE_DIR = join(ROOT, 'packages', 'events-daemon');

test('PKG-B1-b: the local event daemon is a released service with its declared runtime boundaries', () => {
  assert.ok(existsSync(PACKAGE_DIR), 'packages/events-daemon is the Task 4 service package');
  const manifest = JSON.parse(readFileSync(join(PACKAGE_DIR, 'package.json'), 'utf8'));

  assert.equal(manifest.name, '@agentcomms/events-daemon');
  assert.equal(manifest.private, undefined);
  assert.equal(manifest.engines.node, '>=22.16.0', 'the floor where Node SQLite is complete (plan amendment B1-F)');
  assert.deepEqual(manifest.bin, { 'agent-events': './dist/cli.mjs' });
  assert.deepEqual(manifest.agentcommsPackage, {
    kind: 'service',
    binary: 'agent-events',
    server: {
      defaultName: 'events',
      entry: 'src/mcp/server.ts',
      factory: 'createEventsMcpServer',
    },
    operations: 'src/operations',
    skills: {
      prefix: 'agentcomms-',
      contract: 'skills/_shared/contract-events.md',
    },
  });
  assert.equal(manifest.agentcommsRelease, undefined, 'released from 0.16.0: the daemon is no longer held');
  assert.deepEqual(manifest.dependencies, {
    '@agentcomms/core': 'workspace:*',
    '@agentcomms/events': 'workspace:*',
    '@agentcomms/gmail': 'workspace:*',
    '@agentcomms/resend': 'workspace:*',
    '@agentcomms/slack': 'workspace:*',
    '@agentcomms/whatsapp': 'workspace:*',
  });
  assert.deepEqual(manifest.files, [
    'dist',
    // The Describe skills, a plugin the event service ships (0.37 round 4 §3.3).
    'describe-plugin',
    'laya-enablement-disclosures.json',
    'laya-manifest.json',
    'laya-runtime.json',
    'README.md',
    'LICENSE',
    'THIRD_PARTY_LICENSES',
  ]);
  assert.doesNotMatch(
    JSON.stringify({ ...manifest.dependencies, ...manifest.optionalDependencies }),
    /(?:better-sqlite3|sqlite3|node-sqlite3)/,
    'the service uses Node SQLite rather than a native dependency',
  );
  const statusSource = readFileSync(join(PACKAGE_DIR, 'src', 'operations', 'status.ts'), 'utf8');
  assert.match(
    statusSource,
    /requireSupportedNode\(\)|loadSqlite\(\)/,
    'status refuses a Node below the floor by name',
  );
  const databaseSource = readFileSync(join(PACKAGE_DIR, 'src', 'store', 'database.ts'), 'utf8');
  assert.match(databaseSource, /loadSqlite\(\)/, 'the owner opens its database through the floor-checked loader');
  const loader = readFileSync(join(PACKAGE_DIR, 'src', 'runtime', 'sqlite.ts'), 'utf8');
  assert.match(loader, /await import\('node:sqlite'\)/, 'the one runtime import of Node SQLite is the lazy loader');
  assert.match(loader, /export const MIN_NODE = '22\.16\.0';/, 'the loader checks the floor engines states');
});

test('PKG-B2: the packed events-daemon consumer check is preloaded with the loopback seal', () => {
  const verifier = readFileSync(join(ROOT, 'scripts', 'verify-package.mjs'), 'utf8');
  assert.match(
    verifier,
    /manifest\.name === '@agentcomms\/events-daemon'.*loopback-seal-preload\.mjs/s,
    'only the network-capable daemon consumer receives the copied preload',
  );
  assert.match(
    verifier,
    /\['--import', '\.\/loopback-seal-preload\.mjs', 'consumer-check\.mjs'\]/,
    'the daemon consumer starts under the copied seal before it imports the package',
  );
});

test('PKG-B1-b: nothing but the lazy loader imports Node SQLite at runtime, so an older Node is refused, not crashed', () => {
  // A value import anywhere in the bundle would load before `--help` runs: Node 22.12 has no unflagged module.
  const offenders = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (
        entry.name.endsWith('.ts') &&
        /^import (?!type\b)[^;]*from 'node:sqlite'/m.test(readFileSync(path, 'utf8'))
      ) {
        offenders.push(path);
      }
    }
  };
  walk(join(PACKAGE_DIR, 'src'));
  assert.deepEqual(offenders, []);
});

test('PKG-B1-b: no bundle carries a native binary, and the service keeps its workspace dependencies installed, not inlined', () => {
  // A `.node` file inlined into a bundle is one platform's binary shipped to every platform: the daemon briefly
  // carried the macOS arm64 keychain binary this way when it bundled core and Gmail whole.
  const natives = [];
  for (const name of readdirSync(join(ROOT, 'packages'))) {
    const dist = join(ROOT, 'packages', name, 'dist');
    if (!existsSync(dist)) continue;
    const walk = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (entry.name.endsWith('.node')) natives.push(path);
      }
    };
    walk(dist);
  }
  assert.deepEqual(natives, []);
  const config = readFileSync(join(PACKAGE_DIR, 'tsdown.config.ts'), 'utf8');
  const manifest = JSON.parse(readFileSync(join(PACKAGE_DIR, 'package.json'), 'utf8'));
  const external = /external: \[([^\]]*)\]/.exec(config)?.[1] ?? '';
  for (const dependency of [...Object.keys(manifest.dependencies), '@napi-rs/keyring']) {
    assert.match(external, new RegExp(`'${dependency.replace('/', '\\/')}'`), `${dependency} stays external`);
  }
});

test('PKG-B1-b: the built daemon imports nothing at runtime but Node, its declared dependencies and the optional keychain', () => {
  // A bare import the bundle leaves behind must be installed for the consumer. `zod` once resolved only through a stale
  // workspace link: a clean install left it unresolved, the bundle kept it external, and the packed daemon's MCP server
  // would have failed to load. Third-party code is bundled; only the declared runtime dependencies stay external.
  const manifest = JSON.parse(readFileSync(join(PACKAGE_DIR, 'package.json'), 'utf8'));
  const allowed = new Set([...Object.keys(manifest.dependencies ?? {}), '@napi-rs/keyring']);
  const dist = join(PACKAGE_DIR, 'dist');
  assert.ok(existsSync(dist), 'the daemon is built before its package checks');
  const stray = new Set();
  for (const name of readdirSync(dist)) {
    if (!/\.(m?js)$/.test(name)) continue;
    // Documentation the bundled SDKs carry (an `import … from 'ajv/…'` example in a JSDoc block) is not an import.
    const source = readFileSync(join(dist, name), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    // A specifier holds no whitespace. Without that, `"from" in event) { … "` read as one: the word ending a string, then
    // the code up to the next quote.
    for (const match of source.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["']([^"'./\s][^"'\s]*)["']/g)) {
      const specifier = match[1];
      if (specifier.startsWith('node:')) continue;
      const bare = specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0];
      if (!allowed.has(bare)) stray.add(`${name}: ${specifier}`);
    }
  }
  assert.deepEqual([...stray].sort(), [], 'every other package is bundled');
});

test('PKG-E2: the published daemon installs no Laya or ONNX package, and the private runtime is never released', async () => {
  // E2 Task 10's release audit, over this checkout: the daemon's declared dependencies and everything they install,
  // read from the lockfile through each workspace package it links; and both release lists.
  const { auditLayaPackages, daemonDependencyClosure } = await import('../scripts/laya-release-gate.mjs');
  const { PACKAGES, PUBLISHABLE } = await import('../scripts/packages.mjs');
  await auditLayaPackages({ root: ROOT, publishable: [...PUBLISHABLE], packages: [...PACKAGES] });
  const closure = daemonDependencyClosure(readFileSync(join(ROOT, 'pnpm-lock.yaml'), 'utf8'));
  for (const name of ['@receptron/laya', 'onnxruntime-node', 'onnxruntime-common', '@huggingface/tokenizers']) {
    assert.equal(closure.includes(name), false, `the published daemon would install ${name}`);
  }
  assert.equal(PUBLISHABLE.includes('events-laya-runtime'), false);
  assert.equal(PACKAGES.includes('events-laya-runtime'), false);
});
