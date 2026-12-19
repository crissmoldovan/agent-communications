import { dirname, isAbsolute, join, sep } from 'node:path';
import { DESCRIBE_TOOL_SERVER } from '@agentcomms/events';

/*
 * Native sessions (design 2026-11-21-native-sessions, §2, §7): a workflow's session is the person's own signed-in
 * `claude`, run headless by the event service for one turn at a time, in a fresh worktree of a project. This file pins,
 * as pure data, everything a turn is given — its flags, its `--settings` and `--mcp-config` files, its report schema
 * and its name — and the exact start-up it must report (`system/init`, §7.1). The runtime half
 * (`runtime/native-session-runner.ts`) finds the program, writes the files, runs the turn under its watchdog and reads
 * its stream.
 *
 * The flags were read from `claude --help` of Claude Code 2.1.311 (`test/fixtures/claude-help-2.1.311.txt`, which the
 * tests check every flag against) and not run against a sign-in: the owner tries them on a real install before any
 * release (§14 item 4). A program that refuses one fails the turn; it is never run without it.
 *
 * - `-p --output-format stream-json --verbose`: one event a line, its first `system/init`, its last the `result`;
 * - `--restricted`: no user, project or local settings file is read (none of the person's hooks, permission rules,
 *   `env` or plugins), the code-running tools and WebFetch gone, the file tools confined to the working folder;
 * - `--tools`: the mode's tools by name (§7.1), never a default;
 * - `--strict-mcp-config --mcp-config <file>`: one server, `agentcomms` in session mode, and no other;
 * - `--allowedTools`: exactly that server's three tools;
 * - `--disable-slash-commands`: no skill or command;
 * - `--permission-prompts none`: whatever would ask is refused, and listed at the end;
 * - `--settings <file>`: the mode, the deny lists, auto-memory off and the instruction-file excludes (§7.3). The mode
 *   is set there and never by `--permission-mode`, so `system/init`'s `permissionMode` proves the file loaded;
 * - `--json-schema <schema>` with `report` (§5.3), built from the closed report words alone;
 * - `--session-id <uuid>` on the first turn, `--resume <uuid>` after; `--name <name>` (§2), closed words.
 *
 * Not `--safe-mode`: it drops the MCP server a session needs (Describe it's live check of 2026-10-30). Not `--bare`: it
 * reads no subscription sign-in. Never `--permission-mode bypassPermissions` or `--dangerously-skip-permissions` (W6).
 *
 * Built against the spec's §7.4 with one difference, written down for the next security review: the spec counts the
 * report schema among the file paths in the arguments, but 2.1.311's help documents `--json-schema <schema>` as the
 * schema itself (its example is inline JSON) and never as a file, unlike `--settings <file-or-json>` and `--mcp-config
 * <configs...>` ("JSON files or strings"). So the schema is passed inline. It is made of closed words only — the
 * report words `checkFlow` allows and fixed keys — so no field, token or sender text is in an argument either way.
 */

/**
 * The Claude Code versions these flags were read for: the only ones a session runs on (§7.6, Q2), kept apart from
 * judging's (`SUBSCRIPTION_JUDGE_CHECKED`), exact versions only. A new release is one line here, once its flags are read
 * and tried live, and a line in each per-version list below. 2.1.311 was read on 2026-11-21; 2.1.332, the version this
 * Mac updated itself to, on 2026-11-27, when every flag of §7 was tried live on it and found unchanged (its help differs
 * from 2.1.311's in wording only).
 */
export const NATIVE_SESSION_CHECKED: { readonly claude: readonly string[]; readonly readAt: '2026-11-27' } =
  Object.freeze({ claude: Object.freeze(['2.1.311', '2.1.332']), readAt: '2026-11-27' } as const);

/** Whether sessions may run on this version of Claude Code: only one whose flags were read for it. */
export function nativeSessionVersionChecked(version: string | null): boolean {
  return version !== null && NATIVE_SESSION_CHECKED.claude.includes(version);
}

/** A started session's mode, as the step names it (§7.1). */
export type NativeSessionMode = 'plan' | 'manual' | 'acceptEdits';

