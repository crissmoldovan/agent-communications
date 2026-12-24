import { parseArgs } from 'node:util';
import type { ActivityLine } from './activity.ts';
import { approveAndWaitSentence } from './approval-handoffs.ts';
import type { PublicApprovalView } from './approval-outcome.ts';
import { kindOf } from './approval-stored.ts';
import { renderApprovalWait } from './approval-wait-surface.ts';
import type { BackupDeps } from './backups.ts';
import type { BehaviourAct } from './behaviour.ts';
import type { AppOriginCheck, gatedChangeAtTerminal as gatedChangeAtTerminalNow } from './change-flow.ts';
import type { PreparedChange } from './changes.ts';
import { helpText } from './cli.ts';
import {
  colorEnabled,
  defaultStreams,
  type OutputOptions,
  pathOverridesFromCliOptions,
  runCommand,
  type Streams,
  writeError,
  writeResult,
} from './cli-runtime.ts';
import { openCore } from './core.ts';
import { desktopAppOrigin } from './desktop-origin.ts';
import { CommsError, EXIT_CODES } from './errors.ts';
import {
  type CliHandoffs,
  CORE_CALLER,
  cliHandoffs,
  type Handoff,
  handoffSentence,
  handoffSentenceToFill,
  handoffText,
} from './handoffs.ts';
import { APPROVAL_ID_PATTERN } from './ids.ts';
import { installExitStatus, type Launcher, type SupportedClient } from './mcp-install.ts';
import { markMcpServerProcess } from './mcp-marker.ts';
import { parseOrganisation } from './name-grammar.ts';
import type { NamesMigrationRow, NotApplicableRename } from './names.ts';
import { wholeNumber } from './numbers.ts';
import type { AccountNameResultV1, AccountNamesResultV1 } from './operations/account-names.ts';
import type {
  ActivityItemsResult,
  ActivityMineResult,
  ActivitySessionsResult,
  ActivitySettingsReport,
  ActivitySettingsRequest,
  ActivitySettingsResult,
  ActivityShowResult,
  ActivityTranscriptResult,
  ShownActivitySession,
} from './operations/activity.ts';
import type { ActivityFoldersResult } from './operations/activity-folders.ts';
import type { ActivityPeopleResult } from './operations/activity-people.ts';
import type { ActivityWritesResult } from './operations/activity-writes.ts';
import type { AttachChangeKind, AttachChangeResult, AttachEntry, AttachReport } from './operations/attach-settings.ts';
import type { BehaviourChangeRequest, BehaviourChangeResult, BehaviourReport } from './operations/behaviour.ts';
import type { ChangePolicyReport } from './operations/change-policy.ts';
import type {
  LabelApplyPreview,
  LabelApplyResult,
  LabelChangeRequest,
  LabelChangeResult,
  LabelReport,
  LabelShowRequest,
} from './operations/label.ts';
import type { OrganisationView, OrgChangeResult, OrgCheckV1, OrgRemoveResult } from './operations/organisations.ts';
import type { ProfileInitResult, ProfileView } from './operations/profile.ts';
import type { ChannelsReport, ServerUninstallRequest, ServerUninstallResult } from './operations/servers.ts';
import type { StandingChangeRequest, StandingReport, StandingView } from './operations/standing.ts';
import type { TakePersonResult, TakesListResult } from './operations/takes.ts';
import type { TakingChangeRequest, TakingChangeResult, TakingReport } from './operations/taking.ts';
import type { TenantAdoptResultV1, TenantViewV1 } from './operations/tenants.ts';
import type { UpdateDeps } from './operations/update.ts';
import type { UpdateJobResult } from './operations/update-job.ts';
import type { UpdateRollbackResult } from './operations/update-rollback.ts';
import type { UpdateLevelResult, UpdatePauseResult, UpdateResumeResult } from './operations/update-settings.ts';
import { profileSourcePath, shownPath, shownText } from './organisations.ts';
import { homeDirectory, resolvePaths, shortenHome } from './paths.ts';
import { assertPersonOrigin, attestedApp } from './person-only.ts';
import {
  escapeForDisplay,
  renderDoctor,
  renderInstall,
  renderInstalls,
  renderPrune,
  renderUpdate,
  renderUpdateCheck,
  renderUpdateStatus,
  truncateDisplay,
} from './render.ts';
import { dailySearchPrune } from './search/daily-prune.ts';
import type { SearchDeps } from './search/indexer.ts';
import { SEARCH_OPTIONS } from './search/options.ts';
import type { KeyringModule } from './secrets.ts';
import { type ExactPlace, parseExpiry } from './standing.ts';
import { neutralise, wrapUntrusted } from './untrusted.ts';
import type { BackgroundDeps, BackgroundOutcome, BackgroundRunResult } from './update-background.ts';
import { UPDATE_CHECK_CHILD_COMMAND } from './update-check-child.ts';
import type { UpdateJobDeps } from './update-job.ts';
import { updateCheckSwitchedOff } from './update-state.ts';
import { VERSION } from './version.ts';

/**
 * The program of `agentcomms`, the provider-neutral command (its entry and usage table are `cli.ts`).
 *
 * Every command here is an operation in `src/operations/` that the core MCP server's tool calls too, and every one
 * that changes something goes through `gatedChangeAtTerminal`: a person at a terminal approves there and then, and an
 * agent gets the preview and an approval id (exit 10) and runs the command again with `--approval <id>`.
 *
 * Nothing a library imports may import this file, nor `cli.ts`, which starts `main()` when the running script is called
 * `cli.mjs`, which is what every product's CLI is called.
 */

/**
 * A function of a module this program does not import until the function is called. The program is loaded for every
 * command, so whatever it imports at the top every command loads: every operation, the update machinery, Search and
 * the organisation profiles were loaded before an argument was read, for a read that needs one operation and the
 * configuration. What every command needs — the configuration and the stores (`core.ts`), the output, the help — is
 * still imported here; each command's own code is loaded when its action calls it. A function that answered at once
 * answers a promise instead, and its callers await it.
 */
type Lazy<F> = F extends (...args: infer A) => infer R ? (...args: A) => Promise<Awaited<R>> : never;

function lazy<M, K extends keyof M>(load: () => Promise<M>, name: K): Lazy<M[K]> {
  const call = async (...args: unknown[]) => ((await load())[name] as (...args: unknown[]) => unknown)(...args);
  return call as Lazy<M[K]>;
}

const approveChangeAtTerminal = lazy(() => import('./change-flow.ts'), 'approveChangeAtTerminal');
const refuseUnclaimedApproval = lazy(() => import('./change-flow.ts'), 'refuseUnclaimedApproval');
const touchedFolders = lazy(() => import('./change-flow.ts'), 'touchedFolders');
const connectionCommand = lazy(() => import('./connection-command.ts'), 'connectionCommand');
const backupCommand = lazy(() => import('./backup-command.ts'), 'backupCommand');
const describeAccountsOption = lazy(() => import('./gateway/describe.ts'), 'describeAccountsOption');
const accountName = lazy(() => import('./operations/account-names.ts'), 'accountName');
const accountNames = lazy(() => import('./operations/account-names.ts'), 'accountNames');
const activityFolders = lazy(() => import('./operations/activity-folders.ts'), 'activityFolders');
const activityPeople = lazy(() => import('./operations/activity-people.ts'), 'activityPeople');
const activityWrites = lazy(() => import('./operations/activity-writes.ts'), 'activityWrites');
const activityItems = lazy(() => import('./operations/activity.ts'), 'activityItems');
const activityMine = lazy(() => import('./operations/activity.ts'), 'activityMine');
const activitySessions = lazy(() => import('./operations/activity.ts'), 'activitySessions');
const activitySettingsChange = lazy(() => import('./operations/activity.ts'), 'activitySettingsChange');
const activitySettingsReport = lazy(() => import('./operations/activity.ts'), 'activitySettingsReport');
const activityShow = lazy(() => import('./operations/activity.ts'), 'activityShow');
const activityTranscript = lazy(() => import('./operations/activity.ts'), 'activityTranscript');
const waitForApproval = lazy(() => import('./operations/approval-wait.ts'), 'waitForApproval');
const attachChange = lazy(() => import('./operations/attach-settings.ts'), 'attachChange');
const attachReport = lazy(() => import('./operations/attach-settings.ts'), 'attachReport');
const behaviourChange = lazy(() => import('./operations/behaviour.ts'), 'behaviourChange');
const behaviourReport = lazy(() => import('./operations/behaviour.ts'), 'behaviourReport');
const changePolicyChange = lazy(() => import('./operations/change-policy.ts'), 'changePolicyChange');
const changePolicyReport = lazy(() => import('./operations/change-policy.ts'), 'changePolicyReport');
const refuseApprovalWithoutChange = lazy(() => import('./operations/change-policy.ts'), 'refuseApprovalWithoutChange');
const labelChange = lazy(() => import('./operations/label.ts'), 'labelChange');
const labelReport = lazy(() => import('./operations/label.ts'), 'labelReport');
const labelApply = lazy(() => import('./operations/label.ts'), 'labelApply');
const labelApplyPreview = lazy(() => import('./operations/label.ts'), 'labelApplyPreview');
const auditTail = lazy(() => import('./operations/maintenance.ts'), 'auditTail');
const corePaths = lazy(() => import('./operations/maintenance.ts'), 'corePaths');
const doctor = lazy(() => import('./operations/maintenance.ts'), 'doctor');
const listApprovals = lazy(() => import('./operations/maintenance.ts'), 'listApprovals');
const revokeApproval = lazy(() => import('./operations/maintenance.ts'), 'revokeApproval');
const namesDryRun = lazy(() => import('./operations/names-migrate.ts'), 'namesDryRun');
const namesMigration = lazy(() => import('./operations/names-migrate.ts'), 'namesMigration');
const orgAddChange = lazy(() => import('./operations/organisations.ts'), 'orgAddChange');
const orgCheck = lazy(() => import('./operations/organisations.ts'), 'orgCheck');
const orgList = lazy(() => import('./operations/organisations.ts'), 'orgList');
const orgRemoveChange = lazy(() => import('./operations/organisations.ts'), 'orgRemoveChange');
const orgShow = lazy(() => import('./operations/organisations.ts'), 'orgShow');
const orgUpdateChange = lazy(() => import('./operations/organisations.ts'), 'orgUpdateChange');
const profileInit = lazy(() => import('./operations/profile.ts'), 'profileInit');
const profileView = lazy(() => import('./operations/profile.ts'), 'profileView');
const migrationLeftoversError = lazy(() => import('./operations/secrets-migrate.ts'), 'migrationLeftoversError');
const secretsMigration = lazy(() => import('./operations/secrets-migrate.ts'), 'secretsMigration');
const channelsAvailable = lazy(() => import('./operations/servers.ts'), 'channelsAvailable');
const installVerification = lazy(() => import('./operations/servers.ts'), 'installVerification');
const serverInstallChange = lazy(() => import('./operations/servers.ts'), 'serverInstallChange');
const serverInstallsChange = lazy(() => import('./operations/servers.ts'), 'serverInstallsChange');
const serverPruneChange = lazy(() => import('./operations/servers.ts'), 'serverPruneChange');
const serverUninstallChange = lazy(() => import('./operations/servers.ts'), 'serverUninstallChange');
const standingChange = lazy(() => import('./operations/standing.ts'), 'standingChange');
const standingReport = lazy(() => import('./operations/standing.ts'), 'standingReport');
const toolsInstall = lazy(() => import('./operations/tools-install.ts'), 'toolsInstall');
const channelInstallChange = lazy(() => import('./operations/tools-install.ts'), 'channelInstallChange');
const giveTake = lazy(() => import('./operations/takes.ts'), 'giveTake');
const keepTake = lazy(() => import('./operations/takes.ts'), 'keepTake');
const listTakes = lazy(() => import('./operations/takes.ts'), 'listTakes');
const releaseTake = lazy(() => import('./operations/takes.ts'), 'releaseTake');
const takingChange = lazy(() => import('./operations/taking.ts'), 'takingChange');
const takingReport = lazy(() => import('./operations/taking.ts'), 'takingReport');
const tenantAdd = lazy(() => import('./operations/tenants.ts'), 'tenantAdd');
const tenantAdopt = lazy(() => import('./operations/tenants.ts'), 'tenantAdopt');
const tenantJobs = lazy(() => import('./operations/tenants.ts'), 'tenantJobs');
const tenantLabel = lazy(() => import('./operations/tenants.ts'), 'tenantLabel');
const tenantRemove = lazy(() => import('./operations/tenants.ts'), 'tenantRemove');
const tenantShow = lazy(() => import('./operations/tenants.ts'), 'tenantShow');
const tenantsList = lazy(() => import('./operations/tenants.ts'), 'tenantsList');
const tenantMoveChange = lazy(() => import('./operations/tenants.ts'), 'tenantMoveChange');
const updateChange = lazy(() => import('./operations/update.ts'), 'updateChange');
const updateCheck = lazy(() => import('./operations/update.ts'), 'updateCheck');
const updateJobChange = lazy(() => import('./operations/update-job.ts'), 'updateJobChange');
const updateRollbackChange = lazy(() => import('./operations/update-rollback.ts'), 'updateRollbackChange');
const updateLevelChange = lazy(() => import('./operations/update-settings.ts'), 'updateLevelChange');
const updatePause = lazy(() => import('./operations/update-settings.ts'), 'updatePause');
const updateResume = lazy(() => import('./operations/update-settings.ts'), 'updateResume');
const updateStatus = lazy(() => import('./operations/update-status.ts'), 'updateStatus');
const runSearchCommand = lazy(() => import('./search/command.ts'), 'runSearchCommand');
const approveStandingAtTerminal = lazy(() => import('./standing-flow.ts'), 'approveStandingAtTerminal');
const runBackgroundUpdate = lazy(() => import('./update-background.ts'), 'runBackgroundUpdate');
const runUpdateCheckChild = lazy(() => import('./update-check.ts'), 'runUpdateCheckChild');
const terminalUpdateHooks = lazy(() => import('./update-check.ts'), 'terminalUpdateHooks');
const exemptFromUpdateNotice = lazy(() => import('./update-gate.ts'), 'exemptFromUpdateNotice');
const updateNoticeAtTerminal = lazy(() => import('./update-gate.ts'), 'updateNoticeAtTerminal');
const stateReleaseVerifier = lazy(() => import('./update-provenance.ts'), 'stateReleaseVerifier');
const npmRegistry = lazy(() => import('./update-release.ts'), 'npmRegistry');

/** `gatedChangeAtTerminal`, loaded when a change is made: its own function, as `lazy` keeps no type parameter. */
async function gatedChangeAtTerminal<T>(...args: Parameters<typeof gatedChangeAtTerminalNow<T>>): Promise<T> {
  const { gatedChangeAtTerminal: gated } = await import('./change-flow.ts');
  return gated(...args);
}

/** A usage error, its hint the help of this installation: `help`, located (`CliHandoffs.own(['--help'])`). */
/**
 * One line of `approvals list`: the id and the state (`corrupt` for a record that cannot be used), then what the record
 * has of these — its policy, when it expires, why it is corrupt, and that an earlier release prepared it.
 */
function approvalLine(approval: PublicApprovalView): string {
  return [
    approval.approvalId,
    approval.state.padEnd(8),
    ...(approval.claimable === true ? ['claimable'] : []),
    ...(approval.route !== undefined ? [`route ${approval.route}`] : []),
    ...(approval.expiresAt !== undefined && (approval.state === 'pending' || approval.state === 'approved')
      ? [`expires ${approval.usableUntil ?? approval.expiresAt}`]
      : []),
    ...(approval.reason !== undefined ? [`(${approval.reason})`] : []),
    ...(approval.legacy === true ? ['(prepared by an earlier release)'] : []),
  ].join('  ');
}

function usageError(message: string, help: Handoff): CommsError {
  return new CommsError('USAGE', message, { hint: handoffSentence(help, (command) => `Run ${command}.`) });
}

function parse(argv: string[]) {
  return parseArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    // Where each option and word was, so `org update --for-other-addresses on` can take the word after the flag.
    tokens: true,
    options: {
      json: { type: 'boolean', default: false },
      'no-color': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
      version: { type: 'boolean', short: 'v', default: false },
      inbox: { type: 'string' },
      account: { type: 'string' },
      workspace: { type: 'string' },
      'read-only': { type: 'boolean', default: false },
      since: { type: 'string' },
      limit: { type: 'string' },
      state: { type: 'string' },
      'wait-seconds': { type: 'string' },
      to: { type: 'string' },
      rename: { type: 'string', multiple: true },
      'dry-run': { type: 'boolean', default: false },
      // No longer answers anything: kept so that it is refused with what to do instead, not as an unknown option.
      yes: { type: 'boolean', default: false },
      approval: { type: 'string' },
      // The approval the desktop app prepared and the person approved there: `mcp install` (0.32.0), and `label`,
      // `behaviour allow|clear` and `update` (0.34.0); refused on every other command (`takesAppApproval`).
      'app-approval': { type: 'string' },
      // `approve <id> --app-show|--app-answer <digest>`: an approval an agent prepared, approved in the desktop app on a Mac
      // (0.37.0, DA18); refused on every other command.
      'app-show': { type: 'boolean', default: false },
      'app-answer': { type: 'string' },
      client: { type: 'string' },
      server: { type: 'string' },
      // `mcp --connection <id>`: the gateway an app starts for one MCP connection (single-server design D2).
      connection: { type: 'string' },
      // `mcp --describe [--accounts <a,…>]`: Describe it's gateway, look-ups only (describe-agent design §3.1).
      describe: { type: 'boolean', default: false },
      accounts: { type: 'string' },
      tenant: { type: 'string' },
      // `connection add|change`; refused on every other command (`refuseConnectionOptionsElsewhere`).
      app: { type: 'string' },
      parts: { type: 'string' },
      undo: { type: 'string' },
      folder: { type: 'string' },
      profile: { type: 'string' },
      name: { type: 'string' },
      launcher: { type: 'string' },
      force: { type: 'boolean', default: false },
      print: { type: 'boolean', default: false },
      'no-verify': { type: 'boolean', default: false },
      // `update --no-backup`, the person's own: refused elsewhere, and to agents (design 2026-11-20-backups-before-updates).
      'no-backup': { type: 'boolean', default: false },
      // `backup create --reason <words>`; refused on every other command.
      reason: { type: 'string' },
      // `backup restore --settings`: settings and keys too; refused on every other command.
      settings: { type: 'boolean', default: false },
      // `backup restore --replace-before-restore`: give up the copy an unfinished restore kept; refused elsewhere.
      'replace-before-restore': { type: 'boolean', default: false },
      // `backup restore --settings --strictest`: rewrite a missing or unparsable config.json at its strictest.
      strictest: { type: 'boolean', default: false },
      'include-printed': { type: 'boolean', default: false },
      check: { type: 'boolean', default: false },
      status: { type: 'boolean', default: false },
      level: { type: 'string' },
      pause: { type: 'boolean', default: false },
      resume: { type: 'boolean', default: false },
      // Retired with the stop (design 2026-10-16): kept so that each is refused with what replaced it.
      later: { type: 'boolean', default: false },
      auto: { type: 'string' },
      rollback: { type: 'boolean', default: false },
      'background-job': { type: 'string' },
      background: { type: 'boolean', default: false },
      // A flag on `org add`, and on `org update` the flag and the word after it — `on` or `off` — read from the tokens.
      'for-other-addresses': { type: 'boolean', default: false },
      adopt: { type: 'string' },
      store: { type: 'string' },
      source: { type: 'string' },
      // `label rule add|remove` and `label name|icon --clear`; refused on every other command but those that share it
      // (`LABEL_OPTIONS_SHARED`): `behaviour`, and `profile`, which takes it repeated, read from the tokens.
      conversation: { type: 'string' },
      kinds: { type: 'string' },
      as: { type: 'string' },
      clear: { type: 'boolean', default: false },
      // `label --icon <emoji|none>` and `label --repeat-name on|off --account <account>` (L7, L8); refused elsewhere.
      icon: { type: 'string' },
      'repeat-name': { type: 'string' },
      // `standing narrow`; refused on every other command (`refuseStandingOptionsElsewhere`).
      keep: { type: 'string' },
      places: { type: 'string' },
      'per-thread': { type: 'string' },
      'per-hour': { type: 'string' },
      'per-day': { type: 'string' },
      'per-sender': { type: 'string' },
      expires: { type: 'string' },
      // `activity show` and `activity mine`; refused on every other command (`refuseActivityOptionsElsewhere`).
      kind: { type: 'string' },
      channel: { type: 'string' },
      outcome: { type: 'string' },
      // `activity items`; refused on every other command (`refuseActivityOptionsElsewhere`).
      ids: { type: 'string' },
      // `search`'s own (`SEARCH_OPTIONS`); refused on every other command (`refuseSearchOptionsElsewhere`).
      person: { type: 'string' },
      until: { type: 'string' },
      budget: { type: 'string' },
      direction: { type: 'string' },
      all: { type: 'boolean', default: false },
      confirm: { type: 'boolean', default: false },
      // `search aka`'s and `search apart`'s, Search's too (`SEARCH_OPTIONS`); refused on every other command.
      add: { type: 'string' },
      remove: { type: 'string' },
      hide: { type: 'string' },
      show: { type: 'string' },
      why: { type: 'string' },
      forget: { type: 'boolean', default: false },
      list: { type: 'boolean', default: false },
      'forget-apart': { type: 'boolean', default: false },
      // `workspace add`'s name for it; refused on every other command (`refuseWorkspaceOptionsElsewhere`).
      label: { type: 'string' },
      // `account name`'s own; refused on every other command (`refuseAccountOptionsElsewhere`).
      identity: { type: 'string' },
      reset: { type: 'boolean', default: false },
      // `taking <account>`'s changes and `takes give`'s window; refused elsewhere (`refuseTakingOptionsElsewhere`).
      require: { type: 'string' },
      acknowledge: { type: 'string' },
      unclaimed: { type: 'string' },
      notify: { type: 'string' },
      window: { type: 'string' },
      'config-dir': { type: 'string' },
      'state-dir': { type: 'string' },
      'data-dir': { type: 'string' },
      'secrets-dir': { type: 'string' },
      'downloads-dir': { type: 'string' },
    },
  });
}

