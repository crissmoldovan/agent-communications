import type { Config } from '../config.ts';
import { PART_FACTS } from '../connections.ts';
import { CommsError } from '../errors.ts';
import { NAME_PATTERN, PLAIN_NAME_PATTERN } from '../name-grammar.ts';
import { lookupName } from '../names.ts';
import { tenantOfEntry } from '../tenants.ts';
import type { ToolPolicy } from './router.ts';

/**
 * Describe it's gateway: `agentcomms mcp --describe --accounts <alias,…>` (describe-agent design §3.1, §3.2, §3.5,
 * §4). The person's own gateway, started for one turn of Describe it, serving read-only look-ups and nothing else.
 *
 * It is one of the two locks on the agent's tools (§4): Claude's `--allowedTools` names the same list, and this one
 * holds whatever Claude does. A tool is served only when it is in the allow-list by its exact name — never because a
 * part annotates it read-only, which a mis-annotated tool would pass (single-server design D12, Q4) — and a tool it does
 * not serve is absent from `tools/list` and refused when called, before any part is reached. Parts with no tool in the
 * list are not started at all; one with a read-only switch is started with it.
 *
 * The accounts are the person's choice for this conversation (§3.5): a call that names a workspace or mailbox outside
 * them is refused before it reaches its part, and the tools that list accounts answer with the chosen ones only. With
 * no `--accounts`, none is chosen and every call that takes an account is refused.
 */

/**
 * The tools Describe it's agent may use, by exact name: §3.2 of the describe-agent design, word for word, in its order.
 * The event service keeps the same list as data (`DESCRIBE_TOOL_ALLOW_LIST` in `@agentcomms/events`) for Claude's
 * `--allowedTools`; `test/gateway-describe.test.ts` holds the two equal.
 */
export const DESCRIBE_TOOL_ALLOW_LIST: readonly string[] = Object.freeze([
  // Slack
  'slack_workspaces_list',
  'slack_workspace_show',
  'slack_channels',
  'slack_people',
  'slack_search',
  'slack_read',
  'slack_thread',
  // Gmail
  'gmail_inboxes_list',
  'gmail_inbox_show',
  'gmail_labels_list',
  'gmail_contacts_search',
  'gmail_search',
  'gmail_message_get',
  'gmail_thread_get',
  // Workflows
  'events_catalogue_list',
  'events_catalogue_show',
  'events_sources_list',
  'events_source_show',
  'events_rules_list',
  'events_rule_show',
  'events_targets_list',
  'events_judges_list',
  'events_judge_show',
  'events_judge_kinds_list',
  'events_workflow_events_list',
  'events_workflow_events_show',
  'events_rule_check',
  'events_rule_test',
  'events_rule_simplify',
  // This Mac
  'comms_channels_available',
  'comms_orgs_list',
]);

const ALLOWED: ReadonlySet<string> = new Set(DESCRIBE_TOOL_ALLOW_LIST);

/** How an allowed tool names the account it reads: one workspace or mailbox, or a list of mailboxes. */
export interface AccountArgument {
  readonly argument: 'workspace' | 'inbox' | 'inboxes';
  /** The part whose accounts it names. */
  readonly server: 'slack' | 'gmail';
  readonly many: boolean;
}

/**
 * Every allowed tool that takes an account, and how — read from each tool's input schema (Slack's `workspaceArg`,
 * Gmail's `inboxArgument` and `mcpInboxes`). Every other allowed tool takes none: the list tools, whose answers are
 * narrowed instead, and the event service's and core's, which name no account to read in.
 */
export const DESCRIBE_ACCOUNT_ARGUMENTS: Readonly<Record<string, AccountArgument>> = Object.freeze({
  slack_workspace_show: { argument: 'workspace', server: 'slack', many: false },
  slack_channels: { argument: 'workspace', server: 'slack', many: false },
  slack_people: { argument: 'workspace', server: 'slack', many: false },
  slack_search: { argument: 'workspace', server: 'slack', many: false },
  slack_read: { argument: 'workspace', server: 'slack', many: false },
  slack_thread: { argument: 'workspace', server: 'slack', many: false },
  gmail_inbox_show: { argument: 'inbox', server: 'gmail', many: false },
  gmail_labels_list: { argument: 'inbox', server: 'gmail', many: false },
  gmail_message_get: { argument: 'inbox', server: 'gmail', many: false },
  gmail_thread_get: { argument: 'inbox', server: 'gmail', many: false },
  gmail_search: { argument: 'inboxes', server: 'gmail', many: true },
  gmail_contacts_search: { argument: 'inboxes', server: 'gmail', many: true },
});