export const NATIVE_SESSION_MODES: readonly NativeSessionMode[] = Object.freeze(['plan', 'manual', 'acceptEdits']);

/** Claude Code's `permissions.defaultMode` for each mode, and its built-in tools by name (§7.1). No command, ever. */
export const NATIVE_SESSION_MODE_SETUP: Readonly<
  Record<
    NativeSessionMode,
    { readonly defaultMode: 'plan' | 'dontAsk' | 'acceptEdits'; readonly tools: readonly string[] }
  >
> = Object.freeze({
  plan: Object.freeze({ defaultMode: 'plan', tools: Object.freeze(['Read', 'Grep', 'Glob']) } as const),
  manual: Object.freeze({
    defaultMode: 'dontAsk',
    tools: Object.freeze(['Read', 'Grep', 'Glob', 'Edit', 'Write']),
  } as const),
  acceptEdits: Object.freeze({
    defaultMode: 'acceptEdits',
    tools: Object.freeze(['Read', 'Grep', 'Glob', 'Edit', 'Write']),
  } as const),
});

export function isNativeSessionMode(value: unknown): value is NativeSessionMode {
  return typeof value === 'string' && (NATIVE_SESSION_MODES as readonly string[]).includes(value);
}

/** The one MCP server a turn has, by the name its config gives it: `agentcomms`, in session mode. */
export const NATIVE_SESSION_SERVER: string = DESCRIBE_TOOL_SERVER;

/** The session-mode server's tools (§7.1): this session's own item tools, and nothing else. */
export const NATIVE_SESSION_SERVER_TOOLS: readonly string[] = Object.freeze([
  'events_lane_item',
  'events_wait',
  'events_lane_whoami',
]);

/** Each as Claude names it: `mcp__agentcomms__events_lane_item`. */
export const NATIVE_SESSION_ALLOWED_TOOLS: readonly string[] = Object.freeze(
  NATIVE_SESSION_SERVER_TOOLS.map((tool) => `mcp__${NATIVE_SESSION_SERVER}__${tool}`),
);

/**
 * Claude Code's own MCP resource tools, which it lists whenever a server is configured. The spec's §7.1 has `init`
 * show them; they are taken when listed and not required, since a tool missing is never more than a turn was given.
 */
export const NATIVE_SESSION_RESOURCE_TOOLS: readonly string[] = Object.freeze([
  'ListMcpResourcesTool',
  'ReadMcpResourceTool',
]);

/**
 * The plugins a turn's `init` may list (§7.1), by version: Claude Code's own built-ins only, each a record whose `name`
 * is one of these and whose `source` is that name `@builtin` (`path` `builtin`), as the live checks of 2026-11-27 read
 * them from real start-ups. Anything else — another plugin, a built-in name from another source, one this version does
 * not list — stops the turn (`SETUP_UNEXPECTED`).
 *
 * Why each is acceptable: none of them may bring a tool, a skill or a command into the session, since the same `init`
 * is held to the mode's tools, the three server tools and (with a report) `StructuredOutput`, with no skill and no slash
 * command; the recorded start-ups show exactly that with them loaded (rows 24a and 24d of the live checks).
 * - `cc-plugin-agents-md`: reads `AGENTS.md` beside `CLAUDE.md`; under `--restricted` it reads nothing ("project
 *   memory is off", §7.5).
 * - `cc-plugin-plugin-authoring` (both versions): hooks `skill.prompt`, `tool.check` and `tool.call`, inside Claude
 *   Code's own process, for the session's own tool uses; it lists no skill or command here.
 * - `cc-plugin-privacy` (2.1.332): hooks `tool.check` and `session.identity`; it adds no tool.
 */
export const NATIVE_SESSION_BUILTIN_PLUGINS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  '2.1.311': Object.freeze(['cc-plugin-agents-md', 'cc-plugin-plugin-authoring']),
  '2.1.332': Object.freeze(['cc-plugin-agents-md', 'cc-plugin-privacy', 'cc-plugin-plugin-authoring']),
});

/**
 * Claude Code's built-in agents, by their names on each checked version (§7.1): `init` may list these and no other.
 * Read from real start-ups by the live checks of 2026-11-27, the same five on both versions; a name missing here stops
 * every turn (`SETUP_UNEXPECTED`), so the list can only be too short, never let more through. No Task tool starts them.
 */