/**
 * The words of the command line with the one after `--for-other-addresses` taken out, and that word.
 *
 * `org add` takes the flag alone; `org update` takes `on` or `off` after it. One option cannot be both a flag and a
 * string to `parseArgs`, and a string option would swallow the file in `org add --for-other-addresses ./rgc.json`. So it
 * is a flag, and the word right after it, where there is one, is read from the tokens.
 */
function forOtherAddressesWord(parsed: ReturnType<typeof parse>): { positionals: string[]; word: string | undefined } {
  const tokens = parsed.tokens ?? [];
  const at = tokens.findIndex((token) => token.kind === 'option' && token.name === 'for-other-addresses');
  const next = at === -1 ? undefined : tokens[at + 1];
  if (next?.kind !== 'positional' || (next.value !== 'on' && next.value !== 'off')) {
    return { positionals: parsed.positionals, word: undefined };
  }
  return {
    positionals: tokens.flatMap((token) => (token.kind === 'positional' && token !== next ? [token.value] : [])),
    word: next.value,
  };
}

const CLIENT_NAMES = ['claude-code', 'claude-desktop', 'codex', 'cursor', 'gemini', 'vscode', 'json'];

/**
 * Whether a command takes `--approval`: one that makes a change a person approves — `policy` with a policy to set,
 * `mcp install`, `mcp prune`, `names migrate`, `secrets migrate` and `update` — where it is how the second run claims
 * that change. Every one of them is a change, so what it claims is a change approval.
 */
function takesApproval(command: string | undefined, sub: string | undefined): boolean {
  switch (command) {
    case 'policy':
    case 'attach':
      return sub !== undefined;
    case 'mcp':
      return sub === 'install' || sub === 'prune';
    case 'names':
    case 'secrets':
      return sub === 'migrate';
    case 'update':
      return true;
    case 'org':
      return sub === 'add' || sub === 'update' || sub === 'remove';
    case 'label':
    case 'behaviour':
      return sub !== undefined;
    case 'activity':
      return sub === 'record' || sub === 'retention';
    case 'search':
      return sub === 'on' || sub === 'off' || sub === 'accounts' || sub === 'model';
    case 'taking':
      return sub !== undefined;
    case 'connection':
      return sub === 'add' || sub === 'change' || sub === 'migrate' || sub === 'remove';
    // An account moved into a workspace, or to another (screens rework §4a): a change approved first.
    case 'workspace':
      return sub === 'move';
    // One channel put on this machine (board add-account.html, #resend-install): a change approved first.
    case 'channel':
      return sub === 'install';
    default:
      return false;
  }
}

/** `connection add|change`'s own options, as typed. */
const CONNECTION_OPTIONS = ['app', 'parts', 'folder', 'profile', 'undo'] as const;

/**
 * Refuses `connection`'s own options on any other command, as USAGE, before anything runs — as `label`'s are: an option
 * a command does not read is refused rather than quietly doing nothing.
 */
function refuseConnectionOptionsElsewhere(
  command: string | undefined,
  values: Partial<Record<(typeof CONNECTION_OPTIONS)[number], unknown>>,
  help: Handoff,
): void {
  if (command === 'connection') return;
  const given = CONNECTION_OPTIONS.filter((flag) => values[flag] !== undefined);
  if (given.length === 0) return;
  throw new CommsError(
    'USAGE',
    `${given.map((flag) => `--${flag}`).join(', ')} ${given.length === 1 ? 'is an option' : 'are options'} of the connection command only`,
    { hint: handoffSentence(help, (command) => `Run ${command} for what each command takes. Nothing was run.`) },
  );
}

/**
 * Refuses `--approval` on a command that takes none, as USAGE.
 *
 * Parsed as one option for every command, it was once carried to the update check's stop whatever the command, and
 * the stop let a command claiming an approval through: `agentcomms channels --approval <id>`, with an old "not now"
 * the person had turned down, ran past it. Over MCP the same calls are refused an `approvalId` their tools do not
 * declare, and every channel's command is refused an option it does not take, before anything runs. So is this one.
 */
async function refuseApprovalNotTaken(
  command: string | undefined,
  sub: string | undefined,
  approvalId: unknown,
): Promise<void> {
  if (approvalId === undefined || takesApproval(command, sub)) return;
  // Reporting the policy takes none, in the words `comms_change_policy` refuses it with.
  if (command === 'policy') await refuseApprovalWithoutChange(String(approvalId));
  // The command's own words, without the program: a bare `agentcomms` is not what runs here (CUE-403).
  const typed = [command, sub].filter((word) => word !== undefined).join(' ');
  throw new CommsError('USAGE', `\`${typed}\` takes no --approval: it makes no change a person approves`, {
    hint: 'An approval goes with the change it was prepared for — policy chat|confirm, attach roots|deny add|remove, org add|update|remove, label word|name|rule|icon|style|--icon|--repeat-name, behaviour allow|clear, activity record|retention, taking, search on|off|accounts|model, workspace move, channel install, mcp install, mcp prune, names migrate, secrets migrate or update — run again exactly as the preview named it. Nothing was run.',
  });
}

/**
 * Whether a command takes `--app-approval`: a change the desktop app makes as the person's own act, approved there
 * (design 2026-10-26-desktop-0340 §3) — `mcp install` (0.32.0); `label word|name|rule|icon|style`, `behaviour
 * allow|clear` and `update` itself (0.34.0); `taking <account>`, `search on|accounts add|model set` and `connection
 * add|change|migrate|remove` (0.35.0 — a remove where it widens what agents in its place reach); `org add|update|remove`
 * (workspaces design §11); and from 0.37.0 `update --level|--rollback|--background-job` and `activity retention`
 * (screens rework §9). A report
 * takes none, and `update` refuses it beside `--check`, `--status`, `--pause`, `--resume` and `--background`.
 */
function takesAppApproval(command: string | undefined, sub: string | undefined): boolean {
  switch (command) {
    case 'mcp':
      return sub === 'install';
    case 'connection':
      return sub === 'add' || sub === 'change' || sub === 'migrate' || sub === 'remove';
    // A profile added, read again or taken in the app (workspaces design §11).
    case 'org':
      return sub === 'add' || sub === 'update' || sub === 'remove';
    case 'label':
    case 'behaviour':
    case 'taking':
      return sub !== undefined;
    case 'update':
      return true;
    // How long activity is kept (screens rework §9): a longer keeping is approved in the app; recording stays here.
    case 'activity':
      return sub === 'retention';
    // Search on this machine's loosenings (design 2026-10-26-local-search §8): on, an account added, a model set.
    case 'search':
      return sub === 'on' || sub === 'accounts' || sub === 'model';
    // An account moved into a workspace, or to another, from Not in a workspace or its page's ⋯ (screens rework §4a).
    case 'workspace':
      return sub === 'move';
    // A channel put on this machine, from Add an account (board add-account.html, #resend-install).
    case 'channel':
      return sub === 'install';
    default:
      return false;
  }
}

/**
 * The other commands that take one of `label`'s options, and which: `behaviour` names a rule's place as it does, and
 * `profile` the places a message goes to — `--conversation` repeated, read from the tokens (`conversationsGiven`).
 */
const LABEL_OPTIONS_SHARED: Readonly<Record<string, readonly string[]>> = Object.freeze({
  behaviour: ['conversation'],
  profile: ['conversation'],
});

/**
 * Refuses `label`'s own options on any other command, as USAGE, before anything runs — as `org`'s are, and for the
 * same reason: an option a command does not read is refused rather than quietly doing nothing. Those another command
 * shares (`LABEL_OPTIONS_SHARED`) are refused there only by that command's own words.
 */
function refuseLabelOptionsElsewhere(command: string | undefined, values: LabelOptionValues, help: Handoff): void {
  if (command === 'label') return;
  const shared =
    command !== undefined && Object.hasOwn(LABEL_OPTIONS_SHARED, command) ? LABEL_OPTIONS_SHARED[command] : [];
  const given = labelOptionsGiven(values).filter((flag) => !shared?.includes(flag));
  if (given.length === 0) return;
  const owners = (flag: string) => [
    'label',
    ...Object.entries(LABEL_OPTIONS_SHARED)
      .filter(([, flags]) => flags.includes(flag))
      .map(([owner]) => owner),
  ];
  const commands = [...new Set(given.flatMap(owners))];
  const named = commands.length === 1 ? commands[0] : `${commands.slice(0, -1).join(', ')} and ${commands.at(-1)}`;
  throw new CommsError(
    'USAGE',
    `${given.map((flag) => `--${flag}`).join(', ')} ${given.length === 1 ? 'is an option' : 'are options'} of the ${named} ${commands.length === 1 ? 'command' : 'commands'} only`,
    { hint: handoffSentence(help, (command) => `Run ${command} for what each command takes. Nothing was run.`) },
  );
}

/**
 * Every `--conversation` given, in order. `parseArgs` keeps only the last of an option that is not `multiple`, and
 * `label` takes one; `profile` takes several — one per mail recipient — so they are read from the tokens.
 */
function conversationsGiven(parsed: ReturnType<typeof parse>): string[] {
  return (parsed.tokens ?? []).flatMap((token) =>
    token.kind === 'option' && token.name === 'conversation' && token.value !== undefined ? [token.value] : [],
  );
}

/** The usage of `label show`, in every refusal of how it was typed. */
const LABEL_SHOW_USAGE =
  'usage: label show <name|word|icon> on|off|default [<part> on|off|default …] [--account <account>], or label show reset --account <account>';

/**
 * `label show`'s words as the operation takes them (L9): pairs of a part and on, off or default — default is null, which
 * on an account follows the defaults again and in the defaults is on — or `reset`, every part of one account back to
 * the defaults. A part named twice is refused: which of the two was meant is not this command's to guess.
 */
function labelShowRequest(
  words: readonly string[],
  account: string | undefined,
  usage: (message: string) => CommsError,
): { show: LabelShowRequest } | { reset: { account: string } } {
  if (words.length === 1 && words[0] === 'reset') {
    if (account === undefined) throw usage(`reset is for one account: ${LABEL_SHOW_USAGE}`);
    return { reset: { account } };
  }
  if (words.length === 0 || words.length % 2 !== 0) throw usage(LABEL_SHOW_USAGE);
  const request: LabelShowRequest = account === undefined ? {} : { account };
  for (let at = 0; at < words.length; at += 2) {
    const [part, value] = [words[at], words[at + 1]];
    if (part !== 'name' && part !== 'word' && part !== 'icon') {
      throw usage(`the label has no part called ${JSON.stringify(part)}: ${LABEL_SHOW_USAGE}`);
    }
    if (request[part] !== undefined) throw usage(`the ${part} is named twice: ${LABEL_SHOW_USAGE}`);
    if (value !== 'on' && value !== 'off' && value !== 'default') throw usage(LABEL_SHOW_USAGE);
    request[part] = value === 'default' ? null : value === 'on';
  }
  return { show: request };
}

/** The usage of `label apply`, in every refusal of how it was typed. */
const LABEL_APPLY_USAGE =
  'usage: label apply <change>… [--dry-run], each change one word: show.<part>=on|off, word=<word>, name=<name> (name= clears it), icon=<emoji>|none; or for one account <account>:show.<part>=on|off|default, <account>:word=<word>|default, <account>:name=<name> (name= follows the defaults), <account>:icon=<emoji>|default, <account>:style=app|labelled, <account>:custom, <account>:reset';

/**
 * `label apply`'s words as the operation takes them (L10): one change each, `[<account>:]<what>[=<value>]` — the
 * defaults' with no account. What each says is what the one change says alone (`label show`, `label word`, `label name`,
 * `label --icon`, `label style`, `label custom`, `label show reset`); the operation checks each value as it checks those.
 * An account's name holds no `:` and no `=`, so the first `:` before the first `=` ends it.
 */
function labelApplyRequest(words: readonly string[], usage: (message: string) => CommsError): LabelChangeRequest[] {
  if (words.length === 0) throw usage(LABEL_APPLY_USAGE);
  return words.map((typed) => {
    const equals = typed.indexOf('=');
    const key = equals < 0 ? typed : typed.slice(0, equals);
    const value = equals < 0 ? undefined : typed.slice(equals + 1);
    const colon = key.indexOf(':');
    const account = colon < 0 ? undefined : key.slice(0, colon);
    const what = colon < 0 ? key : key.slice(colon + 1);
    const wrong = () => usage(`${JSON.stringify(typed.slice(0, 120))} is not a change: ${LABEL_APPLY_USAGE}`);
    if (account === '') throw wrong();
    if (what === 'custom' || what === 'reset') {
      if (account === undefined || value !== undefined) throw wrong();
      return what === 'custom' ? { custom: { account } } : { reset: { account } };
    }
    if (value === undefined) throw wrong();
    const part = what.startsWith('show.') ? what.slice('show.'.length) : undefined;
    if (part !== undefined) {
      if (part !== 'name' && part !== 'word' && part !== 'icon') throw wrong();
      if (value !== 'on' && value !== 'off' && value !== 'default') throw wrong();
      const on = value === 'default' ? null : value === 'on';
      return { show: account === undefined ? { [part]: on } : { account, [part]: on } };
    }
    switch (what) {
      case 'word':
        if (account === undefined) return { word: value };
        return { values: { account, word: value === 'default' ? null : value } };
      case 'name':
        if (account === undefined) return { name: value === '' ? null : value };
        return { values: { account, name: value === '' ? null : value } };
      case 'icon':
        if (account === undefined) return { labelIcon: value === 'none' ? null : value };
        if (value === 'none') {
          throw usage(`an account's own icon is an emoji, or default: to show none there, ${account}:show.icon=off`);
        }
        return { values: { account, icon: value === 'default' ? null : value } };
      case 'style':
        if (account === undefined) throw wrong();
        return { style: { account, style: value } };
      default:
        throw wrong();
    }
  });
}

/** `label`'s own options, as `parse` reads them. */
interface LabelOptionValues {
  conversation?: string;
  kinds?: string;
  as?: string;
  clear?: boolean;
  icon?: string;
  'repeat-name'?: string;
}

function labelOptionsGiven(values: LabelOptionValues): string[] {
  return [
    ...(values.conversation !== undefined ? ['conversation'] : []),
    ...(values.kinds !== undefined ? ['kinds'] : []),
    ...(values.as !== undefined ? ['as'] : []),
    ...(values.clear ? ['clear'] : []),
    ...(values.icon !== undefined ? ['icon'] : []),
    ...(values['repeat-name'] !== undefined ? ['repeat-name'] : []),
  ];
}

/**
 * The change a bare `label` makes with one of its own options (L7, L8): `--icon` or `--repeat-name`, as the word an
 * approval check reads in place of a subcommand — `label --icon` takes `--approval` and `--app-approval` as `label word`
 * does. Undefined for every other command, and for `label` alone, the report.
 */
function labelOptionChange(command: string | undefined, sub: string | undefined, values: LabelOptionValues) {
  if (command !== 'label' || sub !== undefined) return undefined;
  if (values.icon !== undefined) return '--icon';
  if (values['repeat-name'] !== undefined) return '--repeat-name';
  return undefined;
}

/** `standing narrow`'s own options, as typed. */
const STANDING_OPTIONS = ['keep', 'places', 'per-thread', 'per-hour', 'per-day', 'per-sender', 'expires'] as const;

function standingOptionsGiven(values: Partial<Record<(typeof STANDING_OPTIONS)[number], unknown>>): string[] {
  return STANDING_OPTIONS.filter((flag) => values[flag] !== undefined);
}

/**
 * Refuses `standing narrow`'s options on any other command, as USAGE, before anything runs — as `label`'s are: an
 * option a command does not read is refused rather than quietly doing nothing, and `--expires` read by nothing would
 * look like a limit that held.
 */
function refuseStandingOptionsElsewhere(
  command: string | undefined,
  values: Partial<Record<(typeof STANDING_OPTIONS)[number], unknown>>,
  help: Handoff,
): void {
  if (command === 'standing') return;
  const given = standingOptionsGiven(values);
  if (given.length === 0) return;
  throw new CommsError(
    'USAGE',
    `${given.map((flag) => `--${flag}`).join(', ')} ${given.length === 1 ? 'is an option' : 'are options'} of the standing narrow command only`,
    { hint: handoffSentence(help, (command) => `Run ${command} for what each command takes. Nothing was run.`) },
  );
}

/** `activity show`'s and `activity mine`'s own filters, as typed. `--account` and `--since` are shared with others. */
const ACTIVITY_OPTIONS = ['kind', 'channel', 'outcome'] as const;

/**
 * Refuses `activity`'s own filters on any other command, as USAGE, before anything runs — as `label`'s are: an option
 * a command does not read is refused rather than quietly doing nothing.
 */
function refuseActivityOptionsElsewhere(
  command: string | undefined,
  values: Partial<Record<(typeof ACTIVITY_OPTIONS)[number] | 'ids', unknown>>,
  help: Handoff,
): void {
  if (command === 'activity') return;
  if (values.ids !== undefined) {
    throw new CommsError('USAGE', '--ids is an option of the activity items command only', {
      hint: handoffSentence(help, (command) => `Run ${command} for what each command takes. Nothing was run.`),
    });
  }
  // `search query` narrows by channel too, and reads `--channel` itself.
  const given = ACTIVITY_OPTIONS.filter(
    (flag) => values[flag] !== undefined && !(command === 'search' && flag === 'channel'),
  );
  if (given.length === 0) return;
  throw new CommsError(
    'USAGE',
    `${given.map((flag) => `--${flag}`).join(', ')} ${given.length === 1 ? 'is an option' : 'are options'} of the activity show and activity mine commands only`,
    { hint: handoffSentence(help, (command) => `Run ${command} for what each command takes. Nothing was run.`) },
  );
}

/**
 * Refuses `--label` on anything but `workspace add`, and `--dry-run` on the other workspace commands, as USAGE, before
 * anything runs — as `activity`'s are: an option a command does not read is refused rather than quietly doing nothing.
 */
function refuseWorkspaceOptionsElsewhere(
  command: string | undefined,
  sub: string | undefined,
  values: { label?: unknown; 'dry-run'?: unknown },
  help: Handoff,
): void {
  const hint = handoffSentence(help, (command) => `Run ${command} for what each command takes. Nothing was run.`);
  if (values.label !== undefined && !(command === 'workspace' && sub === 'add')) {
    throw new CommsError('USAGE', '--label is an option of the workspace add command only', { hint });
  }
  const workspaceCommand = command === 'workspace' || command === 'workspaces';
  if (values['dry-run'] && workspaceCommand && !(command === 'workspace' && sub === 'adopt')) {
    throw new CommsError('USAGE', 'among the workspace commands, only workspace adopt takes --dry-run', { hint });
  }
}

/**
 * Refuses `--identity` and `--reset` on anything but `account name`, as USAGE, before anything runs — as the workspace
 * commands' are: an option a command does not read is refused rather than quietly doing nothing.
 */
function refuseAccountOptionsElsewhere(
  command: string | undefined,
  sub: string | undefined,
  values: { identity?: unknown; reset?: unknown },
  help: Handoff,
): void {
  if (command === 'account' && sub === 'name') return;
  const given = [...(values.identity !== undefined ? ['--identity'] : []), ...(values.reset ? ['--reset'] : [])];
  if (given.length === 0) return;
  throw new CommsError(
    'USAGE',
    `${given.join(', ')} ${given.length === 1 ? 'is an option' : 'are options'} of the account name command only`,
    { hint: handoffSentence(help, (command) => `Run ${command} for what each command takes. Nothing was run.`) },
  );
}

/** `taking`'s change options, as typed. */
const TAKING_OPTIONS = ['require', 'acknowledge', 'unclaimed', 'notify'] as const;

/**
 * Refuses `taking`'s change options on any other command, and `--window` on any but `takes give`, as USAGE, before
 * anything runs — as `activity`'s are: an option a command does not read is refused rather than quietly doing nothing.
 */
