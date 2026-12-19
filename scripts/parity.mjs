#!/usr/bin/env node
/**
 * CLI and MCP parity, checked against `capabilities.json`.
 *
 * The owner's rule (docs/superpowers/specs/2026-09-25-cli-mcp-parity-design.md): everything can be done both ways,
 * from a terminal and from a chat. A command with no tool, or a tool with no command, is a defect. The table says, for
 * every capability, which command and which tool provide it, and which operation both of them run; this checks the
 * table against both registries as they are read from the product (`registries.mjs`), in both directions, and against
 * what each row's command and tool actually call when they are run (`operations.mjs`), on every run.
 *
 *   node scripts/parity.mjs            # the table covers everything that exists, names nothing that does not, and
 *                                      # every row's command and tool reach the operation it names
 *   node scripts/parity.mjs --strict   # …and nothing is still pending — what a release has to pass
 *
 * Every run also starts the gateway an app starts for one MCP connection, with every part, from source, and holds what
 * it lists to the union of what each part lists on its own (single-server design §8.3, §10: `checkGateway`).
 *
 * Names alone were not enough: swapping two rows' tools (`gmail.search` with `gmail.trash`) passed, because both
 * sides of each row still existed. That is how the channels' `mcp install` shipped without the approval its paired
 * tool required. Design §7 asks for more — the two sides of a row are the same operation — and `checkOperations` is
 * that rule.
 *
 * `test/parity.test.mjs` runs the same check inside `pnpm test`, and mutation-tests every rule below.
 */
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { REGISTRY } from './channels.mjs';
import { DRIVERS, driveOperations, namedOperations, operationNames, resolveOperation } from './operations.mjs';
import { deriveRegistries, ROOT, SURFACES, scratchEnv, serverTools } from './registries.mjs';

export const TABLE = join(ROOT, 'capabilities.json');

/**
 * What a row's `status` may be.
 *
 * - `both`: the command and the tool are the same capability.
 * - `exception`: one side, on purpose, with the `reason` inline — so an asymmetry is visible in review rather than
 *   implied by a row that is missing.
 * - `pending`: one side, until the `phase` of the design that adds the other lands. A release allows none.
 */
export const STATUSES = Object.freeze(['both', 'pending', 'exception']);

/** The design's phases that add a surface; P1 is core machinery with no command or tool of its own. */
export const PHASES = Object.freeze(['P2', 'P3', 'P4', 'P5', 'P6']);

/** A service's declaration can choose its operations directory; channels keep the established convention. */
const operationsPath = (pkg) => `packages/${pkg}/${DRIVERS[pkg]?.operations ?? 'src/operations'}`;

/**
 * Every field a row may carry.
 *
 * - `operation`: what a `both` row's command and tool both run — the name of a function exported from
 *   `packages/<package>/src/operations/` (or the core's, which a channel's `mcp install` runs), or a list of them for
 *   a command made of several. Checked by running both sides: see `checkOperations`.
 * - `via`: operations other rows name that a side passes through before this row's — `setup` reads the state
 *   (`setupState`, row `gmail.setup`) before it starts a sign-in. Without it, reaching another row's operation first
 *   fails the row.
 * - `after`: operations a side goes on to after this row's, each with why — `{ "showWorkspace": "reads back what it
 *   changed, to say so" }`. From the row's operation on, a side reaches nothing else.
 * - `argv`, `args`: what the check runs the command and the tool with, when the smallest call they accept does not
 *   reach the operation — `--finish <flowId>` for the half of `inbox add` that finishes a sign-in.
 * - `expect`: argument values the operation must receive from both sides, by the name of its parameter, or a path into
 *   one — `{ "wanted": "read" }`, `{ "request.channel": "gmail" }`; `null` is "not given". What tells apart rows that
 *   run one operation: see `checkOperations`.
 * - `unchecked`: instead of `operation`, why this row's two sides are not checked — where a reviewer reads it.
 */
const FIELDS = new Set([
  'id',
  'package',
  'cli',
  'mcp',
  'status',
  'phase',
  'reason',
  'operation',
  'via',
  'after',
  'argv',
  'args',
  'expect',
  'unchecked',
]);

/** The fields that describe what a row's two sides run, which only a row with two sides can have. */
const OPERATION_FIELDS = Object.freeze(['operation', 'via', 'after', 'argv', 'args', 'expect', 'unchecked']);

/**
 * Phase B3 turns the daemon's CLI-only entries into checked exceptions: each human command still reaches exactly one
 * owner operation. Other packages retain their already-shipped, deliberately asymmetric rows (notably the Gmail
 * approval-form probe, which is MCP-only), so this narrower rule does not rewrite their protocol.
 */
const isB3Exception = (row) =>
  row?.status === 'exception' && row.package === 'events-daemon' && !isDaemonWindowException(row);

/**
 * Routing's window tools (routing design 2026-10-25, §3.7): an agent window's own watch, long-poll, lane read and
 * identity mean nothing at a terminal, so each is an MCP-only exception with its reason, as other packages' MCP-only
 * rows are — no command, and no operation for a command to be checked against. Only these four, by name: any other
 * MCP-only daemon row is a B3 exception without its command, and fails (review of 0.31.0).
 */
export const DAEMON_WINDOW_TOOLS = Object.freeze([
  'events_lane_whoami',
  'events_watch',
  'events_wait',
  'events_lane_item',
]);

const isDaemonWindowException = (row) =>
  row?.status === 'exception' &&
  row.package === 'events-daemon' &&
  row.cli === null &&
  DAEMON_WINDOW_TOOLS.includes(row.mcp) &&
  OPERATION_FIELDS.every((field) => row[field] === undefined);

/** An `expect` key: a parameter's name, or a path of keys into it. */
const EXPECT_KEY = /^[A-Za-z_$][\w$]*(\.[\w$]+)*$/;

/** A value `expect` can hold: what the drive records (`recordArguments` in operations.mjs), and `null` for not given. */
const expectable = (value) =>
  value === null ||
  typeof value === 'string' ||
  typeof value === 'boolean' ||
  (typeof value === 'number' && Number.isFinite(value));

