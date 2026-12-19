import { fileURLToPath, pathToFileURL } from 'node:url';

/*
 * Core's CLI started as a child process, as the CLI tests start it (2026-11-21). The test preload guards a process only
 * when it is on that process's own command line (`ownPreload` reads `process.execArgv`, which no environment variable
 * writes), so a child started with the type-stripping flags alone ran outside the keychain guard: `doctor` there wrote,
 * read and deleted a probe item in the person's real login Keychain. Started with these flags, a child that would reach
 * the system keychain is refused before it does, and fails at its exit; and each child's throwaway home keeps its
 * secrets in the file store, so none means to.
 */

/** The test preload, as `--import` takes it: a file URL, which Windows needs too. */
export const TEST_PRELOAD: string = pathToFileURL(
  fileURLToPath(new URL('../../../../test/helpers/loopback-seal-preload.mjs', import.meta.url)),
).href;

/** What a test starts core's CLI with: the test preload, then type stripping (on by default only from Node 22.18). */
export const CHILD_NODE_FLAGS: readonly string[] = Object.freeze([
  '--import',
  TEST_PRELOAD,
  '--experimental-strip-types',
  '--disable-warning=ExperimentalWarning',
]);