/**
 * The words a tool's input could name an account by. An allowed tool whose schema declares one the table above does
 * not give it is not served: an account argument added to it later fails closed, unchecked by nobody.
 */
const ACCOUNT_WORDS: readonly string[] = ['workspace', 'workspaces', 'inbox', 'inboxes', 'account', 'accounts'];

/** The declared servers Describe it starts: each with a tool in the allow-list, in the order the gateway lists them. */
export const DESCRIBE_SERVERS: readonly string[] = Object.freeze(
  PART_FACTS.filter((facts) => DESCRIBE_TOOL_ALLOW_LIST.some((name) => name.startsWith(`${facts.prefix}_`))).map(
    (facts) => facts.server,
  ),
);

// ── The accounts ──────────────────────────────────────────────────────────────────────────────────────────────

/** One chosen account, by the name it has now and its immutable id. */
export interface ChosenAccount {
  readonly alias: string;
  readonly id: string;
}

/** The accounts chosen for this conversation, by part; and the names given that are none of them, with why. */
export interface DescribeAccounts {
  /** By declared server: `slack`, `gmail`. A part with none chosen is not started. */
  readonly byServer: Readonly<Record<string, readonly ChosenAccount[]>>;
  readonly left: readonly { readonly alias: string; readonly why: string }[];
}

/**
 * `--accounts`' value as typed: aliases separated by commas — `rgc/slack,cue/gmail`. Absent or empty is none. A name
 * that is no account's name in either grammar, an empty one between commas, or one given twice is refused, as USAGE:
 * this is the line between what the agent may read and what it may not, so nothing in it is guessed at.
 */
export function describeAccountsOption(value: string | undefined): string[] {
  if (value === undefined || value.trim() === '') return [];
  const names = value.split(',').map((word) => word.trim());
  const hint = 'Name each account as it was connected — `rgc/slack,cue/gmail` — separated by commas. Nothing was run.';
  for (const name of names) {
    if (name === '') throw new CommsError('USAGE', '--accounts has an empty name between its commas', { hint });
    // A word for every account is never one: each is chosen by its name, or it is not chosen.
    if (name === 'all')
      throw new CommsError('USAGE', '--accounts names each account: "all" is not taken here', { hint });
    if (name.length > 80 || !(NAME_PATTERN.test(name) || PLAIN_NAME_PATTERN.test(name))) {
      throw new CommsError('USAGE', `--accounts: "${name.slice(0, 40)}" is not an account's name`, { hint });
    }
  }
  if (new Set(names).size !== names.length) {
    throw new CommsError('USAGE', '--accounts names one account twice', { hint });
  }
  return names;
}

/**
 * The names given, sorted by part from `config.json`: a mailbox's name is Gmail's, an account's its platform's. A name
 * connected nowhere, or an account of a part Describe it does not start (WhatsApp, Resend), is left out and said. With a
 * workspace named, so is an account of any other (WS13): a draft looks only inside the workspace it is for.
 */
export function describeAccounts(
  config: Pick<Config, 'inboxes' | 'accounts'>,
  names: readonly string[],
  tenant?: string,
): DescribeAccounts {
  const byServer: Record<string, ChosenAccount[]> = {};
  const left: { alias: string; why: string }[] = [];
  const inboxPart = PART_FACTS.find((facts) => facts.accounts === 'inboxes')?.server;
  for (const alias of names) {
    const inbox = lookupName(config, 'inbox', alias);
    const account = lookupName(config, 'account', alias);
    const server = inbox !== undefined ? inboxPart : account?.platform;
    const id = inbox?.id ?? account?.id;
    if (server === undefined || id === undefined) {
      left.push({ alias, why: 'no account is connected under that name' });
      continue;
    }
    if (tenant !== undefined && tenantOfEntry(alias, (inbox ?? account) as { tenant?: unknown }) !== tenant) {
      left.push({ alias, why: 'in another workspace' });
      continue;
    }
    if (!DESCRIBE_SERVERS.includes(server)) {
      left.push({ alias, why: `Describe it looks nothing up in ${server}` });
      continue;
    }
    byServer[server] = [...(byServer[server] ?? []), { alias, id }];
  }
  return { byServer, left };
}