/** An argument's value as a sentence shows it. */
const shown = (value) => (value === undefined || value === null ? 'not given' : JSON.stringify(value));

/** Whether two recorded or expected values are the same; not given and `null` are one. */
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * Every way `table` and `registries` disagree, as sentences naming what is missing; empty when they agree.
 *
 * `registries` is `deriveRegistries()`'s shape: per package, its command paths, its groups and its tools.
 *
 * A command may be named by more than one row, and so may a tool, because the relation is not one to one in either
 * direction. `agent-gmail inbox add` starts a sign-in and, with `--finish`, completes one; MCP gives those two tools,
 * because a tool call cannot sit waiting on a browser. And the design's core server installs every channel's server,
 * so one `comms_server_install` will stand behind `agent-gmail mcp install` and `agent-slack mcp install` alike. What
 * a row may not do is repeat another row, or pair a side that an `exception` row says has no counterpart.
 *
 * A row repeats another when it names the same command and tool *and* runs them with the same `argv` and `args`. One
 * command and one tool can be several capabilities, each reached by a flag and an argument of its own —
 * `agentcomms update --pause` and `comms_update` with `pause: true` hold the update notice, while the same pair with
 * `--level never` and `level: "never"` changes the level — and each such row is driven with its own words to the
 * operation it names, so telling them apart by those words checks every one of them.
 */