export const NATIVE_SESSION_BUILTIN_AGENTS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  '2.1.311': Object.freeze(['claude', 'Explore', 'general-purpose', 'Plan', 'statusline-setup']),
  '2.1.332': Object.freeze(['claude', 'Explore', 'general-purpose', 'Plan', 'statusline-setup']),
});

/**
 * The tool Claude Code adds when `--json-schema` asks for a report, and answers through (§5.3): allowed in `init` exactly
 * when the turn asked for one, never otherwise.
 */
export const NATIVE_SESSION_REPORT_TOOL = 'StructuredOutput';

/** The env key that carries the turn's token in the server's entry of the `--mcp-config` file (§4). */
export const NATIVE_SESSION_TOKEN_ENV = 'AGENTCOMMS_SESSION_TOKEN';
/** The env key that carries the turn's marker (§7.4), inherited by everything the turn starts. */
export const NATIVE_TURN_MARKER_ENV = 'AGENTCOMMS_TURN';

/** A turn's token and marker: 32 random bytes and 16, as lowercase hex. */
export const NATIVE_SESSION_TOKEN: RegExp = /^[0-9a-f]{64}$/u;
export const NATIVE_TURN_MARKER: RegExp = /^[0-9a-f]{32}$/u;

/** A Claude session id: a UUID as the CLI writes one. */
export const NATIVE_SESSION_ID: RegExp = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** A workflow's id, and a run's id, as they may stand in a session's name. */
const RULE_ID = /^[a-z0-9][a-z0-9-]{0,63}$/u;
const RUN_PART = /^[a-z0-9]{8}$/u;

/**
 * A session's name (§2): `Agent Comms · from a message · <workflow> · <run, 8 characters>`, so it reads as what it is
 * in Claude Code's own lists. Closed words only: a workflow's id and the run's.
 */
export function nativeSessionName(ruleId: string, runId: string): string {
  const run = /^[a-z]{3}_/u.test(runId) ? runId.slice(4, 12) : runId.slice(0, 8);
  if (!RULE_ID.test(ruleId) || !RUN_PART.test(run)) throw new TypeError('a session is named by closed words');
  return `Agent Comms · from a message · ${ruleId} · ${run}`;
}

/**
 * A rule's session target found by its folder starts its sessions outside a flow (design 2026-11-21 §5.1): with no run
 * and no step, its sessions are kept under the target's own key in the step's place, a word no step id can be (a step
 * id has no `:`), and under the id of the delivery that started each in the run's place (`sessionStartId`).
 */
export function targetSessionKey(target: { readonly targetId: string; readonly version: number }): string {
  return `target:${target.targetId}@${target.version}`;
}

/** Whether a session's step key is a rule's session target's (`targetSessionKey`): one no run started. */
export function isTargetSessionKey(stepId: string): boolean {
  return stepId.startsWith('target:');
}

/** The report words a session may end with (workflows design §6.4): `checkFlow`'s closed list. */
export const NATIVE_REPORT_WORDS: readonly string[] = Object.freeze([
  'done',
  'needs-the-person',
  'not-mine',
  'blocked',
]);
/** The most a reported summary may be (§5.3). */
export const NATIVE_SUMMARY_MAX = 2_000;

/** The `--json-schema` of a turn that reports (§5.3): the listed words and a summary, nothing else. */
export function nativeReportSchema(words: readonly string[]): string {
  if (words.length === 0 || words.some((word) => !NATIVE_REPORT_WORDS.includes(word)))
    throw new TypeError('a session reports closed words only');
  return JSON.stringify({
    type: 'object',
    properties: {
      outcome: { type: 'string', enum: [...new Set(words)].sort() },
      summary: { type: 'string', maxLength: NATIVE_SUMMARY_MAX },
    },
    required: ['outcome', 'summary'],
    additionalProperties: false,
  });
}