/** Every chosen account's name, in the order given. */
export function chosenNames(accounts: DescribeAccounts): string[] {
  return Object.values(accounts.byServer).flatMap((chosen) => chosen.map((account) => account.alias));
}

// ── The policy ────────────────────────────────────────────────────────────────────────────────────────────────

type Result = Record<string, unknown>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A refusal as every part's own tools give one (`fail` in each server): the envelope an agent already reads. */
function refusal(message: string, hint: string): Result {
  const structured = { error: { code: 'USAGE', message, hint } };
  return {
    isError: true,
    structuredContent: structured,
    content: [{ type: 'text', text: JSON.stringify(structured) }],
  };
}

/** A name an agent typed, as a refusal quotes it: cut, and as JSON, so nothing in it reads as the refusal's own words. */
const quoted = (value: unknown): string => JSON.stringify(String(value).slice(0, 64));

/**
 * What each list tool's answer keeps: the chosen accounts only, and nothing else that names an account. `workspace` is
 * every account id of the workspace a draft is for, or null when none was named.
 */
type Narrower = (
  data: unknown,
  chosen: (server: string) => ReadonlySet<string>,
  all: ReadonlySet<string>,
  workspace: ReadonlySet<string> | null,
  /** That workspace's word, for an answer that names it. */
  word: string | null,
) => unknown;

/** `{ [key]: [rows] }` with only the rows whose `alias` is one of `server`'s chosen accounts. */
const rowsByAlias =
  (key: string, server: string): Narrower =>
  (data, chosen) => {
    if (!isRecord(data) || !Array.isArray(data[key])) return undefined;
    const keep = chosen(server);
    return { ...data, [key]: data[key].filter((row) => isRecord(row) && keep.has(row.alias as string)) };
  };

/** An event source's accounts, only the chosen ones: each row carries the name it was connected under (CUE-474). */
const sourceRows = (source: unknown, all: ReadonlySet<string>): unknown => {
  if (!isRecord(source) || !Array.isArray(source.accounts)) return undefined;
  return {
    ...source,
    accounts: source.accounts.filter((row) => isRecord(row) && typeof row.account === 'string' && all.has(row.account)),
  };
};

/** A workflow version's row, kept only when every trigger account it names is in the workspace. Unreadable: not passed on. */
function workflowRowsIn(rows: readonly unknown[], workspace: ReadonlySet<string>): readonly unknown[] | undefined {
  const kept: unknown[] = [];
  for (const row of rows) {
    if (!isRecord(row)) return undefined;
    // A list's row says them; a version shown holds its whole document.
    const source = isRecord(row.document) ? row.document.source : undefined;
    const ids = row.accountIds ?? (isRecord(source) ? source.accountIds : undefined);
    if (!Array.isArray(ids)) return undefined;
    if (ids.length > 0 && ids.every((id) => typeof id === 'string' && workspace.has(id))) kept.push(row);
  }
  return kept;
}

/** A tool that answers with workflow versions, as a list or under `result`: only those of this workspace. */
const workflowsNarrower: Narrower = (data, _chosen, _all, workspace) => {
  if (workspace === null) return data;
  const key = Array.isArray(data) ? null : isRecord(data) && Array.isArray(data.result) ? 'result' : undefined;
  if (key === undefined) return undefined;
  const narrowed = workflowRowsIn((key === null ? data : (data as Result)[key]) as unknown[], workspace);
  if (narrowed === undefined) return undefined;
  return key === null ? narrowed : { ...(data as Result), [key]: narrowed };
};