export function checkParity(table, registries, { strict = false } = {}) {
  const rows = table?.capabilities;
  if (!Array.isArray(rows)) return ['capabilities.json has no "capabilities" array'];

  const problems = [];
  const packages = Object.keys(registries);
  const command = (pkg, path) => `\`${registries[pkg].binary} ${path}\``;
  const label = (row, index) => (typeof row?.id === 'string' && row.id ? `row "${row.id}"` : `row ${index + 1}`);

  /** Which package's server registers each tool. Names are unique across servers; a clash is reported, not merged. */
  const servedBy = new Map();
  for (const pkg of packages) {
    for (const tool of registries[pkg].tools) {
      if (servedBy.has(tool))
        problems.push(`the MCP tool ${tool} is registered by both ${servedBy.get(tool)} and ${pkg}`);
      else servedBy.set(tool, pkg);
    }
  }

  const ids = new Set();
  const pairs = new Map();
  rows.forEach((row, index) => {
    const at = label(row, index);
    if (row === null || typeof row !== 'object' || Array.isArray(row)) {
      problems.push(`${at} is not an object`);
      return;
    }
    // An unknown field is nearly always a misspelt known one, and a misspelt `phase` reads as no phase at all.
    for (const key of Object.keys(row)) if (!FIELDS.has(key)) problems.push(`${at} has an unknown field "${key}"`);

    if (typeof row.id !== 'string' || !row.id) problems.push(`${at} has no "id"`);
    else if (ids.has(row.id)) problems.push(`${at} appears twice; every id names one row`);
    else ids.add(row.id);

    const registry = registries[row.package];
    if (!registry) {
      problems.push(`${at} names package "${row.package}", which is not one of: ${packages.join(', ')}`);
      return;
    }
    for (const side of ['cli', 'mcp']) {
      if (row[side] !== null && (typeof row[side] !== 'string' || !row[side])) {
        problems.push(`${at}: "${side}" must be a ${side === 'cli' ? 'command path' : 'tool name'}, or null`);
      }
    }
    const cli = typeof row.cli === 'string' && row.cli ? row.cli : null;
    const mcp = typeof row.mcp === 'string' && row.mcp ? row.mcp : null;

    // ── What the row names has to exist ──
    if (cli && !registry.commands.includes(cli)) {
      problems.push(
        registry.groups.includes(cli)
          ? `${at} names ${command(row.package, cli)}, which only groups other commands; name the subcommand that does the work`
          : `${at} names ${command(row.package, cli)}, which does not exist`,
      );
    }
    if (mcp) {
      const server = servedBy.get(mcp);
      if (!server) problems.push(`${at} names the MCP tool ${mcp}, which no server registers`);
      // A channel's capability is served by that channel's server — or by the core's, which installs and manages the
      // others (§5). Anything else is a row pointing at the wrong product.
      else if (server !== row.package && server !== 'core') {
        problems.push(`${at} is a ${row.package} capability, but ${mcp} is registered by the ${server} server`);
      }
    }

    // ── The status says what the row may look like ──
    if (!STATUSES.includes(row.status)) {
      problems.push(`${at} has status "${row.status}"; it must be one of: ${STATUSES.join(', ')}`);
    } else if (row.status === 'both') {
      if (!cli) problems.push(`${at} is "both" but names no CLI command`);
      if (!mcp) problems.push(`${at} is "both" but names no MCP tool`);
    } else {
      if (cli && mcp)
        problems.push(`${at} is "${row.status}" but names both sides; if they are one capability, it is "both"`);
      if (!cli && !mcp) problems.push(`${at} is "${row.status}" but names neither a command nor a tool`);
      if (row.status === 'exception' && (typeof row.reason !== 'string' || !row.reason.trim())) {
        problems.push(`${at} is an exception with no "reason"; an exception has to say why, where a reviewer reads it`);
      }
      if (row.status === 'pending' && !PHASES.includes(row.phase)) {
        problems.push(
          row.phase === undefined
            ? `${at} is pending with no "phase"; say which of ${PHASES.join(', ')} adds the missing side`
            : `${at} is pending in phase "${row.phase}", which is not one of: ${PHASES.join(', ')}`,
        );
      }
    }
    // A phase left on a finished row is a stale promise, and the next reader would believe it.
    if (row.phase !== undefined && row.status !== 'pending') {
      problems.push(`${at} is "${row.status}" but still carries phase "${row.phase}"; only a pending row has one`);
    }

    // ── What the two sides run ──
    for (const field of ['operation', 'via']) {
      if (row[field] === undefined) continue;
      const list = typeof row[field] === 'string' ? [row[field]] : row[field];
      const names = Array.isArray(list) ? list : [];
      if (
        names.length === 0 ||
        names.some((name) => typeof name !== 'string' || !name) ||
        new Set(names).size !== names.length
      ) {
        problems.push(
          `${at}: "${field}" must name a function exported from ${operationsPath(row.package)}, or be a list of distinct names`,
        );
      }
    }
    if (row.after !== undefined && !isAfter(row.after)) {
      problems.push(
        `${at}: "after" must be an object of operation names, each with why a side reaches it after the row's operation`,
      );
    }
    if (row.unchecked !== undefined && (typeof row.unchecked !== 'string' || !row.unchecked.trim())) {
      problems.push(
        `${at} has an empty "unchecked"; a row that is not checked has to say why, where a reviewer reads it`,
      );
    }
    if (row.argv !== undefined && (!Array.isArray(row.argv) || row.argv.some((word) => typeof word !== 'string'))) {
      problems.push(`${at}: "argv" must be a list of the words to add to the command`);
    }
    if (row.args !== undefined && (row.args === null || typeof row.args !== 'object' || Array.isArray(row.args))) {
      problems.push(`${at}: "args" must be an object of arguments for the tool`);
    }
    if (row.expect !== undefined) {
      const entries =
        row.expect !== null && typeof row.expect === 'object' && !Array.isArray(row.expect)
          ? Object.entries(row.expect)
          : [];
      if (entries.length === 0) {
        problems.push(
          `${at}: "expect" must be an object of what its operation receives, by parameter name — {"wanted": "read"}`,
        );
      }
      for (const [key, value] of entries) {
        if (!EXPECT_KEY.test(key)) {
          problems.push(`${at}: "expect" names "${key}", which is not a parameter's name or a path into one`);
        }
        if (!expectable(value) && !(Array.isArray(value) && value.every(expectable))) {
          problems.push(
            `${at}: "expect" gives "${key}" a value that is not a string, a number, true or false, a list of those, or null for not given`,
          );
        }
      }
      if (Array.isArray(row.operation)) {
        problems.push(
          `${at} names several operations and has "expect"; "expect" is what one operation receives, so it needs one`,
        );
      }
    }
    if (row.status === 'both') {
      if (row.operation === undefined && row.unchecked === undefined) {
        problems.push(
          `${at} is "both" but names no "operation": the function of ${operationsPath(row.package)} that its command and its tool both run`,
        );
      }
      if (row.operation !== undefined && row.unchecked !== undefined) {
        problems.push(`${at} names an "operation" and says it is "unchecked"; it is one or the other`);
      }
      if (row.via !== undefined && row.operation === undefined) {
        problems.push(`${at} has "via" but no "operation"; "via" is what a side passes through on its way to it`);
      }
      if (row.after !== undefined && row.operation === undefined) {
        problems.push(`${at} has "after" but no "operation"; "after" is what a side goes on to after it`);
      }
      if (row.expect !== undefined && row.operation === undefined) {
        problems.push(`${at} has "expect" but no "operation"; "expect" is what that operation receives`);
      }
    } else if (isB3Exception(row)) {
      if (!cli) problems.push(`${at} is a B3 exception but names no CLI command`);
      if (mcp)
        problems.push(
          `${at} is a B3 exception but names MCP tool "${mcp}"; B3 exceptions assert that their MCP side is absent`,
        );
      if (cli && row.operation === undefined && row.unchecked === undefined) {
        problems.push(
          `${at} is an exception with a CLI command but no "operation": name the function of ${operationsPath(row.package)} that its command reaches`,
        );
      }
      if (row.operation !== undefined && row.unchecked !== undefined) {
        problems.push(`${at} names an "operation" and says it is "unchecked"; it is one or the other`);
      }
      if (row.unchecked !== undefined && cli !== 'mcp') {
        problems.push(`${at} is unchecked, but only the daemon MCP-server start exception may be unchecked`);
      }
      if (row.via !== undefined && row.operation === undefined) {
        problems.push(
          `${at} has "via" but no "operation"; "via" is what its CLI reaches before the exception operation`,
        );
      }
      if (row.after !== undefined && row.operation === undefined) {
        problems.push(
          `${at} has "after" but no "operation"; "after" is what its CLI reaches after the exception operation`,
        );
      }
      if (row.expect !== undefined && row.operation === undefined) {
        problems.push(`${at} has "expect" but no "operation"; "expect" is what that exception operation receives`);
      }
    } else if (STATUSES.includes(row.status)) {
      // A flag of a command other rows name — `update --background` beside the `update` rows — is a capability of its
      // own, and its words are what tell it apart from theirs: an exception may carry those, and nothing else here.
      const flagOfShared =
        row.status === 'exception' &&
        cli !== null &&
        rows.some((other) => other !== row && other?.package === row.package && other?.cli === cli);
      for (const key of OPERATION_FIELDS) {
        if (row[key] === undefined || (key === 'argv' && flagOfShared)) continue;
        problems.push(`${at} is "${row.status}" but carries "${key}"; only a "both" row has two sides to compare`);
      }
      if (flagOfShared && Array.isArray(row.argv) && row.argv.length === 0) {
        problems.push(
          `${at}: an exception's "argv" names the words that tell it apart from the other rows of its command, so it cannot be empty`,
        );
      }
    }

    const pair = JSON.stringify([row.package, cli, mcp, row.argv ?? null, row.args ?? null]);
    if (pairs.has(pair)) problems.push(`${at} repeats row "${pairs.get(pair)}"`);
    else pairs.set(pair, row.id);

    if (strict && row.status === 'pending') {
      problems.push(
        `${at} is still pending (${row.phase}): ${cli ? command(row.package, cli) : mcp} has no ${cli ? 'MCP tool' : 'CLI command'} — a release needs it "both", or an "exception" with its reason`,
      );
    }
  });

  const valid = rows.filter((row) => row && typeof row === 'object');

  // ── An exception is a claim that its side has no counterpart; no other row may pair it ──
  for (const row of valid.filter((r) => r.status === 'exception')) {
    for (const other of valid) {
      if (other === row) continue;
      // An exception with words of its own says only that command with those words has no counterpart.
      const clash = row.cli
        ? other.package === row.package &&
          other.cli === row.cli &&
          (row.argv === undefined || JSON.stringify(other.argv ?? null) === JSON.stringify(row.argv))
        : Boolean(row.mcp) && other.mcp === row.mcp;
      if (clash) {
        const words = Array.isArray(row.argv) && row.argv.length > 0 ? ` ${row.argv.join(' ')}` : '';
        const name = row.cli ? command(row.package, `${row.cli}${words}`) : row.mcp;
        problems.push(`row "${row.id}" says ${name} has no counterpart, but row "${other.id}" names it too`);
      }
    }
  }

  // ── Everything that exists is in the table ──
  for (const pkg of packages) {
    for (const path of registries[pkg].commands) {
      if (!valid.some((row) => row.package === pkg && row.cli === path)) {
        problems.push(
          `${command(pkg, path)} is a command, but no row of capabilities.json names it — add one with "package": "${pkg}", "cli": "${path}"`,
        );
      }
    }
    for (const tool of registries[pkg].tools) {
      if (!valid.some((row) => row.mcp === tool)) {
        problems.push(
          `${tool} is an MCP tool, but no row of capabilities.json names it — add one with "mcp": "${tool}"`,
        );
      }
    }
  }
  return problems;
}

