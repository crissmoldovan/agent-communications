#!/usr/bin/env node
/**
 * `pnpm verify:kills`: every signal this repository sends, found and accounted for (the owner's rule, 2026-11-27,
 * after another project's test sent `kill -KILL -1` on the owner's Mac and ended every process there).
 *
 * It reads every file Git knows of — tracked, or new and not ignored — in TypeScript, JavaScript, Rust and shell, and
 * finds each place that can send a signal:
 *
 * - `process.kill(…)`, or `process.kill` taken as a value;
 * - `.kill(target, …)` on anything with a target argument (a `ChildProcess`'s own `.kill(signal)`, which can only
 *   signal the child it started, is not one);
 * - a shell's `kill` in a string or a script;
 * - a `kill` program spawned;
 * - Rust's `libc::kill`, `libc::killpg`, `nix`'s `kill`, and `Command::new("kill")`.
 *
 * - a call of the guarded kill itself: core's `signalProcess`, `signalGroupOf` and `signalChildGroup`
 *   (`packages/core/src/kill.ts`), and the desktop app's `signal_process` and `signal_group_of` (`kill_guard.rs`).
 *   Every kill goes through these, and each call is still listed: the owner's one exception for a test's own group
 *   holds only at a site the scan lists.
 *
 * `kill(pid, 0)` and `killpg(group, 0)` send nothing and only ask whether a process is there: not counted. Every site
 * must be listed in `scripts/kill-sites.json` with its reason, and every listed site must still be there. Stopping by
 * name (`pkill`, `killall`) is refused wherever it appears outside a comment, listed or not.
 *
 * `--list` prints every site found, listed or not.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const ALLOWLIST = 'scripts/kill-sites.json';

const SCRIPT = /\.(?:[cm]?[jt]sx?)$/u;
/** Stopping by name, spelt so this file's own source never matches it. */
const BY_NAME = new RegExp(`\\b(?:p${'kill'}|${'kill'}all)\\b`, 'u');
/** The guard's own module: its definitions, and its one raw send, which `kill-sites.json` lists. */
const GUARD_MODULES = new Set(['packages/core/src/kill.ts', 'apps/desktop/src-tauri/src/kill_guard.rs']);
const RUST = /\.rs$/u;
const SHELL = /(?:\.sh$|^\.githooks\/[^/.]+$)/u;