function refuseTakingOptionsElsewhere(
  command: string | undefined,
  sub: string | undefined,
  values: Partial<Record<(typeof TAKING_OPTIONS)[number] | 'window', unknown>>,
  help: Handoff,
): void {
  const hint = handoffSentence(help, (command) => `Run ${command} for what each command takes. Nothing was run.`);
  if (values.window !== undefined && !(command === 'takes' && sub === 'give')) {
    throw new CommsError('USAGE', '--window is an option of the takes give command only', { hint });
  }
  if (command === 'taking') return;
  const given = TAKING_OPTIONS.filter((flag) => values[flag] !== undefined);
  if (given.length === 0) return;
  throw new CommsError(
    'USAGE',
    `${given.map((flag) => `--${flag}`).join(', ')} ${given.length === 1 ? 'is an option' : 'are options'} of the taking command only`,
    { hint },
  );
}

/**
 * Refuses `search`'s own options on any other command, as USAGE, before anything runs — as `activity`'s are: an option
 * a command does not read is refused rather than quietly doing nothing, and `--confirm` read by nothing would look like
 * a confirmation that counted.
 */
function refuseSearchOptionsElsewhere(
  command: string | undefined,
  values: Partial<Record<(typeof SEARCH_OPTIONS)[number], unknown>>,
  help: Handoff,
): void {
  if (command === 'search') return;
  // `activity folders` reads `--until` too: the activity command refuses it on its other subcommands itself.
  const given = SEARCH_OPTIONS.filter(
    (flag) => values[flag] !== undefined && values[flag] !== false && !(command === 'activity' && flag === 'until'),
  );
  if (given.length === 0) return;
  throw new CommsError(
    'USAGE',
    `${given.map((flag) => `--${flag}`).join(', ')} ${given.length === 1 ? 'is an option' : 'are options'} of the search commands only`,
    { hint: handoffSentence(help, (command) => `Run ${command} for what each command takes. Nothing was run.`) },
  );
}

/**
 * Refuses `org`'s own options on any other command, as USAGE, before anything runs.
 *
 * One parser reads every command's options, so `--store` was known to `secrets migrate` too, and taken there without
 * a word — beside `--to`, which is what that command reads. An option a command does not read is refused, as every
 * channel's command refuses one, rather than quietly doing nothing.
 */
function refuseOrgOptionsElsewhere(
  command: string | undefined,
  values: { 'for-other-addresses'?: boolean; adopt?: string; store?: string; source?: string },
  help: Handoff,
): void {
  if (command === 'org') return;
  const given = [
    ...(values['for-other-addresses'] ? ['--for-other-addresses'] : []),
    ...(values.adopt !== undefined ? ['--adopt'] : []),
    ...(values.store !== undefined ? ['--store'] : []),
    ...(values.source !== undefined ? ['--source'] : []),
  ];
  if (given.length === 0) return;
  throw new CommsError(
    'USAGE',
    `${given.join(', ')} ${given.length === 1 ? 'is an option' : 'are options'} of the org command only`,
    { hint: handoffSentence(help, (command) => `Run ${command} for what each command takes. Nothing was run.`) },
  );
}