const NARROWERS: Readonly<Record<string, Narrower>> = Object.freeze({
  // A draft may name only a target of its own workspace (WS19), so that is all it sees. A row with no workspace is in none.
  events_targets_list: (data, _chosen, _all, _workspace, word) => {
    if (word === null) return data;
    const key = Array.isArray(data) ? null : isRecord(data) && Array.isArray(data.result) ? 'result' : undefined;
    if (key === undefined) return undefined;
    const rows = (key === null ? data : (data as Result)[key]) as unknown[];
    if (rows.some((row) => !isRecord(row))) return undefined;
    const kept = rows.filter((row) => (row as Result).tenant === word);
    return key === null ? kept : { ...(data as Result), [key]: kept };
  },
  events_rules_list: workflowsNarrower,
  events_rule_show: workflowsNarrower,
  slack_workspaces_list: rowsByAlias('workspaces', 'slack'),
  gmail_inboxes_list: rowsByAlias('inboxes', 'gmail'),
  /*
   * An organisation profile names accounts in more than one place — its accounts, each Google client's mailboxes, its
   * drift's repairs — and the paths of files besides. Drafting a workflow needs only which organisation a chosen
   * account belongs to, so that is all it keeps: an organisation with no chosen account is left out.
   */
  comms_orgs_list: (data, _chosen, all) => {
    if (!isRecord(data) || !Array.isArray(data.organisations)) return undefined;
    const organisations: Result[] = [];
    for (const org of data.organisations) {
      if (!isRecord(org) || typeof org.organisation !== 'string') return undefined;
      const named = [
        ...(Array.isArray(org.accounts) ? org.accounts : []),
        ...(isRecord(org.gmail) && Array.isArray(org.gmail.generations)
          ? org.gmail.generations.flatMap((generation) =>
              isRecord(generation) && Array.isArray(generation.mailboxes) ? generation.mailboxes : [],
            )
          : []),
      ];
      const accounts = [...new Set(named.filter((name): name is string => typeof name === 'string' && all.has(name)))];
      if (accounts.length === 0) continue;
      organisations.push({ organisation: org.organisation, label: org.label ?? org.organisation, accounts });
    }
    return { organisations };
  },
  /*
   * Which channels are on this Mac, and nothing about the apps that start them: a registration's pin names an account,
   * its file is a path in the person's home, and a connection's name is whatever they called it.
   */
  comms_channels_available: (data) => {
    if (!isRecord(data) || !Array.isArray(data.channels)) return undefined;
    const channels: Result[] = [];
    for (const channel of data.channels) {
      if (!isRecord(channel)) return undefined;
      channels.push({
        channel: channel.channel,
        kind: channel.kind,
        label: channel.label,
        installed: channel.installed,
        installs: channel.installs,
      });
    }
    return { core: data.core, channels };
  },
  /*
   * A list, in its text; and in its structured content under `result`, where the SDK puts an answer that is a list, since
   * structured content is an object.
   */
  events_sources_list: (data, _chosen, all) => {
    const key = Array.isArray(data) ? null : isRecord(data) && Array.isArray(data.result) ? 'result' : undefined;
    if (key === undefined) return undefined;
    const rows = (key === null ? data : (data as Result)[key]) as unknown[];
    const narrowed = rows.map((row) => sourceRows(row, all));
    if (narrowed.some((row) => row === undefined)) return undefined;
    return key === null ? narrowed : { ...(data as Result), [key]: narrowed };
  },
  events_source_show: (data, _chosen, all) => sourceRows(data, all),
});

/** The JSON a tool's answer gives as its first text — the result's own, before any notice after it — or undefined. */
function answerText(result: Result): { data: unknown } | undefined {
  const first = Array.isArray(result.content)
    ? result.content.find((item) => isRecord(item) && item.type === 'text')
    : undefined;
  if (!isRecord(first) || typeof first.text !== 'string') return undefined;
  try {
    return { data: JSON.parse(first.text) };
  } catch {
    return undefined;
  }
}

/** The policy the router asks of each tool and each call (see the module's comment). */
export class DescribePolicy implements ToolPolicy {
  readonly accounts: DescribeAccounts;
  private readonly chosen: ReadonlyMap<string, ReadonlySet<string>>;
  private readonly all: ReadonlySet<string>;
  private readonly log: (line: string) => void;
  private readonly drifted = new Set<string>();
  private readonly workspace: ReadonlySet<string> | null;
  private readonly word: string | null;

  /** `word`: the workspace a draft is for. `workspace`: every account id of the workspace a draft is for. With none named, the lists are held only by `accounts`. */
  constructor(
    accounts: DescribeAccounts,
    log: (line: string) => void = () => undefined,
    workspace?: readonly string[],
    word?: string,
  ) {
    this.workspace = workspace === undefined ? null : new Set(workspace);
    this.word = word ?? null;
    this.accounts = accounts;
    this.chosen = new Map(
      Object.entries(accounts.byServer).map(([server, list]) => [server, new Set(list.map((each) => each.alias))]),
    );
    this.all = new Set(chosenNames(accounts));
    this.log = log;
  }