/**
 * Every way a row's command and tool fail to run the operation it names, from what `driveOperations()` saw them call.
 *
 * Each side of a `both` row was run — the command in-process, the tool through an MCP client — with every operation
 * replaced by a stand-in that records the call, and what the row's own operation received, and does nothing — each
 * side to its end. A side passes when it reaches every operation the row names before it reaches any operation another
 * row names, from the first of them on reaches nothing but the row's operations and what its `after` lists, and that
 * operation received what the row's `expect` says. So:
 *
 * - a row whose command and tool are different operations fails on the side that runs the other one — the reviewer's
 *   swap of `gmail.search` and `gmail.trash` fails on both rows, each naming the tool that reached the other's;
 * - a row naming the wrong operation fails on both sides, saying what each one reached instead;
 * - naming a helper that every command calls on its way (`requireWorkspace`) makes it another row's operation, so
 *   every row that reaches it first fails — a table cannot pass by naming what everything calls;
 * - naming a step a command and a tool share on their way (`sharedPrep`) fails both sides of a pair that part after
 *   it, each naming the operation it went on to: what a side does after its row's operation is the row's too.
 *
 * Reaching the operation cannot tell apart rows that share one. Four Slack rows run `planModeSet`, one per mode, and
 * swapping the tools of `slack.mode.report` and `slack.mode.narrow` passed everything above. So when two rows run one
 * operation through another command *and* another tool, each has to say in `expect` what that operation receives from
 * both of its sides, and the two have to expect a different value of some argument: then a side moved from one row
 * to the other brings the other's value with it, and fails. Two rows that share a whole side — the same command with
 * the same words, or the same tool with the same arguments — need nothing: exchanging their other sides exchanges
 * which id each pairing is filed under, and pairs nothing new (`gmail_inbox_finish` finishes both kinds of sign-in
 * that `inbox add --finish` and `inbox reauth --finish` each finish one of).
 *
 * A row with `unchecked` is skipped, and says why in the table. Sides the name check already reports as missing are
 * left to it. `registries` is `deriveRegistries()`'s shape, for the commands' binaries; `driven` is
 * `driveOperations()`'s result.
 */