export async function main(
  argv: string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  deps: {
    /** Starts the gateway for one connection. Injected so a test can inspect its inputs without opening stdio. */
    startGateway?:
      | ((options: {
          core: ReturnType<typeof openCore>;
          env: NodeJS.ProcessEnv;
          connection: string;
          platform: NodeJS.Platform;
        }) => Promise<{ close(): Promise<void> }>)
      | undefined;
    /** Starts Describe it's gateway. Injected so a test can inspect its inputs without opening stdio. */
    startDescribeGateway?:
      | ((options: {
          core: ReturnType<typeof openCore>;
          env: NodeJS.ProcessEnv;
          accounts: readonly string[];
          platform: NodeJS.Platform;
        }) => Promise<{ close(): Promise<void> }>)
      | undefined;
    /** When the gateway's client has gone: its stdin ending, unless a test says otherwise. */
    gatewayClosed?: Promise<void> | undefined;
    /** Starts the stdio server. Injected so a test can inspect its inputs without opening stdio. */
    startMcp?:
      | ((options: {
          core: ReturnType<typeof openCore>;
          env: NodeJS.ProcessEnv;
          platform: NodeJS.Platform;
        }) => Promise<void>)
      | undefined;
    /**
     * The runner the background update job's commands go through, its user, its random minute and its clock: injected
     * so a test never loads, schedules or removes a real job.
     */
    updateJob?: UpdateJobDeps | undefined;
    /** What one background run reads and runs — registry, attestations, installer, self-check, clock — for a test. */
    updateBackground?: BackgroundDeps | undefined;
    /** What `update` and `update --check` read and run — the registry, the verifier, the installers — for a test. */
    update?: UpdateDeps | undefined;
    /** The terminal `approve` asks at: the process's own unless a test brings one. */
    streams?: Streams | undefined;
    /**
     * Where an `--app-approval` came from (`desktopAppOrigin`): injected by tests only, which cannot be the signed app.
     * The program itself never passes it, so a real run always asks codesign.
     */
    appOrigin?: AppOriginCheck | undefined;
    /** Search's stand-ins — its secret store, the loopback model server, `tmutil` and `fdesetup`, the clock — for a test. */
    search?: SearchDeps | undefined;
    /** What `backup …` runs beside the folders — `tmutil`, the clock, the event service's stop and start — for a test. */
    backup?: BackupDeps | undefined;
    /**
     * The keychain module `doctor` probes, for a test, which must never touch the login keychain: `null` is a machine
     * without one. The program itself never passes it, so a real run probes the system's.
     */
    keyring?: KeyringModule | null | undefined;
  } = {},
): Promise<number> {
  // This installation's own help, for a usage error before the folders are known: it reads none of them.
  const help = cliHandoffs({ caller: CORE_CALLER, paths: resolvePaths({ env, platform }), platform, env }).own(
    ['--help'],
    { uses: [] },
  );
  const usage = (message: string) => usageError(message, help);
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(argv);
  } catch (error) {
    const json = argv.includes('--json');
    return writeError(usage(error instanceof Error ? error.message : String(error)), { json, color: false });
  }
  const { values, positionals } = parsed;
  const output: OutputOptions & { platform: NodeJS.Platform } = {
    json: values.json,
    color: colorEnabled(env, process.stdout, values['no-color'] ? false : undefined),
    platform,
  };
  let pathOverrides: ReturnType<typeof pathOverridesFromCliOptions>;
  try {
    pathOverrides = pathOverridesFromCliOptions(values);
  } catch (error) {
    return writeError(error, output);
  }
  if (values.version) {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }
  if (values.help || positionals.length === 0) {
    process.stdout.write(helpText());
    return 0;
  }
  const [command, sub, arg] = positionals;
  // `label --icon` and `label --repeat-name` change the label as its subcommands do, and take an approval as they do.
  const changing = sub ?? labelOptionChange(command, sub, values);
  try {
    await refuseApprovalNotTaken(command, changing, values.approval);
    refuseOrgOptionsElsewhere(command, values, help);
    refuseLabelOptionsElsewhere(command, values, help);
    refuseStandingOptionsElsewhere(command, values, help);
    refuseActivityOptionsElsewhere(command, values, help);
    refuseSearchOptionsElsewhere(command, values, help);
    refuseTakingOptionsElsewhere(command, sub, values, help);
    refuseWorkspaceOptionsElsewhere(command, sub, values, help);
    refuseAccountOptionsElsewhere(command, sub, values, help);
    refuseConnectionOptionsElsewhere(command, values, help);
    if (values.reason !== undefined && !(command === 'backup' && sub === 'create')) {
      throw new CommsError('USAGE', '--reason is an option of backup create only', {
        hint: handoffSentence(help, (command) => `Run ${command} for what each command takes. Nothing was run.`),
      });
    }
    if (values.strictest && !(command === 'backup' && sub === 'restore')) {
      throw new CommsError('USAGE', '--strictest is an option of backup restore --settings only', {
        hint: handoffSentence(help, (command) => `Run ${command} for what each command takes. Nothing was run.`),
      });
    }
    if (values['replace-before-restore'] && !(command === 'backup' && sub === 'restore')) {
      throw new CommsError('USAGE', '--replace-before-restore is an option of backup restore only', {
        hint: handoffSentence(help, (command) => `Run ${command} for what each command takes. Nothing was run.`),
      });
    }
    if (values.settings && !(command === 'backup' && sub === 'restore')) {
      throw new CommsError('USAGE', '--settings is an option of backup restore only', {
        hint: handoffSentence(help, (command) => `Run ${command} for what each command takes. Nothing was run.`),
      });
    }
    if (values['no-backup'] && command !== 'update') {
      throw new CommsError('USAGE', '--no-backup is an option of update only', {
        hint: handoffSentence(help, (command) => `Run ${command} for what each command takes. Nothing was run.`),
      });
    }
    if ((values['app-show'] === true || values['app-answer'] !== undefined) && command !== 'approve') {
      throw new CommsError('USAGE', '--app-show and --app-answer are options of approve only', {
        hint: handoffSentence(help, (command) => `Run ${command} for what each command takes. Nothing was run.`),
      });
    }
    if (values['app-approval'] !== undefined && !takesAppApproval(command, changing)) {
      throw new CommsError(
        'USAGE',
        '--app-approval is an option of label word, name, rule, icon and style, label --icon and --repeat-name, behaviour allow and clear, taking, update, activity retention, mcp install, connection add, change and migrate, org add, update and remove, search on, search accounts add, search model set, workspace move and channel install only',
        { hint: handoffSentence(help, (command) => `Run ${command} for what each command takes. Nothing was run.`) },
      );
    }
  } catch (error) {
    return writeError(error as CommsError, output);
  }
  const core = openCore({ env, platform, pathOverrides, caller: CORE_CALLER });
  // Opened with core's own caller, so these are always there: every command this prints is located from here.
  const handoffs = core.handoffs as CliHandoffs;
  // Every change this CLI prepares is core's own: its approval records `core` as its channel.
  const approval = {
    channel: 'core',
    approvalId: values.approval,
    env,
    output,
    ...(deps.appOrigin === undefined ? {} : { appOrigin: deps.appOrigin }),
  };
  /** The approval the desktop app passed, which only the commands `takesAppApproval` names get this far with. */
  const appApproval = values['app-approval'];
  /**
   * The person's own origin for an act only they make (`assertPersonOrigin`): refused under an agent's marker, inside
   * an MCP server's process, and anywhere but an interactive terminal or the Agent Comms app by its running code. Which
   * of the two it was, for an audit line.
   */
  const personOrigin = async (what: string, hint: string): Promise<'cli' | 'app'> => {
    const stdout = deps.streams?.stdout ?? process.stdout;
    await assertPersonOrigin({
      env,
      what,
      hint,
      output: stdout,
      origin: async () =>
        (deps.appOrigin ?? desktopAppOrigin)({
          configDir: core.paths.configDir,
          folders: await touchedFolders(core, env, undefined),
        }),
    });
    const inCi = env.CI !== undefined && env.CI !== '' && env.CI !== '0' && env.CI !== 'false';
    return !inCi && (stdout as { isTTY?: boolean }).isTTY === true ? 'cli' : 'app';
  };
  /** An exit status for a command that printed its result and still did not do what was asked. */
  let softExit: number = EXIT_CODES.OK;

  if (values.connection !== undefined && !(command === 'mcp' && sub === undefined)) {
    return writeError(
      usage('--connection is an option of `mcp` only, which runs the gateway an app starts for that connection'),
      output,
    );
  }
  // Describe it's gateway (describe-agent design §3.1, §4) is reached only on purpose: `--describe` on `mcp` alone,
  // `--accounts` only beside it, and never with `--connection`, whose gateway serves every tool of its parts.
  if (values.describe && !(command === 'mcp' && sub === undefined)) {
    return writeError(
      usage(
        '--describe is an option of `mcp` only, which runs Agent Comms for drafting a workflow, with look-ups only',
      ),
      output,
    );
  }
  if (values.accounts !== undefined && !values.describe) {
    return writeError(
      usage('--accounts is an option of `mcp --describe` only: the accounts a workflow’s drafting may look in'),
      output,
    );
  }
  if (values.tenant !== undefined && !values.describe) {
    return writeError(usage('--tenant is an option of `mcp --describe` only: the workspace a draft is for'), output);
  }
  if (values.tenant !== undefined && parseOrganisation(values.tenant) === null) {
    return writeError(usage('--tenant names a workspace by its word'), output);
  }
  if (values.describe && values.connection !== undefined) {
    return writeError(
      usage(
        '--describe and --connection are two ways to run `mcp`, one for drafting a workflow and one for an app: give one',
      ),
      output,
    );
  }
  if (command === 'mcp' && sub === undefined && values.describe) {
    if (values.json) return writeError(usage('`mcp` runs the server; it prints no result'), output);
    let accounts: string[];
    try {
      accounts = await describeAccountsOption(values.accounts);
    } catch (error) {
      return writeError(error, output);
    }
    // Every part it starts inherits the mark, so none of them can make a person's read, or approve in the app (§8.3).
    markMcpServerProcess(env, 'gateway');
    if (env !== process.env) markMcpServerProcess(process.env, 'gateway');
    const toStderr = (...args: unknown[]): void => {
      process.stderr.write(`${args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' ')}\n`);
    };
    console.log = toStderr;
    console.info = toStderr;
    console.debug = toStderr;
    console.warn = toStderr;
    const runDescribe = deps.startDescribeGateway ?? (await import('./gateway/serve.ts')).runDescribeGateway;
    const { stdinClosed } = await import('./mcp-request.ts');
    const closed = deps.gatewayClosed ?? stdinClosed();
    const gateway = await runDescribe({
      core,
      env,
      accounts,
      platform,
      ...(values.tenant === undefined ? {} : { tenant: values.tenant }),
    });
    await closed;
    await gateway.close();
    return EXIT_CODES.OK;
  }
  // The gateway an app starts for one connection (single-server design D2, §4): on stdio, outside `runCommand` too.
  if (command === 'mcp' && sub === undefined && values.connection !== undefined) {
    if (values.json) return writeError(usage('`mcp` runs the server; it prints no result'), output);
    // Every part it starts inherits the mark, so none of them can make a person's read, or approve in the app (§8.3).
    markMcpServerProcess(env, 'gateway');
    if (env !== process.env) markMcpServerProcess(process.env, 'gateway');
    const toStderr = (...args: unknown[]): void => {
      process.stderr.write(`${args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' ')}\n`);
    };
    console.log = toStderr;
    console.info = toStderr;
    console.debug = toStderr;
    console.warn = toStderr;
    const runGateway = deps.startGateway ?? (await import('./gateway/serve.ts')).runGateway;
    const { stdinClosed } = await import('./mcp-request.ts');
    const closed = deps.gatewayClosed ?? stdinClosed();
    const gateway = await runGateway({ core, env, connection: values.connection, platform });
    await closed;
    await gateway.close();
    return EXIT_CODES.OK;
  }

  // The server speaks on stdout, so nothing else may: it is run outside `runCommand`, which prints a result there.
  if (command === 'mcp' && sub === undefined) {
    if (values.json) return writeError(usage('`mcp` runs the server; it prints no result'), output);
    // Every program this server starts inherits the mark, so none of them can make a person's read (§4).
    markMcpServerProcess(env, 'core');
    const startCoreStdioServer = deps.startMcp ?? (await import('./mcp/server.ts')).startCoreStdioServer;
    await startCoreStdioServer({ core, env, platform });
    return EXIT_CODES.OK;
  }

  // The rest of the day's update check, which a command handed to this child before it ended (#48): hidden, and never
  // given the notice it is part of — it is run before the notice, as the server is. With core's own verifier, so what a
  // release declares is read from its verified tarball (design 2026-10-22 P1); a test hands in its own.
  if (command === UPDATE_CHECK_CHILD_COMMAND) {
    return runCommand(output, async () =>
      runUpdateCheckChild(core, env, sub, { deps: deps.update ?? (await coreUpdateDeps(core)) }),
    );
  }

  // The update notice (design 2026-10-16, U1): before any command but the exempt ones, the day's check, waited for
  // about three seconds at most, and — when a newer release is out and no command here said so today — one line on
  // stderr. It never stops the command. Switched off — as the desktop app runs every read, and on CI — it says nothing
  // at all (`updateNoticeAtTerminal`'s first look), so none of the update's code is loaded.
  if (updateCheckSwitchedOff(env) === null && !(await exemptFromUpdateNotice(positionals.slice(0, 2)))) {
    await updateNoticeAtTerminal({
      core,
      env,
      channel: 'core',
      running: VERSION,
      output,
      streams: defaultStreams,
      ...(await terminalUpdateHooks(core, env, { verifyRelease: await stateReleaseVerifier(core.paths.stateDir) })),
    });
  }

  // The day's prune of Search on this machine (design 2026-10-26-local-search, S10): what Activity's days no longer
  // keep goes at the day's first command, as the activity log's days do. Never in the MCP server, run above.
  await dailySearchPrune(core).catch(() => undefined);

  const code = await runCommand(output, async () => {
    switch (command) {
      case 'paths':
        writeResult(await corePaths(core), output, (p) =>
          Object.entries(p)
            .map(([k, v]) => `${k.padEnd(13)} ${v}`)
            .join('\n'),
        );
        return;
      case 'doctor': {
        const report = await doctor(core, env, {
          platform,
          ...(deps.keyring === undefined ? {} : { keyring: deps.keyring }),
          ...(deps.updateJob === undefined ? {} : { updateJob: deps.updateJob }),
          ...(deps.search === undefined ? {} : { search: deps.search }),
        });
        writeResult(report, output, renderDoctor);
        if (!report.ok) {
          // `--json` promises one envelope on stdout: the report is it, its `ok` false, and the exit status says the
          // rest — as Gmail's and Slack's doctors do (desktop design DA13). An error envelope after it made two.
          if (output.json) softExit = EXIT_CODES.CONFIG;
          else throw new CommsError('CONFIG', 'doctor found problems', { hint: 'Apply the fixes listed above.' });
        }
        return;
      }
      case 'audit': {
        if (sub !== 'tail') throw usage('usage: audit tail');
        // Checked as typed: `Number.parseInt` read `1e2` as 1 and `12abc` as 12.
        const limit = wholeNumber(values.limit, { name: '--limit', min: 1 });
        const records = await auditTail(core, { inbox: values.inbox, since: values.since, limit });
        writeResult(records, output, (rs) =>
          rs.length
            ? rs
                .map(
                  (r) =>
                    `${r.at}  ${r.alias ?? r.inboxId}  ${r.operation}  ${r.outcome}${r.reason ? `  (${r.reason})` : ''}`,
                )
                .join('\n')
            : 'no audit records',
        );
        return;
      }
      case 'activity': {
        const [, , target, ...extra] = positionals;
        // The filters this subcommand reads; any other given is refused, as every command refuses one it does not read.
        const taking = (taken: readonly string[]) => {
          const given = (['kind', 'channel', 'account', 'outcome', 'since', 'until', 'limit', 'ids'] as const).filter(
            (flag) => values[flag] !== undefined && !taken.includes(flag),
          );
          if (given.length > 0) throw usage(`the activity ${sub} command takes no --${given.join(', --')}`);
        };
        const filters = {
          ...(values.kind === undefined ? {} : { kind: values.kind }),
          ...(values.channel === undefined ? {} : { channel: values.channel }),
          ...(values.account === undefined ? {} : { account: values.account }),
          ...(values.outcome === undefined ? {} : { outcome: values.outcome }),
          ...(values.since === undefined ? {} : { since: values.since }),
        };
        const shown = { env, platform };
        if (sub === 'sessions') {
          if (target !== undefined) throw usage('usage: activity sessions [--since <ISO time|7d|12h>]');
          taking(['since']);
          writeResult(await activitySessions(core, { ...filters, ...shown }), output, renderActivitySessions);
          return;
        }
        if (sub === 'folders') {
          // Discover projects (design 2026-11-18 §3): the person's view, refused to an agent by the operation.
          if (target !== undefined) {
            throw usage('usage: activity folders [--since <30d|7d|24h|ISO time>] [--until <ISO time>]');
          }
          taking(['since', 'until']);
          writeResult(
            await activityFolders(
              core,
              {
                ...(values.since === undefined ? {} : { since: values.since }),
                ...(values.until === undefined ? {} : { until: values.until }),
              },
              shown,
            ),
            output,
            renderActivityFolders,
          );
          return;
        }
        if (sub === 'people') {
          // Discover people (design 2026-11-20 §3): the person's view, refused to an agent by the operation.
          if (target !== undefined || values.workspace === undefined) {
            throw usage('usage: activity people --workspace <word> [--since <30d|7d|ISO time>] [--until <ISO time>]');
          }
          taking(['since', 'until']);
          writeResult(
            await activityPeople(
              core,
              {
                workspace: values.workspace,
                ...(values.since === undefined ? {} : { since: values.since }),
                ...(values.until === undefined ? {} : { until: values.until }),
              },
              shown,
            ),
            output,
            renderActivityPeople,
          );
          return;
        }
        if (sub === 'writes') {
          // Discover workflows (design 2026-11-22 §4): the person's view, refused to an agent by the operation.
          if (target !== undefined || values.workspace === undefined) {
            throw usage('usage: activity writes --workspace <word> [--since <30d|7d|ISO time>] [--until <ISO time>]');
          }
          taking(['since', 'until']);
          writeResult(
            await activityWrites(
              core,
              {
                workspace: values.workspace,
                ...(values.since === undefined ? {} : { since: values.since }),
                ...(values.until === undefined ? {} : { until: values.until }),
              },
              shown,
            ),
            output,
            renderActivityWrites,
          );
          return;
        }
        if (sub === 'show') {
          if (target === undefined || extra.length > 0) {
            throw usage(
              'usage: activity show <session> [--kind <kind>] [--channel <channel>] [--account <name>] [--outcome <outcome>] [--since <ISO time|7d|12h>]',
            );
          }
          taking(['kind', 'channel', 'account', 'outcome', 'since']);
          writeResult(await activityShow(core, target, { ...filters, ...shown }), output, renderActivityShow);
          return;
        }
        if (sub === 'mine') {
          if (target !== undefined) {
            throw usage(
              'usage: activity mine [--kind <kind>] [--channel <channel>] [--account <name>] [--outcome <outcome>] [--since <ISO time|7d|12h>] [--limit <n>]',
            );
          }
          taking(['kind', 'channel', 'account', 'outcome', 'since', 'limit']);
          // Checked as typed, as `audit tail`'s is; the operation bounds it again.
          const limit = wholeNumber(values.limit, { name: '--limit', min: 1, max: 200 });
          writeResult(
            await activityMine(core, { surface: 'cli', ...filters, ...(limit === undefined ? {} : { limit }) }, shown),
            output,
            renderActivityMine,
          );
          return;
        }
        if (sub === 'items') {
          if (target !== undefined) {
            throw usage('usage: activity items [--since <ms|ISO time|7d|12h>] [--ids <id,…>]');
          }
          taking(['since', 'ids']);
          const ids =
            values.ids === undefined
              ? undefined
              : values.ids
                  .split(',')
                  .map((id) => id.trim())
                  .filter((id) => id !== '');
          writeResult(
            await activityItems(
              core,
              { ...(values.since === undefined ? {} : { since: values.since }), ...(ids === undefined ? {} : { ids }) },
              shown,
            ),
            output,
            (result) => renderActivityItems(result, env, platform),
          );
          return;
        }
        if (sub === 'transcript') {
          // The person's view of a session's own transcript (screens rework §10): refused to an agent by the operation,
          // and taken only from a person at an interactive terminal or the Agent Comms app by its running code, as the
          // event service's session reads are (security review of phase 8, LOW-5).
          if (target === undefined || extra.length > 0) throw usage('usage: activity transcript <session>');
          taking([]);
          await assertPersonOrigin({
            env,
            what: "read a session's transcript",
            hint: 'See it in the Agent Comms app, on Active work, or run this at your own terminal.',
            output: deps.streams?.stdout ?? process.stdout,
            origin: async () =>
              (deps.appOrigin ?? desktopAppOrigin)({
                configDir: core.paths.configDir,
                folders: await touchedFolders(core, env, undefined),
              }),
          });
          writeResult(await activityTranscript(core, target, { env }), output, renderActivityTranscript);
          return;
        }
        if (sub === 'settings') {
          if (target !== undefined) throw usage('usage: activity settings');
          taking([]);
          writeResult(await activitySettingsReport(core), output, renderActivitySettings);
          return;
        }
        if (sub === 'record' || sub === 'retention') {
          taking([]);
          if (target === undefined || extra.length > 0) {
            throw usage(sub === 'record' ? 'usage: activity record on|off' : 'usage: activity retention <days>');
          }
          let request: ActivitySettingsRequest;
          if (sub === 'record') {
            if (target !== 'on' && target !== 'off') throw usage(`recording is on or off, not "${target}"`);
            request = { record: target };
          } else {
            const days = wholeNumber(target, { name: 'the days kept', min: 1, max: 365 }) as number;
            request = { retentionDays: days };
          }
          const result = await gatedChangeAtTerminal(
            core,
            await activitySettingsChange(core, request, appApproval === undefined ? 'cli' : 'app'),
            // The app's approval reaches only `retention` (`takesAppApproval`): `record` is refused it before here.
            { ...approval, rerun: ['activity', sub, target], appApproval },
          );
          writeResult(result, output, renderActivitySettingsChange);
          return;
        }
        throw usage('usage: activity sessions|folders|show|mine|items|transcript|settings|record|retention');
      }
      case 'search': {
        await runSearchCommand({
          core,
          positionals,
          values,
          // Every `--account`, in order: `search query` takes several, which `parseArgs` keeps only the last of.
          accounts: (parsed.tokens ?? []).flatMap((token) =>
            token.kind === 'option' && token.name === 'account' && token.value !== undefined ? [token.value] : [],
          ),
          output,
          env,
          approval,
          appApproval,
          usage,
          // `search add -` reads its request here.
          stdin: deps.streams?.stdin ?? process.stdin,
          ...(deps.search === undefined ? {} : { deps: deps.search }),
          // `search fill --confirm` reads again what agents read: only for a person at a terminal, or the app.
          attest: (what: string) =>
            assertPersonOrigin({
              env,
              what,
              hint: 'Do it in the Agent Comms app, on People, or in your own terminal.',
              output: deps.streams?.stdout ?? process.stdout,
              origin: async () =>
                (deps.appOrigin ?? desktopAppOrigin)({
                  configDir: core.paths.configDir,
                  folders: await touchedFolders(core, env, undefined),
                }),
            }),
        });
        return;
      }
      case 'approvals': {
        if (sub === 'list') {
          // What a send that crosses workspaces says, and the folder of the session that prepared it, are the person's:
          // listed only for the Agent Comms app, by its running code, as its own approvals are (WS36; the security review
          // of feat/0.37-left2, finding 1). No option asks for them, so an older core is never handed one; the check runs
          // only when a listed record could show them.
          const person = {
            env,
            platform,
            personsSurface: () =>
              attestedApp({
                env,
                origin: async () =>
                  (deps.appOrigin ?? desktopAppOrigin)({
                    configDir: core.paths.configDir,
                    folders: await touchedFolders(core, env, undefined),
                  }),
              }),
          };
          const records = await listApprovals(core, { inbox: values.inbox, state: values.state }, person);
          writeResult(records, output, (rs) => (rs.length ? rs.map(approvalLine).join('\n') : 'no approvals'));
          return;
        }
        if (sub === 'revoke') {
          if (!arg) throw usage('usage: approvals revoke <approvalId>');
          const record = await revokeApproval(core, arg, 'cli');
          writeResult(record, output, (r) => `${r.approvalId} is ${r.state}`);
          return;
        }
        throw usage('usage: approvals list|revoke');
      }
      case 'approval': {
        if (sub !== 'wait' || !arg || positionals.length > 3) {
          throw usage('usage: approval wait <approvalId> [--wait-seconds <n>]');
        }
        const { MAX_WAIT_SECONDS } = await import('./operations/approval-wait.ts');
        const result = await waitForApproval(core, arg, {
          waitSeconds: wholeNumber(values['wait-seconds'], { name: '--wait-seconds', min: 0, max: MAX_WAIT_SECONDS }),
          channel: null,
        });
        writeResult(result, output, renderApprovalWait);
        return;
      }
      case 'approve': {
        if (!sub || arg !== undefined) throw usage('usage: approve <approvalId> [--app-show | --app-answer <digest>]');
        const streams = deps.streams ?? defaultStreams;
        // In the desktop app on a Mac (0.37.0, DA18): the approval read back and shown, then the person's answer on
        // stdin, each only in a process the app started. Core's own: a change, a standing approval, a download's question.
        if (values['app-show'] === true || values['app-answer'] !== undefined) {
          const { approveInAppCommand, renderInApp } = await import('./app-approve.ts');
          const inApp = {
            env,
            platform,
            channel: 'core',
            ...(deps.appOrigin ? { appOrigin: deps.appOrigin } : {}),
          };
          const step = { show: values['app-show'] === true, answer: values['app-answer'] };
          writeResult(
            // Session Board's app shows the person this approval and hands in their answer, so it is taken here too.
            await approveInAppCommand(
              core,
              sub,
              step,
              { ...inApp, acceptSessionBoard: true },
              streams.stdin ?? process.stdin,
            ),
            output,
            renderInApp,
          );
          return;
        }
        // A standing approval is approved with its own preview and code (design 2026-10-19-standing-approvals, S8);
        // anything else here is a change, as it always was. Decided by the record's kind, read and trusted only from
        // a record whose binding verifies; each approval then refuses an id of the other kind as not found.
        const stored = APPROVAL_ID_PATTERN.test(sub) ? await core.approvals.get(sub).catch(() => null) : null;
        if (kindOf(stored) === 'standing') {
          const standing = await approveStandingAtTerminal(core, sub, env, output, streams);
          writeResult(standing, output, (r) =>
            r.state === 'approved'
              ? 'Approved. The standing approval is in force: your agent may now acknowledge, within it, without asking. End it at any time with the standing commands.'
              : 'Cancelled. Nothing was approved, and the standing approval is ended.',
          );
          return;
        }
        const result = await approveChangeAtTerminal(core, sub, env, output, streams);
        writeResult(result, output, (r) =>
          r.state === 'approved'
            ? 'Approved. The agent can make the change now — this command approves; it changes nothing itself.'
            : 'Cancelled. Nothing was changed.',
        );
        return;
      }
      case 'policy': {
        if (arg !== undefined) throw usage('usage: policy [--account <name> | --inbox <name>] [chat|confirm]');
        const scope = { inbox: values.inbox, account: values.account };
        if (sub === undefined) {
          // Reporting takes no --approval: refused with the rest, before the update check's stop.
          writeResult(await changePolicyReport(await core.config.load(), scope, handoffs), output, renderPolicy);
          return;
        }
        // A guard of the word's type, so imported here rather than through `lazy`, which keeps none.
        const { isChangePolicy } = await import('./operations/change-policy.ts');
        if (!isChangePolicy(sub)) throw usage(`"${sub}" is not a change policy; use chat or confirm`);
        const where = values.account ? ['--account', values.account] : values.inbox ? ['--inbox', values.inbox] : [];
        const report = await gatedChangeAtTerminal(core, await changePolicyChange(core, scope, sub, platform), {
          ...approval,
          rerun: ['policy', ...where, sub],
        });
        writeResult(report, output, renderPolicy);
        return;
      }
      case 'attach': {
        const [, list, action, path, ...extra] = positionals;
        if (list === undefined) {
          // Reporting takes no --approval: refused with the rest, before the update check's stop.
          writeResult(await attachReport(core, env), output, (report) => renderAttach(report, handoffs));
          return;
        }
        const kind = ATTACH_KINDS[`${list} ${action ?? ''}`];
        if (kind === undefined || path === undefined || extra.length > 0) {
          throw usage('usage: attach [roots|deny add|remove <path>] [--approval <id>]');
        }
        const result = await gatedChangeAtTerminal(core, await attachChange(core, env, { kind, path }, 'cli'), {
          ...approval,
          rerun: ['attach', list, action as string, path],
        });
        writeResult(result, output, (change) => renderAttachChange(change, handoffs));
        return;
      }
      case 'workspaces': {
        if (sub !== 'list' || arg !== undefined) throw usage('usage: workspaces list');
        writeResult(await tenantsList(core), output, renderTenantList);
        return;
      }
      case 'workspace': {
        const [, , , ...extra] = positionals;
        const tenantOptions = {
          env,
          surface: 'cli' as const,
          attest: (what: string) =>
            assertPersonOrigin({
              env,
              what,
              hint: 'Do it in the Agent Comms app, or in your own terminal.',
              output: deps.streams?.stdout ?? process.stdout,
              origin: async () =>
                (deps.appOrigin ?? desktopAppOrigin)({
                  configDir: core.paths.configDir,
                  folders: await touchedFolders(core, env, undefined),
                }),
            }),
        };
        if (sub === 'show') {
          if (arg === undefined || extra.length > 0) throw usage('usage: workspace show <word>');
          writeResult(await tenantShow(core, arg), output, renderTenant);
          return;
        }
        if (sub === 'add') {
          if (arg === undefined || extra.length > 0) throw usage('usage: workspace add <word> [--label <label>]');
          const added = await tenantAdd(core, { word: arg, label: values.label }, tenantOptions);
          writeResult(added, output, (view) => `Made the workspace ${view.word}.\n${renderTenant(view)}`);
          return;
        }
        if (sub === 'remove') {
          if (arg === undefined || extra.length > 0) throw usage('usage: workspace remove <word>');
          const removed = await tenantRemove(core, arg, tenantOptions);
          writeResult(removed, output, (result) => `Removed the workspace ${result.word}.`);
          return;
        }
        if (sub === 'adopt') {
          if (arg !== undefined) throw usage('usage: workspace adopt [--dry-run]');
          const adopted = await tenantAdopt(core, { dryRun: values['dry-run'] }, tenantOptions);
          writeResult(adopted, output, (result) => renderTenantAdopt(result, handoffs));
          return;
        }
        if (sub === 'jobs') {
          const [job, value, ...more] = extra;
          if (arg === undefined || job === undefined || value === undefined || more.length > 0) {
            throw usage('usage: workspace jobs <word> <judging|describe|analyse> <what it uses|none>');
          }
          const chosen = await tenantJobs(
            core,
            { word: arg, job, value: value === 'none' ? null : value },
            tenantOptions,
          );
          writeResult(chosen, output, renderTenant);
          return;
        }
        if (sub === 'label') {
          const [label, ...more] = extra;
          if (arg === undefined || label === undefined || more.length > 0) {
            throw usage('usage: workspace label <word> <label>');
          }
          const labelled = await tenantLabel(core, { word: arg, label }, tenantOptions);
          writeResult(labelled, output, (view) => `${view.word} is called ${view.label}.`);
          return;
        }
        if (sub === 'move') {
          const [word, ...more] = extra;
          if (arg === undefined || word === undefined || more.length > 0) {
            throw usage('usage: workspace move <account> <word>');
          }
          const moved = await gatedChangeAtTerminal(
            core,
            await tenantMoveChange(
              core,
              { account: arg, word },
              { surface: appApproval === undefined ? 'cli' : 'app' },
            ),
            { ...approval, rerun: ['workspace', 'move', arg, word], appApproval },
          );
          writeResult(moved, output, (result) => {
            const renamed = result.name === result.account ? '' : `, as ${result.name}`;
            const stopped =
              result.stopped.length === 0 ? '' : ` Stopped, to be approved again there: ${result.stopped.join(', ')}.`;
            return `${result.account} is in the workspace ${result.label} now${renamed}.${stopped}`;
          });
          return;
        }
        throw usage('usage: workspace show|add|remove|adopt|jobs|label|move');
      }
      case 'account': {
        const [, , , ...extra] = positionals;
        if (sub === 'names') {
          if (arg !== undefined) throw usage('usage: account names');
          writeResult(await accountNames(core, { env }), output, renderAccountNames);
          return;
        }
        if (sub === 'name') {
          const [id, label, ...more] = extra;
          const wrong = values.reset ? label !== undefined : label === undefined || more.length > 0;
          if (arg === undefined || id === undefined || wrong) {
            throw usage(
              'usage: account name <kind> <id> <label> [--identity <identity>], or account name <kind> <id> --reset',
            );
          }
          const named = await accountName(
            core,
            { kind: arg, id, label, identity: values.identity, reset: values.reset },
            {
              env,
              surface: 'cli',
              attest: (what: string) =>
                assertPersonOrigin({
                  env,
                  what,
                  hint: 'Do it in the Agent Comms app, or in your own terminal.',
                  output: deps.streams?.stdout ?? process.stdout,
                  origin: async () =>
                    (deps.appOrigin ?? desktopAppOrigin)({
                      configDir: core.paths.configDir,
                      folders: await touchedFolders(core, env, undefined),
                    }),
                }),
            },
          );
          writeResult(named, output, renderAccountName);
          return;
        }
        throw usage('usage: account name|names');
      }
      case 'org': {
        const { positionals: words, word } = forOtherAddressesWord(parsed);
        const [, , target, ...extra] = words;
        const orgOptions = { env, platform, surface: appApproval === undefined ? ('cli' as const) : ('app' as const) };
        const flagsOf = (taken: readonly string[]) => {
          const given = (
            [
              ['for-other-addresses', values['for-other-addresses']],
              ['adopt', values.adopt !== undefined],
              ['store', values.store !== undefined],
              ['source', values.source !== undefined],
            ] as const
          )
            .filter(([, on]) => on)
            .map(([flag]) => flag);
          const wrong = given.filter((flag) => !taken.includes(flag));
          if (wrong.length > 0) {
            throw usage(
              `the ${['org', ...(sub === undefined ? [] : [sub])].join(' ')} command takes no --${wrong.join(', --')}`,
            );
          }
        };
        if (sub === 'list') {
          if (target !== undefined) throw usage('usage: org list');
          flagsOf([]);
          writeResult(await orgList(core, platform), output, (views) => renderOrgList(views, handoffs));
          return;
        }
        if (sub === 'show') {
          if (target === undefined || extra.length > 0) throw usage('usage: org show <organisation>');
          flagsOf([]);
          writeResult(await orgShow(core, target, platform), output, renderOrg);
          return;
        }
        if (sub === 'check') {
          if (target === undefined || extra.length > 0) throw usage('usage: org check <organisation>');
          flagsOf([]);
          writeResult(await orgCheck(core, target, platform), output, renderOrgCheck);
          return;
        }
        if (sub === 'add') {
          if (target === undefined || extra.length > 0 || word !== undefined) {
            throw usage('usage: org add <file> [--for-other-addresses] [--adopt <client>] [--store keychain|file]');
          }
          flagsOf(['for-other-addresses', 'adopt', 'store']);
          // The file as it will be read, absolute: the command run again from another directory reads the same file.
          const path = profileSourcePath(target, env, undefined, handoffs);
          const repeated = rerunPath(path);
          const command = repeated === null ? ['org', 'add', '--help'] : ['org', 'add', repeated];
          if (values['for-other-addresses']) command.push('--for-other-addresses');
          if (values.adopt !== undefined) command.push('--adopt', values.adopt);
          if (values.store !== undefined) command.push('--store', values.store);
          const result = await gatedChangeAtTerminal(
            core,
            await orgAddChange(
              core,
              {
                file: target,
                forOtherAddresses: values['for-other-addresses'],
                adopt: values.adopt,
                store: values.store,
                // The approval it claims, either way it comes: what its preparation tightened is read from it.
                approvalId: values.approval ?? appApproval,
              },
              orgOptions,
            ),
            {
              ...approval,
              rerun: command,
              appApproval,
              ...(repeated === null
                ? { pendingHint: (prepared: PreparedChange) => hiddenPathApprovalHint(prepared, handoffs) }
                : {}),
            },
          );
          writeResult(result, output, renderOrgChange);
          return;
        }
        if (sub === 'update') {
          if (target === undefined || extra.length > 0 || (values['for-other-addresses'] && word === undefined)) {
            throw usage(
              'usage: org update <organisation> [--source <file>] [--for-other-addresses on|off] [--adopt <client>] [--store keychain|file]',
            );
          }
          flagsOf(['for-other-addresses', 'adopt', 'store', 'source']);
          const command = ['org', 'update', target];
          let repeatedSource = true;
          // The source as it will be read, absolute: the command run again from another directory reads the same file.
          if (values.source !== undefined) {
            const source = rerunPath(profileSourcePath(values.source, env, undefined, handoffs));
            repeatedSource = source !== null;
            if (source !== null) command.push('--source', source);
          }
          if (word !== undefined) command.push('--for-other-addresses', word);
          if (values.adopt !== undefined) command.push('--adopt', values.adopt);
          if (values.store !== undefined) command.push('--store', values.store);
          const result = await gatedChangeAtTerminal(
            core,
            await orgUpdateChange(
              core,
              {
                organisation: target,
                source: values.source,
                forOtherAddresses: word,
                adopt: values.adopt,
                store: values.store,
                // The approval it claims, either way it comes: what its preparation tightened is read from it.
                approvalId: values.approval ?? appApproval,
              },
              orgOptions,
            ),
            {
              ...approval,
              rerun: repeatedSource ? command : ['org', 'update', '--help'],
              appApproval,
              ...(!repeatedSource
                ? { pendingHint: (prepared: PreparedChange) => hiddenPathApprovalHint(prepared, handoffs) }
                : {}),
            },
          );
          writeResult(result, output, renderOrgChange);
          return;
        }
        if (sub === 'remove') {
          if (target === undefined || extra.length > 0) throw usage('usage: org remove <organisation>');
          flagsOf([]);
          const result = await gatedChangeAtTerminal(
            core,
            await orgRemoveChange(core, { organisation: target }, orgOptions),
            {
              ...approval,
              rerun: ['org', 'remove', target],
              appApproval,
            },
          );
          writeResult(result, output, renderOrgRemove);
          return;
        }
        throw usage('usage: org add|list|show|check|update|remove');
      }
      case 'label': {
        const [, , ...rest] = positionals;
        const taking = (taken: readonly string[]) => {
          const wrong = labelOptionsGiven(values).filter((flag) => !taken.includes(flag));
          if (wrong.length > 0) {
            const named = sub === undefined ? `label --${taken[0] ?? ''}`.replace(/ --$/, '') : undefined;
            throw usage(
              `the ${named ?? ['label', ...positionals.slice(1, sub === 'rule' ? 3 : 2)].join(' ')} command takes no --${wrong.join(', --')}`,
            );
          }
          // `--account` names the account of `label show`, `word`, `name`, `--icon` and `--repeat-name` only: on any
          // other it would do nothing.
          if (values.account !== undefined && !taken.includes('repeat-name') && !taken.includes('account')) {
            throw usage(
              '--account goes with label show, word, name, --icon and --repeat-name only: an account’s own switches and values',
            );
          }
        };
        if (sub === undefined && values.icon !== undefined && values['repeat-name'] !== undefined) {
          throw usage(
            'one change at a time: label --icon <emoji|none>, or label --repeat-name on|off --account <account>',
          );
        }
        if (values['dry-run'] && sub !== 'apply') throw usage('--dry-run goes with label apply only');
        if (sub === 'apply') {
          // L10: several changes, reviewed and approved as one; with --dry-run, what they would do, writing nothing.
          taking([]);
          const changes = { changes: labelApplyRequest(rest, usage) };
          if (values['dry-run']) {
            await refuseUnclaimedApproval(values.approval ?? appApproval, {
              message: 'label apply --dry-run only reads, so it takes no approval',
              hint: 'Run label apply with the same changes, without --dry-run, to apply them.',
            });
            writeResult(await labelApplyPreview(core, changes), output, renderLabelApplyPreview);
            return;
          }
          const result = await gatedChangeAtTerminal(
            core,
            await labelApply(core, changes, appApproval === undefined ? 'cli' : 'app'),
            { ...approval, rerun: ['label', 'apply', ...rest], appApproval },
          );
          writeResult(result, output, renderLabelApply);
          return;
        }
        let request: LabelChangeRequest;
        let rerun: string[];
        const at = values.account === undefined ? [] : ['--account', values.account];
        if (sub === undefined && values.icon !== undefined) {
          taking(['icon', 'account']);
          if (rest.length > 0) throw usage('usage: label --icon <emoji|none> [--account <account>]');
          if (values.account !== undefined) {
            // L9: one account's own icon; `default` follows the defaults again. No icon there is `label show icon off`.
            if (values.icon === 'none') {
              throw usage(
                `an account's own icon is an emoji, or default: to show none there, label show icon off --account ${values.account}`,
              );
            }
            request = { values: { account: values.account, icon: values.icon === 'default' ? null : values.icon } };
          } else {
            // `none` takes it away; anything else is the emoji, which the operation checks is exactly one.
            request = { labelIcon: values.icon === 'none' ? null : values.icon };
          }
          rerun = ['label', '--icon', values.icon, ...at];
        } else if (sub === undefined && values['repeat-name'] !== undefined) {
          taking(['repeat-name']);
          const repeat = values['repeat-name'];
          if (rest.length > 0 || values.account === undefined || (repeat !== 'on' && repeat !== 'off')) {
            throw usage('usage: label --repeat-name on|off --account <account>');
          }
          request = { repeatName: { account: values.account, on: repeat === 'on' } };
          rerun = ['label', '--repeat-name', repeat, '--account', values.account];
        } else if (sub === undefined) {
          taking([]);
          // Reporting takes no --approval: refused with the rest, before the update check's stop.
          writeResult(await labelReport(core), output, renderLabel);
          return;
        } else if (sub === 'word') {
          taking(['account']);
          const [word, ...extra] = rest;
          if (word === undefined || extra.length > 0) throw usage('usage: label word <word> [--account <account>]');
          // L9: with --account, that account's own word; `default` follows the defaults again.
          request =
            values.account === undefined
              ? { word }
              : { values: { account: values.account, word: word === 'default' ? null : word } };
          rerun = ['label', 'word', word, ...at];
        } else if (sub === 'name') {
          taking(['clear', 'account']);
          const [name, ...extra] = rest;
          if (extra.length > 0) throw usage('usage: label name <name>|--clear — quote a name with spaces in it');
          if ((name === undefined) === !values.clear) {
            throw usage('usage: label name <name>|--clear [--account <account>]');
          }
          const named = values.clear ? null : (name as string);
          // L9: with --account, that account's own name; --clear there follows the defaults again.
          request =
            values.account === undefined ? { name: named } : { values: { account: values.account, name: named } };
          rerun = [...(values.clear ? ['label', 'name', '--clear'] : ['label', 'name', name as string]), ...at];
        } else if (sub === 'rule') {
          taking(['conversation', 'kinds', 'as']);
          const [action, account, ...extra] = rest;
          if ((action !== 'add' && action !== 'remove') || account === undefined || extra.length > 0) {
            throw usage(
              'usage: label rule add|remove <account> [--conversation <id>] [--kinds <kind,…>] --as agent|me',
            );
          }
          if (values.as === undefined) throw usage('say who the messages appear to come from: --as agent or --as me');
          const kinds = values.kinds?.split(',').map((kind) => kind.trim());
          const rule = {
            account,
            ...(values.conversation === undefined ? {} : { conversation: values.conversation }),
            ...(kinds === undefined ? {} : { kinds }),
            as: values.as,
          };
          request = action === 'add' ? { addRule: rule } : { removeRule: rule };
          rerun = [
            'label',
            'rule',
            action,
            account,
            ...(values.conversation === undefined ? [] : ['--conversation', values.conversation]),
            ...(values.kinds === undefined ? [] : ['--kinds', values.kinds]),
            '--as',
            values.as,
          ];
        } else if (sub === 'icon') {
          taking(['clear']);
          const [account, emoji, ...extra] = rest;
          if (account === undefined || extra.length > 0 || (emoji === undefined) === !values.clear) {
            throw usage('usage: label icon <account> <:emoji:>|--clear');
          }
          request = { icon: { account, emoji: values.clear ? null : (emoji as string) } };
          rerun = values.clear ? ['label', 'icon', account, '--clear'] : ['label', 'icon', account, emoji as string];
        } else if (sub === 'style') {
          taking([]);
          const [account, style, ...extra] = rest;
          if (account === undefined || style === undefined || extra.length > 0) {
            throw usage('usage: label style <account> app|labelled');
          }
          request = { style: { account, style } };
          rerun = ['label', 'style', account, style];
        } else if (sub === 'show') {
          // L9: which parts of the label show — in pairs, `word off icon on` — by default, or on `--account`.
          taking(['account']);
          request = labelShowRequest(rest, values.account, usage);
          rerun = ['label', 'show', ...rest, ...(values.account === undefined ? [] : ['--account', values.account])];
        } else if (sub === 'custom') {
          // L9 (2026-11-18): one account given a label of its own, following the defaults until it is changed.
          taking([]);
          const [account, ...extra] = rest;
          if (account === undefined || extra.length > 0) throw usage('usage: label custom <account>');
          request = { custom: { account } };
          rerun = ['label', 'custom', account];
        } else {
          throw usage(
            'usage: label [word|name|rule add|rule remove|icon|style|show|custom], label --icon <emoji|none>, or label --repeat-name on|off --account <account>',
          );
        }
        // Approved in the desktop app when it passes its approval: the change's own audit line says so.
        const result = await gatedChangeAtTerminal(
          core,
          await labelChange(core, request, appApproval === undefined ? 'cli' : 'app'),
          { ...approval, rerun, appApproval },
        );
        writeResult(result, output, renderLabelChange);
        return;
      }
      case 'behaviour': {
        // label's other options were refused before anything ran (`refuseLabelOptionsElsewhere`): only --conversation.
        const [, , account, acts, ...extra] = positionals;
        if (sub === undefined) {
          if (values.conversation !== undefined) throw usage('the behaviour command takes no --conversation');
          // Reporting takes no --approval: refused with the rest, before the update check's stop.
          writeResult(await behaviourReport(core), output, renderBehaviour);
          return;
        }
        const where = values.conversation === undefined ? [] : ['--conversation', values.conversation];
        const place = {
          account: account as string,
          ...(values.conversation === undefined ? {} : { conversation: values.conversation }),
        };
        let request: BehaviourChangeRequest;
        let rerun: string[];
        if (sub === 'allow') {
          if (account === undefined || acts === undefined || extra.length > 0) {
            throw usage('usage: behaviour allow <account> <act,…|none> [--conversation <id>]');
          }
          // Checked by the operation, as the tool's are: an act it does not know is refused there, in its words.
          const listed = acts === 'none' ? [] : acts.split(',').map((act) => act.trim());
          request = { setRule: { ...place, acts: listed as BehaviourAct[] } };
          rerun = ['behaviour', 'allow', account, acts, ...where];
        } else if (sub === 'clear') {
          if (account === undefined || acts !== undefined) {
            throw usage('usage: behaviour clear <account> [--conversation <id>]');
          }
          request = { removeRule: place };
          rerun = ['behaviour', 'clear', account, ...where];
        } else {
          throw usage('usage: behaviour [allow|clear]');
        }
        const result = await gatedChangeAtTerminal(
          core,
          await behaviourChange(core, request, appApproval === undefined ? 'cli' : 'app'),
          { ...approval, rerun, appApproval },
        );
        writeResult(result, output, renderBehaviourChange);
        return;
      }
      case 'taking': {
        // The account is `sub`; the one change, if any, its option.
        const [, account, extra] = positionals;
        if (extra !== undefined) {
          throw usage(
            'usage: taking [<account>] [--require on|off | --acknowledge eyes|nothing | --unclaimed <minutes> | --notify on|off]',
          );
        }
        const given = TAKING_OPTIONS.filter((flag) => values[flag] !== undefined);
        if (given.length === 0) {
          // Reporting takes no --approval: it would be dropped, and an approval is spent only on its own change.
          refuseApprovalWithoutTakingChange(values.approval);
          writeResult(await takingReport(core, account === undefined ? {} : { account }), output, renderTaking);
          return;
        }
        if (account === undefined) throw usage('a change names its account: taking <account> --require on|off');
        if (given.length > 1) {
          throw usage(`one change at a time: this asks for --${given.join(' and --')}`);
        }
        const [flag] = given as [(typeof TAKING_OPTIONS)[number]];
        const word = values[flag] as string;
        const onOff = (name: string): boolean => {
          if (word !== 'on' && word !== 'off') throw usage(`--${name} is on or off, not "${word.slice(0, 40)}"`);
          return word === 'on';
        };
        let request: TakingChangeRequest;
        if (flag === 'require') request = { account, required: onOff('require') };
        else if (flag === 'notify') request = { account, notify: onOff('notify') };
        else if (flag === 'acknowledge') request = { account, acknowledge: word as 'eyes' | 'nothing' };
        else {
          request = {
            account,
            afterMinutes: wholeNumber(word, { name: '--unclaimed', min: 5, max: 240 }) as number,
          };
        }
        const result = await gatedChangeAtTerminal(
          core,
          await takingChange(core, request, appApproval === undefined ? 'cli' : 'app'),
          { ...approval, rerun: ['taking', account, `--${flag}`, word], appApproval },
        );
        writeResult(result, output, renderTakingChange);
        return;
      }
      case 'backup': {
        // The person's alone: refused inside an MCP server's process and under an agent's marker (`backup-command.ts`).
        // A restore takes the person's own origin too: an interactive terminal, or the app by its running code.
        await backupCommand(
          core,
          env,
          {
            sub,
            words: positionals.slice(2),
            reason: values.reason,
            settings: values.settings,
            replaceBeforeRestore: values['replace-before-restore'],
            strictest: values.strictest,
            person: (what) => personOrigin(what, 'Do it in the Agent Comms app, or run it at your own terminal.'),
          },
          output,
          { platform, ...deps.backup },
        );
        return;
      }
      case 'takes': {
        // The person's own view and overrides: each refuses inside an MCP server's process and in an agent's shell.
        const [, , account, message, ...extra] = positionals;
        const options = { env };
        if (sub === 'list') {
          if (account !== undefined) {
            throw usage('usage: takes list [--since <ISO time|7d|12h>] [--account <name>] [--state <state>]');
          }
          writeResult(
            await listTakes(
              core,
              {
                ...(values.since === undefined ? {} : { since: values.since }),
                ...(values.account === undefined ? {} : { account: values.account }),
                ...(values.state === undefined ? {} : { state: values.state }),
              },
              options,
            ),
            output,
            (result) => renderTakesList(result, env, platform),
          );
          return;
        }
        if (sub === 'release' || sub === 'give' || sub === 'keep') {
          const words = sub === 'give' ? '<account> <message> --window <id>' : '<account> <message>';
          if (account === undefined || message === undefined || extra.length > 0)
            throw usage(`usage: takes ${sub} ${words}`);
          if (values.since !== undefined || values.account !== undefined || values.state !== undefined) {
            throw usage(`the takes ${sub} command takes no --since, --account or --state`);
          }
          const target = { account, message };
          let result: TakePersonResult;
          if (sub === 'release') result = await releaseTake(core, target, options);
          else if (sub === 'keep') result = await keepTake(core, target, options);
          else {
            if (values.window === undefined) throw usage(`usage: takes give ${words}`);
            result = await giveTake(core, { ...target, window: values.window }, options);
          }
          writeResult(result, output, renderTakePerson);
          return;
        }
        throw usage('usage: takes list|release|give|keep');
      }
      case 'standing': {
        // Every change here only takes away, so none is gated: each applies at once, and none takes --approval.
        const [, , id, ...extra] = positionals;
        const taking = (taken: readonly string[]) => {
          const wrong = standingOptionsGiven(values).filter((flag) => !taken.includes(flag));
          if (wrong.length > 0) throw usage(`the standing ${sub} command takes no --${wrong.join(', --')}`);
        };
        const report = (head?: string) => (shown: StandingReport) =>
          [...(head === undefined ? [] : [head, '']), renderStanding(shown, handoffs)].join('\n');
        if (sub === 'list') {
          if (id !== undefined) throw usage('usage: standing list');
          taking([]);
          writeResult(await standingReport(core), output, report());
          return;
        }
        if (sub === 'narrow') {
          if (id === undefined || extra.length > 0) {
            throw usage(
              'usage: standing narrow <id> [--keep <digest,…>] [--places <id,…>] [--per-thread <n>] [--per-hour <n>] [--per-day <n>] [--per-sender <n>] [--expires <n>d]',
            );
          }
          taking(STANDING_OPTIONS);
          const listOf = (text: string | undefined) =>
            text
              ?.split(',')
              .map((item) => item.trim())
              .filter((item) => item !== '');
          // Checked as typed here; whether each is low enough, by the operation, in the words the tool gets too.
          const limits = Object.fromEntries(
            Object.entries({
              perThread: wholeNumber(values['per-thread'], { name: '--per-thread', min: 0 }),
              perHour: wholeNumber(values['per-hour'], { name: '--per-hour', min: 0 }),
              perDay: wholeNumber(values['per-day'], { name: '--per-day', min: 0 }),
              perSender: wholeNumber(values['per-sender'], { name: '--per-sender', min: 0 }),
              expiresDays: values.expires === undefined ? undefined : parseExpiry(values.expires),
            }).filter(([, value]) => value !== undefined),
          );
          const keep = listOf(values.keep);
          const places = listOf(values.places);
          const request: StandingChangeRequest = {
            narrow: {
              id,
              ...(keep === undefined ? {} : { keep }),
              ...(places === undefined ? {} : { places }),
              ...(Object.keys(limits).length === 0 ? {} : { limits }),
            },
          };
          const result = await standingChange(core, request, { surface: 'cli' });
          writeResult(result, output, report(`Narrowed ${id}: it applies now, and allows nothing more.`));
          return;
        }
        if (sub === 'revoke') {
          if (id === undefined || extra.length > 0) throw usage('usage: standing revoke <id>');
          taking([]);
          const result = await standingChange(core, { revoke: { id } }, { surface: 'cli' });
          writeResult(result, output, report(`${id} has ended: nothing more is sent under it.`));
          return;
        }
        if (sub === 'off') {
          if (id !== undefined) throw usage('usage: standing off');
          taking([]);
          const result = await standingChange(core, { off: true }, { surface: 'cli' });
          writeResult(
            result,
            output,
            report(
              'Every standing approval has ended: nothing more is sent under any of them, and loosening anything later revives none.',
            ),
          );
          return;
        }
        throw usage('usage: standing list|narrow|revoke|off');
      }
      case 'profile': {
        const conversations = conversationsGiven(parsed);
        if (sub === 'init') {
          const [, , account, ...extra] = positionals;
          if (extra.length > 0 || conversations.length > 1) {
            throw usage('usage: profile init [<account>] [--conversation <id>] — one file at a time');
          }
          writeResult(await profileInit(core, { account, conversation: conversations[0] }), output, renderProfileInit);
          return;
        }
        const [, account, ...extra] = positionals;
        if (extra.length > 0) throw usage('usage: profile [<account>] [--conversation <id>…]');
        const view = await profileView(core, {
          account,
          conversations: conversations.length === 0 ? undefined : conversations,
        });
        writeResult(view, output, (shown) => renderProfile(shown, handoffs, account));
        return;
      }
      case 'connection': {
        await connectionCommand(core, parsed.positionals, values, {
          env,
          output,
          approval,
          appApproval,
          installDeps: await installVerification(deps.update ?? (await coreUpdateDeps(core)), await npmRegistry(env)),
          usage,
        });
        return;
      }
      case 'install': {
        // Agent Comms' tools on this machine for the first time, and nothing else: no client, no shim, no yes asked,
        // since it is refused wherever they are there already (`toolsInstall`). Each step a line on stderr, which the
        // desktop app's first run reads as its progress; the result alone on stdout.
        if (sub !== undefined) throw usage('usage: install');
        const said = {
          checking: `checking the provenance of core ${VERSION}`,
          verified: `verified core ${VERSION}: built by its release workflow`,
          installing: `installing core ${VERSION} on this machine`,
          launcher: 'wrote the launcher',
        } as const;
        const streams = deps.streams ?? defaultStreams;
        const result = await toolsInstall(core, env, {
          ...(await installVerification(deps.update ?? (await coreUpdateDeps(core)), await npmRegistry(env))),
          platform,
          onStep: (step) => streams.stderr.write(`${said[step]}\n`),
        });
        writeResult(result, output, (r) =>
          [`Installed ${r.package}@${r.version}, verified, into ${r.runtime}.`, `Launcher: ${r.launcher}`, r.next].join(
            '\n',
          ),
        );
        return;
      }
      case 'channel': {
        // One channel's runtime and launcher on a machine that has Agent Comms already (`channelInstallChange`): a change
        // approved first, since it fetches code and puts a program here; it registers it with no agent app.
        const [, , , ...more] = positionals;
        if (sub !== 'install' || arg === undefined || more.length > 0) {
          throw usage('usage: channel install <channel>');
        }
        const installed = await gatedChangeAtTerminal(
          core,
          await channelInstallChange(
            core,
            env,
            { channel: arg },
            {
              ...(await installVerification(deps.update ?? (await coreUpdateDeps(core)), await npmRegistry(env))),
              platform,
              surface: appApproval === undefined ? 'cli' : 'app',
            },
          ),
          { ...approval, rerun: ['channel', 'install', arg], appApproval },
        );
        writeResult(installed, output, (r) =>
          [`Installed ${r.package}@${r.version}, verified, into ${r.runtime}.`, `Launcher: ${r.launcher}`, r.next].join(
            '\n',
          ),
        );
        return;
      }
      case 'channels': {
        if (sub !== undefined) throw usage('usage: channels');
        writeResult(await channelsAvailable(core, env), output, renderChannels);
        return;
      }
      case 'mcp': {
        if (sub === 'install') {
          if (!values.client) {
            throw new CommsError('USAGE', 'name the client with --client', {
              hint: handoffSentence(
                handoffs.own(['mcp', 'install', '--client', 'claude-code']),
                (example) => `For example: ${example}.`,
              ),
            });
          }
          if (!CLIENT_NAMES.includes(values.client)) {
            throw usage(`--client must be one of: ${CLIENT_NAMES.join(', ')}`);
          }
          const words = ['mcp', 'install', '--client', values.client];
          if (values.server) words.push('--server', values.server);
          // Several servers, separated by commas (0.34.0, design 2026-10-26-desktop-0340 B3): one plan, one preview and
          // one approval for all of them, registered in order. One server is the install it always was.
          const several =
            values.server?.includes(',') === true ? values.server.split(',').map((server) => server.trim()) : undefined;
          if (values.name) words.push('--name', values.name);
          if (values.account) words.push('--account', values.account);
          if (values.inbox) words.push('--inbox', values.inbox);
          if (values.workspace) words.push('--workspace', values.workspace);
          if (values['read-only']) words.push('--read-only');
          if (values.launcher) words.push('--launcher', values.launcher);
          if (values.force) words.push('--force');
          if (values['no-verify']) words.push('--no-verify');
          if (several !== undefined) {
            const result = await gatedChangeAtTerminal(
              core,
              await serverInstallsChange(
                core,
                env,
                {
                  servers: several,
                  client: values.client as SupportedClient,
                  // Refused by the operation, in the words the tool gets too: each names one server's entry.
                  name: values.name,
                  account: values.account,
                  inbox: values.inbox,
                  workspace: values.workspace,
                  readOnly: values['read-only'],
                  launcher: values.launcher as Launcher | undefined,
                  force: values.force,
                  print: values.print,
                  noVerify: values['no-verify'],
                },
                await installVerification(deps.update ?? (await coreUpdateDeps(core)), await npmRegistry(env)),
              ),
              { ...approval, rerun: words, appApproval, appReach: { clients: true } },
            );
            writeResult(result, output, (r) => renderInstalls(r, output.color));
            return;
          }
          const result = await gatedChangeAtTerminal(
            core,
            await serverInstallChange(
              core,
              env,
              {
                channel: values.server ?? 'core',
                client: values.client as SupportedClient,
                name: values.name,
                account: values.account,
                inbox: values.inbox,
                workspace: values.workspace,
                readOnly: values['read-only'],
                launcher: values.launcher as Launcher | undefined,
                force: values.force,
                print: values.print,
                noVerify: values['no-verify'],
              },
              undefined,
              await installVerification(deps.update ?? (await coreUpdateDeps(core)), await npmRegistry(env)),
            ),
            // The desktop app's own approval, when it passes one: approved in the app, and claimed here.
            { ...approval, rerun: words, appApproval, appReach: { clients: true } },
          );
          // Asked to register and did not — the client's CLI is not on PATH — or registered an entry that did not
          // start. The result is still printed, but a zero exit told a script (or an agent) that it worked.
          softExit = installExitStatus(result);
          writeResult(result, output, (r) => renderInstall(r, output.color));
          return;
        }
        if (sub === 'prune') {
          const words = ['mcp', 'prune'];
          if (values.server) words.push('--server', values.server);
          if (values['include-printed']) words.push('--include-printed');
          const result = await gatedChangeAtTerminal(
            core,
            await serverPruneChange(core, env, {
              // No server named: every managed server's runtimes, as an update leaves them behind.
              channel: values.server,
              dryRun: values['dry-run'],
              includePrinted: values['include-printed'],
            }),
            { ...approval, rerun: words },
          );
          writeResult(result, output, (r) => renderPrune(r, output.color));
          return;
        }
        if (sub === 'uninstall') {
          if (!values.client) throw usage('name the client to take the server out of with --client');
          if (!CLIENT_NAMES.includes(values.client) || values.client === 'json') {
            throw usage(`--client must be one of: ${CLIENT_NAMES.filter((name) => name !== 'json').join(', ')}`);
          }
          if (!values.server) throw usage('name the server to take out with --server');
          // What `mcp install` reads and this does not: refused rather than quietly doing nothing.
          const notTaken = (
            [
              ['name', values.name !== undefined],
              ['account', values.account !== undefined],
              ['inbox', values.inbox !== undefined],
              ['workspace', values.workspace !== undefined],
              ['read-only', values['read-only']],
              ['launcher', values.launcher !== undefined],
              ['force', values.force],
              ['print', values.print],
              ['no-verify', values['no-verify']],
              ['dry-run', values['dry-run']],
              ['include-printed', values['include-printed']],
            ] as const
          ).flatMap(([flag, given]) => (given ? [`--${flag}`] : []));
          if (notTaken.length > 0) {
            throw usage(
              `mcp uninstall takes --client and --server only, not ${notTaken.join(', ')}: every entry of that server in that client goes`,
            );
          }
          const result = await gatedChangeAtTerminal(
            core,
            await serverUninstallChange(
              core,
              env,
              { channel: values.server as ServerUninstallRequest['channel'], client: values.client as SupportedClient },
              'cli',
            ),
            { ...approval, rerun: ['mcp', 'uninstall', '--client', values.client, '--server', values.server] },
          );
          writeResult(result, output, renderUninstall);
          return;
        }
        throw usage('usage: mcp [install|prune|uninstall]');
      }
      case 'update': {
        if (values.later) {
          throw new CommsError('USAGE', '--later no longer exists: nothing is stopped for an update any more', {
            hint: 'To hold the update notice, use --pause [1|7|14] — it asks nobody — and --resume to end it.',
          });
        }
        if (values.auto !== undefined) {
          throw new CommsError('USAGE', '--auto no longer exists: the daily check is now one of three levels', {
            hint: 'Use --level auto, --level every-14-days or --level never.',
          });
        }
        // `--pause` takes the days after it as a word of its own: `update --pause 14`.
        const days = values.pause ? sub : undefined;
        if ((sub !== undefined && !values.pause) || positionals.length > 2) {
          throw usage(
            'usage: update [--check | --status | --level <level> | --pause [1|7|14] | --resume | --rollback | --background-job on|off | --background [--dry-run]] [--no-verify] [--approval <id>]',
          );
        }
        const job = values['background-job'];
        // One mode at a time, every mode counted: only the update itself, with none of them, takes --no-verify.
        const settings = [
          values.level !== undefined,
          values.pause,
          values.resume,
          values.rollback,
          job !== undefined,
          values.background,
        ];
        const modes = [values.check, values.status, ...settings].filter(Boolean).length;
        // `--status` only reads, so --no-verify has no update to be about there either.
        if (modes > 1 || (values['no-verify'] && (settings.some(Boolean) || values.status))) {
          throw usage(
            '--check, --status, --level, --pause, --resume, --rollback, --background-job and --background are one at a time, and --no-verify is for the update itself',
          );
        }
        if (values['no-backup']) {
          if (modes > 0) throw usage('--no-backup is for the update itself, which takes a backup first');
          // Going on without the backup is the person's word alone (design 2026-11-20-backups-before-updates §3): their
          // own origin, an interactive terminal or the app by its running code.
          await personOrigin('update without a backup first', 'Run it at your own terminal.');
        }
        if (values['dry-run'] && !values.background) {
          throw usage(
            '--dry-run is for --background; the update itself shows every step and asks before it changes anything',
          );
        }
        // The app approves the update itself (0.34.0), and from 0.37.0 a level, the background job and a rollback
        // (screens rework §9); every other mode is refused it, never left to drop it.
        if (
          appApproval !== undefined &&
          (values.check || values.status || values.pause || values.resume || values.background)
        ) {
          throw usage(
            '--app-approval is for the update itself, --level, --rollback and --background-job: --check, --status, --pause, --resume and --background take none',
          );
        }
        // Where the background update job is set up or removed — a level that updates less removes it too — for the
        // test build's origin check: the home folder its launch agent, timer or task is under.
        const jobReach = {
          folders: [{ what: 'home folder, where the background update job is set up', path: homeDirectory(env) }],
        };
        if (values.status) {
          // Where updates stand, from local files: no change, so nothing for an approval to be for (DA13).
          if (values.approval !== undefined) throw usage('--status only reads, so it takes no --approval');
          const status = await updateStatus(core, env, { platform, job: deps.updateJob, now: deps.update?.now });
          writeResult(status, output, renderUpdateStatus);
          return;
        }
        if (values.background) {
          // The job's own run: it prepares no change, so there is nothing for an approval to be for.
          if (values.approval !== undefined) throw usage('--background approves nothing, so it takes no --approval');
          const result = await runBackgroundUpdate(
            core,
            env,
            { dryRun: values['dry-run'] },
            {
              platform,
              ...(deps.updateJob === undefined ? {} : { job: deps.updateJob }),
              ...deps.updateBackground,
            },
          );
          softExit = backgroundExit(result.outcome);
          writeResult(result, output, renderBackground);
          return;
        }
        if (values.rollback) {
          const result = await gatedChangeAtTerminal(core, await updateRollbackChange(core), {
            ...approval,
            rerun: ['update', '--rollback'],
            // Approved in the app from 0.37.0: it switches launchers in the data folder, and no client's config.
            appApproval,
          });
          // A launcher that did not go back is not a success to a script, as for the update it undoes.
          softExit = result.ok ? EXIT_CODES.OK : EXIT_CODES.UNAVAILABLE;
          writeResult(result, output, renderRollback);
          return;
        }
        if (job !== undefined) {
          if (job !== 'on' && job !== 'off') throw usage('--background-job takes on or off');
          const result = await gatedChangeAtTerminal(
            core,
            await updateJobChange(core, env, job, {
              platform,
              deps: deps.updateJob,
              surface: appApproval === undefined ? 'cli' : 'app',
            }),
            { ...approval, rerun: ['update', '--background-job', job], appApproval, appReach: jobReach },
          );
          writeResult(result, output, renderUpdateJob);
          return;
        }
        if (values.level !== undefined) {
          const result = await gatedChangeAtTerminal(
            core,
            await updateLevelChange(core, values.level, { env, platform, job: deps.updateJob }),
            { ...approval, rerun: ['update', '--level', values.level], appApproval, appReach: jobReach },
          );
          writeResult(result, output, renderLevel);
          return;
        }
        if (values.pause || values.resume) {
          await refuseUnclaimedApproval(values.approval, {
            message: '--pause and --resume ask nobody, so they take no --approval',
            hint: 'Run it without --approval: it applies at once.',
          });
          if (values.resume) {
            writeResult(await updateResume(core), output, renderResume);
            return;
          }
          if (days !== undefined && !/^\d+$/.test(days)) throw usage('--pause takes 1, 7 or 14 days');
          const result = await updatePause(core, { days: days === undefined ? undefined : Number(days) });
          writeResult(result, output, renderPause);
          return;
        }
        if (values.check) {
          if (values.approval !== undefined) {
            throw usage('--check only reads, so it takes no --approval; leave out --check to update');
          }
          writeResult(await updateCheck(core, env, deps.update ?? (await coreUpdateDeps(core))), output, (report) =>
            renderUpdateCheck(report, handoffs),
          );
          return;
        }
        const words = ['update'];
        if (values['no-verify']) words.push('--no-verify');
        if (values['no-backup']) words.push('--no-backup');
        const result = await gatedChangeAtTerminal(
          core,
          await updateChange(
            core,
            env,
            { noVerify: values['no-verify'], ...(values['no-backup'] ? { noBackup: true } : {}) },
            deps.update ?? (await coreUpdateDeps(core)),
          ),
          // The desktop app's own approval, when it passes one (0.34.0): approved in the app, and claimed here. It
          // registers servers again and updates global packages, so the test build is held to those folders too.
          { ...approval, rerun: words, appApproval, appReach: { clients: true, npmGlobal: true } },
        );
        // Printed either way, but a step that did not work is not a success to a script, as for `mcp install`.
        softExit = result.ok ? EXIT_CODES.OK : EXIT_CODES.UNAVAILABLE;
        writeResult(result, output, (r) => renderUpdate(r, output.color));
        return;
      }
      case 'names': {
        if (sub !== 'migrate') {
          throw usage('usage: names migrate [--rename <old>=<new>] [--dry-run] [--approval <id>]');
        }
        if (values.yes) {
          throw new CommsError(
            'USAGE',
            '--yes no longer skips the question: renaming every account is a change a person approves',
            {
              hint: 'Run it without --yes. At a terminal you approve it there; anything else gets the preview and an approval id, and runs it again with --approval <id> once the person has agreed.',
            },
          );
        }
        const renames = values.rename ?? [];
        // A dry run claims nothing, so an approval here is refused rather than dropped: see `refuseUnclaimedApproval`.
        if (values['dry-run']) {
          await refuseUnclaimedApproval(values.approval, {
            message: '--dry-run only shows the mapping, so it takes no --approval',
            hint: 'Leave out --dry-run to rename; anything without a terminal gets the preview and the approval id to run it again with.',
          });
        }
        const dry = await namesDryRun(await core.config.load(), renames);
        if (dry.status === 'already-migrated') {
          /*
           * Nothing to rename is reported — unless an approval came with the command. That goes on to the change,
           * which refuses an approval on a change that needs none (`gatedChange`), as `comms_names_migrate` does in
           * the same words: reporting here dropped it, and the command had been let past the update check's stop on it.
           */
          if (values.approval === undefined) {
            writeResult(dry, output, () => 'Names are already organisation/platform.');
            return;
          }
        } else if (values['dry-run']) {
          writeResult(
            dry,
            output,
            (data) =>
              `${renderMapping(data.rows, data.notApplicable)}\n\nNothing was changed. Run the same command without --dry-run to apply it.`,
          );
          return;
        } else {
          /*
           * The mapping is shown before anything is written, whoever is running it.
           *
           * A person reads it above the question; an agent's transcript carries it — which is the only record of what
           * the old names were once the file no longer holds them. It goes to stderr so `--json` keeps its one
           * envelope on stdout.
           */
          defaultStreams.stderr.write(`${renderMapping(dry.rows, dry.notApplicable)}\n`);
        }
        const result = await gatedChangeAtTerminal(core, await namesMigration(core, renames), {
          ...approval,
          rerun: ['names', 'migrate', ...renames.flatMap((rename) => ['--rename', rename])],
        });
        writeResult(result, output, (data) =>
          data.status === 'already-migrated' || !('rows' in data)
            ? 'Names are already organisation/platform.'
            : [
                `Renamed ${data.rows.length} account(s). The old names no longer work; anything that uses one is told what it is called now.`,
                ...(data.backup ? [`The configuration as it was is saved at ${data.backup}.`] : []),
              ].join('\n'),
        );
        return;
      }
      case 'secrets': {
        if (sub !== 'migrate' || (values.to !== 'keychain' && values.to !== 'file')) {
          throw usage('usage: secrets migrate --to keychain|file');
        }
        const result = await gatedChangeAtTerminal(
          core,
          await secretsMigration(core, values.to, { surface: 'cli', platform }),
          {
            ...approval,
            rerun: ['secrets', 'migrate', '--to', values.to],
          },
        );
        /*
         * One document, whichever way it went.
         *
         * Switched but not tidy is reported as an error, not as a success with a footnote — and *instead of* the
         * success result, not after it: `--json` promises exactly one envelope on stdout, and printing a result and
         * then throwing puts two there.
         */
        const leftovers = await migrationLeftoversError(result);
        if (leftovers) throw leftovers;
        writeResult(result, output, (r) =>
          r.moved === 0 && r.from === r.to
            ? `secrets already use ${r.to}`
            : `moved ${r.moved} secrets from ${r.from} to ${r.to}`,
        );
        return;
      }
      default:
        throw usage(`unknown command "${command}"`);
    }
  });
  return code === EXIT_CODES.OK ? softExit : code;
}

