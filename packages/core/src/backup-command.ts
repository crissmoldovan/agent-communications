import {
  type BackupDeps,
  type BackupList,
  type BackupListed,
  type BackupMade,
  BEFORE_RESTORE,
  createBackup,
  listBackups,
  type RestoreResult,
  restoreBackup,
  sizeWords,
} from './backups.ts';
import { type OutputOptions, writeResult } from './cli-runtime.ts';
import type { Core } from './core.ts';
import { CommsError } from './errors.ts';
import { refusePersonOnly } from './person-only.ts';
import { escapeForDisplay } from './render.ts';

/**
 * `agentcomms backup list|create|restore`: the backups taken before updates (design 2026-11-20-backups-before-updates
 * §4), the person's alone. Each is refused inside an MCP server's process and under an agent's marker before anything is
 * read, and no MCP tool reaches them: a backup holds the secrets folder as it is on disk. A restore takes more: the
 * person's own origin — an interactive terminal, or the Agent Comms app by its running code (`person`). Lives beside
 * `cli.ts`, which imports it; nothing else may.
 */

const WHAT: Readonly<Record<string, string>> = Object.freeze({
  list: "list the backups of Agent Comms' data",
  create: "back up Agent Comms' data",
  restore: "restore a backup of Agent Comms' data",
});

const HINT = 'Run it at your own terminal.';

/**
 * Restore is held in this build (the owner, 2026-11-20: "backups now, Restore later"): backups are taken before every
 * update and by hand, and `backup restore` refuses until restore has passed a clean review. Turning it on is this one
 * constant; the operation (`restoreBackup`) and its tests stay as they are.
 */
export const RESTORE_AVAILABLE = false;
const AGENT_HINT = 'Ask the person to run it at their own terminal.';
const USAGE =
  'usage: backup list | backup create [--reason <words>] | backup restore <id> [--settings [--strictest]] [--replace-before-restore]';

export interface BackupCommandInput {
  readonly sub: string | undefined;
  /** The words after the subcommand. */
  readonly words: readonly string[];
  readonly reason: string | undefined;
  readonly settings: boolean;
  /** Give up the `before-restore` copy an unfinished or failed restore left, to restore something else. */
  readonly replaceBeforeRestore: boolean;
  /** With `--settings`: write a missing or unparsable config.json from the backup at its strictest (§4). */
  readonly strictest?: boolean | undefined;
  /**
   * The person's origin, for a restore (`assertPersonOrigin`): refused unless it is an interactive terminal or the app
   * by its running code; which of the two, for the audit line.
   */
  readonly person: (what: string) => Promise<'cli' | 'app'>;
}

function usage(message: string): CommsError {
  return new CommsError('USAGE', message, { hint: USAGE });
}

export async function backupCommand(
  core: Core,
  env: NodeJS.ProcessEnv,
  input: BackupCommandInput,
  output: OutputOptions,
  deps: BackupDeps = {},
): Promise<void> {
  const { sub, words } = input;
  if (sub === undefined || !Object.hasOwn(WHAT, sub)) throw usage(USAGE);
  refusePersonOnly(env, WHAT[sub] as string, HINT, AGENT_HINT);
  if (input.settings && sub !== 'restore') throw usage('--settings is an option of backup restore only');
  if (input.replaceBeforeRestore && sub !== 'restore') {
    throw usage('--replace-before-restore is an option of backup restore only');
  }
  if (input.strictest === true && !(sub === 'restore' && input.settings)) {
    throw usage('--strictest is an option of backup restore --settings only');
  }
  const given = { env, ...deps };
  if (sub === 'list') {
    if (words.length > 0) throw usage('usage: backup list');
    writeResult(await listBackups(core, deps.platform), output, renderList);
    return;
  }
  if (sub === 'create') {
    if (words.length > 0) throw usage('usage: backup create [--reason <words>]');
    writeResult(await createBackup(core, { reason: input.reason }, given), output, renderMade);
    return;
  }
  if (!(deps.restoreAvailable ?? RESTORE_AVAILABLE)) {
    throw new CommsError('USAGE', 'backup restore is not available in this release yet', {
      hint: 'Your backups are kept (backup list), and can be put back once restore ships. Ask for help if you need one back now.',
    });
  }
  const [id, ...extra] = words;
  if (id === undefined || extra.length > 0) {
    throw usage('usage: backup restore <id> [--settings [--strictest]] [--replace-before-restore]');
  }
  const origin = await input.person(
    input.replaceBeforeRestore
      ? "restore a backup of Agent Comms' data, giving up the copy kept before the last restore"
      : input.strictest === true
        ? "restore a backup of Agent Comms' data and rewrite its configuration at its strictest"
        : input.settings
          ? "restore a backup of Agent Comms' data and repair its settings"
          : "restore a backup of Agent Comms' data",
  );
  writeResult(
    await restoreBackup(
      core,
      id,
      {
        settings: input.settings,
        replaceBeforeRestore: input.replaceBeforeRestore,
        strictest: input.strictest === true,
        origin,
      },
      given,
    ),
    output,
    renderRestore,
  );
}

