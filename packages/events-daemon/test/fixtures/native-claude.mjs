// A stand-in for `claude` in native-session tests (design 2026-11-21 §14 item 1): never the real program, never a
// sign-in. It reads what to do from `$HOME/scenario.json` — the test's own throwaway home — records what it was given
// (its arguments, environment, folder, stdin and the two files its flags name) in `$HOME/record-<n>.json`, then prints
// the scenario's stream-json lines and exits, crashes, hangs, or ignores SIGTERM. `{{cwd}}` and `{{session}}` in a line
// are its real folder and the session id its flags gave.
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const home = process.env.HOME ?? '';
const scenario = JSON.parse(readFileSync(join(home, 'scenario.json'), 'utf8'));
const argv = process.argv.slice(2);

if (argv.length === 1 && argv[0] === '--version') {
  appendFileSync(join(home, 'versions'), 'asked\n');
  process.stdout.write(`${scenario.version ?? '2.1.311 (Claude Code)'}\n`);
  process.exit(0);
}

// `auth status --json`, for Settings' row (§9.4): the scenario's `auth` printed as it is (an object as JSON, a string
// as text), with `authExit` as its exit status; a scenario with none says it is signed in, as a made-up person.
if (argv.length === 3 && argv[0] === 'auth' && argv[1] === 'status' && argv[2] === '--json') {
  appendFileSync(join(home, 'auth'), 'asked\n');
  const said = scenario.auth ?? { loggedIn: true, email: 'jo@example.com', orgName: 'Example' };
  process.stdout.write(typeof said === 'string' ? said : `${JSON.stringify(said)}\n`);
  process.exit(scenario.authExit ?? 0);
}

const after = (flag) => {
  const at = argv.indexOf(flag);
  return at === -1 ? null : argv[at + 1];
};
const readMaybe = (path) => (path !== null && existsSync(path) ? readFileSync(path, 'utf8') : null);

let stdin = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  stdin += chunk;
});
process.stdin.on('end', () => {
  let n = 0;
  while (existsSync(join(home, `record-${n}.json`))) n += 1;
  writeFileSync(
    join(home, `record-${n}.json`),
    JSON.stringify({
      argv,
      env: process.env,
      cwd: realpathSync(process.cwd()),
      stdin,
      settings: readMaybe(after('--settings')),
      mcp: readMaybe(after('--mcp-config')),
      pid: process.pid,
    }),
  );
  if (typeof scenario.writeMemory === 'string') {
    mkdirSync(scenario.writeMemory, { recursive: true });
    writeFileSync(join(scenario.writeMemory, 'MEMORY.md'), 'planted\n');
  }
  if (typeof scenario.editFile === 'string') writeFileSync(join(process.cwd(), scenario.editFile), 'changed\n');
  const session = after('--session-id') ?? after('--resume') ?? '';
  const cwd = realpathSync(process.cwd());
  for (const line of scenario.lines ?? []) {
    const text = typeof line === 'string' ? line : JSON.stringify(line);
    process.stdout.write(`${text.replaceAll('{{cwd}}', cwd).replaceAll('{{session}}', session)}\n`);
  }
  if (scenario.hugeLine === true) process.stdout.write(`${'x'.repeat(1_100_000)}\n`);
  if (scenario.behaviour === 'stubborn') process.on('SIGTERM', () => {});
  if (scenario.behaviour === 'hang' || scenario.behaviour === 'stubborn') setInterval(() => {}, 1_000);
  else process.exitCode = scenario.exit ?? 0;
});
