import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { tempDir } from './helpers/temp.ts';

/*
 * The desktop app runs `agentcomms` once for each read. Every run loaded every command's code — the update machinery,
 * Search, the organisation profiles, every operation — before its arguments were read, `--version` too. The version
 * is now answered by the entry before the program is loaded, and each command loads what its action calls.
 */

const run = promisify(execFile);
const PACKAGE = fileURLToPath(new URL('..', import.meta.url));
const CLI = join(PACKAGE, 'src', 'cli.ts');
const BUILT = join(PACKAGE, 'dist', 'cli.mjs');
const SEAL = new URL('../../../test/helpers/loopback-seal-preload.mjs', import.meta.url).href;
const WINDOWS_SKIP = process.platform === 'win32' && 'the load hook is read as POSIX paths here';
/** Each run of the CLI may take this long on a loaded Mac; a test bounds its runs by it. */
const CHILD_TIMEOUT_MS = 60_000;

/** Every file a run of the CLI loaded, as a path: a load hook in its process writes each one down. */
async function loaded(args: readonly string[], cli = CLI): Promise<readonly string[]> {
  const root = tempDir('comms-lazy-');
  const trace = join(root, 'loaded.txt');
  const hook = join(root, 'hook.mjs');
  await writeFile(
    hook,
    `import { appendFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
registerHooks({
  load(url, context, nextLoad) {
    if (url.startsWith('file:')) appendFileSync(${JSON.stringify(trace)}, url + '\\n');
    return nextLoad(url, context);
  },
});
`,
  );
  // A home of its own and every folder pinned under it, as the app pins them: no command here reads the person's.
  const folders = { config: join(root, 'config'), state: join(root, 'state'), data: join(root, 'data') };
  for (const folder of Object.values(folders)) await mkdir(folder, { recursive: true });
  const env = {
    ...process.env,
    HOME: root,
    USERPROFILE: root,
    AGENT_COMMS_CONFIG_DIR: folders.config,
    AGENT_COMMS_STATE_DIR: folders.state,
    AGENT_COMMS_DATA_DIR: folders.data,
    AGENT_COMMS_UPDATE_CHECK: 'off',
    NO_COLOR: '1',
  };
  const pins = [
    '--json',
    '--config-dir',
    folders.config,
    '--state-dir',
    folders.state,
    '--data-dir',
    folders.data,
    '--secrets-dir',
    join(root, 'secrets'),
  ];
  const words = args.length === 1 && args[0] === '--version' ? args : [...args, ...pins];
  const flags = ['--import', SEAL, '--import', pathToFileURL(hook).href, '--experimental-strip-types'];
  // A read that finds nothing exits with its own code; what it loaded on the way is what is asked here.
  await run(process.execPath, [...flags, '--disable-warning=ExperimentalWarning', cli, ...words], { env }).catch(
    (error: { readonly code?: unknown }) => {
      if (typeof error.code !== 'number') throw error;
    },
  );
  const urls = (await readFile(trace, 'utf8')).trim().split('\n');
  return [...new Set(urls)].map((url) => fileURLToPath(url));
}

/** A path inside this package, with forward slashes; anything outside it, as it is. */
const own = (path: string): string =>
  path.startsWith(PACKAGE) ? relative(PACKAGE, path).split(sep).join('/') : path.split(sep).join('/');

/**
 * What a built run loaded, as the source it was built from: each of the package's own chunks stands for the modules
 * its bundler marked in it (`//#region <path>`), and anything outside `dist/` — another package — as it is.
 */
