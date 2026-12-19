import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';

/*
 * The desktop app runs `agent-events` once for each read. Every command loaded every operation, the MCP server, the
 * owner's runtime and the four channel packages before its arguments were read, `--version` too: seconds on a busy
 * Mac. The version is now answered before the program is loaded, and each command loads what its action calls.
 */

const run = promisify(execFile);
const PACKAGE = fileURLToPath(new URL('..', import.meta.url));
const CLI = join(PACKAGE, 'src', 'cli.ts');
const BUILT = join(PACKAGE, 'dist', 'cli.mjs');
const SEAL = new URL('../../../test/helpers/loopback-seal-preload.mjs', import.meta.url).href;
/** Each run of the CLI may take this long on a loaded Mac; a test bounds its runs by it. */
const CHILD_TIMEOUT_MS = 60_000;

/** Every file a run of the CLI loaded, as a path: a load hook in its process writes each one down. */
async function loaded(args: readonly string[], cli = CLI): Promise<readonly string[]> {
  const root = await shortTempDir('aev-lazy-');
  try {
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
    // A home of its own and every folder pinned under it: no command here reads the person's.
    const env = {
      ...process.env,
      HOME: root,
      USERPROFILE: root,
      AGENT_COMMS_CONFIG_DIR: join(root, 'config'),
      AGENT_COMMS_STATE_DIR: join(root, 'state'),
      AGENT_COMMS_DATA_DIR: join(root, 'data'),
      AGENT_COMMS_UPDATE_CHECK: 'off',
      NO_COLOR: '1',
    };
    const flags = ['--import', SEAL, '--import', pathToFileURL(hook).href, '--experimental-strip-types'];
    // A read with no event service running exits with its own code; what it loaded on the way is what is asked here.
    await run(process.execPath, [...flags, '--disable-warning=ExperimentalWarning', cli, ...args], { env }).catch(
      (error: { readonly code?: unknown }) => {
        if (typeof error.code !== 'number') throw error;
      },
    );
    const urls = (await readFile(trace, 'utf8')).trim().split('\n');
    return [...new Set(urls)].map((url) => fileURLToPath(url));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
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

/** What no read command needs: a channel's package, the MCP server and its SDK, the owner, the sources, Laya's runtime. */
const HEAVY = [
  /\/packages\/(?:gmail|slack|resend|whatsapp)\//u,
  /\/@modelcontextprotocol\//u,
  /^src\/mcp\/server\.ts$/u,
  /^src\/runtime\/owner\.ts$/u,
  /^src\/sources\//u,
  /^src\/runtime\/laya\/(?:manager|worker-supervisor|fetcher|model-downloader|runtime-installer)\.ts$/u,
];

/** The reads the desktop app makes most, each with the operation its action calls. */
const READS = [
  [['judge', 'routes', '--json'], 'src/operations/judges.ts'],
  [['judges', 'list', '--json'], 'src/operations/judges.ts'],
  [['ai', 'list', '--json'], 'src/operations/ai-accounts.ts'],
  [['workflows', 'list', '--json'], 'src/operations/rules.ts'],
  [['queue', 'counts', '--json'], 'src/operations/queue.ts'],
] as const;

function assertNothingHeavy(files: readonly string[], words: string): void {
  for (const heavy of HEAVY)
    assert.deepEqual(
      files.filter((file) => heavy.test(file)),
      [],
      `${words} loads nothing ${heavy} matches`,
    );
}

test('agent-events --version answers before its program, or any other package, is loaded', {
  skip: WINDOWS_SKIP,
  timeout: CHILD_TIMEOUT_MS,
}, async () => {
  const files = (await loaded(['--version'])).map(own);
  assert.deepEqual([...files].sort(), ['package.json', 'src/cli.ts', 'src/version.ts']);
});

test('agent-events help and its read commands load no channel, MCP server, owner, source or Laya runtime', {
  skip: WINDOWS_SKIP,
  timeout: (READS.length + 1) * CHILD_TIMEOUT_MS,
}, async () => {
  for (const [args, operation] of [[['--help'], undefined], ...READS] as const) {
    const files = (await loaded(args)).map(own);
    const words = args.join(' ');
    // The trace is read, not assumed: the program was loaded, and the command's own operation with it.
    assert.ok(files.includes('src/cli/program.ts'), `${words} loads the program`);
    if (operation !== undefined) assert.ok(files.includes(operation), `${words} loads ${operation}`);
    else
      assert.deepEqual(
        files.filter((file) => file.startsWith('src/operations/') && !file.startsWith('src/operations/b3-')),
        [],
        'help loads no operation but the B3 contract, which renders an approval preview',
      );
    assertNothingHeavy(files, words);
  }
});

// The app runs the build, not the source: a bundler that put the program back into the entry, or a command's
// operation into a chunk every command loads, would lose all of the above without a source test noticing.
test('the built agent-events answers --version from its own two files, and its reads load nothing heavy', {
  skip: WINDOWS_SKIP || (!existsSync(BUILT) && 'the daemon has not been built here'),
  timeout: (READS.length + 1) * CHILD_TIMEOUT_MS,
}, async () => {
  const version = (await loaded(['--version'], BUILT)).map(own);
  assert.equal(version.length, 2, `the built --version loads its entry and one chunk: ${version.join(', ')}`);
  assert.ok(version.includes('dist/cli.mjs'), 'the built --version runs the built entry');
  assert.deepEqual(await builtSources(version.filter((file) => file !== 'dist/cli.mjs')), ['src/version.ts']);
  for (const [args, operation] of READS) {
    const sources = await builtSources((await loaded(args, BUILT)).map(own));
    const words = `built ${args.join(' ')}`;
    assert.ok(sources.includes('src/cli/program.ts'), `${words} loads the program`);
    assert.ok(sources.includes(operation), `${words} loads ${operation}`);
    assertNothingHeavy(sources, words);
  }
});
