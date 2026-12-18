#!/usr/bin/env node
import { VERSION } from './version.ts';

const argv = process.argv.slice(2);
// The version, as the program answers it — the sole argument — but before the program is loaded: the desktop app asks
// it often, and the program's commands bring in what they run, which the version needs none of.
if (argv.length === 1 && (argv[0] === '--version' || argv[0] === '-V')) {
  process.stdout.write(`${VERSION}\n`);
  process.exitCode = 0;
} else {
  const { run } = await import('./cli/program.ts');
  process.exitCode = await run(argv);
}