function renderPolicy(report: ChangePolicyReport): string {
  const where = report.name === null ? 'Default change policy' : `Change policy of ${report.name}`;
  const how =
    report.changePolicy === 'chat'
      ? 'a yes in the chat approves a loosening'
      : 'a loosening needs a code typed at a terminal';
  const lines = [
    `${where}: ${report.changePolicy} — ${how}${report.setHere === null ? ' (not set here; the default)' : ''}.`,
  ];
  for (const override of report.overrides ?? []) {
    lines.push(
      `  ${override.kind === 'inbox' ? 'mailbox  ' : 'workspace'}  ${override.name}: ${override.changePolicy}`,
    );
  }
  // Set apart from the list, with the commands: a `chat` left behind by tightening the default is the one line here
  // that says `confirm` does not cover everything.
  if (report.warning && report.looser && report.looser.length > 0) {
    lines.push('', `Warning: ${report.warning} To tighten ${report.looser.length === 1 ? 'it' : 'them'}:`);
    for (const entry of report.looser) lines.push(`  ${handoffText(entry.tighten.command)}`);
  }
  return lines.join('\n');
}

/** A name someone in Slack chose, or a link Slack gave: made safe to print, and cut. */
const shownWords = (text: string, width: number) => truncateDisplay(neutralise(text).text, width);