export function checkOperations(table, registries, driven) {
  const rows = Array.isArray(table?.capabilities) ? table.capabilities : [];
  const problems = [];
  if (driven?.fatal) problems.push(`the operations drive stopped early: ${driven.fatal}`);
  const operations = driven?.operations ?? {};
  const named = namedOperations(rows, operations);
  const toolExists = (tool) => Object.values(registries).some((registry) => registry.tools.includes(tool));
  const nameOf = (id) => id.slice(id.indexOf(':') + 1);
  /** Every operation some checked row names, with the rows that name it: who has to be told apart from whom. */
  const sharing = new Map();
  /** Each row's `expect`, as entries, where it is well formed (`checkParity` reports it where it is not). */
  const expectations = new Map();

  rows.forEach((row, index) => {
    const checkedException = isB3Exception(row) && row.unchecked === undefined && row.operation !== undefined;
    if ((row?.status !== 'both' && !checkedException) || row.unchecked !== undefined) return;
    const names = operationNames(row);
    const at = typeof row.id === 'string' && row.id ? `row "${row.id}"` : `row ${index + 1}`;
    if (names.length === 0) {
      // `checkParity` says the field is missing; what the two sides were seen to call says what to write in it.
      const report = driven?.reports?.[row.id];
      if (!report?.cli || !report?.mcp) return;
      const byCli = new Set(report.cli.calls);
      const shared = [...new Set(report.mcp.calls)].filter((id) => byCli.has(id)).map(nameOf);
      const list = (calls) => [...new Set(calls)].map(nameOf).join(', ') || 'none';
      problems.push(
        shared.length > 0
          ? `${at}: its command and its tool both reach ${shared.join(', ')} — name the one that does the work as its "operation"`
          : `${at}: its command and its tool reach no operation in common — the command reaches ${list(report.cli.calls)}; the tool, ${list(report.mcp.calls)}`,
      );
      return;
    }
    const resolved = names.map((name) => ({ name, ...resolveOperation(operations, row.package, name) }));
    for (const entry of resolved.filter((e) => !e.id)) {
      problems.push(`${at} names the operation "${entry.name}", but ${entry.problem}`);
    }
    if (resolved.some((entry) => !entry.id)) return;
    const wanted = new Set(resolved.map((entry) => entry.id));
    for (const id of wanted) sharing.set(id, [...(sharing.get(id) ?? []), row]);
    // What the row says a side passes through first. Each has to be another row's operation — otherwise it stops
    // nothing, and is only a name for a reader to wonder about.
    const via = new Set();
    for (const name of operationNames(row, 'via')) {
      const entry = resolveOperation(operations, row.package, name);
      if (!entry.id) problems.push(`${at} lists "${name}" under "via", but ${entry.problem}`);
      else if (!named.has(entry.id) || wanted.has(entry.id)) {
        problems.push(`${at} lists "${name}" under "via", but no other row names it; take it out`);
      } else via.add(entry.id);
    }
    // What the row says a side goes on to after its operation: each a real operation, and not the row's own.
    const after = new Set();
    for (const name of isAfter(row.after) ? Object.keys(row.after) : []) {
      const entry = resolveOperation(operations, row.package, name);
      if (!entry.id) problems.push(`${at} lists "${name}" under "after", but ${entry.problem}`);
      else if (wanted.has(entry.id)) {
        problems.push(`${at} lists "${name}" under "after", but it is the row's own operation; take it out`);
      } else after.add(entry.id);
    }
    const afterReached = new Set();
    // What the operation has to receive, by the names its own source gives its parameters. A name it does not have
    // would expect nothing of anything, so it is refused rather than compared.
    const expected = [];
    const one = resolved.length === 1 ? resolved[0] : null;
    if (one && isEntries(row.expect)) {
      const parameters = driven?.parameters?.[one.id];
      for (const [key, value] of Object.entries(row.expect)) {
        const parameter = key.split('.')[0];
        if (Array.isArray(parameters) && !parameters.includes(parameter)) {
          const takes = parameters.filter(Boolean).join(', ') || 'no named parameters';
          problems.push(`${at} expects "${key}", but ${one.name} has no parameter "${parameter}"; it takes ${takes}`);
        } else expected.push([key, value]);
      }
      if (expected.length === Object.keys(row.expect).length) expectations.set(row, expected);
    }
    const registry = registries[row.package];

    for (const side of ['cli', 'mcp']) {
      // A side that does not exist is the name check's to report; there was nothing here to run.
      if (side === 'cli' && !registry?.commands.includes(row.cli)) continue;
      if (side === 'mcp' && !toolExists(row.mcp)) continue;
      const outcome = driven?.reports?.[row.id]?.[side];
      const surface =
        side === 'cli'
          ? `\`${registry.binary} ${(outcome?.argv ?? [row.cli]).join(' ')}\``
          : `${row.mcp} ${JSON.stringify(outcome?.args ?? {})}`;
      if (!outcome) {
        if (!driven?.fatal) problems.push(`${at}: ${surface} was not run`);
        continue;
      }
      const calls = outcome.calls ?? [];
      // Stopped at the call limit: the sequence has no end to judge, and the side cannot pass on part of it.
      if (outcome.limited) {
        problems.push(
          `${at}: ${surface} was stopped after ${calls.length} operation${calls.length === 1 ? '' : 's'}, so what it reaches after that is not known`,
        );
        continue;
      }
      // From the first of the row's operations on, nothing the row does not name: see `after`.
      const from = calls.findIndex((id) => wanted.has(id));
      if (from !== -1) {
        const onward = [...new Set(calls.slice(from + 1).filter((id) => !wanted.has(id)))];
        for (const id of onward.filter((id) => after.has(id))) afterReached.add(id);
        const unnamed = onward.filter((id) => !after.has(id));
        if (unnamed.length > 0) {
          problems.push(
            `${at}: ${surface} goes on from ${nameOf(calls[from])} to reach ${unnamed.map(nameOf).join(', ')}, which the row does not name — a side reaches nothing after its operation but what "after" lists, with why`,
          );
        }
      }
      const foreign = calls.findIndex((id) => named.has(id) && !wanted.has(id) && !via.has(id));
      const before = foreign === -1 ? calls : calls.slice(0, foreign);
      const missing = resolved.filter((entry) => !before.includes(entry.id));
      if (missing.length === 0) {
        const received = outcome.received?.[one?.id] ?? {};
        for (const [key, value] of expected) {
          if (same(received[key], value)) continue;
          problems.push(
            `${at}: ${surface} reaches ${one.name} with ${key} ${shown(received[key])}, where the row expects ${shown(value)}`,
          );
        }
        continue;
      }
      const want = missing.map((entry) => `${entry.name} (${entry.module})`).join(' and ');
      if (foreign !== -1) {
        const other = calls[foreign];
        const owners = named
          .get(other)
          .map((id) => `"${id}"`)
          .join(', ');
        problems.push(`${at}: ${surface} reaches ${nameOf(other)} — the operation of row ${owners} — before ${want}`);
        continue;
      }
      const seen = [...new Set(calls)].map(nameOf);
      const reached = seen.length > 0 ? `it reaches ${seen.join(', ')}` : 'it reaches no operation at all';
      const ended = outcome.timedOut ? ', and did not finish' : outcome.refusal ? `, and ends: ${outcome.refusal}` : '';
      problems.push(`${at}: ${surface} never reaches ${want}; ${reached}${ended}`);
    }
    // An "after" neither side goes on to is a promise nobody keeps, and a way out left open for the next change.
    for (const id of after) {
      if (!afterReached.has(id)) {
        problems.push(
          `${at} lists "${nameOf(id)}" under "after", but neither side reaches it after ${resolved.map((entry) => entry.name).join(', ')}; take it out`,
        );
      }
    }
  });

  // ── Rows that run one operation are told apart by what it receives ──
  const report = (row, side) => driven?.reports?.[row.id]?.[side];
  const commandOf = (row) => JSON.stringify([row.package, row.cli, report(row, 'cli')?.argv ?? row.argv ?? []]);
  const toolOf = (row) => JSON.stringify([row.mcp, sorted(report(row, 'mcp')?.args ?? row.args ?? {})]);
  for (const [id, group] of sharing) {
    const unlike = new Map(group.map((row) => [row, []]));
    group.forEach((first, index) => {
      for (const second of group.slice(index + 1)) {
        if (commandOf(first) === commandOf(second) || toolOf(first) === toolOf(second)) continue;
        unlike.get(first).push(second);
        unlike.get(second).push(first);
        const [a, b] = [expectations.get(first), expectations.get(second)];
        if (a && b && !a.some(([key, value]) => b.some(([other, theirs]) => other === key && !same(value, theirs)))) {
          problems.push(
            `rows "${first.id}" and "${second.id}" both run ${nameOf(id)}, through another command and another tool, and their "expect" does not tell them apart: name an argument each expects a different value of`,
          );
        }
      }
    });
    for (const [row, others] of unlike) {
      if (others.length > 0 && !expectations.has(row) && row.expect === undefined) {
        problems.push(tellApart(row, others, id, report, nameOf));
      }
    }
  }
  return problems;
}

