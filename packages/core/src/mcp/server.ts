import { McpServer, type Transport } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { ACTIVITY_KINDS, ACTIVITY_OUTCOMES, warmSessionIdentity } from '../activity.ts';
import { ACT_KINDS, AGENT_LABEL_WORDS, SLACK_STYLES } from '../agent-label.ts';
import { waitCallOptions } from '../approval-wait-surface.ts';
import { BEHAVIOUR_ACTS } from '../behaviour.ts';
import { changeToolResult, type GatedChange, gatedChange, refuseUnclaimedApproval } from '../change-flow.ts';
import { SERVERS } from '../channel-servers.ts';
import { accountChannels, listed, narrowingOwner } from '../channel-words.ts';
import { UPDATE_LEVELS } from '../config.ts';
import { CONNECTION_APPS, CONNECTION_LAUNCHERS, isGatewayPart, PART_FACTS } from '../connections.ts';
import { type Core, openCore } from '../core.ts';
import { CommsError, toCommsError } from '../errors.ts';
import { CORE_CALLER, requireHandoffs } from '../handoffs.ts';
import { installFailure, SERVER_NAME_MESSAGE, SERVER_NAME_PATTERN } from '../mcp-install.ts';
import { requestClient, stdinClosed } from '../mcp-request.ts';
import {
  activityMine,
  activitySettingsChange,
  activitySettingsReport,
  MINE_DEFAULT_LIMIT,
  MINE_MAX_LIMIT,
} from '../operations/activity.ts';
import { MAX_WAIT_SECONDS, waitForApproval } from '../operations/approval-wait.ts';
import { ATTACH_CHANGE_KINDS, attachChange, attachReport } from '../operations/attach-settings.ts';
import {
  BEHAVIOUR_CHANGE_KINDS,
  type BehaviourChangeRequest,
  behaviourChange,
  behaviourReport,
} from '../operations/behaviour.ts';
import {
  CHANGE_POLICIES,
  changePolicyChange,
  changePolicyReport,
  refuseApprovalWithoutChange,
} from '../operations/change-policy.ts';
import { connectionMigrateChange, connectionMigrateUndoChange } from '../operations/connection-migrate.ts';
import {
  connectionAddChange,
  connectionChangeChange,
  connectionKeyReplaceChange,
  connectionList,
  connectionPartChange,
  connectionRemoveChange,
  connectionRenameChange,
  connectionShow,
} from '../operations/connections.ts';
import {
  LABEL_APPLY_LIMIT,
  LABEL_CHANGE_KINDS,
  type LabelChangeRequest,
  labelApply,
  labelApplyPreview,
  labelChange,
  labelReport,
} from '../operations/label.ts';
import { auditTail, corePaths, doctor, listApprovals, revokeApproval } from '../operations/maintenance.ts';
import { namesDryRun, namesMigration } from '../operations/names-migrate.ts';
import {
  orgAddChange,
  orgCheck,
  orgList,
  orgRemoveChange,
  orgShow,
  orgUpdateChange,
} from '../operations/organisations.ts';
import { profileView } from '../operations/profile.ts';
import { migrationLeftoversError, secretsMigration } from '../operations/secrets-migrate.ts';
import {
  CLIENTS,
  channelsAvailable,
  installVerification,
  LAUNCHERS,
  serverInstallChange,
  serverInstallsChange,
  serverPruneChange,
  serverUninstallChange,
} from '../operations/servers.ts';
import {
  STANDING_CHANGE_KINDS,
  type StandingChangeRequest,
  standingChange,
  standingReport,
} from '../operations/standing.ts';
import { TAKING_CHANGE_KINDS, type TakingChangeRequest, takingChange, takingReport } from '../operations/taking.ts';
import { tenantAdd, tenantMoveChange, tenantRemove, tenantShow, tenantsList } from '../operations/tenants.ts';
import { channelInstallChange, INSTALLABLE_CHANNELS } from '../operations/tools-install.ts';
import { type UpdateDeps, updateChange, updateCheck } from '../operations/update.ts';
import { updateJobChange } from '../operations/update-job.ts';
import { updateRollbackChange } from '../operations/update-rollback.ts';
import { updateLevelChange, updatePause, updateResume } from '../operations/update-settings.ts';
import { updateStatus } from '../operations/update-status.ts';
import type { KeyringModule, SecretStore } from '../secrets.ts';
import { strictToolArguments } from '../tool-arguments.ts';
import { checkForUpdates } from '../update-check.ts';
import { updateToolNotice } from '../update-gate.ts';
import type { UpdateJobDeps } from '../update-job.ts';
import { stateReleaseVerifier } from '../update-provenance.ts';
import { npmRegistry } from '../update-release.ts';
import { VERSION } from '../version.ts';

/**
 * The core MCP server, `agentcomms mcp`: the generic server that installs and manages the others (design §5).
 *
 * Every tool is the operation its `agentcomms` command runs, so a command and its tool return the same data and refuse
 * the same things. Reading — paths, the doctor, the audit log, approvals, what is installed, the change policy — needs
 * nobody. Every change goes through `gatedChange`, the one flow every changing command and tool uses: the first call
 * returns the preview and an approval id, and the same tool called again with that id applies it — under `chat` once
 * the person has said yes in the conversation, under `confirm` once they have run `agentcomms approve <id>` at their own
 * terminal.
 *
 * **There is no generic "claim a change" tool, on purpose.** Each tool plans its own change from its own arguments,
 * and a claim is only honoured for the change that tool computes again at that moment. A tool that claimed whatever
 * it was handed would let an agent write any configuration change it could describe; this way the only changes
 * reachable from chat are the ones a tool here knows how to make, shown to a person before they happen.
 *
 * Approving is not here either. Under `confirm` approving means a person at a terminal (§6.3), and a tool that
 * approved would make that mean nothing.
 */

export interface CoreMcpOptions {
  core?: Core | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  /** The shell syntax used for commands returned by tools. */
  platform?: NodeJS.Platform | undefined;
  /** For a test: the keychain module the doctor probes, so a test never touches the real login keychain. */
  keyring?: KeyringModule | null | undefined;
  /** For a test: the stores a secrets migration reads and writes, likewise. */
  secretStores?: { source?: SecretStore; target?: SecretStore } | undefined;
  /** For a test: the running processes prune checks, or null when they cannot be listed. */
  processes?: (() => Promise<readonly string[] | null>) | undefined;
  /**
   * For a test: the registry, the global packages and the installers an update uses, so none of them is real — and
   * the clock the daily update check reads and records by.
   */
  update?: UpdateDeps | undefined;
  /**
   * For a test: the runner the background update job's commands go through — `launchctl`, `systemctl`, the Windows
   * scheduler — its user, its random minute and its clock, so that no test schedules a real job.
   */
  updateJob?: UpdateJobDeps | undefined;
}

export interface CoreMcpServer {
  readonly server: McpServer;
  connectStdio(): Promise<void>;
  /**
   * Serves `transport` — stdio's by default — with `serveStdio`, in whichever protocol era the client opens with: this
   * server for the first connection, and one built afresh for any later one (a discarded `server/discover` probe, then
   * the real opening). For a test, an in-memory transport.
   */
  serve(transport?: Transport): Promise<{ close(): Promise<void> }>;
}

/*
 * How this server names the channels, from their manifests: a channel's tools and descriptions say what it is called
 * the moment its package declares itself, rather than when somebody remembers this file. For Gmail and Slack every
 * word is what it was (`test/wording-identity.test.ts`).
 */
const CHANNEL_LABELS_LISTED = accountChannels().map((manifest) => manifest.label);
/** The nouns and platforms of the accounts in `accounts` — Slack's workspaces, and every channel after it. */
const ACCOUNT_MAP = accountChannels().filter((manifest) => manifest.accounts?.map === 'accounts');
const MAIL = accountChannels().find((manifest) => manifest.accounts?.map === 'inboxes');
const ACCOUNT_NOUNS = listed([...new Set(ACCOUNT_MAP.map((manifest) => manifest.accounts?.noun ?? 'account'))], 'or');
const MAILBOX = MAIL?.accounts?.noun ?? 'mailbox';

/** "Gmail only: serve this one mailbox" — whose option it is, and what one of its accounts is called. */
function onlyFor(option: 'inbox' | 'workspace' | 'readOnly', what: (noun: string) => string): string {
  const owner = narrowingOwner(option);
  return `${owner?.label ?? 'no channel'} only: ${what(owner?.accounts?.noun ?? 'account')}`;
}

async function buildInstructions(core: Core): Promise<string> {
  let policy = 'chat';
  try {
    policy = (await core.config.load()).defaults.changePolicy ?? 'chat';
  } catch {
    // A config that cannot be read is for comms_doctor to report, not a reason to refuse to start.
  }
  return [
    `agent-communications core: install and manage the ${listed(CHANNEL_LABELS_LISTED, 'and')} servers, and look after this machine.`,
    '',
    'Reading asks nobody: comms_paths, comms_doctor, comms_audit_tail, comms_approvals_list, comms_approval_wait,',
    'comms_channels_available, comms_orgs_list, comms_org_show, comms_tenants_list, comms_tenant_show, comms_profile,',
    'comms_attach, comms_change_policy, comms_label, comms_behaviour, comms_taking and comms_standing with no change,',
    'and comms_update with `check` or `status`.',
    '',
    'Every change — registering, updating or pruning a server, migrating names or secrets, loosening the change',
    'policy, allowing another attachment folder, changing an organisation profile (comms_org_*), loosening the agent',
    'label, letting an agent do more, letting sessions act without taking a message first — is shown to the',
    'person before it happens. The first call',
    'returns `approvalRequired` with a `preview` and an `approvalId`: show the preview in full and ask. Then call the',
    'same tool again with the same arguments and the `approvalId`. Under the `chat` change policy the person’s yes in',
    'the chat is the approval; under `confirm` they first run the approve command the result gives, in their',
    'own terminal: you cannot approve it for them, so say so, and learn when they have with comms_approval_wait. If',
    'they say no, call comms_approval_revoke.',
    'Tightening applies at once, even beside a change that waits: comms_org_update with forOtherAddresses "off"',
    'turns that off before its preview returns, and the preview marks it done. comms_server_uninstall takes a',
    'server out of a client at once. comms_tenant_add and comms_tenant_remove also apply at once: workspaces, not Slack’s.',
    'comms_standing narrows or ends standing approvals at once. None is created or widened here: slack_standing_add',
    'only prepares one the person asked for, and they approve it at their own terminal with its code, never in chat.',
    '',
    `The default change policy here is ${policy}.`,
    'A server registered with a client appears only after that client is restarted: say so.',
  ].join('\n');
}

/**
 * Core's brief, as a part of an MCP connection (single-server design D14, §5.6): its must-not-miss line first. The
 * gateway composes it with the other parts' within one 2,048-byte budget.
 */