/** What one turn's flags are built from: paths Agent Comms wrote, the session's id and name, and closed words. */
export interface NativeTurnFlagsInput {
  readonly mode: NativeSessionMode;
  readonly session: { readonly id: string; readonly resume: boolean };
  readonly name: string;
  readonly settingsPath: string;
  readonly mcpConfigPath: string;
  /** The report words, when the deliver step asks for a report; else null. */
  readonly report: readonly string[] | null;
}

/** Every flag a turn passes, in order (§7.4): fixed flags, three things Agent Comms chose, and nothing a sender wrote. */
export function nativeTurnFlags(input: NativeTurnFlagsInput): readonly string[] {
  if (!isNativeSessionMode(input.mode)) throw new TypeError('a session has one of three modes');
  if (!NATIVE_SESSION_ID.test(input.session.id)) throw new TypeError('a Claude session id is a UUID');
  if (!isAbsolute(input.settingsPath) || !isAbsolute(input.mcpConfigPath))
    throw new TypeError('a turn’s files are given at absolute paths');
  if (!/^Agent Comms · from a message · [a-z0-9-]{1,64} · [a-z0-9]{8}$/u.test(input.name))
    throw new TypeError('a session is named by closed words');
  const setup = NATIVE_SESSION_MODE_SETUP[input.mode];
  return Object.freeze([
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--restricted',
    '--tools',
    setup.tools.join(','),
    '--strict-mcp-config',
    '--mcp-config',
    input.mcpConfigPath,
    '--allowedTools',
    NATIVE_SESSION_ALLOWED_TOOLS.join(','),
    '--disable-slash-commands',
    '--permission-prompts',
    'none',
    '--settings',
    input.settingsPath,
    ...(input.report === null ? [] : ['--json-schema', nativeReportSchema(input.report)]),
    ...(input.session.resume ? ['--resume', input.session.id] : ['--session-id', input.session.id]),
    '--name',
    input.name,
  ]);
}

/*
 * The guarded files (§7.3): one list, read two ways — as `permissions.deny` rules for Claude Code, and by the walk
 * (`runtime/native-session-walk.ts`) to tell which changed files are guarded. Each is a name or a folder, matched at any
 * depth, case-folded, `*` standing for any run of characters but `/`.
 */

/** One entry of a deny list: a file's name (`folder: false`) or a folder whose every file is in it (`folder: true`). */
export interface GuardedName {
  readonly pattern: string;
  readonly folder: boolean;
}

const file = (pattern: string): GuardedName => Object.freeze({ pattern, folder: false });
const folder = (pattern: string): GuardedName => Object.freeze({ pattern, folder: true });

/**
 * `Edit` denied (§7.3): files that steer an agent, run on install, build, test, commit or open, or run in CI. The walk
 * calls these guarded: none may change in any mode (`GUARDED_FILE_CHANGED`).
 */
export const NATIVE_EDIT_DENIED: readonly GuardedName[] = Object.freeze([
  file('CLAUDE.md'),
  file('CLAUDE.local.md'),
  file('AGENTS.md'),
  folder('.claude'),
  folder('.codex'),
  file('.mcp.json'),
  file('.git'),
  folder('.git'),
  // A folder holding HEAD beside objects and refs is a bare repository to git, made of ordinary names, and git runs
  // what its config names when the person uses git there (second security review, M2): without a HEAD, there is none.
  file('HEAD'),
  file('.gitattributes'),
  folder('.husky'),
  folder('.githooks'),
  // lefthook's every config name, `-local` ones too (second security review, L4).
  file('lefthook*'),
  file('.lefthook*'),
  file('.pre-commit-config.yaml'),
  file('package.json'),
  file('Makefile'),
  file('GNUmakefile'),
  file('*.mk'),
  file('justfile'),
  file('*.sh'),
  file('.envrc'),
  folder('.vscode'),
  folder('.github'),
  file('.gitlab-ci.yml'),
  folder('.circleci'),
  file('Jenkinsfile'),
  file('azure-pipelines.yml'),
  file('conftest.py'),
  file('build.rs'),
  // Package managers' own settings and hooks, and the submodules' list: each runs, or fetches, on the next install or
  // checkout (review, low).
  file('.npmrc'),
  file('.yarnrc.yml'),
  file('.pnpmfile.cjs'),
  file('bunfig.toml'),
  file('.gitmodules'),
  file('*.config.js'),
  file('*.config.cjs'),
  file('*.config.mjs'),
  file('*.config.ts'),
  // Second security review, L4: what else runs on open, build or test — mise's tasks and hooks, the linters' and
  // formatters' code configs an editor loads, TypeScript's other config modules, the task runners' files.
  file('mise.toml'),
  file('.mise.toml'),
  file('mise.*.toml'),
  file('.mise.*.toml'),
  folder('.mise'),
  file('.eslintrc.js'),
  file('.eslintrc.cjs'),
  file('.prettierrc.js'),
  file('.prettierrc.cjs'),
  file('.prettierrc.mjs'),
  file('*.config.mts'),
  file('*.config.cts'),
  file('gulpfile.*'),
  file('gruntfile.*'),
]);