/** The arguments of a call whose `(` is at `open` in `text`, as written, or null when it does not close. */
function argumentsAt(text, open) {
  let depth = 0;
  let quote = null;
  for (let at = open; at < text.length; at += 1) {
    const char = text[at];
    if (quote !== null) {
      if (char === '\\') at += 1;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"' || char === '`') quote = char;
    else if (char === '(' || char === '[' || char === '{') depth += 1;
    else if (char === ')' || char === ']' || char === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(open + 1, at);
    }
  }
  return null;
}

/** `args` split at its top-level commas. */
function splitArguments(args) {
  const parts = [];
  let depth = 0;
  let quote = null;
  let start = 0;
  for (let at = 0; at < args.length; at += 1) {
    const char = args[at];
    if (quote !== null) {
      if (char === '\\') at += 1;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"' || char === '`') quote = char;
    else if (char === '(' || char === '[' || char === '{') depth += 1;
    else if (char === ')' || char === ']' || char === '}') depth -= 1;
    else if (char === ',' && depth === 0) {
      parts.push(args.slice(start, at).trim());
      start = at + 1;
    }
  }
  const last = args.slice(start).trim();
  if (last !== '') parts.push(last);
  return parts;
}

/** A line that is only a comment: never a site. */
function commentOnly(line, kind) {
  const trimmed = line.trim();
  if (kind === 'shell') return trimmed.startsWith('#');
  return trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*');
}

/** The text from `index` on, with the next lines, so a call split over lines is read whole. */
function from(lines, index, column) {
  return [lines[index].slice(column), ...lines.slice(index + 1, index + 8)].join('\n');
}

/**
 * Every site in one file's `text` that can send a signal: `{ line, kind, text }`, `text` the line trimmed. `kind` is
 * `process-kill`, `process-kill-value`, `target-kill`, `shell-kill`, `kill-program`, `rust-kill`, `guarded` or `by-name`.
 */
export function findKillSites(path, text) {
  const kind = RUST.test(path) ? 'rust' : SHELL.test(path) ? 'shell' : SCRIPT.test(path) ? 'script' : null;
  if (kind === null) return [];
  const lines = text.split('\n');
  const found = [];
  const add = (index, what) => found.push({ line: index + 1, kind: what, text: lines[index].trim() });
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!/kill|signal_?[pPgGcC]/u.test(line) || commentOnly(line, kind)) continue;
    if (BY_NAME.test(line)) add(index, 'by-name');
    if (!GUARD_MODULES.has(path)) {
      const guarded =
        kind === 'rust'
          ? /(?<!fn\s)\b(?:signal_process|signal_group_of)\s*\(/u
          : /(?<!function\s)\b(?:signalProcess|signalGroupOf|signalChildGroup)\s*\(/u;
      if (guarded.test(line)) add(index, 'guarded');
    }
    if (kind === 'shell') {
      if (/(?:^|[;&|(]\s*|\s)kill\s+\S/u.test(line.replace(/#.*$/u, ''))) add(index, 'shell-kill');
      continue;
    }
    if (kind === 'rust') {
      for (const match of line.matchAll(/\b(?:libc::kill|libc::killpg|signal::kill|signal::killpg)\s*\(/gu)) {
        const args = argumentsAt(from(lines, index, 0), (match.index ?? 0) + match[0].length - 1);
        const parts = args === null ? [] : splitArguments(args);
        if (parts.length === 2 && parts[1] === '0') continue;
        add(index, 'rust-kill');
      }
      if (/Command::new\(\s*"(?:\/bin\/|\/usr\/bin\/)?kill"/u.test(line)) add(index, 'kill-program');
      if (/"[^"]*\bkill\s+(?:-|\$|[0-9])[^"]*"/u.test(line)) add(index, 'shell-kill');
      continue;
    }
    for (const match of line.matchAll(/\bprocess\.kill\b/gu)) {
      const after = line.slice((match.index ?? 0) + match[0].length);
      if (!/^\s*\(/u.test(after)) {
        add(index, 'process-kill-value');
        continue;
      }
      const open = (match.index ?? 0) + match[0].length + after.indexOf('(');
      const args = argumentsAt(from(lines, index, 0), open);
      const parts = args === null ? [] : splitArguments(args);
      // Signal 0 sends nothing: it asks whether the process is there.
      if (parts.length === 2 && parts[1] === '0') continue;
      add(index, 'process-kill');
    }
    for (const match of line.matchAll(/(?<!\bprocess)\.kill\s*\(/gu)) {
      const args = argumentsAt(from(lines, index, 0), (match.index ?? 0) + match[0].length - 1);
      // A `ChildProcess`'s own `.kill()` or `.kill(signal)`: it signals the child it holds, and nothing once it exits.
      if (args !== null && splitArguments(args).length >= 2) add(index, 'target-kill');
    }
    if (/\{[^}]*\bkill\b[^}]*\}\s*=\s*process\b/u.test(line)) add(index, 'process-kill-value');
    if (
      /\b(?:spawn|spawnSync|execFile|execFileSync|exec|execSync)\s*\(\s*['"`](?:\/bin\/|\/usr\/bin\/)?kill['"`]/u.test(
        line,
      )
    )
      add(index, 'kill-program');
    // A shell's `kill` in a string on this line, or on a line of its own inside a multi-line template.
    if (/(['"`])(?:(?!\1).)*\bkill\s+(?:-|\$|[0-9]|"|%)/u.test(line) || /^\s*kill\s+(?:-|\$|[0-9]|"|%)/u.test(line))
      add(index, 'shell-kill');
  }
  return found;
}

/** Every file Git knows of under `root`, tracked or new and not ignored, that the scan reads. */
export function sourceFiles(root) {
  const listed = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return [...new Set(listed.split('\0').filter((path) => path !== ''))]
    .filter((path) => SCRIPT.test(path) || RUST.test(path) || SHELL.test(path))
    .sort();
}

/** The allowlist as read from `root`: `{ sites: [{ path, code, reason, count? }] }`. */
export function readAllowlist(root) {
  return JSON.parse(readFileSync(join(root, ALLOWLIST), 'utf8'));
}

/**
 * Scans `files` under `root` against `allowlist`. Gives back every site found, each with the entry that lists it (or
 * none), and the problems: a site no entry lists, a stopping by name, an entry with no reason, and an entry whose
 * count of sites is not the one it says.
 */
export function checkKills({ root, files = sourceFiles(root), allowlist = readAllowlist(root), read } = {}) {
  const readText = read ?? ((path) => readFileSync(join(root, path), 'utf8'));
  const entries = (allowlist.sites ?? []).map((entry) => ({ ...entry, matched: 0 }));
  const problems = [];
  const sites = [];
  for (const entry of entries) {
    if (typeof entry.path !== 'string' || typeof entry.code !== 'string' || entry.code.trim() === '')
      problems.push(`${ALLOWLIST}: an entry names no path or code: ${JSON.stringify(entry)}`);
    if (typeof entry.reason !== 'string' || entry.reason.trim().length < 12)
      problems.push(`${ALLOWLIST}: ${entry.path}: "${entry.code}" gives no reason`);
  }
  for (const path of files) {
    let text;
    try {
      text = readText(path);
    } catch {
      continue;
    }
    for (const site of findKillSites(path, text)) {
      const entry =
        site.kind === 'by-name'
          ? undefined
          : entries.find((candidate) => candidate.path === path && site.text.includes(candidate.code));
      if (entry !== undefined) entry.matched += 1;
      sites.push({ path, ...site, listed: entry === undefined ? null : entry.reason });
      if (site.kind === 'by-name') problems.push(`${path}:${site.line}: stops processes by name: never — ${site.text}`);
      else if (entry === undefined)
        problems.push(`${path}:${site.line}: ${site.kind} is not listed in ${ALLOWLIST} — ${site.text}`);
    }
  }
  for (const entry of entries) {
    const count = entry.count ?? 1;
    if (entry.matched !== count)
      problems.push(
        `${ALLOWLIST}: ${entry.path}: "${entry.code}" is listed for ${count} site(s) and matches ${entry.matched}`,
      );
  }
  return { sites, problems };
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { sites, problems } = checkKills({ root: ROOT });
  if (process.argv.includes('--list'))
    for (const site of sites)
      console.log(
        `${site.path}:${site.line} ${site.kind} ${site.listed === null ? 'UNLISTED' : 'listed'} — ${site.text}`,
      );
  if (problems.length > 0) {
    for (const problem of problems) console.error(`::error::${problem}`);
    console.error(`kill scan: ${problems.length} problem(s) in ${sites.length} site(s)`);
    process.exit(1);
  }
  console.log(`kill scan: ${sites.length} site(s), each listed in ${ALLOWLIST} with its reason`);
}