/**
 * One exact place: its id, and — when it has one — its name as the report gives it, in its untrusted-content envelope,
 * on lines of its own: someone in Slack chose it, and an agent reading this output reads it there, as quoted data.
 */
function standingPlaceLines(place: ExactPlace): string[] {
  if (place.name === null) return [`    ${place.id}`];
  return [
    `    ${place.id}, ${place.id.startsWith('D') ? 'the direct message with' : 'named'}:`,
    // Already neutralised inside its envelope: made one line each and cut, never neutralised again, which would
    // defuse the envelope's own tags.
    ...place.name.split('\n').map((line) => `      ${truncateDisplay(line, 240)}`),
  ];
}

/** One standing approval as a person reads it: what is in force, its uses, and its last acts, newest first. */
function renderStandingView(view: StandingView): string {
  const status =
    view.state === 'active'
      ? `ends ${view.expiresAt}`
      : view.state === 'pending'
        ? 'waits for the person to approve it at a terminal, with its code'
        : view.reason === undefined
          ? ''
          : `(${shownWords(view.reason, 160)})`;
  const lines = [`${view.id}  ${view.state}  ${view.workspace}  ${status}`.trimEnd()];
  for (const content of view.contents) {
    lines.push(
      content.kind === 'reaction'
        ? `  reaction :${content.text}:  ${content.digest}`
        : `  reply "${escapeForDisplay(content.text)}"  ${content.digest}`,
    );
  }
  if (view.places.kind === 'threads-i-am-in') lines.push('  in threads where you posted yourself in the last 14 days');
  else lines.push('  in', ...view.places.places.flatMap(standingPlaceLines));
  const { perThread, perHour, perDay, perSender, expiresDays } = view.limits;
  lines.push(
    `  limits ${perThread} per thread, ${perHour} an hour, ${perDay} a day, ${perSender} a day from any one person, for ${expiresDays} days`,
  );
  lines.push(`  ${view.usesToday} ${view.usesToday === 1 ? 'use' : 'uses'} in the last day`);
  for (const act of view.lastActs) {
    // When it was decided, and — after the pause that follows — when it went, where that was recorded.
    lines.push(
      `    ${act.at}${act.actAt === undefined ? '' : ` (went ${act.actAt})`}  ${act.act}  ${act.contentDigest.slice(0, 12)}  ${act.channel} ${act.ts}  ${act.outcome}${
        act.link === undefined ? '' : `  ${shownWords(act.link, 200)}`
      }`,
    );
  }
  return lines.join('\n');
}

/** Every standing approval, and how to end one or all of them while any is live. */
function renderStanding(report: StandingReport, handoffs: CliHandoffs): string {
  // What `off` could not do, though every one has ended: said first, so it is not missed below the list.
  const partial = (report.partial ?? []).map((line) => `Note: ${line}`);
  const body = renderStandingList(report, handoffs);
  return partial.length === 0 ? body : [...partial, '', body].join('\n');
}

function renderStandingList(report: StandingReport, handoffs: CliHandoffs): string {
  if (report.approvals.length === 0) return 'No standing approvals.';
  const live = report.approvals.some((view) => view.state !== 'ended');
  const ending = handoffSentenceToFill(handoffs.core(['standing', 'revoke']), ['<id>'], (revoke) =>
    handoffSentence(
      handoffs.core(['standing', 'off']),
      (off) => `End one with ${revoke}, or every one at once with ${off}.`,
      { instead: `End one with ${revoke}.` },
    ),
  );
  return [report.approvals.map(renderStandingView).join('\n\n'), ...(live ? ['', ending] : [])].join('\n');
}

/** The label as a person reads it: the word and the name, then each account and who its messages appear from. */
// ── activity ─────────────────────────────────────────────────────────────────────────────────────────────────