/** `Read` denied (§7.3): secret-looking files and agent configuration. Best effort: Grep and Glob may not honour it. */
export const NATIVE_READ_DENIED: readonly GuardedName[] = Object.freeze([
  file('.env*'),
  file('*.pem'),
  file('*.key'),
  file('id_*'),
  file('.npmrc'),
  file('credentials*'),
  file('.mcp.json'),
  folder('.claude'),
  file('.git'),
  folder('.git'),
  file('.envrc'),
  file('client_secret*.json'),
  file('token.json'),
  file('*service-account*.json'),
  file('*.tfstate*'),
  file('.dev.vars'),
  file('*.p8'),
  file('*.p12'),
  file('*.pfx'),
  file('*.jks'),
  file('*.keystore'),
  file('.netrc'),
  file('.pgpass'),
  file('.pypirc'),
  file('.yarnrc.yml'),
  file('kubeconfig'),
  file('*prod*.env'),
  file('*.env.*'),
  // Second security review, L4: Terraform's variables, cloud service-account keys and git's stored credentials.
  file('*.tfvars*'),
  file('service_account*.json'),
  file('serviceaccount*.json'),
  file('*firebase-adminsdk*.json'),
  file('.git-credentials'),
]);

/**
 * The letters outside ASCII that this Mac's disk takes for one inside it (second security review, M1): U+017F LATIN
 * SMALL LETTER LONG S opens a name with an `s`, U+212A KELVIN SIGN one with a `k`. The ligatures that fold to two letters
 * cannot stand in a class: the walk guards every name outside ASCII after a turn (`changedKind`).
 */
const LOOK_ALIKES: Readonly<Record<string, string>> = Object.freeze({ s: '\u017F', k: '\u212A' });

/**
 * A pattern with each ASCII letter in both cases, and the look-alike the disk takes for it (`.[Gg][Ii][Tt]`,
 * `[Ss\u017F]`): this Mac's disk does not tell `.git` from `.GIT`, nor `conftest.py` from `confte\u017Ft.py`.
 */
export function bothCases(pattern: string): string {
  return pattern.replace(
    /[A-Za-z]/gu,
    (letter) => `[${letter.toUpperCase()}${letter.toLowerCase()}${LOOK_ALIKES[letter.toLowerCase()] ?? ''}]`,
  );
}

/** One entry as Claude Code's rule for `tool` (§7.3): from the worktree at any depth, `**\/…`, never a leading `/`. */
function denyRule(tool: 'Edit' | 'Read', entry: GuardedName): string {
  const glob = bothCases(entry.pattern);
  return `${tool}(**/${glob}${entry.folder ? '/**' : ''})`;
}

/** The deny rules of §7.3, `Edit(…)` and `Read(…)` only, each once. */
export function nativeDenyRules(): readonly string[] {
  return Object.freeze([
    ...new Set([
      ...NATIVE_EDIT_DENIED.map((entry) => denyRule('Edit', entry)),
      ...NATIVE_READ_DENIED.map((entry) => denyRule('Read', entry)),
    ]),
  ]);
}

/**
 * A name folded as the walk folds it (§7.2): NFC, then upper case and lower case, then NFC again, so `.GIT`, `Makefile`
 * and `makefile` are one, and so are the look-alikes this Mac's disk opens as the same file (second security review,
 * M1): `confte\u017Ft.py` (the long s) is `conftest.py`, `\u212Aubeconfig` (the Kelvin sign) is `kubeconfig`, the `st`
 * ligature is `st`. Lower case alone keeps them apart.
 */