  private chosenOf(server: string): ReadonlySet<string> {
    return this.chosen.get(server) ?? new Set();
  }

  allows(name: unknown): boolean {
    return typeof name === 'string' && ALLOWED.has(name);
  }

  /** By its name, and by the account words its input declares: one the table does not know is not served. */
  serves(tool: Readonly<Record<string, unknown>>): boolean {
    if (!this.allows(tool.name)) return false;
    const name = tool.name as string;
    const schema = tool.inputSchema;
    const properties = isRecord(schema) && isRecord(schema.properties) ? Object.keys(schema.properties) : [];
    const expected = DESCRIBE_ACCOUNT_ARGUMENTS[name]?.argument;
    const stray = properties.filter((key) => ACCOUNT_WORDS.includes(key) && key !== expected);
    if (stray.length === 0) return true;
    if (!this.drifted.has(name)) {
      this.drifted.add(name);
      this.log(
        `[gateway:describe] not serving ${name}: its input takes ${stray.join(', ')}, which nothing here checks`,
      );
    }
    return false;
  }

  unserved(name: unknown): string {
    return `Tool ${String(name).slice(0, 64)} is not served here: this Agent Comms is for drafting a workflow, and serves look-ups only`;
  }

  refusal(name: string, args: unknown): Result | null {
    const rule = DESCRIBE_ACCOUNT_ARGUMENTS[name];
    if (rule === undefined) return null;
    const chosen = [...this.chosenOf(rule.server)];
    const noun = rule.server === 'slack' ? 'Slack workspace' : 'Gmail mailbox';
    if (chosen.length === 0) {
      return refusal(
        `no ${noun} was chosen for this conversation, so ${name} looks in none`,
        'The person chooses the accounts it can look in when they start the conversation.',
      );
    }
    const hint = `Chosen for this conversation: ${chosen.join(', ')}. Name one of them: the person chooses the others when they start a conversation.`;
    const given = isRecord(args) ? args[rule.argument] : undefined;
    if (given === undefined) {
      return refusal(
        `${name} needs \`${rule.argument}\`, naming the ${rule.many ? 'mailboxes' : noun} to look in`,
        hint,
      );
    }
    // Only what the part reads exactly as typed: a list of names, or one name on its own. Its other spellings — "all",
    // a list written as JSON text, a name with spaces round it — are refused rather than read as the part might.
    const names = rule.many && Array.isArray(given) ? given : [given];
    if (names.length === 0) return refusal(`${name}'s \`${rule.argument}\` names no ${noun}`, hint);
    for (const each of names) {
      if (typeof each !== 'string' || !this.chosenOf(rule.server).has(each)) {
        return refusal(`${quoted(each)} is not one of the accounts chosen for this conversation`, hint);
      }
    }
    return null;
  }

  /**
   * A list tool's answer with only the chosen accounts in it: its structured content and its text, each narrowed in
   * its own shape. Anything else in it — a later text, such as the update notice, which is the person's to read and not
   * this agent's — is left out. An answer either half of which this cannot read is not passed on at all.
   */
  answer(name: string, result: Result): Result {
    const narrow = NARROWERS[name];
    if (narrow === undefined || result.isError === true) return result;
    const run = (data: unknown): unknown => {
      try {
        return narrow(data, (server) => this.chosenOf(server), this.all, this.workspace, this.word);
      } catch {
        return undefined;
      }
    };
    const structured = result.structuredContent === undefined ? undefined : run(result.structuredContent);
    const read = answerText(result);
    const text = read === undefined ? structured : run(read.data);
    if ((result.structuredContent !== undefined && structured === undefined) || text === undefined) {
      this.log(`[gateway:describe] ${name} answered in a shape this cannot narrow; it was not passed on`);
      return refusal(
        `${name} answered in a form Agent Comms could not keep to the chosen accounts, so it is not shown`,
        'Look up what you need with the other tools.',
      );
    }
    return {
      ...result,
      ...(structured === undefined ? {} : { structuredContent: structured }),
      content: [{ type: 'text', text: JSON.stringify(text) }],
    };
  }
}