/** A count with its noun: `1 day`, `3 days`. */
function counted(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/** Who ran a session, in a few words: its client as the client said it, the event service, or a command. */
function activityRunner(session: ShownActivitySession): string {
  if (session.client !== null) {
    const said = `${session.client.name}${session.client.version ? ` ${session.client.version}` : ''}`;
    return `${truncateDisplay(said, 60)} (as the client says)`;
  }
  if (session.surfaces.includes('daemon')) return 'the event service';
  if (session.surfaces.every((surface) => surface === 'cli')) return 'a command';
  return 'no client named';
}

function activityWhere(session: ShownActivitySession): string {
  return session.folderShown === null ? '(folder unknown)' : truncateDisplay(session.folderShown, 120);
}

function activityCounts(session: ShownActivitySession): string {
  const { kind, outcome } = session.counts;
  return `read ${kind.read} · write ${kind.write} · told ${kind.told} · approval ${kind.approval} — ok ${outcome.ok} · refused ${outcome.refused} · failed ${outcome.failed}`;
}

/** One session, as `activity sessions` and the head of `activity show` print it. */
function activitySessionBlock(session: ShownActivitySession): string {
  return [
    `${session.key}  ${session.lastSeen}  ${activityWhere(session)}  ${activityRunner(session)}`,
    `  ${session.grouped ? 'one agent window' : 'on its own'} · first seen ${session.firstSeen} · ${session.processes} ${
      session.processes === 1 ? 'process' : 'processes'
    }`,
    `  ${activityCounts(session)}`,
  ].join('\n');
}

function renderActivitySessions(result: ActivitySessionsResult): string {
  if (result.sessions.length === 0) {
    return result.since === null ? 'no activity recorded' : `no activity recorded since ${result.since}`;
  }
  return result.sessions.map(activitySessionBlock).join('\n\n');
}

/**
 * `activity folders`, at a terminal: each folder, newest first, with its sessions, the messages read, its newest
 * session's title in its envelope, the clients it ran in and each account's reads and writes; the conversations read
 * inside one envelope; and what each rule left out.
 */
/** `activity people`, at a terminal: each person, most messages first, with their handle, then what was left out. */
export function renderActivityPeople(result: ActivityPeopleResult): string {
  const unwrapped = (field: string | null): string =>
    field === null
      ? ''
      : (/^<untrusted-content[^>\n]*>\n([\s\S]*)\n<\/untrusted-content[^>]*>$/.exec(field)?.[1] ?? '');
  const lines = result.people.map(
    (person) =>
      `${person.handle}  ${unwrapped(person.name) || '—'}  ${person.messages} messages, ${person.sessions} sessions, last ${person.lastSeen.slice(0, 10)}`,
  );
  if (lines.length === 0) lines.push('nobody in these sessions');
  const { own, noHandle, otherWorkspace } = result.leftOut;
  lines.push('', `left out: ${own} own, ${noHandle} with no handle, ${otherWorkspace} in other workspaces`);
  if (!result.recording) lines.push('activity is not being recorded');
  return lines.join('\n');
}

/** `activity writes`, at a terminal: each act, newest first, with its kind, project and place; then how far it got. */
export function renderActivityWrites(result: ActivityWritesResult): string {
  const unwrapped = (field: string | null): string =>
    field === null
      ? ''
      : (/^<untrusted-content[^>\n]*>\n([\s\S]*)\n<\/untrusted-content[^>]*>$/.exec(field)?.[1] ?? '');
  const lines = result.writes.map((write) => {
    const poster = write.poster === null ? '' : `  from ${unwrapped(write.poster.name) || write.poster.userId || '—'}`;
    return `${write.at}  ${write.channel} ${write.kind}  ${write.project ?? '—'}  ${truncateDisplay(unwrapped(write.place) || '—', 60)}${poster}`;
  });
  if (lines.length === 0) lines.push('nothing in these sessions');
  if (!result.complete) lines.push('', `the newest ${result.writes.length} only`);
  if (!result.recording) lines.push('activity is not being recorded');
  return lines.join('\n');
}

export function renderActivityFolders(result: ActivityFoldersResult): string {
  const head = `${result.since} to ${result.until}${result.recording ? '' : ' — recording is off'}`;
  const blocks = result.folders.map((folder) => {
    const read = folder.accounts.reduce((sum, account) => sum + account.messagesRead, 0);
    const conversations = folder.conversations.map(envelopeText).join(', ');
    const direct = folder.directMessages === 0 ? [] : [counted(folder.directMessages, 'direct message')];
    return [
      `${truncateDisplay(folder.folderShown, 120)}  ${counted(folder.sessions, 'session')} · ${counted(read, 'message')} read · last seen ${folder.lastSeen}`,
      ...(folder.title === null ? [] : [`  titled ${folder.title}`]),
      ...(folder.clients.length === 0
        ? []
        : [`  ran in ${folder.clients.map((client) => truncateDisplay(client, 40)).join(', ')} (as each client says)`]),
      ...folder.accounts.map(
        (account) =>
          `  ${account.channel} ${account.alias ?? account.id}${account.tenant === null ? '' : ` (${account.tenant})`}: read ${account.messagesRead} · wrote ${account.wrote}`,
      ),
      ...(conversations === ''
        ? direct.map((said) => `  ${said}`)
        : [
            `  ${wrapUntrusted(conversations, { field: 'conversation' })}${direct.map((said) => `, ${said}`).join('')}`,
          ]),
    ].join('\n');
  });
  const { leftOut } = result;
  const left = `left out: ${counted(leftOut.noFolder, 'session')} without a folder; folders shared ${leftOut.shared}, temporary ${leftOut.temporary}, Agent Comms’ own ${leftOut.agentComms}, without an MCP client ${leftOut.noClient}`;
  return [head, '', ...(blocks.length === 0 ? ['no folders'] : [blocks.join('\n\n')]), '', left].join('\n');
}

/** What an envelope holds, for a line that puts one line's sender-written text inside one envelope of its own. */
function envelopeText(text: string): string {
  const held = /^<untrusted-content [^>]*>\n([\s\S]*)\n<\/untrusted-content boundary="[^"]+">$/.exec(text);
  return held === null ? text : (held[1] as string);
}

/**
 * One call: a line of what it was, and what it touched — every item a sender wrote any part of inside one envelope
 * for that call, as a search's results are.
 */
function activityLineText(line: ActivityLine): string {
  const head = [
    line.at,
    line.kind.padEnd(8),
    line.operation,
    truncateDisplay(line.account.alias || line.account.id || '-', 60),
    line.outcome,
    `${line.ms} ms`,
    ...(line.count === undefined ? [] : [counted(line.count, 'item')]),
    ...(line.counts === undefined
      ? []
      : [
          Object.entries(line.counts)
            .map(([name, count]) => `${name} ${count}`)
            .join(', '),
        ]),
    ...(line.query === undefined ? [] : [`query: ${truncateDisplay(line.query, 120)}`]),
    ...(line.told === undefined
      ? []
      : [`rule ${truncateDisplay(line.told.rule, 60)} to ${truncateDisplay(line.told.target, 60)}`]),
    ...(line.reason === undefined ? [] : [`(${truncateDisplay(line.reason, 200)})`]),
  ].join('  ');
  const items = (line.items ?? []).map((item) => {
    const name = item.from?.name === undefined ? undefined : envelopeText(item.from.name);
    const address = item.from?.address === undefined ? undefined : `<${envelopeText(item.from.address)}>`;
    const from = [name, address].filter((part): part is string => part !== undefined).join(' ');
    return [
      item.id,
      ...(item.subject === undefined ? [] : [`"${envelopeText(item.subject)}"`]),
      ...(from ? [`from ${from}`] : []),
      ...(item.name === undefined ? [] : [envelopeText(item.name)]),
      ...(item.size === undefined ? [] : [`${item.size} bytes`]),
      ...(item.conversation === undefined ? [] : [`in ${envelopeText(item.conversation)}`]),
    ].join('  ');
  });
  const recipients = (line.recipients ?? []).map(envelopeText);
  const touched = [...items, ...(recipients.length > 0 ? [`to ${recipients.join(', ')}`] : [])];
  return touched.length === 0 ? head : `${head}\n${wrapUntrusted(touched.join('\n'), { field: 'activity' })}`;
}

function activityLinesText(lines: readonly ActivityLine[], more: boolean): string {
  if (lines.length === 0) return 'no calls match';
  return [
    ...lines.map(activityLineText),
    ...(more ? ['', 'More calls matched than are listed: narrow them with --since or a filter.'] : []),
  ].join('\n');
}

function renderActivityShow(result: ActivityShowResult): string {
  return [activitySessionBlock(result.session), '', activityLinesText(result.lines, result.more)].join('\n');
}

/** The words a tool's verb is shown with at a terminal. */
const TRANSCRIPT_VERBS: Readonly<Record<string, string>> = {
  read: 'Read',
  edited: 'Edited',
  wrote: 'Wrote',
  ran: 'Ran',
  searched: 'Searched',
  fetched: 'Fetched',
  planned: 'Planned',
  delegated: 'Handed to a subagent',
  used: 'Used',
};

/** `activity transcript`, at a terminal: the session's last lines, each text still in its envelope. */
function renderActivityTranscript(result: ActivityTranscriptResult): string {
  if (!result.found) {
    const why =
      result.reason === 'NO_SESSION_ID'
        ? 'core recorded no Claude Code or Codex session id for this session'
        : result.reason === 'REFUSED'
          ? 'its transcript is not a plain file of yours in the folder Claude Code keeps them in, so it was not read'
          : 'no transcript of it is on this Mac';
    return `session ${result.session}: ${why}`;
  }
  const lines = result.lines.map((line) => {
    const when = line.at === null ? '' : `${line.at}  `;
    const head =
      line.kind === 'did'
        ? `${TRANSCRIPT_VERBS[line.verb ?? 'used'] ?? 'Used'}${line.failed ? ' (failed)' : ''}`
        : line.kind === 'asked'
          ? 'Asked'
          : line.kind === 'said'
            ? 'Said'
            : line.kind;
    return `${when}${head}${line.text === undefined ? '' : `\n${line.text}`}`;
  });
  return [
    `session ${result.session} (${result.app ?? 'unknown'})${result.partial ? ', its last lines' : ''}`,
    ...lines,
  ].join('\n');
}

function renderActivityMine(result: ActivityMineResult): string {
  const where =
    result.session.folderShown === null ? '(folder unknown)' : truncateDisplay(result.session.folderShown, 120);
  const head = `this session: ${result.session.key}  ${where}  ${
    result.session.grouped ? 'the agent window this command runs in' : 'this command on its own'
  }`;
  return [
    head,
    ...(result.summary === null ? [] : [`  ${activityCounts(result.summary)}`]),
    '',
    activityLinesText(result.lines, result.more),
  ].join('\n');
}

/** `mcp uninstall`, at a terminal: what went, what stayed and why, and the restart it needs. */
function renderUninstall(result: ServerUninstallResult): string {
  return [
    ...result.removed.map((entry) => `Removed "${entry.name}" from ${entry.path}`),
    ...result.kept.map((entry) => `Kept "${entry.name}" in ${entry.path}: ${entry.reason}`),
    ...result.unreadable.map((file) => `Not read: ${file.path} (${file.reason})`),
    ...(result.backupPath === undefined ? [] : [`What was removed is saved in ${result.backupPath}`]),
    result.restart,
  ].join('\n');
}

/**
 * `activity items`, at a terminal: each item by its id, then each line that names it — when, what, how it ended, and
 * which window — with what a sender wrote of it inside one envelope for that line.
 */
function renderActivityItems(result: ActivityItemsResult, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  const ids = Object.keys(result.items);
  if (ids.length === 0) return 'no call names an item';
  const home = homeDirectory(env);
  const entryText = (entry: ActivityItemsResult['items'][string][number]): string => {
    const where =
      entry.session.folder === null
        ? '(folder unknown)'
        : truncateDisplay(shortenHome(entry.session.folder, home, platform), 120);
    const client = entry.session.client === null ? 'no client named' : truncateDisplay(entry.session.client.name, 40);
    const head = [
      `  ${entry.at}`,
      entry.operation,
      entry.outcome,
      entry.session.key,
      where,
      client,
      ...(entry.replyTo === undefined ? [] : [`answers ${entry.replyTo.messageId}`]),
      ...(entry.thread === undefined ? [] : [entry.thread === null ? 'new message' : `in thread ${entry.thread}`]),
      ...(entry.draftId === undefined ? [] : [`draft ${entry.draftId}`]),
    ].join('  ');
    const name = entry.from?.name === undefined ? undefined : envelopeText(entry.from.name);
    const address = entry.from?.address === undefined ? undefined : `<${envelopeText(entry.from.address)}>`;
    const from = [name, address].filter((part): part is string => part !== undefined).join(' ');
    const said = [
      ...(entry.subject === undefined ? [] : [`"${envelopeText(entry.subject)}"`]),
      ...(from ? [`from ${from}`] : []),
    ].join('  ');
    return said === '' ? head : `${head}\n${wrapUntrusted(said, { field: 'activity' })}`;
  };
  return ids.map((id) => [id, ...(result.items[id] ?? []).map(entryText)].join('\n')).join('\n\n');
}

function renderActivitySettings(report: ActivitySettingsReport): string {
  return [
    `recording   ${report.record}`,
    `kept        ${counted(report.retentionDays, 'day')}`,
    `held        ${report.days === 0 ? 'nothing yet' : `${counted(report.days, 'day')}, ${report.oldest} to ${report.newest}`}`,
    `folder      ${report.directory}`,
    ...report.problems.map((problem) => `note        ${problem}`),
  ].join('\n');
}

function renderActivitySettingsChange(result: ActivitySettingsResult): string {
  const now = `Recording is ${result.record}, and the activity log keeps ${counted(result.retentionDays, 'day')}.`;
  const pruned = result.pruned.length > 0 ? ` ${counted(result.pruned.length, 'older day')} deleted.` : '';
  return result.changed ? `${now}${pruned}` : `Already so: nothing was changed. ${now}`;
}

function renderLabel(report: LabelReport): string {
  const lines = [
    `Word: ${report.word}  (one of ${report.words.join(', ')})`,
    `Name: ${report.name ?? 'not set'} — used where a channel has no name of its own for you`,
    `Icon: ${report.icon ?? 'none'} — the emoji that leads the label`,
    `Shows: ${showText(report.show)} — by default, on every account that sets none of its own`,
  ];
  for (const ignored of report.ignored) lines.push(`Ignored: ${ignored}`);
  for (const account of report.accounts) {
    lines.push('', `${account.account} (${account.channel})`);
    if (account.note !== undefined) lines.push(`  ${account.note}`);
    for (const kind of account.kinds) {
      lines.push(`  ${kind.kind.padEnd(9)}${kind.appearsAs}${kind.rule === undefined ? '' : `  (rule ${kind.rule})`}`);
    }
    for (const conversation of account.conversations) lines.push(`  in one conversation: ${conversation}`);
    if (account.icon !== undefined) {
      lines.push(
        `  icon     ${'emoji' in account.icon ? account.icon.emoji : 'your Slack photo, until an agent emoji is set'}`,
      );
    }
    if (account.style !== undefined) {
      lines.push(
        account.style === 'labelled'
          ? '  style    labelled — every agent message goes out as you, labelled in its words; reactions as you, unlabelled'
          : account.appRoute === false
            ? '  style    app — but its app cannot post from this machine, so every agent message goes out as you, labelled in its words; reactions as you, unlabelled'
            : '  style    app — the app posts where it can, with Slack’s APP tag; elsewhere as you, labelled',
      );
    }
    if (account.repeatName !== undefined) {
      lines.push(
        account.repeatName
          ? '  name     repeated in the label of what goes out as you'
          : '  name     left out of the label — Slack shows it beside what goes out as you',
      );
    }
    if (account.show !== undefined) {
      const own = Object.keys(account.own ?? {});
      lines.push(
        `  shows    ${showText(account.show)}${own.length === 0 ? ' — as the defaults' : ` — its own: ${own.join(', ')}`}`,
      );
    }
    if (account.values !== undefined) {
      const { name, word, icon } = account.values;
      lines.push(
        `  values   name ${name === null ? `your name in ${account.channel}` : shownText(name, 64)}, word ${word}, icon ${icon ?? 'none'}`,
      );
    }
    if (account.look !== undefined) {
      const { phrase, app } = account.look;
      lines.push(
        `  looks    ${phrase === null ? 'as you, with no label' : `"${shownText(phrase, 96)}"`}${
          app === undefined
            ? ''
            : `; as the app "${shownText(app.phrase, 96)}" beside ${app.picture ?? 'your Slack photo'}`
        }`,
      );
    }
  }
  const stray = report.rules.filter((rule) => !rule.matches);
  if (stray.length > 0) {
    lines.push('', 'Rules naming no account connected now — they match nothing:');
    for (const rule of stray) lines.push(`  ${rule.text}`);
  }
  return lines.join('\n');
}

/** Which parts of the label show, in words: `name on, word off, icon on`. */
function showText(show: { name: boolean; word: boolean; icon: boolean }): string {
  return (['name', 'word', 'icon'] as const).map((part) => `${part} ${show[part] ? 'on' : 'off'}`).join(', ');
}

function renderLabelChange(result: LabelChangeResult): string {
  return [result.note ?? (result.changed ? 'Done.' : 'Nothing was changed.'), '', renderLabel(result)].join('\n');
}

/** Each change of a batch, and whether it waits for the person's yes or applies at once. */
function renderLabelApplySteps(steps: LabelApplyPreview['steps']): string[] {
  return steps.map(
    (step) =>
      `${step.index + 1}. ${step.summary}${step.changes ? (step.waits ? ' — waits for your yes' : ' — applies at once') : ' — already so'}`,
  );
}

function renderLabelApplyPreview(preview: LabelApplyPreview): string {
  return [
    ...renderLabelApplySteps(preview.steps),
    ...(preview.effects.length > 0 ? ['', 'Approved together:', ...preview.effects.map((line) => `  ${line}`)] : []),
    '',
    preview.approvalRequired ? 'Run it without --dry-run: you approve it once.' : 'Nothing waits: it applies at once.',
  ].join('\n');
}

function renderLabelApply(result: LabelApplyResult): string {
  return [
    result.changed ? 'Done.' : 'Nothing was changed.',
    ...renderLabelApplySteps(result.steps),
    '',
    renderLabel(result),
  ].join('\n');
}

/** What a level allows, as a person reads it: everything where no rule holds, nothing for an empty list. */
function allowedText(allowed: readonly string[] | 'all'): string {
  return allowed === 'all' ? 'everything (no rule)' : allowed.length === 0 ? 'nothing' : allowed.join(', ');
}

/**
 * What an agent may do, as a person reads it: each account and what it allows, then what holds by name or not at all.
 * A rule's account and conversation there are the file's own words, which a hand edit may have made anything — an
 * address may hold an escape sequence the conversation grammar lets through — so every one is shown made safe.
 */
function renderBehaviour(report: BehaviourReport): string {
  const lines: string[] = [];
  if (report.rules.length === 0 && report.unreadable.length === 0) {
    lines.push('No rules: an agent may start any act, and each one still waits for your yes.');
  }
  for (const account of report.accounts) {
    lines.push('', shownText(account.account, 64), `  ${allowedText(account.allowed)}`);
    for (const { conversation, allowed } of account.conversations) {
      lines.push(`  in ${shownText(conversation, 120)}: ${allowedText(allowed)}`);
    }
  }
  const orphans = report.rules.filter((rule) => rule.orphan);
  if (orphans.length > 0) {
    lines.push('', 'Rules whose account is not connected now — each still holds, by name:');
    for (const rule of orphans) {
      const account = shownText(rule.account, 64);
      const place = rule.conversation === undefined ? account : `${account} in ${shownText(rule.conversation, 120)}`;
      lines.push(`  ${place}: ${allowedText(rule.acts)}`);
    }
  }
  if (report.unreadable.length > 0) {
    lines.push('', 'Rules this release cannot read — each holds its account to nothing until it is corrected:');
    for (const entry of report.unreadable) {
      lines.push(`  ${entry.account === null ? 'every account' : shownText(entry.account, 64)}: ${entry.reason}`);
    }
  }
  return lines.join('\n').replace(/^\n/, '');
}

function renderBehaviourChange(result: BehaviourChangeResult): string {
  // A note names the rules it replaced, in the file's own words: made safe as the report is.
  const note = result.note === null ? undefined : shownText(result.note, 400);
  return [note ?? (result.changed ? 'Done.' : 'Nothing was changed.'), '', renderBehaviour(result)].join('\n');
}

/** A report of `taking` takes no `--approval`: it would be dropped, never claimed. */
function refuseApprovalWithoutTakingChange(approvalId: unknown): void {
  if (approvalId === undefined) return;
  throw new CommsError('USAGE', 'with no change this only reports, so it takes no --approval', {
    hint: 'Pass the change the approval was prepared for — --require, --acknowledge, --unclaimed or --notify — with it.',
  });
}

function renderTaking(report: TakingReport): string {
  const lines =
    report.accounts.length === 0
      ? ['Nothing that takes messages is connected: Gmail mailboxes and Slack and Resend accounts do.']
      : report.accounts.map((account) =>
          [
            account.account,
            `  a session must take a message first: ${account.required ? 'yes' : 'no'}`,
            `  when one does, the sender is told: ${account.acknowledge === 'eyes' ? 'with 👀' : 'nothing'}`,
            `  a message nobody takes in ${counted(account.unclaimed.afterMinutes, 'minute')}: ${account.unclaimed.notify ? 'remind me' : 'it waits under Not taken'}`,
          ].join('\n'),
        );
  return [...lines, ...report.problems.map((problem) => `note: ${problem}`)].join('\n');
}

function renderTakingChange(result: TakingChangeResult): string {
  const said = result.changed ? 'Done.' : 'Already so: nothing was changed.';
  return [result.note === null ? said : `${said} ${result.note}`, '', renderTaking(result)].join('\n');
}

/** Who has a take, in the person's words: an agent window by its folder and client, the person, or nobody. */
function takeHolderText(
  take: TakesListResult['takes'][number],
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): string {
  const holder = take.holder;
  if (holder === null) return 'nobody';
  if ('person' in holder) return 'you';
  const folder =
    holder.folder === null ? 'an unknown folder' : shortenHome(holder.folder, homeDirectory(env), platform);
  const client = holder.client === null ? '' : ` · ${shownText(holder.client.name, 40)}`;
  return `the agent in ${shownText(folder, 200)}${client}`;
}

function renderTakesList(result: TakesListResult, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  if (result.takes.length === 0 && result.unreadable.length === 0)
    return 'No message has been taken, offered or handed back.';
  const lines = result.takes.map((take) => {
    const where = `${take.account ?? '(removed)'}  ${take.message.id}`;
    const state =
      take.state === 'offered'
        ? `offered until ${take.offer?.until ?? 'its item is taken'}`
        : take.state === 'open'
          ? 'open'
          : `${take.state} by ${takeHolderText(take, env, platform)} since ${take.takenAt ?? take.updatedAt}`;
    const back = take.history.filter((line) => line.kind === 'handed-back');
    const handed =
      back.length === 0
        ? ''
        : `; handed back ${back.length === 1 ? 'once' : `${back.length} times`}: ${[...new Set(back.map((line) => line.reason))].join(', ')}`;
    return `${where}  ${state}${handed}`;
  });
  for (const file of result.unreadable) {
    lines.push(
      `${file.account ?? file.accountId}  a record that cannot be read (${file.file}): held until you release it`,
    );
  }
  return lines.join('\n');
}