function partsWords(parts: readonly string[]): string {
  return parts.length === 0 ? 'nothing' : parts.join(', ');
}

/** What a backup was for, from its manifest — cleaned when read, and escaped again for the terminal. */
function whatFor({ manifest }: BackupListed): string {
  if (manifest === null) return '(its manifest cannot be read: it cannot be restored)';
  const why =
    manifest.beforeRestoreOf !== null
      ? `before restoring ${manifest.beforeRestoreOf}`
      : manifest.to !== null
        ? `${manifest.reason}, ${manifest.from} to ${manifest.to}`
        : `${manifest.reason}, on ${manifest.from}`;
  return `${escapeForDisplay(why)}  ${sizeWords(manifest.bytes)}`;
}

function renderList(list: BackupList): string {
  const lines: string[] = [];
  if (list.backups.length === 0) lines.push(`No backups yet in ${list.folder}.`);
  else {
    lines.push(`Backups in ${list.folder}, newest first; the last ${list.keep} are kept:`);
    for (const backup of list.backups) lines.push(`  ${backup.id}  ${whatFor(backup)}`);
  }
  if (list.beforeRestore !== null) {
    const at = list.beforeRestore.manifest?.createdAt ?? '';
    lines.push(`Before a restore (${at}), not one of the ${list.keep}: ${whatFor(list.beforeRestore)}`);
    lines.push(`  backup restore ${BEFORE_RESTORE} puts it back.`);
  }
  for (const copy of list.recoverable) {
    lines.push(
      `Recoverable, set aside when a restore was interrupted: ${copy.id}  ${copy.manifest === null ? '(never finished: it cannot be restored)' : whatFor(copy)}`,
    );
  }
  if (list.lastRestore !== null) {
    // With the slot out of its place, the copy a crash left is what undoes it: `.slot-next-*` first.
    const leftover =
      list.beforeRestore === null
        ? (list.recoverable
            .map((copy) => copy.id)
            .filter((id) => id.startsWith('.slot-next-') || id.startsWith('.slot-prev-'))
            .sort((a, b) => Number(b.startsWith('.slot-next-')) - Number(a.startsWith('.slot-next-')))[0] ?? null)
        : null;
    lines.push(
      `The last restore, of ${escapeForDisplay(list.lastRestore.id)} at ${escapeForDisplay(list.lastRestore.at)}, ${list.lastRestore.state === 'failed' ? 'failed' : 'did not finish'}: backup restore ${leftover ?? BEFORE_RESTORE} undoes it.`,
    );
  }
  if (list.timeMachine === 'not-excluded') lines.push('Time Machine does not leave the backups out yet.');
  return lines.join('\n');
}

function renderMade(made: BackupMade): string {
  const lines = [
    `Backed up into ${made.path} (${sizeWords(made.manifest.bytes)}): ${partsWords(made.manifest.parts.map((part) => part.part))}.`,
  ];
  if (made.links.length > 0)
    lines.push(`Links left out, never followed: ${made.links.map(escapeForDisplay).join(', ')}.`);
  if (made.removed.length > 0) lines.push(`Removed the oldest: ${made.removed.join(', ')}.`);
  if (made.timeMachine === 'not-excluded') {
    lines.push('Time Machine could not be told to leave the backups out; it is asked again next time.');
  }
  return lines.join('\n');
}