async function builtSources(files: readonly string[]): Promise<readonly string[]> {
  const sources: string[] = [];
  for (const file of files) {
    if (!file.startsWith('dist/')) {
      sources.push(file);
      continue;
    }
    for (const [, region] of (await readFile(join(PACKAGE, file), 'utf8')).matchAll(/^\/\/#region (.+)$/gmu))
      sources.push(region as string);
  }
  return sources;
}

/**
 * What none of these reads needs: a channel's package or the event service's, the MCP SDK and core's MCP server and
 * gateways, the keychain, the update check and its provenance (sigstore), the change gate, and Search's commands.
 */
const HEAVY = [
  /\/packages\/(?:gmail|gmail-mcp|slack|resend|whatsapp|events|events-daemon)\//u,
  /\/@modelcontextprotocol\//u,
  /\/@sigstore\//u,
  /\/@napi-rs\/keyring/u,
  /^src\/mcp\//u,
  /^src\/gateway\/(?:serve|describe)\.ts$/u,
  /^src\/update-(?:check|gate|provenance|background|rollback)\.ts$/u,
  /^src\/operations\/update/u,
  /^src\/release-(?:declarations|facts|tarball|first-seen)\.ts$/u,
  /^src\/(?:change-flow|connection-command)\.ts$/u,
  /^src\/search\/command\.ts$/u,
];

/**
 * The reads the desktop app makes, each with the operation its command calls. `approvals list` is the one whose
 * operation shares its module (`maintenance.ts`) with `doctor`, and so loads the operations `doctor` imports too.
 */
const READS = [
  [['approvals', 'list', '--state', 'pending'], 'src/operations/maintenance.ts'],
  [['standing', 'list'], 'src/operations/standing.ts'],
  [['org', 'list'], 'src/operations/organisations.ts'],
  [['workspaces', 'list'], 'src/operations/tenants.ts'],
  [['account', 'names'], 'src/operations/account-names.ts'],
  [['taking'], 'src/operations/taking.ts'],
  [['activity', 'items', '--since', '0'], 'src/operations/activity.ts'],
] as const;

function assertLean(files: readonly string[], args: readonly string[], operation: string): void {
  const words = args.join(' ');
  // The trace is read, not assumed: the program was loaded, and the command's own operation with it.
  assert.ok(files.includes('src/cli-program.ts'), `${words} loads the program`);
  assert.ok(files.includes(operation), `${words} loads ${operation}`);
  for (const heavy of HEAVY)
    assert.deepEqual(
      files.filter((file) => heavy.test(file)),
      [],
      `${words} loads nothing ${heavy} matches`,
    );
  if (operation !== 'src/operations/maintenance.ts')
    assert.deepEqual(
      files.filter((file) => file.startsWith('src/operations/') && file !== operation),
      [],
      `${words} loads no operation but its own`,
    );
}

test('agentcomms --version answers before its program, or any other module, is loaded', {
  skip: WINDOWS_SKIP,
  timeout: CHILD_TIMEOUT_MS,
}, async () => {
  const files = (await loaded(['--version'])).map(own);
  assert.deepEqual([...files].sort(), ['package.json', 'src/cli.ts', 'src/version.ts']);
});

test('agentcomms reads load their own operation, and no channel, MCP server, keychain, update or change code', {
  skip: WINDOWS_SKIP,
  timeout: READS.length * CHILD_TIMEOUT_MS,
}, async () => {
  for (const [args, operation] of READS) assertLean((await loaded(args)).map(own), args, operation);
});

// The app runs the build, not the source: a bundler that put the program back into the entry, or a command's
// operation into a chunk every command loads, would lose all of the above without a source test noticing.
test('the built agentcomms answers --version from its own two files, and its reads load nothing heavy', {
  skip: WINDOWS_SKIP || (!existsSync(BUILT) && 'core has not been built here'),
  timeout: (READS.length + 1) * CHILD_TIMEOUT_MS,
}, async () => {
  const version = (await loaded(['--version'], BUILT)).map(own);
  assert.equal(version.length, 2, `the built --version loads its entry and one chunk: ${version.join(', ')}`);
  assert.ok(version.includes('dist/cli.mjs'), 'the built --version runs the built entry');
  assert.deepEqual(await builtSources(version.filter((file) => file !== 'dist/cli.mjs')), ['src/version.ts']);
  for (const [args, operation] of READS) {
    assertLean(await builtSources((await loaded(args, BUILT)).map(own)), args, operation);
  }
});