function renderTakePerson(result: TakePersonResult): string {
  const now =
    result.state === 'open'
      ? 'it is open to every session'
      : result.state === 'offered'
        ? `it is offered to that window until ${result.take?.offer?.until ?? 'it takes it'}; it still takes it itself`
        : 'you have it: every session is refused it until you release it';
  return `${result.changed ? 'Done' : 'Already so'}: ${result.account} ${result.message} — ${now}.`;
}

/** `attach roots add` and the rest, by their words. */
const ATTACH_KINDS: Readonly<Record<string, AttachChangeKind>> = {
  'roots add': 'rootsAdd',
  'roots remove': 'rootsRemove',
  'deny add': 'denyAdd',
  'deny remove': 'denyRemove',
};

function renderAttachEntries(entries: readonly AttachEntry[]): string[] {
  if (entries.length === 0) return ['  (none)'];
  return entries.map((entry) =>
    entry.real === null || entry.real === entry.path ? `  ${entry.path}` : `  ${entry.path}  (${entry.real})`,
  );
}

/**
 * `profile`: the profile as an agent is handed it, then which files it read and which it would read once written,
 * and the command that starts one.
 */
function renderProfile(view: ProfileView, handoffs: CliHandoffs, account: string | undefined): string {
  const read = view.sections.map((section) => (section.source === 'built-in' ? '(built in)' : section.source));
  const missing = view.candidates.filter((path) => !view.sections.some((section) => section.source === path));
  return [
    view.text,
    '',
    'Read, in this order — each refines the ones before it:',
    ...read.map((source) => `  ${source}`),
    ...(missing.length === 0
      ? []
      : [
          '',
          'Not written yet, or empty:',
          ...missing.map((path) => `  ${path}`),
          '',
          handoffSentence(handoffs.own(['profile', 'init', ...(account === undefined ? [] : [account])]), (command) =>
            account === undefined
              ? `To start your own from a starter: ${command}; name an account for its own file.`
              : `To start this account's from a starter: ${command}; add --conversation <id> for one conversation's.`,
          ),
        ]),
  ].join('\n');
}

function renderProfileInit(result: ProfileInitResult): string {
  return result.created
    ? `Started ${result.path} from the starter: change each line to say how you write there.`
    : `${result.path} is already there, and was left as it is: edit it to say how you write there.`;
}

/** Exported for its test, which asks for Windows' quoting by name. */
export function renderAttach(report: AttachReport, handoffs: CliHandoffs): string {
  return [
    'Files may be attached from under:',
    ...renderAttachEntries(report.roots),
    ...(report.roots.length === 0 ? ['  — so nothing can be attached.'] : []),
    ...(report.ignored.length === 0
      ? []
      : [
          '',
          'Listed, but allowing nothing — they do not say which drive or folder they are on. To take one out, run the',
          'command shown for it:',
          // The whole command, quoted for the shell it is pasted into (`quoteCommand`): the entry as written, a space
          // at either end or nothing at all, and never a `$HOME` or a `$(…)` the shell would expand or run. On Windows a
          // command with an entry no quoting brings through — a `%USERPROFILE%`, nothing at all — is shown as words.
          ...report.ignored.map((root) => `  ${handoffText(handoffs.own(['attach', 'roots', 'remove', root]))}`),
        ]),
    '',
    'Never from, by your own entries:',
    ...renderAttachEntries(report.deny),
    '',
    'Never from, whatever the configuration says:',
    ...renderAttachEntries(report.builtIn),
    '',
    handoffSentenceToFill(
      handoffs.own(['attach', 'roots', 'add']),
      ['<folder>'],
      (command) => `To allow another folder: ${command} (you approve it first).`,
    ),
    handoffSentenceToFill(handoffs.own(['attach', 'roots', 'remove']), ['<folder>'], (remove) =>
      handoffSentenceToFill(
        handoffs.own(['attach', 'deny', 'add']),
        ['<path>'],
        (deny) => `To stop attaching from one: ${remove}; to deny a path: ${deny}.`,
      ),
    ),
  ].join('\n');
}

function renderAttachChange(result: AttachChangeResult, handoffs: CliHandoffs): string {
  const done = result.changed ? 'Done.' : 'Nothing was changed.';
  return [result.note ?? done, '', renderAttach(result, handoffs)].join('\n');
}

/**
 * A profile's path in the command an agent is told to run again: as it is, or absent when showing it would change it
 * because its name holds text that looks like a chat-template token. The hint then names only the approval option and
 * says why the path is not repeated; a made-up path or placeholder must never be presented as a command word.
 */
function rerunPath(path: string): string | null {
  return shownPath(path) === path ? path : null;
}

function hiddenPathApprovalHint(prepared: PreparedChange, handoffs: CliHandoffs): string {
  // The approval option to add, as words: the command it goes on is the one the person just ran, which is not shown.
  const carrying = `\`--approval ${prepared.approvalId}\``;
  const hidden = ' Its file path is not repeated here because it contains text this output neutralises.';
  return prepared.policy === 'confirm'
    ? approveAndWaitSentence(
        handoffs,
        'cli',
        prepared.approvalId,
        (approve, wait) =>
          `Show the person the preview. They run ${approve}${
            wait === undefined ? '' : `; learn when they have with ${wait},`
          } then run the same command again with ${carrying} added.${hidden}`,
      )
    : `Show the person the preview. Once they say yes, run the same command again with ${carrying} added.${hidden}`;
}

/** One profile at a terminal. Every string in a view that came from a profile is already neutralised and on one line. */
function renderOrgCheck(check: OrgCheckV1): string {
  const said = {
    'up-to-date': 'matches its file.',
    'file-changed': 'differs from its file. Nothing here changes until you agree.',
    'file-gone':
      check.kept === null
        ? "has lost its file. The file isn't there any more, and this Mac has no copy: give the file to update it."
        : check.copy === 'not-trusted'
          ? "has lost its file. The file isn't there any more, and the copy here isn't the one approved: give the file again."
          : "has lost its file. The file isn't there any more. Agent Comms keeps its own copy, so nothing stops.",
    'cannot-read': `can't read its file: ${check.problem ?? 'it could not be opened'}. Nothing here changes.`,
  } as const;
  const lines = [`${check.organisation} ${said[check.state]}`];
  if (check.state === 'file-changed') {
    lines.push('  approved here:', ...check.before.map((line) => `    ${line}`));
    lines.push('  the file says:', ...check.after.map((line) => `    ${line}`));
  }
  for (const drift of check.drift) lines.push(`  ! ${drift.detail}. ${drift.fix}`);
  return lines.join('\n');
}

function renderOrg(view: OrganisationView): string {
  const lines = [
    `${view.organisation} — ${view.label}`,
    `  source       ${view.source.path}`,
    `  SHA-256      ${view.sha256} (read ${view.readAt})`,
    `  other addresses  ${view.forOtherAddresses ? (view.routesOtherAddresses ? 'on' : 'on, but there is no Google client to route them to') : 'off'}`,
  ];
  if (view.gmail === null) lines.push('  Google       none');
  else {
    lines.push(
      `  Google       ${view.gmail.active === null ? 'no active client' : `new mailboxes get "${view.gmail.active}"`}`,
    );
    for (const generation of view.gmail.generations) {
      const flags = [
        generation.ownership,
        ...(generation.active ? ['active'] : []),
        ...(generation.state === 'ok' ? [] : [generation.state]),
      ];
      lines.push(
        `    ${generation.name.padEnd(12)} ${generation.clientId}  (${flags.join(', ')}; serves ${generation.serves})${generation.mailboxes.length > 0 ? ` — ${generation.mailboxes.join(', ')}` : ''}`,
      );
    }
  }
  if (view.slack === null) lines.push('  Slack        none');
  else {
    lines.push(`  Slack        ${view.slack.workspace} (${view.slack.workspaceName}), port ${view.slack.redirectPort}`);
    for (const role of ['read', 'send'] as const) {
      const app = view.slack.apps[role];
      lines.push(
        `    ${role.padEnd(12)} ${app ? `client id ${app.clientId}${app.appId ? `, app id ${app.appId}` : ''}` : 'none'}`,
      );
    }
    // Named only when the organisation names one: members paste its bot token with Slack's `workspace bot`.
    if (view.slack.apps.agent) lines.push(`    ${'agent'.padEnd(12)} app id ${view.slack.apps.agent.appId}`);
  }
  if (view.accounts.length > 0) lines.push(`  accounts     ${view.accounts.join(', ')}`);
  for (const drift of view.drift) lines.push(`  ! ${drift.detail}. ${drift.fix}`);
  for (const note of view.notes) lines.push(`  ${note}`);
  return lines.join('\n');
}

function renderTenant(view: TenantViewV1): string {
  const held = view.accounts.map((account) => `  ${account.name}  ${account.platform}`);
  const jobs = Object.entries(view.jobs).map(([job, value]) => `${job}: ${value}`);
  return [
    view.label === view.word ? view.word : `${view.word}  ${view.label}`,
    ...(view.implied ? ['  not adopted yet'] : []),
    ...(view.hasProfile ? ['  has a profile'] : []),
    ...(held.length > 0 ? held : ['  no accounts']),
    ...(jobs.length > 0 ? [`  jobs: ${jobs.join(', ')}`] : []),
  ].join('\n');
}

/** One name the person gave an account, as a command prints it: the name stands first, then which account it is. */
function renderAccountName(result: AccountNameResultV1): string {
  if (result.label === null) return `${result.kind} ${result.id} shows its default name again.`;
  const identity = result.identity === undefined ? '' : `, while it is ${result.identity}`;
  return `${result.kind} ${result.id} is called ${result.label}${identity}.`;
}

function renderAccountNames(result: AccountNamesResultV1): string {
  if (result.names.length === 0) return 'No account has a name of yours: each shows its email or its default name.';
  return result.names
    .map((name) => {
      const identity = name.identity === undefined ? '' : `  (${name.identity})`;
      return `${name.kind.padEnd(8)} ${name.id}  ${name.label}${identity}`;
    })
    .join('\n');
}

function renderTenantList(views: readonly TenantViewV1[]): string {
  return views.map(renderTenant).join('\n\n');
}

function renderTenantAdopt(result: TenantAdoptResultV1, handoffs: CliHandoffs): string {
  const fresh = result.records.filter((record) => record.isNew);
  const lines: string[] = [];
  if (fresh.length === 0 && result.stamps.length === 0) {
    lines.push('Nothing to do: every workspace has its record, and every account its stamp.');
  } else {
    lines.push(result.dryRun ? 'This would:' : 'Done:');
    const made = result.dryRun ? 'make' : 'made';
    for (const { word, label } of fresh) lines.push(`  - ${made} the workspace ${word}, called ${label}`);
    for (const { name, word } of result.stamps) lines.push(`  - put ${name} in ${word}`);
  }
  if (result.disagreements.length > 0) {
    lines.push('', 'Left as they are, because their stamp is not what their name says (doctor says more):');
    for (const { name, stamp } of result.disagreements) lines.push(`  - ${shownText(name)}: ${shownText(stamp, 40)}`);
  }
  if (result.dryRun && (fresh.length > 0 || result.stamps.length > 0)) {
    lines.push(
      '',
      handoffSentence(
        handoffs.own(['workspace', 'adopt']),
        (command) => `Nothing was written. To do it, run ${command}.`,
      ),
    );
  }
  if (result.next !== null) {
    lines.push(
      '',
      handoffSentence(result.next, (command) => `Then AI accounts and the event service's half: run ${command}.`),
    );
  }
  return lines.join('\n');
}

function renderOrgList(views: readonly OrganisationView[], handoffs: CliHandoffs): string {
  if (views.length === 0) {
    return handoffSentence(
      handoffs.own(['org', 'add', '--help']),
      (command) => `No organisation profiles have been added here. Add one with ${command}.`,
    );
  }
  return views.map(renderOrg).join('\n\n');
}

function renderOrgChange(result: OrgChangeResult): string {
  const lines = [result.changed ? 'Done.' : `Nothing to change: ${result.organisation} matches its profile.`];
  for (const line of result.applied) lines.push(`  - ${line}`);
  // What the profile's own notes say below — an extension not applied here — is said there once, not here as well.
  const below = new Set(result.profile.notes);
  const reported = result.reported.filter((line) => !below.has(line));
  if (reported.length > 0) lines.push('', 'Left as it is:', ...reported.map((line) => `  - ${line}`));
  lines.push('', renderOrg(result.profile));
  return lines.join('\n');
}

function renderOrgRemove(result: OrgRemoveResult): string {
  const lines = [`Removed the organisation profile ${result.organisation}.`];
  if (result.removed.length > 0) lines.push(`Removed its clients, with their secrets: ${result.removed.join(', ')}.`);
  if (result.kept.length > 0) lines.push(`Left as they are, as clients of your own: ${result.kept.join(', ')}.`);
  if (result.secretsLeft.length > 0) {
    lines.push(
      `These secrets could not be deleted: delete them from your secret store: ${result.secretsLeft.join(', ')}.`,
    );
  }
  return lines.join('\n');
}

function renderLevel(result: UpdateLevelResult): string {
  const words = {
    auto: 'auto: a check every day, and installs in the background once that is set up',
    'every-14-days': 'every-14-days: a check at most once every 14 days, and installs only with your yes',
    never: 'never: nothing on this machine asks npm for a newer release; update by hand',
  } as const;
  const capped = result.cappedAt
    ? ` ${result.cappedAt.organisation}'s profile caps it at ${result.cappedAt.level}, so that is how it updates while the cap stands.`
    : '';
  return `This machine updates ${words[result.level]}${result.changed ? '' : ' (it already did)'}.${capped}`;
}

function renderPause(result: UpdatePauseResult): string {
  const lines = [
    `Update notices are paused until ${new Date(result.pausedUntil).toString()} (${result.days} day${result.days === 1 ? '' : 's'}). A security fix is not held.`,
  ];
  if (result.security !== null) lines.push(`A security fix is out now (${result.security}): update soon.`);
  return lines.join('\n');
}

function renderResume(result: UpdateResumeResult): string {
  return result.resumed ? 'The pause is over: update notices are back.' : 'Nothing was paused.';
}

function renderRollback(result: UpdateRollbackResult): string {
  const lines: string[] = [];
  for (const step of result.steps) {
    lines.push(
      step.outcome === 'switched'
        ? `Switched the stable launcher ${step.launcher} back from ${step.from ?? 'its runtime'} to ${step.to ?? step.runtime}: no client configuration was changed.`
        : `Could not switch the stable launcher ${step.launcher} back: ${step.detail ?? 'no reason given'}`,
    );
  }
  if (result.status === 'nothing') lines.push('Nothing was changed: no stable launcher here has a release before.');
  for (const left of result.left) lines.push(`Left as it is: ${left.launcher}: ${left.reason}.`);
  if (result.next) lines.push('', result.next);
  if (result.holdFailed) {
    lines.push(
      `The background update run was not told to hold this release back (${result.holdFailed}): its next run may install it again.`,
    );
  }
  return lines.join('\n');
}

/** Core's update deps: its own verifier, since core carries sigstore-js; the rest the update's defaults. */
async function coreUpdateDeps(core: { paths: { stateDir: string } }): Promise<UpdateDeps> {
  return { verifyRelease: await stateReleaseVerifier(core.paths.stateDir) };
}

/** A run that could not do its work is not a success to the job's log; one with nothing to do yet is. */
function backgroundExit(outcome: BackgroundOutcome): number {
  if (outcome === 'refused') return EXIT_CODES.CONFIG;
  if (outcome === 'failed' || outcome === 'unavailable') return EXIT_CODES.UNAVAILABLE;
  if (outcome === 'busy') return EXIT_CODES.TRANSIENT;
  return EXIT_CODES.OK;
}

function renderBackground(result: BackgroundRunResult): string {
  const lines = [
    `${result.dryRun ? 'Dry run: ' : ''}${result.outcome}: ${result.reason}.`,
    `Runs ${result.current ?? 'nothing known'}; the registry's latest is ${result.latest ?? 'not known'}.`,
  ];
  if (result.release) {
    // What the hold counts from (design 2026-10-22 P4): the time Rekor signed for the release, or this machine's first
    // sight of one whose provenance carries none. Never the registry's `time`, which no hold reads any more.
    const { release } = result;
    const from =
      release.publishedAt === null
        ? "no time its hold could count from can be read, neither one Rekor signed nor this machine's first sight"
        : `its hold counts from ${release.publishedAt}${
            release.heldFrom === 'first-seen'
              ? ', when this machine first saw it, as its provenance carries no time Rekor signed'
              : release.heldFrom === 'signed'
                ? ', when Rekor signed for it'
                : ''
          }`;
    const when =
      release.installableAt === null
        ? 'at a time not known'
        : `${release.holdHours} hours after, at ${release.installableAt}`;
    lines.push(`${release.version}${release.security ? ', a security fix' : ''}: ${from}; it may install ${when}.`);
  }
  for (const item of result.packages) {
    const done = [
      item.provenance
        ? `provenance verified: ${item.provenance.identity}, issued by ${item.provenance.issuer}, built on a ${item.provenance.runner} runner from ${item.provenance.repository} at ${item.provenance.ref}, SHA-512 ${item.provenance.sha512.slice(0, 16)}…${item.provenance.logIndex === null ? '' : `, transparency-log entry ${item.provenance.logIndex}`}`
        : '',
      item.installed ? 'installed' : '',
      item.checked ? 'checked' : '',
      item.switched ? 'switched to' : '',
    ].filter(Boolean);
    lines.push(
      `- ${item.package} ${item.from ?? 'no release'} → ${item.to}: ${done.join('; ') || 'nothing done'}${item.detail ? ` (${item.detail})` : ''}`,
    );
  }
  for (const gone of result.pruned) lines.push(`- removed the unused runtime ${gone.version} at ${gone.path}`);
  if (result.jobRemoved) lines.push('The background update job was removed.');
  if (result.notice)
    lines.push(
      '',
      `${result.dryRun ? 'The next session would be told' : 'The next session is told'}: ${result.notice}`,
    );
  if (result.dryRun) lines.push('', 'Nothing was changed: this was a dry run.');
  return lines.join('\n');
}

function renderUpdateJob(result: UpdateJobResult): string {
  if (result.backgroundJob === 'on') {
    const remove = result.remove === undefined ? '' : `\nTo remove it: ${result.remove}`;
    return result.changed
      ? `The background update job is set up: ${result.where} runs ${result.command.join(' ')}, ${result.schedule}.${remove}`
      : `The background update job is already set up: ${result.where}, ${result.schedule}.${remove}`;
  }
  const left =
    result.foreign === undefined
      ? ''
      : ` ${result.foreign.where} was left as it is: this installation did not write it (${result.foreign.reason}).`;
  return `${result.changed ? `The background update job is removed (${result.where}).` : 'There is no background update job of this installation to remove.'}${left}`;
}

function renderChannels(report: ChannelsReport): string {
  const lines: string[] = [];
  for (const channel of report.channels) {
    const where = [
      ...channel.runtimes.map((runtime) => `runtime ${runtime.version}`),
      // Its command found on PATH, said by version: the name is the manifest's, and printed it reads as a command to run.
      ...(channel.onPath ? [`its command on PATH, ${channel.onPath.version ?? 'version unknown'}`] : []),
    ];
    lines.push(
      `${channel.label.padEnd(18)} ${channel.package}  ${channel.installed ? (where.length > 0 ? where.join(', ') : `this process, ${report.core}`) : 'not installed'}`,
    );
    for (const entry of channel.registered) {
      lines.push(
        `  registered with ${entry.client} as "${entry.name}" (${entry.launcher}${entry.version ? ` ${entry.version}` : ''}${entry.behindCore ? `, older than this core's ${report.core}` : ''})${entry.missing ? ` — ${entry.missing} is missing` : ''}`,
      );
    }
  }
  for (const file of report.unreadable) lines.push(`Could not read ${file.path}: ${file.reason}.`);
  return lines.join('\n');
}

/**
 * The mapping, one line per account, old name on the left — then any `--rename` that matched nothing here.
 *
 * Those are listed rather than dropped silently: one mapping is meant to run on every computer, so a source this one
 * lacks is normal, but a misspelt source looks exactly the same, and the account it meant would take its default.
 */
function renderMapping(rows: readonly NamesMigrationRow[], notApplicable: readonly NotApplicableRename[] = []): string {
  const width = Math.max(...rows.map((row) => row.from.length), 0);
  const kind = (row: NamesMigrationRow) => (row.kind === 'inbox' ? 'mailbox  ' : 'workspace');
  return [
    `${rows.length} account(s) will be renamed:`,
    '',
    ...rows.map((row) => `  ${kind(row)}  ${row.from.padEnd(width)}  →  ${row.to}`),
    ...(notApplicable.length > 0
      ? [
          '',
          `Not applicable here — nothing on this computer is called that, so ${notApplicable.length === 1 ? 'this rename changes' : 'these renames change'} nothing:`,
          '',
          ...notApplicable.map((skipped) => `  --rename ${skipped.rename}`),
        ]
      : []),
  ].join('\n');
}