/** Whether `after` is well formed: an object of operation names, each with a reason. */
function isAfter(after) {
  return (
    after !== null &&
    typeof after === 'object' &&
    !Array.isArray(after) &&
    Object.keys(after).length > 0 &&
    Object.entries(after).every(([name, why]) => name && typeof why === 'string' && why.trim() !== '')
  );
}

/** Whether `expect` is a well-formed object of entries — the only kind `checkOperations` compares. */
function isEntries(expect) {
  return (
    expect !== null &&
    typeof expect === 'object' &&
    !Array.isArray(expect) &&
    Object.keys(expect).length > 0 &&
    Object.entries(expect).every(
      ([key, value]) =>
        EXPECT_KEY.test(key) && (expectable(value) || (Array.isArray(value) && value.every(expectable))),
    )
  );
}

/** A plain object with its keys in order, so two tools' arguments compare as the same call however they were written. */
function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sorted(value[key])]),
  );
}

/**
 * The problem for a row that shares its operation, through another command and another tool, with `others`, and says
 * nothing in `expect`: with the arguments that would tell it apart — ones both of its sides pass alike, and each of
 * the others' pass otherwise — or, where there are none, the arguments that differ from row to row on which its own
 * two sides disagree: a real difference between its command and its tool, or `argv` or `args` that miss the argument.
 */
function tellApart(row, others, id, report, nameOf) {
  const received = (of, side) => report(of, side)?.received?.[id];
  const whom = `${others.length === 1 ? 'row' : 'rows'} ${others.map((other) => `"${other.id}"`).join(', ')}`;
  const head = `row "${row.id}" runs ${nameOf(id)}, as ${whom} ${others.length === 1 ? 'does' : 'do'}, through another command and another tool, and has no "expect" to say which it is`;
  const [cli, mcp] = [received(row, 'cli'), received(row, 'mcp')];
  if (!cli || !mcp) return `${head}; name an argument its operation receives from both of its sides`;
  const keys = new Set(
    [cli, mcp, ...others.flatMap((other) => [received(other, 'cli'), received(other, 'mcp')])].flatMap((recorded) =>
      Object.keys(recorded ?? {}),
    ),
  );
  const telling = [...keys].sort().filter(
    (key) =>
      same(cli[key], mcp[key]) &&
      others.every((other) => {
        const [theirs, alsoTheirs] = [received(other, 'cli'), received(other, 'mcp')];
        return theirs && alsoTheirs && same(theirs[key], alsoTheirs[key]) && !same(theirs[key], cli[key]);
      }),
  );
  if (telling.length > 0) {
    const suggestion = Object.fromEntries(telling.slice(0, 2).map((key) => [key, cli[key] ?? null]));
    return `${head}: both of its sides pass ${telling
      .slice(0, 3)
      .map((key) => `${key} ${shown(cli[key])}`)
      .join(', ')}, and theirs do not — "expect": ${JSON.stringify(suggestion)}`;
  }
  // What every command passes alike, and every tool alike, is how surfaces differ (`detached`), not how rows do.
  const varies = (key) =>
    others.some(
      (other) => !same(received(other, 'cli')?.[key], cli[key]) || !same(received(other, 'mcp')?.[key], mcp[key]),
    );
  const split = [...keys]
    .sort()
    .filter((key) => !same(cli[key], mcp[key]) && varies(key))
    .slice(0, 3)
    .map((key) => `${key} (${shown(cli[key])} from the command, ${shown(mcp[key])} from the tool)`);
  return `${head}, and nothing both of its sides pass tells it apart${split.length > 0 ? `: they differ on ${split.join(', ')}` : ''}`;
}

/**
 * Every problem with `table`: its names against `registries` (`checkParity`), and what each row's two sides run
 * (`checkOperations`, after driving them in a sealed process working in `dir`).
 */
export async function verifyParity({ table, registries, strict = false, dir }) {
  const problems = checkParity(table, registries, { strict });
  const driven = await driveOperations(table, { dir });
  return [...problems, ...checkOperations(table, registries, driven)];
}

/** The rows whose operation is not checked, with why: printed on every run, so none of them goes quiet. */
export function uncheckedRows(table) {
  return (Array.isArray(table?.capabilities) ? table.capabilities : []).filter(
    (row) => typeof row?.unchecked === 'string' && (row.status === 'both' || (isB3Exception(row) && row.cli === 'mcp')),
  );
}

// ── The whole gateway: one connection with every part lists exactly what the parts list ──────────────────────────

/**
 * Every part a connection can have, as the gateway names and prefixes it (single-server design D5): each declared
 * channel by its word — `comms` for core's tools — and each service by its server's name, channels first, in the
 * registry's order; with the surface whose server it is.
 */
export function gatewayParts(registry = REGISTRY) {
  return [
    ...registry.channels.map(({ directory, manifest }) => ({
      server: manifest.channel,
      prefix: directory === 'core' ? 'comms' : manifest.channel,
      package: directory,
    })),
    ...registry.services.map(({ directory, declaration }) => ({
      server: declaration.server.defaultName,
      prefix: declaration.server.defaultName,
      package: directory,
    })),
  ];
}

/** A tool as JSON says it, for comparing byte for byte. */
const toolText = (tool) => JSON.stringify(tool);

/** Where two tools first differ: the top-level field, in a word. */
function difference(own, through) {
  const keys = [...new Set([...Object.keys(own ?? {}), ...Object.keys(through ?? {})])];
  const field = keys.find((key) => JSON.stringify(own?.[key]) !== JSON.stringify(through?.[key]));
  return field === undefined ? 'its fields are in another order' : `its ${field} differs`;
}