export function foldName(name: string): string {
  return name.normalize('NFC').toUpperCase().toLowerCase().normalize('NFC');
}

/** Whether a name has a character outside printable ASCII: one the disk, or a tool, may take for another (M1). */
export function outsideAscii(name: string): boolean {
  return /[^ -~]/u.test(name);
}

/** Whether a folded name matches a pattern of a deny list, `*` any run of characters, case-folded too. */
export function nameMatches(name: string, pattern: string): boolean {
  const folded = foldName(pattern);
  const parts = folded.split('*');
  if (parts.length === 1) return name === folded;
  const [first, ...rest] = parts as [string, ...string[]];
  const last = rest.pop() as string;
  if (!name.startsWith(first) || !name.endsWith(last) || name.length < first.length + last.length) return false;
  let at = first.length;
  const end = name.length - last.length;
  for (const piece of rest) {
    const found = name.indexOf(piece, at);
    if (found === -1 || found + piece.length > end) return false;
    at = found + piece.length;
  }
  return true;
}

/** Whether a worktree-relative path (its parts folded) is in a deny list: its name a file entry, or under a folder one. */
export function inDenyList(parts: readonly string[], list: readonly GuardedName[]): boolean {
  const name = parts.at(-1);
  if (name === undefined) return false;
  return list.some((entry) =>
    entry.folder
      ? parts.slice(0, -1).some((part) => nameMatches(part, entry.pattern))
      : nameMatches(name, entry.pattern),
  );
}

/**
 * The instruction files Claude Code reads in a folder: each excluded above the worktree (§7.3). Under `--restricted` it
 * reads none, the worktree's own neither (live checks of 2026-11-27), so the excludes are moot today; they stay for a
 * version that loads them.
 */
const INSTRUCTION_NAMES: readonly string[] = Object.freeze([
  'CLAUDE.md',
  'CLAUDE.local.md',
  'AGENTS.md',
  '.claude/CLAUDE.md',
  '.claude/rules/**',
]);

/**
 * `claudeMdExcludes` (§7.3, H1): every instruction file outside the worktree — the person's own in `~/.claude`, those
 * in each folder above the worktree up to `/`, and any an `@import` reaches outside it. Absolute paths, each once.
 */
export function nativeClaudeMdExcludes(input: {
  readonly worktree: string;
  readonly home: string;
  readonly importsOutside: readonly string[];
}): readonly string[] {
  if (!isAbsolute(input.worktree) || !isAbsolute(input.home)) throw new TypeError('the folders are absolute');
  const excludes = [join(input.home, '.claude', 'CLAUDE.md'), join(input.home, '.claude', 'rules', '**')];
  for (let above = dirname(input.worktree); ; above = dirname(above)) {
    for (const name of INSTRUCTION_NAMES) excludes.push(above === sep ? `${sep}${name}` : `${above}${sep}${name}`);
    if (above === dirname(above)) break;
  }
  for (const path of input.importsOutside) if (isAbsolute(path)) excludes.push(path);
  return Object.freeze([...new Set(excludes)]);
}

/** What a turn's `--settings` file is built from. */
export interface NativeSettingsInput {
  readonly mode: NativeSessionMode;
  readonly worktree: string;
  readonly home: string;
  /** The session's own empty folder, given as `autoMemoryDirectory`. */
  readonly memoryFolder: string;
  readonly importsOutside: readonly string[];
}

/** A turn's `--settings` file (§7.3): its mode, its deny rules, auto-memory off and the instruction-file excludes. */
export function nativeSessionSettings(input: NativeSettingsInput): string {
  if (!isAbsolute(input.memoryFolder)) throw new TypeError('the memory folder is absolute');
  return `${JSON.stringify(
    {
      permissions: {
        defaultMode: NATIVE_SESSION_MODE_SETUP[input.mode].defaultMode,
        deny: nativeDenyRules(),
      },
      autoMemoryEnabled: false,
      autoMemoryDirectory: input.memoryFolder,
      claudeMdExcludes: nativeClaudeMdExcludes(input),
    },
    null,
    2,
  )}\n`;
}