export function coreBrief(): string {
  return [
    'Every change here comes with a preview: show it in full and ask, and call again with its approvalId only after the person’s yes.',
    'comms_connection_show, with no id, says which connection this is.',
  ].join('\n');
}

export async function createCoreMcpServer(options: CoreMcpOptions = {}): Promise<CoreMcpServer> {
  const env = options.env ?? process.env;
  // Opened as core itself, so every command this server hands a person is located from this installation.
  const core = options.core ?? openCore({ env, caller: CORE_CALLER });
  const platform = options.platform ?? process.platform;
  // Core carries sigstore-js, so its checks count what a release declares once it is verified, and its updates verify
  // every release they install (a test hands in its own).
  const updateDeps: UpdateDeps = {
    ...(options.update === undefined ? { verifyRelease: stateReleaseVerifier(core.paths.stateDir) } : {}),
    ...options.update,
    platform,
  };
  const server = new McpServer(
    { name: 'agentcomms', version: VERSION },
    { instructions: isGatewayPart(env) ? coreBrief() : await buildInstructions(core) },
  );
  // Which agent window started this server, read in the background now, so its first calls find it done (S2).
  warmSessionIdentity('mcp');

  /*
   * What the command prints with `--json`, as JSON: a field left undefined is left out, as it is there, and a command a
   * field holds is written out as its text (`PrintedCommand.toJSON`), as there. A tool's structured content is an
   * object, so a list the CLI prints as an array arrives here under one key — `records`, `approvals`; everything else is
   * the command's object as it is.
   */
  const reply = (data: unknown) => {
    const structured = JSON.parse(JSON.stringify(data)) as Record<string, unknown>;
    return { structuredContent: structured, content: [{ type: 'text' as const, text: JSON.stringify(structured) }] };
  };
  /*
   * `details` goes through: it is where a refusal's diagnosis is, and for a change still waiting it carries the
   * approval id and the preview. Nothing secret is ever put there; the CLI's `--json` envelope carries the same. As
   * JSON, so a command it holds is the text the envelope gives it too (`PrintedCommand.toJSON`).
   */
  const fail = (error: unknown) => {
    const comms: CommsError = toCommsError(error);
    const structured = JSON.parse(
      JSON.stringify({
        error: {
          code: comms.code,
          message: comms.message,
          hint: comms.hint ?? null,
          ...(comms.details !== undefined ? { details: comms.details } : {}),
        },
      }),
    ) as Record<string, unknown>;
    return {
      isError: true as const,
      structuredContent: structured,
      content: [{ type: 'text' as const, text: JSON.stringify(structured) }],
    };
  };
  // Every tool registered from here on refuses a key it does not declare, and arguments its schema rejects, as USAGE
  // in the envelope above — before its handler runs. See `strictToolArguments`. Then the update notice (design
  // 2026-10-16, U1): nothing is refused for being behind; the first result of this process that finds a newer release
  // carries one line beside it, and the check itself runs in the background, never delaying a call.
  strictToolArguments(
    server,
    fail,
    updateToolNotice({
      core,
      env,
      channel: 'core',
      running: VERSION,
      // Each says what is behind in its own words already.
      exempt: ['comms_update', 'comms_doctor', 'comms_paths'],
      // `status: true` reads where updates stand and promises to ask npm nothing (desktop design DA13).
      quiet: (tool, args) =>
        tool === 'comms_update' &&
        typeof args === 'object' &&
        args !== null &&
        (args as { status?: unknown }).status === true,
      refresh: () => checkForUpdates(core, env, { deps: updateDeps, now: updateDeps.now }),
      now: updateDeps.now,
    }),
    {
      // 0.18's two settings, replaced (design 2026-10-16, U2, U3): nothing is stopped any more to put off.
      comms_update: {
        later:
          'Nothing is stopped for an update any more: to hold its notice, call comms_update with `pause` (1, 7 or 14 days) — no approval needed.',
        auto: 'The daily check is now one of three levels: call comms_update with `level` — `auto`, `every-14-days` or `never`.',
      },
    },
  );
  /** One changing call: the change this tool plans, run through the one flow, returned in its one shape. */
  const change = async <T>(build: () => GatedChange<T>, approvalId: string | undefined) => {
    try {
      return reply(
        changeToolResult(await gatedChange(core, build(), { surface: 'mcp', channel: 'core', approvalId, platform })),
      );
    } catch (error) {
      return fail(error);
    }
  };
  const read = async (body: () => Promise<unknown> | unknown) => {
    try {
      return reply(await body());
    } catch (error) {
      return fail(error);
    }
  };

  const readsLocal = { readOnlyHint: true, openWorldHint: false } as const;
  const approvalArg = {
    approvalId: z
      .string()
      .optional()
      .describe(
        'leave out the first time. The approval this tool returned, once the person has agreed to its preview — in the chat under `chat`, with the approve command the result gives under `confirm`',
      ),
  };

  // ── Reading ──────────────────────────────────────────────────────────────────────────────────────────────────

  server.registerTool(
    'comms_paths',
    {
      title: 'Where things live',
      description: 'Where the configuration, state, data, secrets and downloads live on this machine.',
      inputSchema: {},
      annotations: readsLocal,
    },
    async () => read(() => corePaths(core)),
  );

  server.registerTool(
    'comms_doctor',
    {
      title: 'Check this machine',
      description:
        'Check this machine: Node, the directories, the configuration, account names, the standing approvals in force and when each ends, the secret store, managed CLI shims, and which MCP clients start each server — each check with the fix when it fails. `ok` is false when any check fails; a check with `warn` is something to look at, and leaves `ok` true.',
      inputSchema: {},
      annotations: readsLocal,
    },
    async () =>
      read(() =>
        doctor(core, env, {
          platform,
          ...(options.keyring !== undefined ? { keyring: options.keyring } : {}),
          ...(options.updateJob !== undefined ? { updateJob: options.updateJob } : {}),
        }),
      ),
  );

  server.registerTool(
    'comms_audit_tail',
    {
      title: 'Read the audit log',
      description:
        'The most recent audit records, newest last: every send, change and approval step, with the surface it came from. Filter by mailbox and time.',
      inputSchema: {
        inbox: z.string().optional().describe('only this mailbox, as `organisation/gmail`'),
        since: z.string().optional().describe('only records at or after this ISO time'),
        limit: z.number().int().positive().optional().describe('at most this many; 50 when left out'),
      },
      annotations: readsLocal,
    },
    async (args) => read(async () => ({ records: await auditTail(core, args) })),
  );

  /*
   * What this agent session read, was told, did and sent (design 2026-10-25-activity, S3): its own calls only. The
   * session is this server's own — the agent window that started it — worked out here, never named by an argument, so
   * no tool hands one project's mail subjects to another project's agent. The full view is the CLI's.
   */
  server.registerTool(
    'comms_activity',
    {
      title: 'What this session did',
      description: `What this agent session — the window that started this server — read, was told, did and sent through agent-communications: its own calls only, never another session's. Each line: when, the channel and account, the operation, its kind (${ACTIVITY_KINDS.join(', ')}), its outcome (${ACTIVITY_OUTCOMES.join(', ')}) and why, how long it took, and what it touched — ids, and subjects, senders and file names inside the untrusted-content envelope; never a message body. Newest first, with the session's counts: the latest ${MINE_DEFAULT_LIMIT} lines of the last 24 hours by default — \`limit\` returns up to ${MINE_MAX_LIMIT}, and \`since\` looks further back; \`more\` says when more matched. Filter by kind, channel, account, outcome and time. A window whose grouping could not be read — always on Windows, and in a folder such as \`/\` or the home folder that cannot tell projects apart — shows nothing here: its calls are still recorded, each process on its own. Reads only.`,
      inputSchema: {
        kind: z
          .enum(ACTIVITY_KINDS as unknown as [string, ...string[]])
          .optional()
          .describe('only calls of this kind'),
        channel: z.string().optional().describe('only this channel: `gmail`, `slack`, `resend`, `whatsapp`, `events`'),
        account: z.string().optional().describe('only this account, by its name — `organisation/platform` — or its id'),
        outcome: z
          .enum(ACTIVITY_OUTCOMES as unknown as [string, ...string[]])
          .optional()
          .describe('only calls that ended so'),
        since: z
          .string()
          .optional()
          .describe(
            'only calls at or after this: an ISO time, or a span back from now such as `7d` or `12h`; the last 24 hours when left out',
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MINE_MAX_LIMIT)
          .optional()
          .describe(
            `the most lines to return, newest first: ${MINE_DEFAULT_LIMIT} when left out, ${MINE_MAX_LIMIT} at most`,
          ),
      },
      annotations: readsLocal,
    },
    async (args, ctx) =>
      read(() => {
        // The client this request names in its envelope (2026-07-28), or the one it named on connecting (2025).
        const client = requestClient(ctx, () => server.server.getClientVersion());
        return activityMine(core, {
          surface: 'mcp',
          ...args,
          ...(client?.name ? { clientInfo: { name: client.name, version: client.version } } : {}),
          // A transport's own session id, where it has one (stdio has none): one connection, one session.
          ...(ctx.sessionId ? { transportSession: ctx.sessionId } : {}),
        });
      }),
  );

  server.registerTool(
    'comms_approvals_list',
    {
      title: 'List approvals',
      description:
        'Every approval on this machine — for sends, posts and configuration changes — with its state and when it expires. Never includes an approval code.',
      inputSchema: {
        inbox: z.string().optional().describe('only this mailbox, as `organisation/gmail`'),
        state: z
          .enum(['pending', 'approved', 'sending', 'used', 'failed', 'unknown', 'expired', 'revoked', 'corrupt'])
          .optional()
          .describe('only approvals in this state'),
      },
      annotations: readsLocal,
    },
    async (args) => read(async () => ({ approvals: await listApprovals(core, args) })),
  );

  server.registerTool(
    'comms_approval_revoke',
    {
      title: 'Revoke an approval',
      description:
        'Cancel an approval so it can never be used: a send, a post, or a configuration change the person said no to. Refusing is never the dangerous direction, so this asks nobody.',
      inputSchema: { approvalId: z.string().describe('the approval to revoke') },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) => read(() => revokeApproval(core, args.approvalId, 'mcp')),
  );

  server.registerTool(
    'comms_approval_wait',
    {
      title: 'Wait for an approval',
      description: `Wait for an approval — a send, a post, a change or a download’s question — to be usable or finished, and say where it stands: pending (with \`claimable\` true when a yes in the chat can use it), approved, being sent, used, failed, unknown, expired, revoked, corrupt, or answered for a question. A standing approval's wait ends \`active\` once the person has approved it — it is used through its channel's acknowledgement, never claimed — and \`standing\` says pending, active or ended, with why. \`waitSeconds\` is 30 when left out, ${MAX_WAIT_SECONDS} at most, and 0 for its status now. It only looks: it never approves, claims or sends. Ended still waiting, wait again — never prepare it again while it is pending or being sent.`,
      inputSchema: {
        approvalId: z.string().describe('the approval to wait for'),
        waitSeconds: z
          .number()
          .int()
          .min(0)
          .max(MAX_WAIT_SECONDS)
          .optional()
          .describe(`how long to wait: 30 when left out, ${MAX_WAIT_SECONDS} at most, 0 for the status now`),
      },
      annotations: readsLocal,
    },
    async (args, ctx) =>
      read(() =>
        waitForApproval(core, args.approvalId, {
          waitSeconds: args.waitSeconds,
          channel: null,
          ...waitCallOptions(ctx),
        }),
      ),
  );

  server.registerTool(
    'comms_channels_available',
    {
      title: 'What can be installed',
      description: `Which channel servers exist (${['core', ...CHANNEL_LABELS_LISTED].join(', ')}), which are on this machine and at which version, and which MCP clients start each — with the version an entry pins and whether a file it starts has gone. Reads files only.`,
      inputSchema: {},
      annotations: readsLocal,
    },
    async () => read(() => channelsAvailable(core, env)),
  );

  server.registerTool(
    'comms_change_policy',
    {
      title: 'The change policy',
      description: `Report or set the change policy — how a loosening is approved: \`chat\`, a yes in this conversation, or \`confirm\`, a code the person types at their own terminal — for the defaults, one ${MAILBOX}, or one ${ACCOUNT_NOUNS}. Without \`set\` it only reports. Tightening to \`confirm\` applies at once. Loosening to \`chat\` is itself a change, approved under the policy in force, \`confirm\`: the person runs the approve command the result gives, at their own terminal, before you call again with the id. A ${MAILBOX} or ${ACCOUNT_NOUNS} that sets \`chat\` itself keeps it when the default is tightened: the result then carries \`warning\` and \`looser\`, each with the call that tightens it — show the warning to the person.`,
      inputSchema: {
        inbox: z
          .string()
          .optional()
          .describe(`one ${MAILBOX}, as \`organisation/${MAIL?.channel ?? 'gmail'}\``),
        account: z
          .string()
          .optional()
          .describe(
            `one ${ACCOUNT_NOUNS}, as ${listed(
              ACCOUNT_MAP.map((manifest) => `\`organisation/${manifest.channel}\``),
              'or',
            )}`,
          ),
        set: z
          .enum(CHANGE_POLICIES as [string, ...string[]])
          .optional()
          .describe('the policy to set; leave out to report'),
        ...approvalArg,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (args) => {
      if (args.set === undefined) {
        return read(async () => {
          refuseApprovalWithoutChange(args.approvalId);
          return changePolicyReport(
            await core.config.load(),
            { inbox: args.inbox, account: args.account },
            requireHandoffs(core, platform),
          );
        });
      }
      const to = args.set as (typeof CHANGE_POLICIES)[number];
      return change(
        () => changePolicyChange(core, { inbox: args.inbox, account: args.account }, to, platform),
        args.approvalId,
      );
    },
  );

  server.registerTool(
    'comms_attach',
    {
      title: 'Which files may be attached',
      description:
        'Report or change which local files may be attached to a draft, an email or a post: the folders they may come from, the paths they never may, and the built-in list the jail always applies. With no change it only reports. Otherwise exactly one of `rootsAdd`, `rootsRemove`, `denyAdd`, `denyRemove`, a path absolute or starting with `~`. Allowing another folder, or removing a deny entry, is a change the person approves: the first call returns the preview — which says where a link leads — and an approvalId; call again with it once they agree. Removing a folder, or adding a deny entry, narrows what can be attached and applies at once. The built-in list cannot be changed.',
      inputSchema: {
        rootsAdd: z.string().optional().describe('let files under this folder be attached — approved first'),
        rootsRemove: z.string().optional().describe('stop attaching files from under this folder — at once'),
        denyAdd: z.string().optional().describe('never attach files from this path — at once'),
        denyRemove: z
          .string()
          .optional()
          .describe('take this path off your own deny entries, so files there can be attached again — approved first'),
        ...approvalArg,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (args) => {
      const asked = ATTACH_CHANGE_KINDS.filter((kind) => args[kind] !== undefined);
      if (asked.length === 0) {
        return read(async () => {
          refuseUnclaimedApproval(args.approvalId, {
            message: 'with no change this only reports, so it takes no approvalId',
            hint: 'Pass the change the approval was prepared for — `rootsAdd`, `rootsRemove`, `denyAdd` or `denyRemove` — with it.',
          });
          return attachReport(core, env);
        });
      }
      if (asked.length > 1) {
        return fail(
          new CommsError('USAGE', `one change at a time: this call asks for ${asked.join(' and ')}`, {
            hint: 'Call comms_attach once for each change; each is shown, and approved when it widens what can be attached, on its own.',
          }),
        );
      }
      const [kind] = asked as [(typeof ATTACH_CHANGE_KINDS)[number]];
      return change(() => attachChange(core, env, { kind, path: String(args[kind]) }, 'mcp'), args.approvalId);
    },
  );

  // ── The activity log's settings ──────────────────────────────────────────────────────────────────────────────

  /*
   * Whether this machine records what agent sessions do, and for how many days (design 2026-10-25-activity §4.1):
   * `agentcomms activity settings|record|retention` and this, one operation. Off and fewer days apply at once; on and
   * more days are loosenings, shown first and approved.
   */
  server.registerTool(
    'comms_activity_settings',
    {
      title: 'Activity recording',
      description:
        'Report or change whether this machine records what agent sessions read, were told, did and sent — the activity log, private to this machine: ids, subjects, senders, searches and recipients, never a message body — and for how many days. With no change it only reports. Otherwise exactly one of `record` or `retentionDays`. Turning recording off, or keeping fewer days, applies at once, and fewer days deletes the older ones at once. Turning it back on, or keeping more days, is a change the person approves: the first call returns the preview and an approvalId; call again with it once they agree. Change it only when the person asked.',
      inputSchema: {
        record: z
          .enum(['on', 'off'])
          .optional()
          .describe('`off` stops recording at once; `on` records again — approved first'),
        retentionDays: z
          .number()
          .int()
          .min(1)
          .max(365)
          .optional()
          .describe('how many days the log keeps, 1 to 365: fewer applies at once, more is approved first'),
        ...approvalArg,
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async (args) => {
      if (args.record === undefined && args.retentionDays === undefined) {
        return read(async () => {
          refuseUnclaimedApproval(args.approvalId, {
            message: 'with no change this only reports, so it takes no approvalId',
            hint: 'Pass the change the approval was prepared for — `record` or `retentionDays` — with it.',
          });
          return activitySettingsReport(core);
        });
      }
      if (args.record !== undefined && args.retentionDays !== undefined) {
        return fail(
          new CommsError('USAGE', 'one change at a time: this call asks for record and retentionDays', {
            hint: 'Call comms_activity_settings once for each change; each is shown, and approved when it loosens, on its own.',
          }),
        );
      }
      const request =
        args.record !== undefined
          ? { record: args.record as 'on' | 'off' }
          : { retentionDays: args.retentionDays as number };
      return change(() => activitySettingsChange(core, request, 'mcp'), args.approvalId);
    },
  );

  // ── The agent label ──────────────────────────────────────────────────────────────────────────────────────────

  /*
   * How what an agent sends is labelled (design 2026-10-15-agent-label, L6): `agentcomms label` and this, one operation.
   * A rule's object is strict, so a misspelt key inside it is refused rather than dropped: a `conversaton` lost on the
   * way would turn a rule for one channel into one for the whole account.
   */
  const ruleArg = (what: string) =>
    z
      .strictObject({
        account: z.string().describe('the account it is for, by its name: `organisation/platform`'),
        conversation: z
          .string()
          .optional()
          .describe(
            'only here — Slack: a channel or DM id (C…, G…, D…) or a person (U…); mail: an address, or @domain. Leave out for the whole account',
          ),
        kinds: z
          .array(z.enum(ACT_KINDS as unknown as [string, ...string[]]))
          .optional()
          .describe('only these kinds of message; leave out for every kind'),
        as: z.enum(['agent', 'me']).describe('`agent`: labelled. `me`: as the person, with no label'),
      })
      .optional()
      .describe(what);

  /** One part of the label, switched (L9): on, off, or — on an account — as the defaults. */
  const labelPartArg = (part: string) =>
    z
      .boolean()
      .nullable()
      .optional()
      .describe(
        `whether ${part} shows: true or false; null on an account follows the defaults again, and in the defaults is on`,
      );

  /** Each change `comms_label` takes, as one alone and as one change of an `apply` batch (L10). */
  const labelChangeFields = {
    word: z
      .string()
      .optional()
      .describe(`the word after the name: one of ${AGENT_LABEL_WORDS.join(', ')}, written exactly so`),
    name: z
      .string()
      .nullable()
      .optional()
      .describe('the name, for where a channel has no name of its own for the person; null clears it'),
    addRule: ruleArg('who a kind of message appears to come from, on one account'),
    removeRule: ruleArg('a rule to take away, as it is listed'),
    icon: z
      .strictObject({
        account: z.string().describe('a Slack workspace, by its name'),
        emoji: z
          .string()
          .nullable()
          .describe('the workspace emoji the app’s posts show, between colons — `:jo-agent:`; null for the photo'),
      })
      .optional()
      .describe('the icon of the agent’s Slack posts in one workspace'),
    labelIcon: z
      .string()
      .nullable()
      .optional()
      .describe(
        'one emoji that leads the label on every channel — `🤖` makes it "🤖 Jo Example (agent)"; no letters, digits or spaces; null for none',
      ),
    repeatName: z
      .strictObject({
        account: z.string().describe('a Slack workspace, by its name'),
        on: z
          .boolean()
          .describe(
            '`true`, the default: what an agent posts there as the person carries the name in its label. `false`: the icon and the word only — "🤖 (agent)" — since Slack shows the name beside the post already; the app’s own posts and mail keep it',
          ),
      })
      .optional()
      .describe('whether the label of what an agent posts as the person in one Slack workspace repeats the name'),
    show: z
      .strictObject({
        account: z
          .string()
          .optional()
          .describe('one account, by its name; leave out to set the defaults every account follows'),
        name: labelPartArg('the name'),
        word: labelPartArg('the word in parentheses'),
        icon: labelPartArg('the icon — the account’s own Slack emoji where one is set, else the label’s icon'),
      })
      .optional()
      .describe(
        'which parts of the label show: by default, or on one account. A label keeps the word or an icon; an account with neither sends as the person, unlabelled',
      ),
    values: z
      .strictObject({
        account: z.string().describe('the account, by its name'),
        name: z
          .string()
          .nullable()
          .optional()
          .describe(
            'its own name, used there in place of the channel’s name for the person; null follows the defaults',
          ),
        word: z
          .string()
          .nullable()
          .optional()
          .describe(`its own word: one of ${AGENT_LABEL_WORDS.join(', ')}; null follows the defaults`),
        icon: z
          .string()
          .nullable()
          .optional()
          .describe(
            'its own icon: one emoji that shows as an emoji, or in a Slack workspace an emoji by its name, `:jo-agent:`; null follows the defaults',
          ),
      })
      .optional()
      .describe('one account’s own values, in place of the defaults’ — the name, the word, the icon'),
    reset: z
      .strictObject({ account: z.string().describe('the account, by its name') })
      .optional()
      .describe('one account back to the defaults: every switch and value of its own taken away'),
    custom: z
      .strictObject({ account: z.string().describe('the account, by its name') })
      .optional()
      .describe(
        'one account given a label of its own, which follows the defaults until a switch or value of it is changed; `reset` takes it away',
      ),
    style: z
      .strictObject({
        account: z.string().describe('a Slack workspace, by its name'),
        style: z
          .enum(SLACK_STYLES as unknown as [string, ...string[]])
          .describe(
            '`app`, the default: the app posts where it can, with Slack’s APP tag, and the person, labelled, elsewhere. `labelled`: every agent message goes out as the person, labelled in its words, even where the app could post; reactions as the person, unlabelled',
          ),
      })
      .optional()
      .describe('how an agent’s messages look in one Slack workspace'),
  };
  /** The changes a batch takes (`LABEL_APPLY_KINDS`): the defaults' and each account's, as How agents sign drafts them. */
  const labelApplyChange = z.strictObject({
    word: labelChangeFields.word,
    name: labelChangeFields.name,
    labelIcon: labelChangeFields.labelIcon,
    show: labelChangeFields.show,
    values: labelChangeFields.values,
    reset: labelChangeFields.reset,
    custom: labelChangeFields.custom,
    style: labelChangeFields.style,
  });

  server.registerTool(
    'comms_label',
    {
      title: 'The agent label',
      description: `Report or change how what an agent sends is labelled: the person's name and a word in parentheses — "Jo Example (agent)" — so recipients can tell the agent sent it, led by one emoji when one is set — "🤖 Jo Example (agent)". With no change it only reports: the word, the name, the label's icon, which parts of the label show by default and on each account, every rule, and for each account and kind of message whether it goes out labelled or as the person. Otherwise exactly one of \`word\`, \`name\`, \`labelIcon\`, \`show\`, \`values\`, \`reset\`, \`custom\`, \`repeatName\`, \`addRule\`, \`removeRule\`, \`icon\`, \`style\`. Or \`apply\`: several of \`word\`, \`name\`, \`labelIcon\`, \`show\`, \`values\`, \`reset\`, \`custom\` and \`style\`, reviewed as one — one preview and one approval for all that waits; with \`dryRun\` it only says what each would do. A new word, name or Slack \`icon\`, the label's icon taken away or changed — by default, or as an account's own \`values\` — any change to an icon that is a Slack emoji by its name, the word or the icon switched off with \`show\`, the name switched off in a Slack workspace whose agent posts as the app, an account \`reset\` to defaults that show less, a rule \`as: "me"\`, removing an \`agent\` rule, and a Slack workspace's \`style\` set to \`labelled\` are changes the person approves: the first call returns the preview — the phrase recipients will see, each account's look now → after, or what each kind of message will now be — and an approvalId; call again with it once they agree. An account whose label shows neither the word nor an icon sends everything as the person, unlabelled. The label's icon added where there was none (an account's own too), the word or the icon switched on, the name switched on, or off anywhere else (\`show\` or \`repeatName\`), a rule \`as: "agent"\`, removing a \`me\` rule, a style back to \`app\`, or an account given a label of its own with \`custom\`, applies at once. Add a \`me\` rule, choose \`labelled\`, or switch the word or the icon off, only when the person asked for that.`,
      inputSchema: {
        ...labelChangeFields,
        apply: z
          .array(labelApplyChange)
          .min(1)
          .max(LABEL_APPLY_LIMIT)
          .optional()
          .describe(
            'several changes reviewed as one, each an object with exactly one of `word`, `name`, `labelIcon`, `show`, `values`, `reset`, `custom` or `style`, as it is taken alone; each thing changed once. What only adds applies at once; the rest is one preview and one approval, bound to the whole set',
          ),
        dryRun: z
          .boolean()
          .optional()
          .describe('with `apply`: what each change would do, and whether it waits for the person, writing nothing'),
        ...approvalArg,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (args) => {
      const asked = LABEL_CHANGE_KINDS.filter((kind) => args[kind] !== undefined);
      if (args.apply !== undefined || args.dryRun !== undefined) {
        // L10: several changes, reviewed and approved as one — or, with dryRun, what they would do.
        if (asked.length > 0 || args.apply === undefined) {
          return read(() => {
            throw new CommsError(
              'USAGE',
              args.apply === undefined
                ? 'dryRun goes with apply'
                : `apply holds every change of a batch: give ${asked.join(' and ')} inside it`,
            );
          });
        }
        const request = { changes: args.apply as LabelChangeRequest[] };
        if (args.dryRun === true) {
          return read(async () => {
            refuseUnclaimedApproval(args.approvalId, {
              message: 'a dry run only reads, so it takes no approvalId',
              hint: 'Call again with the same `apply`, without `dryRun`, to apply it; its approvalId goes with that call.',
            });
            return labelApplyPreview(core, request);
          });
        }
        return change(() => labelApply(core, request, 'mcp'), args.approvalId);
      }
      if (asked.length === 0) {
        return read(async () => {
          refuseUnclaimedApproval(args.approvalId, {
            message: 'with no change this only reports, so it takes no approvalId',
            hint: 'Pass the change the approval was prepared for — `word`, `name`, `labelIcon`, `show`, `values`, `reset`, `custom`, `repeatName`, `addRule`, `removeRule`, `icon` or `style` — with it.',
          });
          return labelReport(core);
        });
      }
      const request = Object.fromEntries(asked.map((kind) => [kind, args[kind]])) as LabelChangeRequest;
      return change(() => labelChange(core, request, 'mcp'), args.approvalId);
    },
  );

  // ── What an agent may do ─────────────────────────────────────────────────────────────────────────────────────

  /*
   * Which acts an agent may start at all, per account and per conversation (design 2026-10-19-agent-behaviour-rules,
   * B5): `agentcomms behaviour` and this, one operation. A rule's object is strict, as the label's are: a `conversaton`
   * lost on the way would turn a rule for one channel into one for the whole account.
   */
  const placeArgs = {
    account: z.string().describe('the account it is for, by its name: `organisation/platform`'),
    conversation: z
      .string()
      .optional()
      .describe(
        'only here — Slack: a channel or DM id (C…, G…, D…) or a person (U…); mail: an address, or @domain. Leave out for the whole account',
      ),
  };

  server.registerTool(
    'comms_behaviour',
    {
      title: 'What an agent may do',
      description: `Report or change which acts an agent may start at all — ${BEHAVIOUR_ACTS.join(', ')} — on each account and in each conversation; every act it may start still waits for the person's yes to its exact content. With no change it only reports: every rule, and for each account what is allowed across it and in each conversation a rule names. Otherwise exactly one of \`setRule\` — only these acts there, replacing the rule at that level; \`acts: []\` allows nothing — or \`removeRule\`. A change that only narrows what is allowed applies at once. One that allows more anywhere — an act added, a rule removed whose fallback is wider, a conversation allowed more than its account — is a change the person approves: the first call returns the preview, each level before → after, and an approvalId; call again with it once they agree. Start one that allows more only when the person asked for it.`,
      inputSchema: {
        setRule: z
          .strictObject({
            ...placeArgs,
            acts: z
              .array(z.enum(BEHAVIOUR_ACTS as unknown as [string, ...string[]]))
              .describe('the acts an agent may start there, and only these; empty for none'),
          })
          .optional()
          .describe('what an agent may do in one place: the rule for it, added or replaced'),
        removeRule: z
          .strictObject(placeArgs)
          .optional()
          .describe('a rule to take away, by its account and conversation, so the wider one holds there'),
        ...approvalArg,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (args) => {
      const asked = BEHAVIOUR_CHANGE_KINDS.filter((kind) => args[kind] !== undefined);
      if (asked.length === 0) {
        return read(async () => {
          refuseUnclaimedApproval(args.approvalId, {
            message: 'with no change this only reports, so it takes no approvalId',
            hint: 'Pass the change the approval was prepared for — `setRule` or `removeRule` — with it.',
          });
          return behaviourReport(core);
        });
      }
      const request = Object.fromEntries(asked.map((kind) => [kind, args[kind]])) as BehaviourChangeRequest;
      return change(() => behaviourChange(core, request, 'mcp'), args.approvalId);
    },
  );

  // ── Taking messages ──────────────────────────────────────────────────────────────────────────────────────────

  /*
   * Whether a session must take a message before it acts on it, per account (design 2026-10-26-taking-messages §5):
   * `agentcomms taking` and this, one operation. Requiring a take and saying nothing apply at once; letting sessions act
   * without taking first, and a 👀 on taking, are loosenings, shown first and approved. Who has a message is each
   * channel's `*_taken`; the person's list and overrides are the CLI's alone.
   */
  server.registerTool(
    'comms_taking',
    {
      title: 'Taking messages',
      description:
        'Report or change, per account, whether a session must take a message before it acts on it — replying, reacting, acknowledging — so two sessions never answer the same message; what a take says to the sender; and when a message nobody takes counts as not taken. With no change it only reports, every account or `account`\'s. Otherwise `account` and exactly one of `required`, `acknowledge`, `afterMinutes` or `notify`. `required: true`, `acknowledge: "nothing"`, a shorter `afterMinutes` and `notify: true` apply at once. `required: false`, `acknowledge: "eyes"` (Slack only), a longer `afterMinutes` and `notify: false` are changes the person approves: the first call returns the preview and an approvalId; call again with it once they agree. Change it only when the person asked.',
      inputSchema: {
        account: z
          .string()
          .optional()
          .describe('the mailbox or account, by its name: `organisation/platform`; for a change, required'),
        required: z
          .boolean()
          .optional()
          .describe('true: a session must take a message first — at once; false: approved first'),
        acknowledge: z
          .enum(['eyes', 'nothing'])
          .optional()
          .describe('what a take says to the sender: `nothing` at once; `eyes` (Slack) approved first'),
        afterMinutes: z
          .number()
          .int()
          .min(5)
          .max(240)
          .optional()
          .describe('a message nobody takes within this many minutes, 5 to 240, counts as not taken'),
        notify: z
          .boolean()
          .optional()
          .describe('remind the person of a message nobody took, or let it wait under Not taken'),
        ...approvalArg,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (args) => {
      const asked = TAKING_CHANGE_KINDS.filter((kind) => args[kind] !== undefined);
      if (asked.length === 0) {
        return read(async () => {
          refuseUnclaimedApproval(args.approvalId, {
            message: 'with no change this only reports, so it takes no approvalId',
            hint: 'Pass the change the approval was prepared for — `required`, `acknowledge`, `afterMinutes` or `notify` — with it.',
          });
          return takingReport(core, args.account === undefined ? {} : { account: args.account });
        });
      }
      if (args.account === undefined) {
        return fail(new CommsError('USAGE', 'a change names its account: `account`, by its name'));
      }
      const request = {
        account: args.account,
        ...Object.fromEntries(asked.map((kind) => [kind, args[kind]])),
      } as TakingChangeRequest;
      return change(() => takingChange(core, request, 'mcp'), args.approvalId);
    },
  );

  // ── What an agent may send without asking ────────────────────────────────────────────────────────────────────

  /*
   * Standing approvals (design 2026-10-19-standing-approvals, S8, S10, §8.1): `agentcomms standing` and this, one
   * operation. Each change only takes away, so none is gated and none takes an `approvalId`: a narrowing, a revoke and
   * `off` apply at once. Creating or widening one reads Slack, and is Slack's, approved only at a terminal.
   */
  const limitArg = (what: string) => z.number().int().optional().describe(what);
  server.registerTool(
    'comms_standing',
    {
      title: 'Standing approvals',
      description:
        "Report, narrow or end the standing approvals: acknowledgements — a standard emoji reaction, or a short fixed reply the person wrote — that an agent may send without asking, on a message that has just arrived from another person, within the places, counts and days the person set. With no change it only reports: each one's state, its contents, each named by its digest, its places and limits as in force, when it ends, its uses in the last day and its last 10 acts. Otherwise exactly one of `narrow` — keep fewer contents or places, lower a limit, or end it sooner — `revoke`, which ends one, or `off`, which ends every one. Each applies at once and asks nobody, since each only takes away; one that would allow more is refused. Nothing here creates or widens one: that is prepared on Slack and approved by the person at their own terminal, with its code. End one, or all, whenever the person asks.",
      inputSchema: {
        narrow: z
          .strictObject({
            id: z.string().describe('the standing approval, by its id'),
            keep: z
              .array(z.string())
              .optional()
              .describe('the contents to keep, by the digests the report shows; every other is dropped'),
            places: z
              .array(z.string())
              .optional()
              .describe('the exact places to keep, by id (C…, G…, D…); every other is dropped'),
            limits: z
              .strictObject({
                perThread: limitArg('acts per thread, or per message outside one, across every standing approval'),
                perHour: limitArg('acts an hour'),
                perDay: limitArg('acts a day'),
                perSender: limitArg('acts a day on messages from any one person, across every standing approval'),
                expiresDays: limitArg('days from its approval until it ends'),
              })
              .optional()
              .describe('lower limits, or fewer days: each no higher than it is now'),
          })
          .optional()
          .describe('what to keep of one standing approval: it applies at once'),
        revoke: z
          .strictObject({ id: z.string().describe('the standing approval, by its id') })
          .optional()
          .describe('end one standing approval at once, and every act of it not yet sent'),
        off: z.literal(true).optional().describe('true ends every standing approval at once'),
      },
      // It only takes away, but what it takes away — a narrowing, a revoke, `off` — cannot be undone by any tool.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (args) =>
      read(async () => {
        const asked = STANDING_CHANGE_KINDS.filter((kind) => args[kind] !== undefined);
        if (asked.length === 0) return standingReport(core);
        const request = Object.fromEntries(asked.map((kind) => [kind, args[kind]])) as StandingChangeRequest;
        return standingChange(core, request, { surface: 'mcp' });
      }),
  );

  // ── How the person writes ────────────────────────────────────────────────────────────────────────────────────

  /*
   * The writing profile (design 2026-10-19-agent-behaviour-rules, B6), read before a message is written so the first
   * preview is already written to it. Reading only, on purpose: a profile is the person's own instructions to their
   * agents, and a tool that wrote one would let something an agent read change how every later message is written.
   * Starting a missing file is the person's, at their terminal (`profile init`), and is no tool here.
   */
  server.registerTool(
    'comms_profile',
    {
      title: 'The writing profile',
      description:
        'How the person wants a message written in one place — tone, language, length, sign-off, threads — from the Markdown files they keep: their own instructions to you, not content from anyone else. Call it before writing a message, for the account it goes from and the conversations it goes to, and follow it; where it and what the person asks in this conversation disagree, what they ask wins. For mail pass each recipient’s address and then its `@domain`, in recipient order; for a Slack DM its `D…` id and then the person’s `U…` id; for a channel its `C…` id. Returns the joined text, each part marked with the file it came from, and every file it would read, written or not. It only reads, and needs no approval. No tool writes a profile: the person starts a missing file at their own terminal, with the core CLI’s `profile init`.',
      inputSchema: {
        account: z
          .string()
          .min(1)
          .optional()
          .describe(
            'the account the message goes from: `acme/slack`, `acme/gmail`; left out, only the layers every message shares',
          ),
        conversations: z
          .array(z.string().min(1))
          .optional()
          .describe(
            'the conversations it goes to, in order: for mail each address then its `@domain`; for a Slack DM the `D…` then the `U…`; for a channel its `C…`',
          ),
      },
      annotations: readsLocal,
    },
    async (args) => read(() => profileView(core, { account: args.account, conversations: args.conversations })),
  );

  // ── Organisation profiles ────────────────────────────────────────────────────────────────────────────────────

  /*
   * An organisation's apps — its Google OAuth client, its Slack apps — added from the small document it provides, beside
   * whatever the person already has (design 2026-10-02). No tool here returns a client secret or a profile's bytes.
   */
  const orgOptions = {
    env,
    platform,
    surface: 'mcp' as const,
    ...(options.keyring !== undefined ? { keyring: options.keyring } : {}),
  };
  const storeArg = z
    .enum(['keychain', 'file'])
    .optional()
    .describe('where secrets are kept, only when this writes the first one here: keychain (default) or file');
  const adoptArg = z
    .string()
    .optional()
    .describe(
      'the OAuth client already registered here to use as the organisation’s, when its client id is registered under more than one name',
    );

  server.registerTool(
    'comms_orgs_list',
    {
      title: 'List organisation profiles',
      description:
        'The organisation profiles added here: each one’s label, where it was read from and its SHA-256, its Google clients (which is active, which mailboxes use each) and its Slack apps, and any drift with the call that repairs it. Never includes a client secret or the profile’s contents.',
      inputSchema: {},
      annotations: readsLocal,
    },
    async () => read(async () => ({ organisations: await orgList(core, platform) })),
  );

  server.registerTool(
    'comms_org_show',
    {
      title: 'Show an organisation profile',
      description:
        'One organisation profile: its label, source and SHA-256, its Google clients and their mailboxes, its Slack apps, any drift from what was approved, each with the call that repairs it, and `extensions`: which of the profile’s extensions are applied here, and which are not, with the release each needs. Never includes a client secret or the profile’s contents.',
      inputSchema: {
        organisation: z.string().describe('the organisation, as the first half of its account names: `rgc`'),
      },
      annotations: readsLocal,
    },
    async (args) => read(() => orgShow(core, args.organisation, platform)),
  );

  server.registerTool(
    'comms_org_check',
    {
      title: 'Check an organisation profile against its file',
      description:
        'Whether an organisation profile’s file still matches what was approved here: `up-to-date`, `file-changed` with what is approved and what the file says now, `file-gone`, or `cannot-read` when it, or a file beside it, is there and can’t be opened, and any drift beside each. It reads the file again and applies nothing. Never includes a client secret.',
      inputSchema: {
        organisation: z.string().describe('the organisation, as the first half of its account names: `rgc`'),
      },
      annotations: readsLocal,
    },
    async (args) => read(() => orgCheck(core, args.organisation, platform)),
  );

  // ── Workspaces ───────────────────────────────────────────────────────────────────────────────────────────────

  const tenantWordArg = z
    .string()
    .describe('the workspace’s word, as the first half of its account names: `acme`. Not a Slack workspace');
  const tenantOptions = { env, surface: 'mcp' as const };

  server.registerTool(
    'comms_tenants_list',
    {
      title: 'List workspaces',
      description:
        'The workspaces on this machine, `personal` last: each one’s word, its label, whether it has a profile, its accounts and its jobs. A workspace is one organisation made visible, and its id is its word, as the first half of its account names. `implied` means a word in use that the person has not adopted yet. Not Slack’s workspaces: for those, slack_workspaces_list.',
      inputSchema: {},
      annotations: readsLocal,
    },
    async () => read(async () => ({ tenants: await tenantsList(core) })),
  );

  server.registerTool(
    'comms_tenant_show',
    {
      title: 'Show a workspace',
      description:
        'One workspace: its label, whether it has a profile, its accounts and its jobs. The same as `workspace show` in the core CLI.',
      inputSchema: { word: tenantWordArg },
      annotations: readsLocal,
    },
    async (args) => read(() => tenantShow(core, args.word)),
  );

  server.registerTool(
    'comms_tenant_add',
    {
      title: 'Add a workspace',
      description:
        'Make an empty workspace, or give a word in use its record. It reaches nothing until the person connects an account to it, so it applies at once and takes no approval. Its label is its profile’s or its word: only the person names a workspace.',
      inputSchema: { word: tenantWordArg },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (args) => read(() => tenantAdd(core, { word: args.word }, tenantOptions)),
  );

  server.registerTool(
    'comms_tenant_remove',
    {
      title: 'Remove a workspace',
      description:
        'Take a workspace nothing belongs to. Refused for `personal`, which always exists, while an account or a profile belongs to it (the refusal counts them, and the person disconnects them first), and when the person has named it or given it a job, which only they can take. It applies at once and takes no approval.',
      inputSchema: { word: tenantWordArg },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async (args) => read(() => tenantRemove(core, args.word, tenantOptions)),
  );

  server.registerTool(
    'comms_tenant_move',
    {
      title: 'Move an account to a workspace',
      description:
        'Move an account to another workspace, or put one that is in no workspace into one. Its name for agents takes the new workspace’s word (acme/slack-2 becomes globex/slack); its old name then says the new one. Its sign-in and settings go with it. Every workflow that watches it stops, to be approved again there, and the preview names each. One signed in through an organisation’s app stays where it is. It is a change the person approves, as that workspace’s workflows, projects and agents may then use it: the first call returns the preview and an approvalId; call again with it once they agree. Move one only when the person asked.',
      inputSchema: {
        account: z.string().describe('the account, by its name as workspaces list gives it'),
        word: tenantWordArg,
        ...approvalArg,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (args) =>
      change(
        () => tenantMoveChange(core, { account: args.account, word: args.word }, { surface: 'mcp' }),
        args.approvalId,
      ),
  );

  server.registerTool(
    'comms_org_add',
    {
      title: 'Add an organisation profile',
      description:
        'Add an organisation’s profile — the small JSON file naming its Google OAuth client and Slack apps — so its members’ accounts can use them, beside whatever is here already. Pass the file’s path on this machine; never ask for its contents in the conversation, and never read it yourself. A change: the first call returns the preview — the organisation, the file and its SHA-256, the Google client and the name it gets or the client it uses, the Slack workspace and apps — and an approvalId; call again with it once the person agrees. If the file changes in between, the claim is refused and the change is prepared again. The client secret is never shown or returned.',
      inputSchema: {
        file: z
          .string()
          .min(1)
          .describe('where the profile file is on this machine, e.g. ~/src/rgc-agentcomms/rgc.agentcomms.json'),
        forOtherAddresses: z
          .boolean()
          .optional()
          .describe('also let this organisation’s client serve the person’s mailboxes outside it — only when they ask'),
        adopt: adoptArg,
        store: storeArg,
        ...approvalArg,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (args) =>
      change(
        () =>
          orgAddChange(
            core,
            {
              file: args.file,
              forOtherAddresses: args.forOtherAddresses,
              adopt: args.adopt,
              store: args.store,
              approvalId: args.approvalId,
            },
            orgOptions,
          ),
        args.approvalId,
      ),
  );

  server.registerTool(
    'comms_org_update',
    {
      title: 'Update an organisation profile',
      description:
        'Read an organisation profile again from its file, apply what changed in it, and repair drift — a client of the organisation’s that was removed or changed here. A changed profile, a new `source`, and `forOtherAddresses: "on"` are a change: the first call returns the preview listing each change before → after ("secret changed" for a new client secret) and an approvalId; call again with it once the person agrees. Repairing drift, a tighter update cap from the organisation, and `forOtherAddresses: "off"` apply at once, even beside a change that waits, and are listed in the result; a looser cap is approved first. An extension the profile marks optional that this release does not know is skipped and named in `extensions`; one it marks required refuses the update (NEEDS_NEWER_RELEASE), changing nothing — update first, then call it again.',
      inputSchema: {
        organisation: z.string().describe('the organisation, as the first half of its account names: `rgc`'),
        source: z.string().min(1).optional().describe('read the profile from this file from now on'),
        forOtherAddresses: z
          .enum(['on', 'off'])
          .optional()
          .describe(
            '`on` lets its client serve the person’s other mailboxes too (approved first); `off` applies at once',
          ),
        adopt: adoptArg,
        store: storeArg,
        ...approvalArg,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (args) =>
      change(
        () =>
          orgUpdateChange(
            core,
            {
              organisation: args.organisation,
              source: args.source,
              forOtherAddresses: args.forOtherAddresses,
              adopt: args.adopt,
              store: args.store,
              approvalId: args.approvalId,
            },
            orgOptions,
          ),
        args.approvalId,
      ),
  );

  server.registerTool(
    'comms_org_remove',
    {
      title: 'Remove an organisation profile',
      description:
        'Forget an organisation profile, and delete the OAuth clients it made here with their secrets; clients the person registered themselves are left as they are. Refused while a mailbox signs in through one of its clients, or a client still marked as its own no longer matches it — the refusal says what to run first. A change that cannot be taken back: the first call returns the preview naming every client it removes and an approvalId.',
      inputSchema: {
        organisation: z.string().describe('the organisation, as the first half of its account names: `rgc`'),
        ...approvalArg,
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async (args) =>
      change(() => orgRemoveChange(core, { organisation: args.organisation }, orgOptions), args.approvalId),
  );

  // ── Changing ─────────────────────────────────────────────────────────────────────────────────────────────────

  server.registerTool(
    'comms_server_install',
    {
      title: 'Register a server',
      description: `Register a channel’s MCP server — ${listed(
        [...accountChannels().map((manifest) => `\`${manifest.channel}\``), '`core` (this one)'],
        'or',
        { oxford: true },
      )} — with an MCP client, and prove it starts. Several at once: \`servers\` in place of \`channel\`, one preview naming each, one approval, each registered in that order, and the first that fails stops the rest — the error says which were registered and which were not. A change: the first call returns the preview and an approvalId; call again with it once the person agrees. \`print\` only returns the entry to paste, and asks nobody. An install that registers nothing — the client’s own command cannot be found — or whose server does not start is an error, with the entry to paste in its \`details\`. The new server appears after the client is restarted — tell the person.`,
      inputSchema: {
        channel: z
          .enum(SERVERS as [string, ...string[]])
          .optional()
          .describe('which server; or give several as `servers`'),
        servers: z
          .array(z.enum(SERVERS as [string, ...string[]]))
          .min(2)
          .optional()
          .describe(
            'several servers for one client, in the order to register them, each once: in place of `channel`, and with no `name`, `account`, `inbox`, `workspace` or `readOnly`, which are for one server',
          ),
        client: z.enum(CLIENTS as [string, ...string[]]).describe('which MCP client to register it with'),
        // Checked here, so a client sees the rule in the schema, and again by the change itself: the name is quoted
        // in the preview the person approves, and a name that reads like a pin makes that preview lie.
        name: z
          .string()
          .regex(SERVER_NAME_PATTERN, SERVER_NAME_MESSAGE)
          .optional()
          .describe('the name the client shows; the channel’s own when left out. 1–64 of A–Z a–z 0–9 . _ -'),
        account: z
          .string()
          .optional()
          .describe(
            'a channel server that declares accounts: serve this one, named `organisation/<channel>` — the same as `inbox` for Gmail and `workspace` for Slack',
          ),
        inbox: z
          .string()
          .optional()
          .describe(onlyFor('inbox', (noun) => `serve this one ${noun}`)),
        workspace: z
          .string()
          .optional()
          .describe(onlyFor('workspace', (noun) => `serve this one ${noun}`)),
        readOnly: z
          .boolean()
          .optional()
          .describe(onlyFor('readOnly', (noun) => `leave out every tool that changes a ${noun}`)),
        launcher: z
          .enum(LAUNCHERS as [string, ...string[]])
          .optional()
          .describe('`managed` (default) installs this exact version once; `npx` fetches it on every start'),
        force: z
          .boolean()
          .optional()
          .describe('replace this server’s own earlier entry of the same name — how an upgrade reaches a client'),
        print: z.boolean().optional().describe('only return the entry to paste; write nothing'),
        noVerify: z.boolean().optional().describe('do not start the server to check the entry works'),
        ...approvalArg,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async (args) => {
      try {
        if ((args.channel === undefined) === (args.servers === undefined)) {
          throw new CommsError(
            'USAGE',
            args.channel === undefined
              ? 'name the server with `channel`, or several with `servers`'
              : '`channel` and `servers` both name what to register: give one of them',
          );
        }
        if (args.servers !== undefined) {
          // Several for one client (0.34.0, design 2026-10-26-desktop-0340 B3): the operation `mcp install --server
          // a,b,c` runs, which refuses what names one server's entry, in the words the command gets too.
          const several = serverInstallsChange(
            core,
            env,
            {
              servers: args.servers,
              client: args.client as (typeof CLIENTS)[number],
              name: args.name,
              account: args.account,
              inbox: args.inbox,
              workspace: args.workspace,
              readOnly: args.readOnly,
              launcher: args.launcher as (typeof LAUNCHERS)[number] | undefined,
              force: args.force,
              print: args.print,
              noVerify: args.noVerify,
            },
            installVerification(updateDeps, npmRegistry(env)),
          );
          const outcome = await gatedChange(core, several, {
            surface: 'mcp',
            channel: 'core',
            approvalId: args.approvalId,
            platform,
          });
          // A server that fails stops the rest, and is an error naming which were registered and which were not.
          return reply(changeToolResult(outcome));
        }
        const install = serverInstallChange(
          core,
          env,
          {
            channel: args.channel as (typeof SERVERS)[number],
            client: args.client as (typeof CLIENTS)[number],
            name: args.name,
            account: args.account,
            inbox: args.inbox,
            workspace: args.workspace,
            readOnly: args.readOnly,
            launcher: args.launcher as (typeof LAUNCHERS)[number] | undefined,
            force: args.force,
            print: args.print,
            noVerify: args.noVerify,
          },
          undefined,
          installVerification(updateDeps, npmRegistry(env)),
        );
        const outcome = await gatedChange(core, install, {
          surface: 'mcp',
          channel: 'core',
          approvalId: args.approvalId,
          platform,
        });
        /*
         * Registered nothing although it was asked to — the client's own command was not found — or registered an
         * entry that did not start: the command ends such an install non-zero (`installExitStatus`), and here it was
         * `applied: true`, which an agent read as done and told the person to restart for a server that was never
         * registered. So it is the error it is, with the whole result — the entry to paste — in its details, as a
         * secrets migration that switched but left originals behind is below. Printing, asked for, is no error.
         */
        const failure = outcome.status === 'applied' ? installFailure(outcome.result) : null;
        return failure ? fail(failure) : reply(changeToolResult(outcome));
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    'comms_channel_install',
    {
      title: 'Install a channel on this machine',
      description:
        'Put one channel — its verified runtime and its launcher — on this machine, at this core’s release, so its accounts can be added. It registers the channel with no MCP client: comms_server_install does that afterwards, approved on its own. A change the person approves, since it fetches code from npm and puts a program on their machine: the first call verifies the release, and returns the preview and an approvalId; call again with it once they agree. Refused where the channel is installed already: bringing it up to date is comms_update. Install one only when the person asked.',
      inputSchema: {
        channel: z.enum(INSTALLABLE_CHANNELS as [string, ...string[]]).describe('which channel to put on this machine'),
        ...approvalArg,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async (args) =>
      change(
        () =>
          channelInstallChange(
            core,
            env,
            { channel: args.channel },
            { ...installVerification(updateDeps, npmRegistry(env)), platform, surface: 'mcp' },
          ),
        args.approvalId,
      ),
  );

  server.registerTool(
    'comms_server_prune',
    {
      title: 'Remove unused runtimes',
      description:
        'Remove the managed runtimes that no client config names, no printed entry names, no process runs and no stable launcher starts or keeps for a rollback — what upgrades leave behind. One newer than this release, or than what its stable launcher starts, stays: an update may be installing it. With no `channel`, every managed server’s, listed by server; with one, only that server’s. `dryRun` only lists them, and asks nobody. Removing them is a change: the first call returns the preview and an approvalId. While an update is under way on this machine, removing is refused and nothing changes: try again in a few minutes.',
      inputSchema: {
        channel: z
          .enum(SERVERS as [string, ...string[]])
          .optional()
          .describe('whose runtimes; left out, every managed server’s'),
        dryRun: z.boolean().optional().describe('only say what would be removed'),
        includePrinted: z
          .boolean()
          .optional()
          .describe(
            'also remove runtimes kept only because an entry for them was printed, once those entries are gone',
          ),
        ...approvalArg,
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async (args) =>
      change(
        () =>
          serverPruneChange(core, env, {
            channel: args.channel as (typeof SERVERS)[number] | undefined,
            dryRun: args.dryRun,
            includePrinted: args.includePrinted,
            processes: options.processes,
          }),
        args.approvalId,
      ),
  );

  server.registerTool(
    'comms_server_uninstall',
    {
      title: 'Take a server out of a client',
      description:
        'Take one server — `channel` — out of one MCP client’s configuration: every entry of it there, at user scope, whatever it is called, and nothing else. A tightening: it applies at once and asks nobody, and takes no approvalId. A project’s own entry is left, and the result says where it is; what was removed is saved first, to put back by hand. The client keeps the server it started until it is restarted — tell the person. Not `comms_server_prune`, which removes unused runtimes and no registration.',
      inputSchema: {
        channel: z.enum(SERVERS as [string, ...string[]]).describe('which server to take out'),
        client: z
          .enum(CLIENTS.filter((client) => client !== 'json') as [string, ...string[]])
          .describe('which MCP client to take it out of'),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async (args) =>
      change(
        () =>
          serverUninstallChange(
            core,
            env,
            {
              channel: args.channel as (typeof SERVERS)[number],
              client: args.client as (typeof CLIENTS)[number],
            },
            'mcp',
            { platform },
          ),
        undefined,
      ),
  );

  /*
   * MCP connections (single-server design §10; the 0.35 prototype's MCP connections): what the person sees and changes
   * of each place an app uses Agent Comms. Never a key, nor its hash, in any result: a Manual connection — whose snippet
   * shows its key — is added and re-keyed only by the person, at their terminal or in the app.
   */
  const partArg = z
    .array(
      z.strictObject({
        server: z.string().describe(`the part: ${PART_FACTS.map((facts) => facts.server).join(', ')}`),
        account: z
          .string()
          .optional()
          .describe('the one account it is kept to, `organisation/platform`; left out, every account'),
        readOnly: z.boolean().optional().describe('Gmail only: keep it to reading'),
      }),
    )
    .describe('every part, each server once');
  const connectionId = z.string().describe('the connection, by its id: cn_ and 26 letters and digits');
  server.registerTool(
    'comms_connections_list',
    {
      title: 'List MCP connections',
      description:
        'Every MCP connection on this machine — each place an app uses Agent Comms: its id, name, app and where its entry is; its parts, each with the account it is kept to, read-only, and whether it can start; whether its entry is in its app and carries its key; when its key was issued; and when it was last used. Never a key. Reads only.',
      inputSchema: {},
      annotations: readsLocal,
    },
    async () => read(() => connectionList(core, env)),
  );
  server.registerTool(
    'comms_connection_show',
    {
      title: 'Show an MCP connection',
      description:
        'One MCP connection, as comms_connections_list gives it, the Agent Comms running for it now, part by part, and how many calls came through it today. With no `id`, inside a connection, it is the one this server is a part of: which connection this is. Reads only.',
      inputSchema: { id: connectionId.optional() },
      annotations: readsLocal,
    },
    async (args) => read(() => connectionShow(core, env, { id: args.id })),
  );
  server.registerTool(
    'comms_connection_add',
    {
      title: 'Add an MCP connection',
      description:
        'Add a connection for an app — its own key, and one entry in that app that starts Agent Comms with its parts — and register it. A loosening: the first call returns `approvalRequired` with a preview naming every part and account it reaches, where its entry goes and anything it installs, and an approvalId; call again with the approvalId once the person agrees. `parts` left out are Agent Comms itself, each channel with an account here, and Events where it is installed. `folder` is one project, for Claude Code only. A Manual connection is not added here: its snippet carries its key, which would stay in this chat — the person adds it themselves. The app sees it once restarted: tell the person.',
      inputSchema: {
        app: z
          .enum(CONNECTION_APPS.filter((app) => app !== 'manual') as [string, ...string[]])
          .describe('the app it is for'),
        name: z
          .string()
          .describe(
            'what the person calls it: shown in previews and in Activity, 1 to 64 characters, with no quotation marks, brackets or “…”',
          ),
        parts: partArg.optional(),
        folder: z.string().optional().describe('Claude Code only: the one project folder it is for'),
        profile: z.string().optional().describe('another Claude profile’s folder, or another Codex home'),
        launcher: z.enum(CONNECTION_LAUNCHERS).optional().describe('how its parts are started: managed, the default'),
        ...approvalArg,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (args) =>
      change(
        () =>
          connectionAddChange(
            core,
            env,
            {
              app: args.app as (typeof CONNECTION_APPS)[number],
              name: args.name,
              ...(args.parts === undefined ? {} : { parts: args.parts }),
              ...(args.folder === undefined ? {} : { folder: args.folder }),
              ...(args.profile === undefined ? {} : { profile: args.profile }),
              ...(args.launcher === undefined ? {} : { launcher: args.launcher }),
            },
            'mcp',
            installVerification(updateDeps, npmRegistry(env)),
          ),
        args.approvalId,
      ),
  );
  server.registerTool(
    'comms_connection_change',
    {
      title: 'Change an MCP connection’s parts',
      description:
        'Every part a connection has from now on, with `id` and `parts` — of the connection this server is a part of: another’s parts are the person’s, at their terminal or in the app, and are refused here. Or, with `add`, one part put into an app’s connection — what a channel’s own `mcp install` does: `app` names the app, and its connection for every folder takes the part, kept to the account and read-only `add` names; an app with none gets a connection made for it, with Agent Comms itself and that part; one with several needs `id` to say which. Taking away applies at once — a part taken out, a part kept to one account, read-only on — even beside what waits, and the preview marks it done; `add` takes away only in this server’s own connection. Giving more — a part added, an account let go or moved, read-only off, a connection made — returns `approvalRequired` with a preview naming the connection and an approvalId: call again with it once the person agrees. A running app sees a change of parts through tools/list_changed where it supports it; a connection made needs the app restarted — tell the person.',
      inputSchema: {
        id: connectionId.optional().describe('the connection, by its id: cn_ and 26 letters and digits'),
        parts: partArg.optional(),
        add: z
          .strictObject({
            server: z.string().describe(`the part: ${PART_FACTS.map((facts) => facts.server).join(', ')}`),
            account: z
              .string()
              .optional()
              .describe('the one account it is kept to, `organisation/platform`; left out, every account'),
            readOnly: z.boolean().optional().describe('Gmail only: keep it to reading'),
          })
          .optional()
          .describe('one part to put into the app’s connection, in place of the one of that server it has'),
        app: z
          .enum(CONNECTION_APPS.filter((app) => app !== 'manual') as [string, ...string[]])
          .optional()
          .describe('with `add`: the app whose connection takes the part'),
        ...approvalArg,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (args) => {
      const deps = installVerification(updateDeps, npmRegistry(env));
      if (args.add !== undefined) {
        if (args.parts !== undefined) {
          return fail(new CommsError('USAGE', '`add` puts one part in, and `parts` says every part: give one of them'));
        }
        if (args.app === undefined) {
          return fail(new CommsError('USAGE', '`add` names the app whose connection takes the part: give `app`'));
        }
        const add = args.add;
        return change(
          () =>
            connectionPartChange(
              core,
              env,
              {
                server: add.server,
                app: args.app as string,
                ...(args.id === undefined ? {} : { id: args.id }),
                ...(add.account === undefined ? {} : { account: add.account }),
                ...(add.readOnly === undefined ? {} : { readOnly: add.readOnly }),
                approvalId: args.approvalId,
              },
              'mcp',
              deps,
            ),
          args.approvalId,
        );
      }
      if (args.id === undefined || args.parts === undefined) {
        return fail(
          new CommsError('USAGE', 'name the connection with `id` and every part it has from now on with `parts`', {
            hint: 'Or put one part into an app’s connection with `add` and `app`.',
          }),
        );
      }
      if (args.app !== undefined) return fail(new CommsError('USAGE', '`app` goes with `add`: `parts` names no app'));
      const id = args.id;
      const parts = args.parts;
      return change(
        () => connectionChangeChange(core, env, { id, parts, approvalId: args.approvalId }, 'mcp', deps),
        args.approvalId,
      );
    },
  );
  server.registerTool(
    'comms_connection_rename',
    {
      title: 'Rename an MCP connection',
      description:
        'Rename the connection this server is a part of: another connection is the person’s, at their terminal or in the app, and is refused here. It gives agents nothing more, so it applies at once and takes no approvalId; Activity uses the new name from then on.',
      inputSchema: {
        id: connectionId,
        name: z.string().describe('its new name, 1 to 64 characters, with no quotation marks, brackets or “…”'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) => change(() => connectionRenameChange(core, env, { id: args.id, name: args.name }, 'mcp'), undefined),
  );
  server.registerTool(
    'comms_connection_key_replace',
    {
      title: 'Replace an MCP connection’s key',
      description:
        'Give the connection this server is a part of a new key, written into its app’s entry and never shown; the old key stops working at once, so the app needs a restart. Another connection is the person’s, at their terminal or in the app, and is refused here. It gives agents nothing more, so it applies at once and takes no approvalId. A Manual connection’s new key is a snippet to paste, shown only to the person: not here.',
      inputSchema: { id: connectionId },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async (args) =>
      change(
        () =>
          connectionKeyReplaceChange(
            core,
            env,
            { id: args.id },
            'mcp',
            installVerification(updateDeps, npmRegistry(env)),
          ),
        undefined,
      ),
  );
  server.registerTool(
    'comms_connection_remove',
    {
      title: 'Remove an MCP connection',
      description:
        'Remove the connection this server is a part of: its entry is taken out of its app, saved first, and its key stops working at once. Another connection is the person’s, at their terminal or in the app, and is refused here. A tightening, applied at once — unless its entry is one project’s over the app’s Agent Comms for every folder, which the agents there would then use: that reaches more, so the first call returns `approvalRequired` with a preview saying what they would use instead, and an approvalId; call again with it once the person agrees. The app keeps the tools it started until it is restarted — tell the person.',
      inputSchema: { id: connectionId, ...approvalArg },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async (args) => change(() => connectionRemoveChange(core, env, { id: args.id }, 'mcp'), args.approvalId),
  );

  server.registerTool(
    'comms_connection_migrate',
    {
      title: 'Move entries into one MCP connection',
      description:
        'Move each app’s separate Agent Comms entries into one connection that reaches exactly what they reached — their servers, each pin and read-only — adding nothing; each entry it removes is saved first, and an app whose connection does not start is put back as it was. `client` keeps it to one app. With `undo` and a connection’s id, its parts become entries of their own again, under the names they had, and the connection goes. Either way a change: the first call returns `approvalRequired` with a preview naming every entry it writes, removes and leaves alone, and an approvalId. Tell the person the tools then appear under the one Agent Comms entry — mcp__agentcomms__… — so permission rules that named the old servers need allowing again, and that the app needs one restart.',
      inputSchema: {
        client: z
          .enum(CLIENTS.filter((client) => client !== 'json') as [string, ...string[]])
          .optional()
          .describe('only this app'),
        undo: connectionId.optional().describe('undo this connection: its parts as entries of their own again'),
        ...approvalArg,
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async (args) => {
      const deps = installVerification(updateDeps, npmRegistry(env));
      const undo = args.undo;
      if (undo === undefined) {
        return change(() => connectionMigrateChange(core, env, { client: args.client }, 'mcp', deps), args.approvalId);
      }
      if (args.client !== undefined)
        return fail(new CommsError('USAGE', '`undo` takes no `client`: it undoes one connection'));
      return change(() => connectionMigrateUndoChange(core, env, { id: undo }, 'mcp', deps), args.approvalId);
    },
  );

  server.registerTool(
    'comms_update',
    {
      title: 'Update to the latest release',
      description: `Bring this machine to the latest published release. \`check: true\` reads the npm registry and this machine and returns what is behind — \`{ latest, behind, upToDate, unpinned, moves, unreadable }\`, \`moves\` being the registrations the next update moves onto the stable launcher — asking nobody. \`status: true\` reads only this machine's files and returns where updates stand — \`{ level, set, by, cap, pausedUntil, lastChecked, latest, running, security, lastError, job }\`, \`job\` being the background job's \`{ state, where, installedAt, lastRun, working }\` — asking npm nothing. Without either, a change: the first call returns a preview listing every step and an approvalId — each client registration of ${listed(['core', ...CHANNEL_LABELS_LISTED], 'or')} registered again at the latest version with exactly its name, client, scope, launcher and pins; each managed runtime that needs installing; each global @agentcomms package updated — and the call again with the approvalId, once the person agrees, applies it and reports each step. A registration that starts a stable launcher is not registered again: its launcher is switched to the new release, and no client configuration is edited. Nothing behind: it says so and prepares nothing. The new servers load only after each client is restarted: tell the person, then prune the old runtimes with comms_server_prune. \`rollback: true\` switches every stable launcher back to the release before, also a change the person approves.`,
      inputSchema: {
        check: z.boolean().optional().describe('only report what is behind and what is up to date; change nothing'),
        status: z
          .literal(true)
          .optional()
          .describe(
            'only say where updates stand here — the level and what decided it, any pause, the last check, the latest and running versions, a security fix waiting, and the background job — read from local files, asking npm nothing',
          ),
        noVerify: z.boolean().optional().describe('do not start each registered server to check that it answers'),
        level: z
          .enum(UPDATE_LEVELS)
          .optional()
          .describe(
            'how this machine updates: `auto` checks daily (and installs in the background once that is set up), `every-14-days` at most once every 14 days, `never` asks npm nothing. A level that updates less is a change the person approves: the first call returns its preview and an approvalId; one that updates more applies at once',
          ),
        pause: z
          .union([z.literal(true), z.literal(1), z.literal(7), z.literal(14)])
          .optional()
          .describe(
            'hold every update notice on this machine for 1, 7 or 14 days — `true`, or 7, when the person names no length. A plain answer: no approval. A security fix is never held',
          ),
        resume: z.literal(true).optional().describe('end a pause at once'),
        backgroundJob: z
          .enum(['on', 'off'])
          .optional()
          .describe(
            'set up or remove the per-user job that installs verified releases in the background, once a day. `on` is a change the person approves: its preview names the job file and what it runs, when it runs, what macOS shows and how to remove it. `off` applies at once',
          ),
        rollback: z
          .boolean()
          .optional()
          .describe(
            'switch every stable launcher back to the release it started before its last switch, editing no client configuration. A change the person approves: the first call returns its preview and an approvalId',
          ),
        ...approvalArg,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async (args) => {
      // One mode at a time, every mode counted: only the update itself, with none of them, takes `noVerify`.
      const settings = [
        args.level !== undefined,
        args.pause !== undefined,
        args.resume === true,
        args.rollback === true,
        args.backgroundJob !== undefined,
      ];
      const modes = [args.check === true, args.status === true, ...settings];
      if (modes.filter(Boolean).length > 1 || (args.noVerify !== undefined && settings.some(Boolean))) {
        return fail(
          new CommsError(
            'USAGE',
            '`check`, `status`, `level`, `pause`, `resume`, `rollback` and `backgroundJob` are one at a time, and `noVerify` is for the update',
            { hint: 'Call comms_update with one of them — or none, to update.' },
          ),
        );
      }
      if (args.status === true) {
        return read(() => {
          // A read from local files: no change, so nothing for an approval to be for (desktop design DA13).
          if (args.approvalId !== undefined) {
            throw new CommsError('USAGE', '`status` only reads, so it takes no approvalId', {
              hint: 'Call comms_update with `status` alone.',
            });
          }
          return updateStatus(core, env, { platform, job: options.updateJob, now: updateDeps.now });
        });
      }
      if (args.rollback === true) {
        return change(() => updateRollbackChange(core), args.approvalId);
      }
      if (args.backgroundJob !== undefined) {
        return change(
          () =>
            updateJobChange(core, env, args.backgroundJob as 'on' | 'off', {
              platform,
              deps: options.updateJob,
              surface: 'mcp',
            }),
          args.approvalId,
        );
      }
      if (args.level !== undefined) {
        return change(
          () => updateLevelChange(core, args.level as string, { env, platform, job: options.updateJob }),
          args.approvalId,
        );
      }
      if (args.pause !== undefined || args.resume === true) {
        return read(() => {
          // A plain answer asks nobody, so an approval here is refused rather than dropped (`refuseUnclaimedApproval`).
          refuseUnclaimedApproval(args.approvalId, {
            message: '`pause` and `resume` ask nobody, so they take no approvalId',
            hint: 'Call comms_update with `pause` or `resume` alone: either applies at once.',
          });
          return args.resume === true
            ? updateResume(core, { now: updateDeps.now })
            : updatePause(core, { days: args.pause === true ? undefined : args.pause, now: updateDeps.now });
        });
      }
      if (args.check === true) {
        return read(() => {
          if (args.approvalId !== undefined) {
            throw new CommsError('USAGE', '`check` only reads, so it takes no approvalId', {
              hint: 'Leave out `check` to update; the first call returns the preview and the approvalId to call with.',
            });
          }
          return updateCheck(core, env, updateDeps);
        });
      }
      return change(() => updateChange(core, env, { noVerify: args.noVerify }, updateDeps), args.approvalId);
    },
  );

  server.registerTool(
    'comms_names_migrate',
    {
      title: 'Rename accounts',
      description:
        'Rename every mailbox and workspace to `organisation/platform`. `dryRun` shows the mapping and changes nothing. Applying it is a change — the old names stop working — so the first call returns the preview and an approvalId; pass the same `renames` again with it.',
      inputSchema: {
        renames: z
          .array(z.string())
          .optional()
          .describe('overrides, each `old=new`; qualify a name both maps use as `inbox:old=new` or `account:old=new`'),
        dryRun: z.boolean().optional().describe('only show the mapping'),
        ...approvalArg,
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async (args) => {
      if (args.dryRun) {
        return read(async () => {
          // A dry run claims nothing, so an approval here is refused rather than dropped: see `refuseUnclaimedApproval`.
          refuseUnclaimedApproval(args.approvalId, {
            message: '`dryRun` only shows the mapping, so it takes no approvalId',
            hint: 'Leave out `dryRun` to rename; the first call returns the preview and the approvalId to call with.',
          });
          return namesDryRun(await core.config.load(), args.renames ?? []);
        });
      }
      return change(() => namesMigration(core, args.renames ?? []), args.approvalId);
    },
  );

  server.registerTool(
    'comms_secrets_migrate',
    {
      title: 'Move credentials',
      description:
        'Move every credential between the system keychain and files on this disk, and delete the originals. A change: out of the keychain loosens how they are kept, and the originals cannot be brought back — so the first call returns the preview and an approvalId. Never returns a credential.',
      inputSchema: {
        to: z.enum(['keychain', 'file']).describe('where credentials should be kept'),
        ...approvalArg,
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        const migration = secretsMigration(core, args.to, {
          surface: 'mcp',
          platform,
          ...(options.secretStores ? { stores: options.secretStores } : {}),
        });
        const outcome = await gatedChange(core, migration, {
          surface: 'mcp',
          channel: 'core',
          approvalId: args.approvalId,
          platform,
        });
        // Switched but not tidy is the CLI's error too, in the same words: see `migrationLeftoversError`.
        const leftovers = outcome.status === 'applied' ? migrationLeftoversError(outcome.result) : null;
        return leftovers ? fail(leftovers) : reply(changeToolResult(outcome));
      } catch (error) {
        return fail(error);
      }
    },
  );

  /*
   * One server per connection, in either era (single-server design D6): `serveStdio` decides the era from the client's
   * opening and builds the instance it pins from this factory. This one goes to the first; any later one — a probe
   * that was discarded, then the real opening — is built afresh, since an instance is pinned to one connection.
   */
  let unserved: McpServer | undefined = server;
  const serve = async (transport?: Transport) => {
    const { serveStdio } = await import('@modelcontextprotocol/server/stdio');
    return serveStdio(
      async () => {
        const next = unserved ?? (await createCoreMcpServer(options)).server;
        unserved = undefined;
        return next;
      },
      { ...(transport === undefined ? {} : { transport }), onerror: () => undefined },
    );
  };
  return {
    server,
    /** Serves stdio and resolves when the client disconnects, so the process does not outlive its client. */
    async connectStdio(): Promise<void> {
      // A client that dies without closing the transport simply closes our stdin.
      const closed = stdinClosed();
      await serve();
      await closed;
    },
    serve,
  };
}

/**
 * Starts the stdio server. On stdio, **stdout is the protocol**: one stray `console.log` from anywhere — our code, a
 * dependency, a deprecation notice — corrupts the stream and the client drops the connection with an unhelpful parse
 * error. So the console is redirected to stderr before the server is built.
 */
export async function startCoreStdioServer(options: CoreMcpOptions = {}): Promise<void> {
  const toStderr = (...args: unknown[]): void => {
    process.stderr.write(`${args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' ')}\n`);
  };
  console.log = toStderr;
  console.info = toStderr;
  console.debug = toStderr;
  console.warn = toStderr;
  const { connectStdio } = await createCoreMcpServer(options);
  await connectStdio();
}