/**
 * Every way a gateway's `tools/list` differs from its parts' own (single-server design §8.3, §10, §12): through one
 * connection with every part it lists exactly the union of what each part lists on its own — the tools under each
 * part's prefix (D5), each once, in the connection's order of parts, names and schemas byte for byte (D4) — and
 * nothing else. A part's tool outside its own prefix is a problem too: the gateway drops it, so it would be missing
 * through every connection.
 *
 * `parts` is `[{ server, prefix, tools }]` in the connection's order, each part's own `tools/list`; `listed` is the
 * gateway's. Empty when they agree.
 */
export function checkGateway(parts, listed) {
  const problems = [];
  const expected = [];
  const owner = new Map();
  for (const part of parts) {
    for (const tool of part.tools) {
      if (typeof tool?.name !== 'string' || !tool.name.startsWith(`${part.prefix}_`)) {
        problems.push(`${part.server} serves ${tool?.name}, outside its prefix ${part.prefix}_: the gateway drops it`);
        continue;
      }
      if (owner.has(tool.name)) {
        problems.push(`${tool.name} is served by ${owner.get(tool.name)} and ${part.server}: the gateway lists one`);
        continue;
      }
      owner.set(tool.name, part.server);
      expected.push(tool);
    }
  }
  const through = new Map();
  for (const tool of listed) {
    if (through.has(tool?.name)) problems.push(`the gateway lists ${tool?.name} twice`);
    through.set(tool?.name, tool);
    if (!owner.has(tool?.name)) problems.push(`the gateway lists ${tool?.name}, which no part serves`);
  }
  for (const tool of expected) {
    const relayed = through.get(tool.name);
    if (relayed === undefined) {
      problems.push(`the gateway does not list ${tool.name}, which ${owner.get(tool.name)} serves`);
    } else if (toolText(relayed) !== toolText(tool)) {
      problems.push(
        `the gateway lists ${tool.name} otherwise than ${owner.get(tool.name)} serves it: ${difference(tool, relayed)}`,
      );
    }
  }
  if (problems.length === 0) {
    const order = (tools) => tools.map((tool) => tool.name).join('\n');
    if (order(listed) !== order(expected))
      problems.push('the gateway lists the parts’ tools out of the connection’s order');
  }
  return problems;
}

const SEAL = join(ROOT, 'test/helpers/loopback-seal-preload.mjs');
const STRIP = ['--experimental-strip-types', '--disable-warning=ExperimentalWarning'];

/**
 * A home of its own for the gateway and every part (`dir`): its folders, the file secret store, no update check — and
 * the loopback seal in `NODE_OPTIONS`, so the gateway and each part it starts are sealed from the network alike.
 */
function gatewayEnv(dir) {
  const home = join(dir, 'home');
  const seal = existsSync(SEAL) ? `--import=${pathToFileURL(SEAL).href}` : '';
  return {
    PATH: process.env.PATH ?? '',
    // What Windows and Node's temporary folder need, passed on as they are; nothing else of this process's.
    ...Object.fromEntries(
      ['SystemRoot', 'PATHEXT', 'COMSPEC', 'TMPDIR', 'TEMP', 'TMP']
        .filter((name) => process.env[name] !== undefined)
        .map((name) => [name, process.env[name]]),
    ),
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(home, 'AppData', 'Local'),
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_STATE_HOME: join(home, '.local', 'state'),
    XDG_DATA_HOME: join(home, '.local', 'share'),
    XDG_CACHE_HOME: join(home, '.cache'),
    AGENT_COMMS_CONFIG_DIR: join(dir, 'config'),
    AGENT_COMMS_STATE_DIR: join(dir, 'state'),
    AGENT_COMMS_DATA_DIR: join(dir, 'data'),
    AGENT_COMMS_SECRETS_DIR: join(dir, 'secrets'),
    AGENT_COMMS_UPDATE_CHECK: 'off',
    AGENT_COMMS_UPDATES: 'never',
    NO_COLOR: '1',
    ...(seal === '' ? {} : { NODE_OPTIONS: seal }),
  };
}

/** The ids of a connection: `cn_` and 26 characters of the approval ids' alphabet, as core makes them. */
function connectionId() {
  const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  return `cn_${[...randomBytes(26)].map((byte) => alphabet[byte & 31]).join('')}`;
}

/**
 * Asks a gateway — `agentcomms mcp --connection <id>`, as an app starts it, its key in its environment — for its
 * tools, until every part has joined (a part slower than the start window joins later, with `tools/list_changed`) or
 * `timeoutMs` passes. What it listed last.
 */
async function gatewayList(env, id, key, expected, timeoutMs) {
  const child = spawn(process.execPath, [...STRIP, join(ROOT, 'packages/core/src/cli.ts'), 'mcp', '--connection', id], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...env, AGENT_COMMS_CONNECTION_KEY: key },
  });
  let buffer = '';
  let err = '';
  let exited = false;
  const answers = new Map();
  // Decoded across chunks: a character a pipe's chunk cuts in two would otherwise read as another tool's schema differing.
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      try {
        const message = JSON.parse(line);
        if (message.id !== undefined) answers.set(message.id, message);
      } catch {
        // Not a message: the gateway writes its logs to stderr, and nothing else to stdout.
      }
    }
  });
  child.stderr.on('data', (chunk) => {
    err += chunk;
  });
  child.on('exit', () => {
    exited = true;
  });
  const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
  send({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'parity', version: '0' } },
  });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  const deadline = Date.now() + timeoutMs;
  let request = 2;
  let tools = null;
  try {
    while (Date.now() < deadline && !exited) {
      const asked = request;
      request += 1;
      send({ jsonrpc: '2.0', id: asked, method: 'tools/list', params: {} });
      while (!answers.has(asked) && Date.now() < deadline && !exited) await new Promise((r) => setTimeout(r, 100));
      const listed = answers.get(asked)?.result?.tools;
      if (Array.isArray(listed)) tools = listed;
      if (tools !== null && tools.length >= expected) break;
      await new Promise((r) => setTimeout(r, 500));
    }
  } finally {
    child.stdin.end();
    await new Promise((resolve) => {
      if (exited) return resolve();
      const kill = setTimeout(() => child.kill(), 5_000);
      child.once('exit', () => {
        clearTimeout(kill);
        resolve();
      });
    });
  }
  if (tools === null) throw new Error(`the gateway did not answer tools/list${err ? `:\n${err.slice(-4000)}` : ''}`);
  return tools;
}