/** How the session-mode server is started: Agent Comms' own program, by its absolute path, and fixed words. */
export interface NativeSessionServer {
  readonly command: string;
  readonly args: readonly string[];
}

/**
 * A turn's `--mcp-config` file (§4, §7.4): one server, `agentcomms`, in session mode, and the turn's token in its
 * entry's `env` alone — never in an argument, a log line or an error.
 */
export function nativeMcpConfig(server: NativeSessionServer, token: string): string {
  if (!isAbsolute(server.command)) throw new TypeError('the server runs at an absolute path');
  if (!NATIVE_SESSION_TOKEN.test(token)) throw new TypeError('a turn’s token is 32 random bytes');
  return `${JSON.stringify(
    {
      mcpServers: {
        [NATIVE_SESSION_SERVER]: {
          type: 'stdio',
          command: server.command,
          args: [...server.args],
          env: { [NATIVE_SESSION_TOKEN_ENV]: token },
        },
      },
    },
    null,
    2,
  )}\n`;
}

/** What a turn's start-up must show (§7.1), and against what. */
export interface NativeInitExpected {
  readonly mode: NativeSessionMode;
  readonly worktree: string;
  readonly version: string;
  /** Whether the turn asked for a report (`--json-schema`), which adds `StructuredOutput`. */
  readonly report: boolean;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const none = (value: unknown): boolean => value === undefined || (Array.isArray(value) && value.length === 0);

/**
 * The built-in plugins an `init` lists, by name, when every record is one of this version's (`name` pinned, `source`
 * that name `@builtin`, `path` `builtin` when said); null when any is not, or the list is not one.
 */
function builtInPlugins(value: unknown, version: string): readonly string[] | null {
  const pinned = NATIVE_SESSION_BUILTIN_PLUGINS[version];
  if (pinned === undefined || !Array.isArray(value)) return null;
  const out: string[] = [];
  for (const item of value) {
    if (!isRecord(item) || typeof item.name !== 'string' || !pinned.includes(item.name)) return null;
    if (item.source !== `${item.name}@builtin`) return null;
    if (item.path !== undefined && item.path !== 'builtin') return null;
    out.push(item.name);
  }
  return new Set(out).size === out.length ? out : null;
}

/** A list's names: strings as they are, records by their `name`; null when any item is neither. */
function names(value: unknown): readonly string[] | null {
  if (!Array.isArray(value)) return null;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === 'string') out.push(item);
    else if (isRecord(item) && typeof item.name === 'string') out.push(item.name);
    else return null;
  }
  return out;
}

/**
 * Whether a turn's `system/init` is exactly what it was given (§7.1): its tools the mode's, the three server tools,
 * (when listed) Claude Code's resource tools and, for a turn that asked for a report, `StructuredOutput`, and nothing
 * else; `agentcomms` the one server, connected; only this version's built-in plugins; no skill and no slash command;
 * built-in agents only; `permissionMode` the mode's, which proves the settings file loaded (§7.3); and `cwd` the
 * worktree. Anything else, or anything unreadable, is no.
 */
export function nativeInitAllowed(init: Readonly<Record<string, unknown>>, expected: NativeInitExpected): boolean {
  if (init.type !== 'system' || init.subtype !== 'init') return false;
  const setup = NATIVE_SESSION_MODE_SETUP[expected.mode];
  const required = new Set([...setup.tools, ...NATIVE_SESSION_ALLOWED_TOOLS]);
  const allowed = new Set([
    ...required,
    ...NATIVE_SESSION_RESOURCE_TOOLS,
    ...(expected.report ? [NATIVE_SESSION_REPORT_TOOL] : []),
  ]);
  const tools = Array.isArray(init.tools) && init.tools.every((tool) => typeof tool === 'string') ? init.tools : null;
  if (tools === null || new Set(tools).size !== tools.length) return false;
  if (tools.some((tool) => !allowed.has(tool)) || [...required].some((tool) => !tools.includes(tool))) return false;
  const servers = init.mcp_servers;
  if (
    !Array.isArray(servers) ||
    servers.length !== 1 ||
    !isRecord(servers[0]) ||
    servers[0].name !== NATIVE_SESSION_SERVER ||
    servers[0].status !== 'connected'
  )
    return false;
  if (builtInPlugins(init.plugins, expected.version) === null) return false;
  if (!none(init.skills) || !none(init.slash_commands)) return false;
  const builtIn = NATIVE_SESSION_BUILTIN_AGENTS[expected.version];
  const agents = init.agents === undefined ? [] : names(init.agents);
  if (builtIn === undefined || agents === null || agents.some((agent) => !builtIn.includes(agent))) return false;
  if (init.permissionMode !== setup.defaultMode) return false;
  return init.cwd === expected.worktree;
}