function renderRestore(result: RestoreResult): string {
  const lines = [`Restored ${result.id}: ${partsWords(result.restored)}.`];
  lines.push(`Left exactly as they are: ${result.keptLive.join(', ')}.`);
  if (!result.settings) {
    lines.push('Settings and keys were left as they are: --settings repairs those missing or unreadable here.');
  }
  if (result.settings) {
    lines.push(
      result.settingsRepaired.length > 0
        ? `Repaired: ${result.settingsRepaired.join(', ')}.`
        : 'No settings needed repair: every one here reads.',
    );
  }
  if (result.settingsStrictest) {
    lines.push(
      'config.json here was missing or did not load, so it came back at its strictest: nothing sends, every change waits for your terminal, Slack reads only, and so on for every setting that can loosen. Loosen each again as usual. No secret came back: each connection asks you to sign in again.',
    );
  }
  if (result.approvalsVoided) {
    lines.push(
      `Every approval not yet used was voided: ${result.approvalsExpired === 1 ? '1 was' : `${result.approvalsExpired} were`} marked expired, and every send epoch and the standing epoch were raised, so whatever needs one asks again.`,
    );
  }
  if (result.settingsLeft.length > 0) lines.push(`Left as they are: ${result.settingsLeft.join(', ')}.`);
  if (result.linksLeft.length > 0) {
    lines.push(`Links left as they are: ${result.linksLeft.map(escapeForDisplay).join(', ')}.`);
  }
  if (result.left.length > 0) lines.push(`Not in that backup, so left as they are: ${result.left.join(', ')}.`);
  if (result.eventSettings === 'backup') {
    lines.push(
      'No live event database could be read here, so nothing of it can be trusted: the relay, the folders a session may work in and the judge budget come back empty, and keys, projects, Linear connections, test cases and local models are the backup’s, with everything still switched off; the event service starts a new master key. Set each again as you want it.',
    );
  }
  if (result.keptDatabases.includes('state/events/events.sqlite')) {
    lines.push('The backup holds no event database; yours is kept.');
  }
  if (result.keptDatabases.includes('search/search.sqlite')) {
    lines.push('The backup holds no Search database; yours is kept.');
  }
  const otherDatabases = result.keptDatabases.filter(
    (path) => path !== 'state/events/events.sqlite' && path !== 'search/search.sqlite',
  );
  if (otherDatabases.length > 0) {
    lines.push(`Databases the backup does not hold, kept: ${otherDatabases.map(escapeForDisplay).join(', ')}.`);
  }
  if (result.eventSettings === 'before-restore') {
    lines.push(
      'Your own settings in the event database — the relay and its folders, the judge budget, projects, Linear connections, keys, test cases and local models — come back as they were before the restore it undoes.',
    );
  }
  if (result.undidPending) {
    lines.push(
      'Nothing had changed since the last restore — checked file by file — and the event service had not taken it up, so what was there before it is back exactly, with nothing switched off, and the event service starts on it as it was.',
    );
  } else if (result.changedSinceRestore.length > 0) {
    lines.push(
      `Since the last restore, ${result.changedSinceRestore.map(escapeForDisplay).join(', ')} changed, so this undo was a restore like any other.`,
    );
  }
  if (result.collection === 'off') {
    lines.push(
      'Collection is off, and so is every workflow, judge kind and subscriber the restored event database holds: none runs until you switch it on again, each with its approval.',
    );
  }
  lines.push(
    `What was there before is kept as before a restore: the command backup restore ${result.before} puts it back.`,
  );
  if (result.slotKeptAside !== null) {
    lines.push(
      `The before-restore copy it replaced held event settings nothing else holds, so it is kept as ${result.slotKeptAside}: the command backup restore ${result.slotKeptAside} puts it back.`,
    );
  }
  if (result.service === 'started') lines.push('The event service was stopped for it, and started again.');
  if (result.service === 'not-started') {
    lines.push(
      `The event service was stopped for it, and did not start again here${result.serviceNote === undefined ? '' : ` (${result.serviceNote})`}: the app, when it is open, starts it at its next look, its switch on; or start the event service at a terminal.`,
    );
  }
  return lines.join('\n');
}