/** The parts core reads the connection `id` to have — `agentcomms connection show <id> --json`, from source. */
async function connectionParts(env, id) {
  const child = spawn(
    process.execPath,
    [...STRIP, join(ROOT, 'packages/core/src/cli.ts'), 'connection', 'show', id, '--json'],
    { stdio: ['ignore', 'pipe', 'pipe'], env },
  );
  let out = '';
  let err = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    out += chunk;
  });
  child.stderr.on('data', (chunk) => {
    err += chunk;
  });
  await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', resolve);
  });
  let shown;
  try {
    shown = JSON.parse(out);
  } catch {
    throw new Error(`connection show did not answer in JSON:\n${out.slice(-2000)}${err.slice(-2000)}`);
  }
  if (shown?.ok !== true) throw new Error(`connection show refused: ${JSON.stringify(shown?.error ?? shown)}`);
  return (shown.data?.parts ?? []).map((part) => part.server);
}

/**
 * The whole gateway, from source (single-server design §10): one connection with every part, started from this
 * checkout's own code (`launcher: local`), in a home of its own with stand-in folders and no account — and each part
 * asked on its own for what it lists, as `registries.mjs` asks. Nothing talks to any service.
 */
export async function gatewayTools({ dir, timeoutMs = 120_000 }) {
  const env = gatewayEnv(dir);
  for (const folder of ['config', 'state', 'data', 'secrets', 'home'])
    await mkdir(join(dir, folder), { recursive: true });
  const parts = gatewayParts();
  const id = connectionId();
  const key = `ack_${randomBytes(32).toString('base64url')}`;
  const now = new Date().toISOString();
  const record = {
    id,
    name: 'Parity',
    app: 'claude-code',
    where: { scope: 'user', folder: null, configDir: null },
    entry: { name: 'agentcomms', path: null },
    launcher: 'local',
    parts: parts.map((part) => ({ server: part.server })),
    keyHash: `sha256:${createHash('sha256').update(key, 'utf8').digest('hex')}`,
    keyIssuedAt: now,
    createdAt: now,
    revokedAt: null,
  };
  await writeFile(
    join(dir, 'config', 'config.json'),
    `${JSON.stringify({ version: 2, secrets: { store: 'file' }, connections: { [id]: record } }, null, 2)}\n`,
  );
  // Every part core knows: its parts come from its build-time snapshot, and a part it does not know it leaves out of
  // the connection (§8.3, "First-party only"). A declaration the snapshot lacks is `verify:channels`'s to catch.
  const known = new Set(await connectionParts(env, id));
  const own = await Promise.all(
    parts
      .filter((part) => known.has(part.server))
      .map(async (part) => ({
        ...part,
        tools: await serverTools(
          SURFACES.find((surface) => surface.package === part.package),
          { env },
        ),
      })),
  );
  const expected = own.reduce(
    (count, part) => count + part.tools.filter((tool) => tool.name.startsWith(`${part.prefix}_`)).length,
    0,
  );
  return { parts: own, listed: await gatewayList(env, id, key, expected, timeoutMs) };
}

/** The table as committed. */
export async function readTable(path = TABLE) {
  return JSON.parse(await readFile(path, 'utf8'));
}

// Run directly: derive, check, and print. Compared through realpath because a runner's temp directory can be a
// symlink (macOS `/tmp` → `/private/tmp`), and a plain comparison would then do nothing and exit 0.
const invoked = process.argv[1] ? realpathSync(process.argv[1]) : '';
if (invoked === realpathSync(fileURLToPath(import.meta.url))) {
  const strict = process.argv.includes('--strict');
  // A directory of its own, removed afterwards: listing commands and tools, and running them against stand-ins, should
  // leave nothing behind, anywhere.
  const scratch = await mkdtemp(join(tmpdir(), 'agentcomms-parity-'));
  try {
    const table = await readTable();
    // Independent, so at the same time: the drive is a process of its own, and so are the servers the registries ask,
    // and the gateway in front of every part.
    const [registries, driven, gateway] = await Promise.all([
      deriveRegistries({ env: scratchEnv(join(scratch, 'registries')) }),
      driveOperations(table, { dir: join(scratch, 'drive') }),
      gatewayTools({ dir: join(scratch, 'gateway') }),
    ]);
    const problems = [
      ...checkParity(table, registries, { strict }),
      ...checkOperations(table, registries, driven),
      ...checkGateway(gateway.parts, gateway.listed),
    ];
    if (problems.length > 0) {
      console.error(`capabilities.json and the product disagree${strict ? ' (strict)' : ''}:\n`);
      for (const problem of problems) console.error(`  - ${problem}`);
      console.error('\nSee CONTRIBUTING.md, "Adding a capability".');
      process.exitCode = 1;
    } else {
      console.log(
        `capabilities.json matches every command and tool, and each row's command and tool reach its operation${strict ? '; nothing is pending' : ''}; through one connection with every part, the gateway lists exactly the ${gateway.listed.length} tools its parts list.`,
      );
    }
    const unchecked = uncheckedRows(table);
    if (unchecked.length > 0) {
      console.log(
        `\nNot checked for one operation or server start (${unchecked.length}), each saying why in capabilities.json:`,
      );
      for (const row of unchecked) console.log(`  - ${row.id}`);
    }
  } finally {
    // On Windows a file a just-exited child still held can make removal fail for a moment (EBUSY/ENOTEMPTY/EPERM);
    // `rm` retries those itself when asked.
    await rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}