/** Why a turn ended without its outcome (§7.10): closed words, never the program's own output. */
export type NativeTurnReason =
  | 'SETUP_UNEXPECTED'
  | 'GUARDED_FILE_CHANGED'
  | 'INSTRUCTIONS_CHANGED'
  | 'TURN_DEADLINE'
  | 'STOPPED_BY_YOU'
  | 'SERVICE_RESTARTED'
  | 'PROGRAM_FAILED'
  | 'NOT_SIGNED_IN'
  | 'PROGRAM_UNAVAILABLE'
  | 'PROGRAM_VERSION_NOT_CHECKED'
  | 'SESSIONS_OFF'
  // The worktree grew past what the walk reads in a turn, so its changes could not all be seen (review, low).
  | 'FOLDER_TOO_LARGE';

/** The words a turn ends with (§5.4): how it ended, or with `report` the word it reported. */
export type NativeTurnOutcome = 'completed' | 'failed' | 'stopped';

/** One tool use the turn wanted and was refused (§6.1), as Claude Code lists it: its tool, and a path when it named one. */
export interface NativeDenial {
  readonly tool: string;
  readonly path: string | null;
}

const TOOL_NAME = /^[A-Za-z0-9_.:-]{1,128}$/u;
/** The most refused uses a turn keeps, and the most of a path kept for one. */
const MAX_DENIALS = 50;
const MAX_DENIAL_PATH = 1_024;

/** The refused uses a `result` lists (`permission_denials`), held to their shape: a tool's name and a path, if any. */
export function nativeDenials(value: unknown): readonly NativeDenial[] {
  if (!Array.isArray(value)) return [];
  const out: NativeDenial[] = [];
  for (const entry of value) {
    if (out.length >= MAX_DENIALS) break;
    if (!isRecord(entry) || typeof entry.tool_name !== 'string' || !TOOL_NAME.test(entry.tool_name)) continue;
    const input = isRecord(entry.tool_input) ? entry.tool_input : {};
    const path = [input.file_path, input.path, input.notebook_path].find((item) => typeof item === 'string');
    out.push({
      tool: entry.tool_name,
      path: typeof path === 'string' && path.length <= MAX_DENIAL_PATH ? path : null,
    });
  }
  return Object.freeze(out);
}

/** A turn's report, as `--json-schema`'s `structured_output` gives it: a listed word and its summary; else null. */
export function nativeReport(
  value: unknown,
  words: readonly string[],
): { readonly outcome: string; readonly summary: string } | null {
  if (!isRecord(value)) return null;
  const keys = Object.keys(value).sort().join(',');
  if (keys !== 'outcome,summary' && keys !== 'outcome') return null;
  if (typeof value.outcome !== 'string' || !words.includes(value.outcome)) return null;
  const summary = value.summary ?? '';
  if (typeof summary !== 'string') return null;
  return { outcome: value.outcome, summary: [...summary].slice(0, NATIVE_SUMMARY_MAX).join('') };
}

/** What a failed result says when the sign-in is the reason: Claude Code's own words for it, never shown. */
const NOT_SIGNED_IN =
  /not logged in|please run \/login|invalid api key|oauth token (?:has )?expired|authentication_error/iu;

/** Whether a `result` event's text says the program is not signed in. */
export function nativeNotSignedIn(result: Readonly<Record<string, unknown>>): boolean {
  const said = [result.result, result.error, result.subtype].filter((item) => typeof item === 'string').join('\n');
  return NOT_SIGNED_IN.test(said);
}
