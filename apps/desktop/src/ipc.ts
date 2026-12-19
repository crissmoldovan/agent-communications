/**
 * Every type that crosses IPC, as the Rust side defines it (`src-tauri/src/ipc.rs`, `allowlist.rs`, `paths.rs`,
 * `launchers.rs`), and the bridge the screens call it through. Names are camelCase on the wire, as serde writes them.
 * The UI holds no command of its own: it names a `Call`, and Rust builds the words.
 */
import { Channel, invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { isMac } from './platform.ts';
import type {
  CasesRunRequestV1,
  DescribeRequestV2,
  ExamplesRequestV1,
  WorkflowCaseInputV1,
} from './workflows/conversation-types.ts';
import type { WorkflowWriteupRequestV1, WorkflowWriteupV1 } from './workflows/discover-writeup-types.ts';

/*
 * The event service's types, commands and events are Task 2's (plan 2026-10-25-desktop-0270, Task 2's Interfaces), in
 * its names: `event_service.rs` and `ipc.rs` define them, and the window only shows and asks.
 */

/** The six products a launcher starts (`launchers.rs`). */
export type Product = 'core' | 'gmail' | 'slack' | 'resend' | 'whatsapp' | 'events-daemon';

/** Every product, in the order the app lists them. */
export const PRODUCTS: readonly Product[] = ['core', 'gmail', 'slack', 'resend', 'whatsapp', 'events-daemon'];

/** The four folders every call pins. */
export interface Folders {
  configDir: string;
  stateDir: string;
  dataDir: string;
  secretsDir: string;
}

/** The folders Settings may name; each unset one is left to the environment and the defaults. */
export interface FolderOverrides {
  configDir?: string | null;
  stateDir?: string | null;
  dataDir?: string | null;
}

export type UpdateLevel = 'auto' | 'every-14-days' | 'never';

/** The products with accounts to list. */
export type AccountsProduct = 'gmail' | 'slack' | 'resend';

/**
 * The judge kinds the app turns on (in the terminal) and off by name: TypeSafe's hosted Jev and a local model server
 * (`allowlist.rs`, `EndpointJudgeKind`). Laya's calls take no kind.
 */
export type EndpointJudgeKind = 'typesafe' | 'local-endpoint' | 'decision-model';

/**
 * The AI providers a judge uses (0.32.0, `allowlist.rs`, `AiProvider`): TypeSafe, and OpenRouter, Vercel AI Gateway and
 * OpenAI, as the event service's routes table has them (0.37).
 */
export const AI_PROVIDERS = ['typesafe', 'openrouter', 'vercel', 'openai'] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];

/** The providers every event service since 0.32.0 keeps a key for; the others come with 0.37. */
export const FIRST_AI_PROVIDERS: readonly AiProvider[] = ['typesafe', 'openrouter'];

/**
 * Every provider whose key the event service keeps (0.33.0, `allowlist.rs`, `KeyProvider`): Jev's two, Anthropic, which
 * Analyse may run on, and Linear, whose one old slot adoption reads. A key goes only through
 * `providerKeySet`, on stdin.
 */
export const KEY_PROVIDERS = ['typesafe', 'openrouter', 'anthropic', 'linear', 'vercel', 'openai'] as const;
export type KeyProvider = (typeof KEY_PROVIDERS)[number];

/**
 * The AI accounts the app names (workspaces design WS27, `tenants.rs`, `AiAccount`): core's `AI_ACCOUNTS`, less Laya, which
 * is hidden while dormant. A subscription, a key or a model on this Mac: what a job runs on, each enabled where the person
 * chooses. In the order the AI accounts page has them in each of its groups.
 */
export const AI_ACCOUNT_IDS = [
  'claude',
  'codex',
  'openrouter',
  'openai',
  'vercel',
  'typesafe',
  'anthropic',
  'ollama',
] as const;
export type AiAccountId = (typeof AI_ACCOUNT_IDS)[number];

/** A subscription signed in to with its own program (`tenants.rs`, `Subscription`): Claude's or Codex's. */
export type SubscriptionId = Extract<AiAccountId, 'claude' | 'codex'>;

/** Where a change to an AI account applies (`tenants.rs`, `AiWhere`): every workspace, those added later too, or these. */
export type AiWhere = 'all' | readonly string[];

/** A workspace's three jobs (WS28, `tenants.rs`, `TenantJob`). */
export type TenantJobName = 'judging' | 'describe' | 'analyse';

/** The kinds of account core keeps a shown name for (design 2026-11-10-account-names §4, `tenants.rs`). Closed. */
export const NAMED_ACCOUNT_KINDS = ['gmail', 'slack', 'resend', 'whatsapp', 'linear', 'ai'] as const;
export type NamedAccountKind = (typeof NAMED_ACCOUNT_KINDS)[number];

/**
 * What Analyse's model runs on (0.33.0, `rule_editor.rs`, `AnalyseProvider`): the person's own signed-in Claude or Codex
 * on this Mac (owner decision 2026-11-18), or OpenRouter or Anthropic on their own key.
 */
export const ANALYSE_PROVIDERS = ['claude', 'codex', 'openrouter', 'anthropic'] as const;
export type AnalyseProvider = (typeof ANALYSE_PROVIDERS)[number];
/** Those of them that run on a key: the only ones an Analyse says have none (`noKey`). */
export const ANALYSE_KEY_PROVIDERS = ['openrouter', 'anthropic'] as const;

/** What Settings → Integrations shows (0.33.0, `rule_editor.rs`, `Integration`): Linear, and agent sessions. */
export type Integration = 'linear' | 'agent-sessions';

/** A rule or target document the rule editor wrote, as JSON: Rust checks its shape again and hands it over on stdin. */
export type JsonDocument = Record<string, unknown>;

/**
 * An approval that no longer waits, as Approvals → Recent reads it (`allowlist.rs`, `FinishedApprovalState`): one list
 * for each. Closed: never `pending` (Waiting's), `sending` or `corrupt`.
 */
export type FinishedApprovalState = 'approved' | 'used' | 'failed' | 'unknown' | 'expired' | 'revoked';

/** Every finished state, in the order Recent asks for them. */
export const FINISHED_APPROVAL_STATES: readonly FinishedApprovalState[] = [
  'approved',
  'used',
  'failed',
  'unknown',
  'expired',
  'revoked',
];

/** What an activity line did, as `activity show --kind` takes it (`allowlist.rs`, `ActivityKind`). */
export type ActivityKind = 'read' | 'write' | 'told' | 'approval';

/** How an activity line ended, as `activity show --outcome` takes it (`allowlist.rs`, `ActivityOutcome`). */
export type ActivityOutcome = 'ok' | 'refused' | 'failed';

/**
 * The channels `activity show --channel` takes (`allowlist.rs`, `ActivityChannel`): core, the four built in, and
 * `events`, the event service's delivery lines.
 */
export const ACTIVITY_CHANNELS = ['core', 'gmail', 'slack', 'resend', 'whatsapp', 'events'] as const;
export type ActivityChannel = (typeof ACTIVITY_CHANNELS)[number];

/**
 * How far back the Activity screen reads (`allowlist.rs`, `ActivitySince`): 7 or 30 days, or today — the start of the
 * person's day, in whole seconds since the epoch, which Rust checks and writes as an ISO time. The Queue screen's lane
 * picker reads the last 24 hours (0.31.0).
 */
export type ActivitySince = '24h' | '7d' | '30d' | { today: number };

/**
 * Which of the queue's items `queue list --state` reads (`allowlist.rs`, `QueueState`): one tab's, or all of them.
 * Closed.
 */
export type QueueState = 'open' | 'done' | 'dismissed' | 'all';

/** The channels a queue item comes from, as `queue list --channel` takes them (`allowlist.rs`, `QueueChannel`). */
export const QUEUE_CHANNELS = ['gmail', 'slack', 'resend', 'whatsapp'] as const;
export type QueueChannel = (typeof QUEUE_CHANNELS)[number];

/**
 * The apps Connections adds a server to or takes one from (0.32.0, `connections.rs`, `McpClient`): core's clients, less
 * `json`, which prints an entry rather than registering one. In core's order.
 */
export const MCP_CLIENTS = ['claude-code', 'claude-desktop', 'codex', 'cursor', 'gemini', 'vscode'] as const;
export type McpClient = (typeof MCP_CLIENTS)[number];

/** The servers core registers (`connections.rs`, `McpServer`): its own, the four channels and the event service's. */
export const MCP_SERVERS = ['core', 'gmail', 'slack', 'resend', 'whatsapp', 'events'] as const;
export type McpServer = (typeof MCP_SERVERS)[number];

/**
 * The servers one `mcp install` registers with one app (`connections.rs`, `McpServers`): one, as every core takes it, or
 * (core 0.34.0) two or more in core's order, each once, registered in one approval. `installServers` builds it.
 */
export type McpServers = McpServer | McpServer[];

/** How an agent's messages look in a Slack workspace (`allowlist.rs`, `SlackStyle`): as the app, or as you, tagged. */
export type SlackStyle = 'app' | 'labelled';

/** A workflow run's state (0.36.0, `allowlist.rs`, `RunState`), as `runs list --state` takes it. Closed. */
export const RUN_STATES = ['held', 'running', 'waiting', 'done', 'failed', 'cancelled', 'expired'] as const;
export type RunState = (typeof RUN_STATES)[number];

/**
 * Who drafts a workflow for Describe it (0.36.0, `rule_editor.rs`, `DescribeProvider`): the person's own Claude on this
 * Mac, or OpenRouter or Anthropic on the key kept for Analyse. Closed.
 */
export const DESCRIBE_PROVIDERS = ['claude-cli', 'openrouter', 'anthropic'] as const;
export type DescribeProvider = (typeof DESCRIBE_PROVIDERS)[number];

/** An answer to one of Describe it's questions, given back in the next round (0.36.0). */
export interface DescribeAnswer {
  question: string;
  answer: string;
}

/**
 * What Describe it is asked (0.36.0, `rule_editor.rs`, `DescribeRequest`), on stdin: the person's words, 1 to 4,000
 * characters; a message they pasted, as an example; up to five answers; and the current draft sent along, its text or
 * its document, at most 48 KiB.
 */
export interface DescribeRequest {
  words: string;
  /** A message the person pasted, at most 4,000 characters: sent inside the untrusted envelope, as an example. */
  example?: string;
  answers?: DescribeAnswer[];
  draft?: string | JsonDocument;
}

/** Whether a subscriber's terminal-only secret is made for the first time or again (0.36.0, `SecretAction`). */
export type SecretAction = 'create' | 'rotate';

/**
 * A subscriber's or a webhook target's secret, made or set in the app (0.37.0, screens rework §8; `event_secrets.rs`,
 * `EventSecret`): the event service's own secret operation, by its subscriber or target and version. No secret rides
 * here: a generated one comes back once in `eventSecret`'s answer, and an address goes beside it, on the CLI's stdin.
 */
export type EventSecretRequest =
  | { kind: 'subscriberToken'; subscriberId: string; version: number; action: SecretAction }
  | { kind: 'subscriberSecret'; subscriberId: string; version: number; action: SecretAction }
  | { kind: 'subscriberUrl'; subscriberId: string; version: number }
  | { kind: 'targetSecret'; targetId: string; version: number; action: SecretAction }
  | { kind: 'targetUrl'; targetId: string; predecessorVersion: number; newVersion: number };

/** `activity show` (0.29.0): one session's timeline, each filter a closed word or a checked name. */
export type ActivityShowCall = {
  kind: 'activityShow';
  session: string;
  since: ActivitySince;
  activityKind?: ActivityKind;
  channel?: ActivityChannel;
  account?: string;
  outcome?: ActivityOutcome;
};

/**
 * `activity folders --since <iso> --until <iso> --json` (0.37.0, design 2026-11-18-discover-projects §3): the folders agent
 * sessions worked in between two instants, UTC, at most 31 days apart, Rust checks. Read-only and content-free: Projects'
 * Discover projects reads it a few days at a time, newest first, only when the person presses it.
 */
export type ActivityFoldersCall = { kind: 'activityFolders'; since: string; until: string };

/** One account a folder's sessions used, as `activity folders` counts it. */
export interface ActivityFolderAccountV1 {
  id: string;
  /** Its alias as the line recorded it, or null. */
  alias: string | null;
  channel: string;
  /** The workspace the account is in, or null where none says. */
  tenant: string | null;
  /** Distinct message ids of its `ok` reads, in the window asked. */
  messagesRead: number;
  /** Its `ok` writes, in the window asked. */
  wrote: number;
}

/** One folder agent sessions worked in, as `activity folders` gives it. */
export interface ActivityFolderV1 {
  /** The folder, a full path, as core recorded it. */
  folder: string;
  /** The same with the home as `~`. */
  folderShown: string;
  sessions: number;
  firstSeen: string;
  lastSeen: string;
  /** Each client's name as the session said it: never proof of what it is. */
  clients: string[];
  accounts: ActivityFolderAccountV1[];
  /** The Slack conversations read there, by name, each in core's untrusted-content envelope. */
  conversations: string[];
  /** Direct messages read there: counted, never named. */
  directMessages: number;
  /**
   * What its newest session is called, where Claude Code named it (discover-projects design 2026-11-18 §7.6: the session's
   * last `custom-title`, else `summary`), in core's untrusted-content envelope, since a title can carry a message's
   * words; null where none was found.
   */
  title: string | null;
}

/** `activity folders --json` (0.37.0): one window's folders, whether recording is on, and how many days are kept. */
export interface ActivityFoldersV1 {
  since: string;
  until: string;
  recording: boolean;
  keptDays: number;
  folders: ActivityFolderV1[];
  /** How many folders each rule left out. */
  leftOut: { noFolder: number; shared: number; temporary: number; agentComms: number; noClient: number };
}

// ── Discover people (0.37.0, design 2026-11-20-discover-people §3, §6, §9) ─────────────────────────────────────────
// Each read is the person's, refused to agents by its CLI and never a tool: who a mailbox writes with, who a Slack
// workspace's conversations hold, who a Linear connection's workspace holds, and who the workspace's agent sessions met.
// Every name arrives in the untrusted-content envelope; no subject, message text, conversation name or issue title does.

/** How far back Discover people reads (`allowlist.rs`, `PeopleSpan`): the last 7, 30 or 90 days. Closed. */
export const PEOPLE_SPANS = ['7d', '30d', '90d'] as const;
export type PeopleSpan = (typeof PEOPLE_SPANS)[number];

/**
 * The four reads, a batch a call, each with the last answer's cursor (base64url, checked in Rust): Gmail's `people`,
 * Slack's `conversation-people`, the event service's `linear people`, and core's `activity people`.
 */
export type DiscoverPeopleCall =
  | { kind: 'mailPeople'; inbox: string; since: PeopleSpan; cursor?: string; limit?: number }
  | { kind: 'slackConversationPeople'; workspace: string; since: PeopleSpan; cursor?: string; limit?: number }
  | { kind: 'linearPeople'; connection: string; since: PeopleSpan; cursor?: string }
  | { kind: 'activityPeople'; workspace: string; since: PeopleSpan };

/** One person a mailbox writes with (Gmail's `MailPerson`): a plain canonical address, and the newest name, enveloped. */
export interface MailPersonV1 {
  address: string;
  name: string | null;
  messages: number;
  lastAt: string;
}

/** `people --inbox … --json` (Gmail's `MailPeopleResult`): one batch of threads you wrote in. */
export interface MailPeopleV1 {
  inbox: string;
  since: string;
  /** Read in this call. */
  threads: number;
  /** Gmail's estimate for the whole span, at most 500. */
  estimate: number;
  cursor: string | null;
  people: MailPersonV1[];
  leftOut: { own: number; lists: number; odd: number };
}

/** One person in the Slack conversations you're in (Slack's `ConversationPerson`): names enveloped, never shown by id. */
export interface ConversationPersonV1 {
  userId: string;
  teamId: string;
  displayName: string | null;
  realName: string | null;
  /** Canonical, only where the workspace grants emails, and never a stranger's. */
  email: string | null;
  conversations: number;
  lastAt: string | null;
}

/** `conversation-people --workspace … --json` (Slack's `ConversationPeopleResult`). */
export interface ConversationPeopleV1 {
  workspace: string;
  teamId: string;
  /** Whether the workspace's grant gives people's emails. */
  emails: boolean;
  conversations: number;
  of: number;
  cursor: string | null;
  people: ConversationPersonV1[];
}

/**
 * One Linear team, as the person's `integration show linear --connection <id> --team <key|id> --json` reads it (design
 * 2026-11-22-describe-linear §4.1): the labels an issue there can carry, and its statuses (Linear's six types, in their
 * order and Linear's within each), its projects that are not archived, and its members who are people — never an
 * address. Every name is Linear's admins' words, through `shown()`, and outside text on screen. Each list an event
 * service before 0.37 does not say is null.
 */
export interface LinearTeamShowV1 {
  labels: { id: string; name: string }[] | null;
  states:
    | {
        id: string;
        name: string;
        type: 'triage' | 'backlog' | 'unstarted' | 'started' | 'completed' | 'canceled';
        position: number;
      }[]
    | null;
  projects: { id: string; name: string; state: string }[] | null;
  members: { id: string; name: string; active: boolean }[] | null;
}

/** One person a Linear workspace holds (the event service's `LinearPerson`): names enveloped. */
export interface LinearPersonV1 {
  userId: string;
  name: string | null;
  displayName: string | null;
  email: string | null;
  member: boolean;
  issues: number;
  lastAt: string | null;
}

/** `linear people <connection> --json` (the event service's `LinearPeopleResult`). */
export interface LinearPeopleV1 {
  connection: string;
  /** Its name enveloped. */
  organization: { id: string; name: string };
  issuesRead: number;
  cursor: string | null;
  people: LinearPersonV1[];
}

/** One person the workspace's agent sessions met (core's `ActivityPerson`): a plain handle, names enveloped. */
export interface ActivityPersonV1 {
  handle: string;
  channel: 'gmail' | 'slack';
  name: string | null;
  address: string | null;
  messages: number;
  sessions: number;
  lastSeen: string;
  accounts: { id: string; messages: number }[];
}

/** `activity people --workspace … --json` (core's `ActivityPeopleResult`). */
export interface ActivityPeopleV1 {
  since: string;
  until: string;
  recording: boolean;
  keptDays: number;
  people: ActivityPersonV1[];
}

/** Why two rows may be one person, as the agent answers it (the event service's `PEOPLE_MATCH_REASONS`). Closed. */
export const PEOPLE_MATCH_REASONS = [
  'same-name',
  'first-name-only',
  'initial',
  'nickname',
  'name-in-address',
  'same-name-other-address',
] as const;
export type PeopleMatchReason = (typeof PEOPLE_MATCH_REASONS)[number];

/** One row the agent is sent: an opaque id, names and handle words as plain text (enveloped there), counts. No id. */
export interface PeopleMatchRowV1 {
  id: string;
  names: string[];
  handles: { kind: 'mail' | 'slack' | 'linear'; words: string }[];
  seen: { mail: number; slack: number; linear: number; sessions: number };
}

/** `people match -` (the event service's `PeopleMatchRequest`), on stdin. */
export interface PeopleMatchRequestV1 {
  workspace: string;
  provider?: AnalyseProvider;
  rows: PeopleMatchRowV1[];
  /** Row-id pairs never to group; `[]` for none. */
  apart: [string, string][];
}

/** One group the agent proposes, validated by the event service: 2 to 5 sent ids, a closed reason, 0.6 to 1. */
export interface PeopleMatchGroupV1 {
  rows: string[];
  reason: PeopleMatchReason;
  confidence: number;
}

/** What `people match -` answers: groups, no AI account here, or a closed failure word. */
export type PeopleMatchV1 =
  | { kind: 'groups'; provider: AnalyseProvider; groups: PeopleMatchGroupV1[] }
  | { kind: 'no-account' }
  | { kind: 'failed'; code: 'ANSWER_REFUSED' | 'TIMEOUT' | 'PROVIDER' | 'LIMIT' };

/** One identity `search add` keeps (core's `SearchAddIdentity`): a handle, the provider's name for it, where and how much. */
export interface SearchAddIdentityV1 {
  handle: string;
  name?: string | null;
  /** An account's id (`ibx_…`, `acc_…`) or a Linear connection's (`lnc_…`). */
  place: string;
  count: number;
}

/** `search add -` (core's `SearchAddRequest`), on stdin: to someone kept, or a new person with the person's own name. */
export interface SearchAddRequestV1 {
  to?: string;
  label?: string;
  identities: SearchAddIdentityV1[];
}

// ── Discover workflows (0.37.0, design 2026-11-22-discover-workflows §4–§6, plan Tracks R and D) ─────────────────────
// Each read is the person's own, refused to agents by its CLI and never a tool: the messages the person wrote in a Slack
// workspace and what each answered, the mail threads they wrote in, and what the workspace's agent sessions did, content
// free. Every name and text a sender wrote arrives inside the untrusted-content envelope. The ask (`workflow discover -`)
// sends one conversation's worth on stdin to the workspace's Analyse account, with no tools; what it finds is kept by the
// event service (kept findings design 2026-11-23), and Not useful removes a kept one (`KeptFindingsCall`).

/**
 * The five calls, each with fixed words in Rust: Slack's and Gmail's `your-threads` a batch a call with the last answer's
 * cursor (base64url), core's `activity writes`, the event service's `workflow discover -` (the request on stdin) and its
 * `writeup -` of one finding (the request on stdin).
 */
export type DiscoverWorkflowsCall =
  | { kind: 'slackYourThreads'; workspace: string; since: PeopleSpan; cursor?: string; limit?: number }
  | { kind: 'mailYourThreads'; inbox: string; since: PeopleSpan; cursor?: string; limit?: number }
  | { kind: 'activityWrites'; workspace: string; since: PeopleSpan }
  | { kind: 'workflowDiscover'; request: WorkflowDiscoverRequestV1 }
  // The hand-over (design 2026-11-22-discover-handover §4): the one finding picked, written up; its request on stdin.
  | { kind: 'workflowDiscoverWriteup'; request: WorkflowWriteupRequestV1 };

/** Who wrote a message you answered, in Slack (Slack's `YourThreadAuthor`): a user's or a bot's id, its name enveloped. */
export interface YourThreadAuthorV1 {
  id: string;
  name: string | null;
  bot: boolean;
}

/** One message you wrote in Slack, and what it answered (Slack's `YourThreadItem`). Every text enveloped. */
export interface YourThreadItemV1 {
  conversation: { id: string; name: string | null; kind: 'channel' | 'private' | 'dm' | 'group-dm' };
  /** Yours is a reply in a thread. */
  thread: boolean;
  answered: { ts: string; author: YourThreadAuthorV1; text: string; files: string[] } | null;
  yours: { ts: string; text: string };
}

/** `your-threads --workspace … --json` (Slack's `YourThreadsResult`): one batch. */
export interface SlackYourThreadsV1 {
  workspace: string;
  teamId: string;
  items: YourThreadItemV1[];
  conversations: number;
  total: number;
  read: number;
  cursor: string | null;
  complete: boolean;
}

/** One message you wrote in a mail thread, and the one before it (Gmail's `MailYourThreadItem`). */
export interface MailYourThreadItemV1 {
  threadId: string;
  subject: string | null;
  answered: {
    /** Gmail's id of the message yours answered: the key a real example's case is kept under. */
    messageId: string;
    from: { address: string; name: string | null };
    at: string;
    text: string;
    files: string[];
  } | null;
  yours: { at: string; text: string };
}

/** `your-threads --inbox … --json` (Gmail's `MailYourThreadsResult`): one batch. */
export interface MailYourThreadsV1 {
  inbox: string;
  items: MailYourThreadItemV1[];
  threads: number;
  read: number;
  cursor: string | null;
  complete: boolean;
}

/** What an agent session's line did (core's `ActivityWrite`'s kind). Closed. */
export const ACTIVITY_WRITE_KINDS = ['read', 'post', 'reply', 'draft', 'send', 'approval'] as const;
export type ActivityWriteKind = (typeof ACTIVITY_WRITE_KINDS)[number];

/** One thing a session did with this workspace's messages (core's `ActivityWrite`): content-free. */
export interface ActivityWriteV1 {
  at: string;
  kind: ActivityWriteKind;
  channel: 'gmail' | 'slack';
  account: string;
  project: string | null;
  /** Enveloped: a conversation's name, or recipients' addresses. */
  place: string | null;
  placeKey: string | null;
  poster: { name: string | null; userId: string | null } | null;
}

/** `activity writes --workspace … --json` (core's `ActivityWritesResult`). */
export interface ActivityWritesV1 {
  since: string;
  until: string;
  recording: boolean;
  keptDays: number;
  writes: ActivityWriteV1[];
  complete: boolean;
}

/** The steps a finding may say a workflow would take (the event service's `WORKFLOW_DISCOVER_STEPS`). Closed. */
export const WORKFLOW_DISCOVER_STEPS = [
  'judge',
  'route',
  'linear-issue',
  'find-session',
  'start-session',
  'deliver',
  'notify',
  'webhook',
] as const;
export type WorkflowDiscoverStep = (typeof WORKFLOW_DISCOVER_STEPS)[number];

/** Who wrote what a group's items answered: an opaque id, a key the model never sees, a name (enveloped there). */
export interface WorkflowDiscoverAuthorV1 {
  id: string;
  key: string;
  name: string;
  bot: boolean;
}

/**
 * One message of a group: an opaque id, where, what it answered and yours; and its `ref`, the one place a Slack or Gmail
 * id rides, which the event service keeps sealed and never sends to the model.
 */
export interface WorkflowDiscoverItemV1 {
  id: string;
  source: 'slack' | 'mail';
  account: string;
  place: string;
  placeKey: string;
  answered: { author: string; at: string; text: string } | null;
  yours: { at: string; text: string };
  /**
   * What a kept finding needs to read this message again and match a trigger (kept findings design 2026-11-23 §5): the
   * channel's message id, the Slack author's `U…` id or null, the attachment names. Kept sealed; never sent to a model.
   */
  ref?: KeptItemRefV1;
}

/** One thing a session did in a group: an opaque id, content-free. */
export interface WorkflowDiscoverFactV1 {
  id: string;
  at: string;
  kind: ActivityWriteKind;
  project: string | null;
  place: string | null;
  placeKey: string | null;
  author: string | null;
}

/** What is asked about: a Slack conversation, a mail correspondent, or a conversation only sessions saw. */
export interface WorkflowDiscoverGroupV1 {
  kind: 'slack-conversation' | 'mail-correspondent' | 'sessions-conversation';
  key: string;
  name: string;
}

/** `workflow discover -` (the event service's `WorkflowDiscoverRequest`), on stdin: one group. */
export interface WorkflowDiscoverRequestV1 {
  workspace: string;
  provider?: AnalyseProvider;
  group: WorkflowDiscoverGroupV1;
  authors: WorkflowDiscoverAuthorV1[];
  items: WorkflowDiscoverItemV1[];
  facts: WorkflowDiscoverFactV1[];
}

/** One thing that came again and again, as the event service validated it. Its words enveloped. */
export interface WorkflowDiscoverFindingV1 {
  fingerprint: string;
  title: string;
  you: string;
  words: string;
  items: string[];
  from: string[];
  steps: WorkflowDiscoverStep[];
  timed: boolean;
  covers: string | null;
  /** Where it is kept (kept findings design §5): its id, and whether it was found again; null when not kept. */
  kept: { id: string; again: boolean } | null;
}

/** What `workflow discover -` answers: findings, no AI account here, or a closed failure word. */
export type WorkflowDiscoverV1 =
  | {
      kind: 'findings';
      provider: AnalyseProvider;
      findings: WorkflowDiscoverFindingV1[];
      /** Nothing was kept: the event service's key isn't available. */
      notKept: 'NO_KEY' | null;
    }
  | { kind: 'no-account' }
  | { kind: 'failed'; code: 'ANSWER_REFUSED' | 'TIMEOUT' | 'PROVIDER' | 'LIMIT' };

/*
 * Kept findings (kept findings design 2026-11-23; plan Task 0): what Discover found, kept by the event service until made
 * into a workflow or removed. The event service's `domain/discover-findings.ts`, as the app reads it. Texts marked
 * enveloped are someone else's words, or derived from them.
 */

/** A kept item's ref: the channel's message id, the Slack author's `U…` id or null, the attachment names (enveloped). */
export interface KeptItemRefV1 {
  sourceId: string;
  userId: string | null;
  files: string[];
}

export type KeptMarkV1 = 'new' | 'again' | null;

/** One row of `workflow findings list`. */
export interface KeptFindingRowV1 {
  id: string;
  /** Enveloped. */
  title: string;
  source: 'slack' | 'mail' | 'sessions';
  /** Enveloped. */
  place: string;
  count: number;
  last: string | null;
  firstFoundAt: string;
  foundAt: string;
  mark: KeptMarkV1;
  /** The workflow made from it, or null. */
  made: string | null;
}

/** One example message of a kept finding; every text enveloped. */
export interface KeptExampleV1 {
  channel: 'slack' | 'mail';
  account: string;
  ref: KeptItemRefV1;
  place: string;
  author: string | null;
  at: string;
  answered: string | null;
  did: string;
}

/** A kept finding, opened (`workflow finding show`). */
export interface KeptFindingV1 extends KeptFindingRowV1 {
  you: string;
  words: string;
  steps: WorkflowDiscoverStep[];
  from: { name: string; bot: boolean }[];
  provider: AnalyseProvider | null;
  writeup: WorkflowWriteupV1 | null;
  examples: KeptExampleV1[];
}

export type KeptFindingsListV1 = { kind: 'findings'; findings: KeptFindingRowV1[] };
export type KeptFindingShowV1 = { kind: 'finding'; finding: KeptFindingV1 } | { kind: 'missing' };
export type KeptFindingChangeV1 = { kind: 'done'; id: string; changed: boolean } | { kind: 'missing' };

/** Why find matched words only. */
export type FindNoteV1 = 'no-model' | 'not-local' | 'not-running';

/** `workflow find -`: workflows and kept findings, each closest first; `near` the cosine, or null by words. */
export type WorkflowFindV1 = {
  kind: 'found';
  mode: 'meaning' | 'words';
  note: FindNoteV1 | null;
  workflows: { id: string; near: number | null }[];
  findings: { id: string; near: number | null }[];
};

/** The seven kept-findings calls; each the person's own. The write-up answers as `workflowDiscoverWriteup`, or missing. */
export type KeptFindingsCall =
  | { kind: 'workflowFindingsList'; workspace: string }
  | { kind: 'workflowFindingShow'; workspace: string; id: string }
  | { kind: 'workflowFindingWriteup'; workspace: string; id: string; provider?: AnalyseProvider }
  | { kind: 'workflowFindingRemove'; workspace: string; id: string }
  | { kind: 'workflowFindingRestore'; workspace: string; id: string }
  | { kind: 'workflowFindingMade'; workspace: string; id: string; ruleId: string }
  | { kind: 'workflowFind'; workspace: string; words: string };

/** `queue list` (0.30.0): one state's items, the rule a checked id, the channel a closed word, the limit 1 to 200. */
export type QueueListCall = {
  kind: 'queueList';
  state: QueueState;
  rule?: string;
  channel?: QueueChannel;
  since?: ActivitySince;
  limit?: number;
};

/** The word after the person's name, as core lists them (0.34.0, `label.rs`, `LabelWord`). In core's order. */
export const LABEL_WORDS = ['agent', 'assistant', 'twin', 'minion', 'bot', 'fake', 'AI'] as const;
export type LabelWord = (typeof LABEL_WORDS)[number];

/**
 * `label rule add|remove` (0.34.0, Your agents): an exception to the tag on an account, or in one conversation of it,
 * for some kinds of message (a comma list of core's act kinds) or every kind; `as` says who they appear to come from.
 * Without `appApproval` it is prepared, or applied at once when it only takes away; with it, the person approved in
 * the app the change the app prepared.
 */
export type LabelRuleCall<K extends 'labelRuleAdd' | 'labelRuleRemove'> = {
  kind: K;
  account: string;
  as: 'agent' | 'me';
  conversation?: string;
  kinds?: string;
  appApproval?: string;
};

/**
 * `label --icon <emoji|none>` (0.37.0, How agents sign; `label.rs`, `LabelIcon`): one emoji that leads the label on
 * every channel, or `none` to take it away. Without `appApproval` it is prepared — taken away or changed, it waits for
 * the person; added where there was none, core applies it at once — and with it, the person approved in the app the
 * change the app prepared.
 */
export type LabelIconCall = { kind: 'labelIcon'; icon: string; appApproval?: string };

/**
 * `label --repeat-name on|off --account <account>` (0.37.0, an account's Look): whether what an agent posts as the
 * person in a Slack workspace carries their name — Slack shows it beside the post already. `on: false` waits for the
 * person; `on: true` applies at once. Core refuses a mail account: mail keeps the name in its From line.
 */
export type LabelRepeatNameCall = { kind: 'labelRepeatName'; account: string; on: boolean; appApproval?: string };

/** One part of the label (L9, `label.rs`, `LabelPart`). */
export type LabelPart = 'name' | 'word' | 'icon';

/** Where a part's switch goes (L9, `label.rs`, `LabelSwitch`): `default` follows the defaults again (on, for them). */
export type LabelSwitch = 'on' | 'off' | 'default';

/**
 * How agents sign's rows (0.37.0, L9; `label.rs`): `label show <part> on|off|default [--account]`, an account's own
 * `label name|word|--icon … --account`, one part of an account back to the defaults' value, and `label show reset
 * --account`. Each without `appApproval` is prepared — core applies at once what only adds, and answers a loosening with
 * its preview — and with it, the person approved in the app the change the app prepared, once macOS confirmed them.
 */
export type LabelPartsCall =
  | { kind: 'labelShow'; part: LabelPart; to: LabelSwitch; account?: string; appApproval?: string }
  | { kind: 'labelAccountName'; account: string; name: string; appApproval?: string }
  | { kind: 'labelAccountWord'; account: string; word: LabelWord; appApproval?: string }
  | { kind: 'labelAccountIcon'; account: string; icon: string; appApproval?: string }
  | { kind: 'labelAccountDefault'; account: string; part: LabelPart; appApproval?: string }
  | { kind: 'labelReset'; account: string; appApproval?: string }
  /**
   * `label custom <account>` (L9, 2026-11-18): the account given a label of its own, which follows the defaults until it
   * is changed. Nothing that goes out changes, so core applies it at once: it takes no approval.
   */
  | { kind: 'labelCustom'; account: string }
  /**
   * How agents sign's draft (0.37.0, label design L10): every change the person made on the screen, as one `label apply`.
   * Without `appApproval` it is prepared — core applies at once what only adds and answers the rest with one preview, or
   * applies it all where nothing waits — and with it, the person approved that very batch in the app, once macOS
   * confirmed them. `labelApplyPreview` reads what it would do, writing nothing.
   */
  | { kind: 'labelApply'; changes: LabelBatchChange[]; appApproval?: string }
  | { kind: 'labelApplyPreview'; changes: LabelBatchChange[] };

/** One change of a batch (`label.rs`, `LabelBatchChange`): the defaults' with no account, else that account's. */
export type LabelBatchChange =
  | { change: 'show'; part: LabelPart; to: LabelSwitch; account?: string }
  | { change: 'word'; word: LabelWord }
  | { change: 'name'; name: string }
  | { change: 'icon'; icon: string }
  | { change: 'accountWord'; account: string; word: LabelWord }
  | { change: 'accountName'; account: string; name: string }
  | { change: 'accountIcon'; account: string; icon: string }
  | { change: 'accountDefault'; account: string; part: LabelPart }
  | { change: 'custom'; account: string }
  | { change: 'reset'; account: string }
  | { change: 'style'; account: string; style: 'app' | 'labelled' };

/** What a take says to the sender (0.35.0, `taking.rs`, `TakingAcknowledge`): a 👀 under a Slack message, or nothing. */
export type TakingAcknowledge = 'eyes' | 'nothing';

/**
 * One change to an account's taking settings (0.35.0, `taking.rs`, `TakingSetting`): exactly one setting. `require`
 * off and `acknowledge` eyes loosen, and are approved first; the rest apply at once. `minutes` is 5 to 240.
 */
export type TakingSetting =
  | { setting: 'require'; on: boolean }
  | { setting: 'acknowledge'; acknowledge: TakingAcknowledge }
  | { setting: 'unclaimed'; minutes: number }
  | { setting: 'notify'; on: boolean };

/** The channels Search on this machine keeps (0.35.0, `search.rs`, `SearchChannel`): Gmail and Slack, never WhatsApp. */
export const SEARCH_CHANNELS = ['gmail', 'slack'] as const;
export type SearchChannel = (typeof SEARCH_CHANNELS)[number];

/** What a search looks through (`search.rs`, `SearchDirection`): what people asked, what was sent, or both. */
export type SearchDirection = 'in' | 'out' | 'any';

/**
 * The reviewed models Search runs through the person's Ollama (0.35.0, S9; `search.rs`, `SearchModel`), by the name
 * Ollama lists each under, the default first. A model off this list, or a cloud one, is never named.
 */
export const SEARCH_MODELS = ['qwen3-embedding:0.6b', 'embeddinggemma:latest', 'bge-m3:latest'] as const;
export type SearchModelName = (typeof SEARCH_MODELS)[number];

/**
 * `search query` (0.35.0, design 2026-10-26-local-search §6): the words, 1 to 500 characters, which Rust passes after
 * `--`; a person's id; the accounts by name, each once; Gmail or Slack; a window in milliseconds; the direction; and
 * 1 to 50 hits.
 */
export type SearchQueryCall = {
  kind: 'searchQuery';
  text: string;
  person?: string;
  accounts?: string[];
  channel?: SearchChannel;
  since?: number;
  until?: number;
  direction?: SearchDirection;
  limit?: number;
};

/**
 * The apps an MCP connection is made for (0.35.0, `mcp_connections.rs`, `ConnectionApp`): core's six that it registers
 * with, then Manual, a snippet the person pastes into any other app. In core's order.
 */
export const CONNECTION_APPS = [
  'claude-code',
  'claude-desktop',
  'codex',
  'cursor',
  'gemini',
  'vscode',
  'manual',
] as const;
export type ConnectionApp = (typeof CONNECTION_APPS)[number];

/**
 * One part of an MCP connection, as `--parts` names it (0.35.0, `mcp_connections.rs`, `ConnectionPart`): a declared
 * server's word, which core checks against its snapshot; the one account it is kept to, left out for every account;
 * and read-only, sent only when on.
 */
export interface ConnectionPartRequest {
  server: string;
  account?: string;
  readOnly?: true;
}

/**
 * `connection add` (0.35.0): the app, the name, every part, and for Claude Code one project's folder, or another Claude
 * profile's or Codex home's. Without `appApproval` it is prepared; with it, the person approved in the app the addition
 * the app prepared, word for word.
 */
export type ConnectionAddCall = {
  kind: 'connectionAdd';
  app: ConnectionApp;
  name: string;
  parts: ConnectionPartRequest[];
  folder?: string;
  profile?: string;
  appApproval?: string;
};

/** The person's own setup of a judge (0.32.0), applied by the CLI itself. */
export type JudgeSetupCall = {
  kind: 'judgeSetup';
  judgeKind: EndpointJudgeKind;
  provider?: AiProvider;
  route?: string;
  url?: string;
  model?: string;
};

/**
 * Every call the app may make: the allow-list, row by row (`allowlist.rs`). Arguments are checked in Rust. Each row is
 * one line, the calls of more than one line named above it, and Laya's two calls end it: E2's frozen boundary reads the
 * union up to the first line that ends in `;`, and anchors on its disable as that line.
 */
/** Describe it (0.36.0): the person's words and who drafts, and the workspace the draft is for (workspaces design WS13). */
export type EventsWorkflowDescribeCall = {
  kind: 'eventsWorkflowDescribe';
  request: DescribeRequest | DescribeRequestV2;
  provider: DescribeProvider;
  tenant?: string;
};

/** `linear connect --workspace <word> [--again <connection>] --json` (Linear app connect, shared interfaces). */
export interface LinearConnectStartV1 {
  /** `lfl_` and 16 base32 characters. */
  flowId: string;
  /** Linear's approval page, which the app opens once. */
  url: string;
  /** When the flow ends, in milliseconds. */
  expiresAt: number;
}

/** `linear connect --wait <flowId> --json`: what the approved Linear workspace holds. No token, ever. */
export interface LinearAppCheckV1 {
  flowId: string;
  organization: { id: string; name: string; urlKey: string };
  teams: { id: string; key: string; name: string }[];
  /** A workspace word where this Linear organisation is already connected. */
  connectedIn: string | null;
  /** Its active users. */
  people: { id: string; name: string; email: string }[];
  /** The one whose email is one of the workspace's accounts' identities. */
  suggestedMeId: string | null;
}

/** `linear connect --cancel <flowId> --json`. */
export interface LinearConnectCancelV1 {
  flowId: string;
  cancelled: true;
}

/** The Linear app connect errors, in the CLI's error JSON (shared interfaces). */
export const LINEAR_APP_ERRORS = {
  declined: 'LINEAR_APPROVAL_DECLINED',
  timeout: 'LINEAR_APPROVAL_TIMEOUT',
  cancelled: 'LINEAR_APPROVAL_CANCELLED',
  portInUse: 'LINEAR_PORT_IN_USE',
  noApp: 'LINEAR_NO_APP',
  otherWorkspace: 'LINEAR_OTHER_WORKSPACE',
  needsApproval: 'LINEAR_NEEDS_APPROVAL',
} as const;

/** The Linear calls that read a key (workspaces design WS25): `Bridge.linearKeyCall` runs them, with the key on stdin. */
export type LinearKeyCall =
  | { kind: 'eventsLinearCheck'; tenant: string }
  | { kind: 'eventsLinearAdd'; tenant: string; name: string; teamIds: string[] }
  | { kind: 'eventsLinearKey'; connection: string };

/** The calls `cliStream` runs (0.37.0 round 3 §1.11): only Describe it, whose CLI writes its progress as it works. */
export type StreamCall = Extract<Call, { kind: 'eventsWorkflowDescribe' }>;

/**
 * Getting a local model (0.37.0, screens rework §9): Rust streams it as it streams Describe it (`stream_words`), its
 * steps as `progress` frames. Its own type, so the screens that read Describe it's call keep reading only that one;
 * `src/local-pull.ts` hands it to `cliStream`.
 */
export type LocalPullCall = Extract<Call, { kind: 'judgeLocalPull' }>;

/**
 * Whose `approve` shows and answers an approval an agent prepared, in the app on a Mac (0.37.0, DA18,
 * `app_approvals.rs`): a channel's for its sends; core's for a change, a standing approval and a download's question.
 */
export type Approver = 'core' | 'gmail' | 'slack' | 'resend';

/** Where a download's files go, as the person picked in the app: the one word an answer in the app carries. */
export type ApprovalPlace = { choice: 'downloads' | 'current' } | { choice: 'other'; folder: string };

export type Call =
  | { kind: 'version'; product: Product }
  | { kind: 'approvalsPending' }
  | { kind: 'approvalRevoke'; approvalId: string }
  // An approval an agent prepared, approved in the app on a Mac (0.37.0, DA18): read back and shown (its code stays in
  // Rust), then the person's yes — the id, and a question's place — which Rust answers only after macOS confirms them.
  | { kind: 'approvalShow'; approver: Approver; approvalId: string }
  | { kind: 'approvalAnswer'; approvalId: string; place?: ApprovalPlace }
  /**
   * The person's one yes to a page's draft (0.37.0, the owner's decision of 2026-11-18): every approval the app prepared
   * for the set, each answered by its own call, after one macOS prompt whose words Rust builds from core's previews
   * (`approval_set.rs`). Answers `{ answered, failed }`.
   */
  | { kind: 'approvalSetAnswer'; answers: Call[] }
  | { kind: 'updateStatus' }
  | { kind: 'updatePause'; days: 1 | 7 | 14 }
  | { kind: 'updateResume' }
  | { kind: 'updateLevel'; level: UpdateLevel }
  | { kind: 'updateRollback' }
  | { kind: 'updateBackgroundJob'; on: boolean }
  // Settings › Updates' Backups (0.37.0, design 2026-11-20-backups-before-updates §5, `backups.rs`): the last 3 and the
  // slot kept before a restore, read; Back up now, with the person's words for why; and Restore…, the data only — never
  // `--settings` or `--strictest`, which stay at the terminal. Core takes the person's own origin for a restore: the app,
  // by its running code. Readers in `backups.ts`.
  | { kind: 'backupList' }
  | { kind: 'backupCreate'; reason: string }
  | { kind: 'backupRestore'; id: string }
  // Updates' level, rollback and background job approved in the app (0.37.0, screens rework §9): each prepared above,
  // and on the person's press in the app sent again with the approval it came back with, only for that same change.
  // How long activity is kept (0.37.0, screens rework §9, `activity_retention.rs`): core's `activity retention <days>`,
  // 1 to 365. Longer comes back with its preview, then the person's press in the app sends it with `appApproval`, only
  // for the approval the app prepared for those same days; shorter applies at once.
  | { kind: 'activityRetention'; days: number; appApproval?: string }
  | { kind: 'updateLevelApproved'; level: UpdateLevel; approvalId: string }
  | { kind: 'updateRollbackApproved'; approvalId: string }
  | { kind: 'updateBackgroundJobApproved'; approvalId: string }
  | { kind: 'doctor'; product: Product }
  | { kind: 'accounts'; product: AccountsProduct }
  // Disconnect…: the channel's own remove, prepared here; from 0.37.0 the person approves it in the app with
  // `accountRemoveApproved` (screens rework §9), only for the approval the app prepared for that very account, or in
  // Terminal where nothing attests the app.
  | { kind: 'accountRemove'; product: AccountsProduct; account: string }
  | { kind: 'accountRemoveApproved'; product: AccountsProduct; account: string; approvalId: string }
  // An account's send policy, change policy and (Resend's) mode (0.37.0, `account_changes.rs`): prepared without
  // `appApproval` — a tightening applies at once, a loosening comes back with its preview — then approved by the person's
  // press in the app with it. A Slack workspace's mode is `slackModeSet`: `send` is approved the same way and returns a
  // sign-in's link, which `signInFinish` (again: true) finishes; `src/sign-in.ts` runs it with `via: 'mode'`.
  | AccountPolicyCall
  | { kind: 'slackModeSet'; account: string; mode: SlackSignInMode; appApproval?: string }
  | { kind: 'label' }
  | { kind: 'behaviour' }
  | { kind: 'behaviourAllow'; account: string; acts: string; conversation?: string }
  | { kind: 'behaviourClear'; account: string; conversation?: string }
  | { kind: 'profileView'; account: string }
  | { kind: 'profileInit'; account?: string; conversation?: string }
  | { kind: 'standingList' }
  | { kind: 'standingRevoke'; id: string }
  | { kind: 'standingOff' }
  | { kind: 'eventsStatus' }
  | { kind: 'eventsPause' }
  | { kind: 'eventsResume' }
  | { kind: 'eventsRules' }
  | { kind: 'eventsDeliveries' }
  | { kind: 'judgeKindsList' }
  | { kind: 'judgesList' }
  | { kind: 'judgeKindDisable'; judgeKind: EndpointJudgeKind }
  | { kind: 'approvalsFinished'; state: FinishedApprovalState }
  | { kind: 'activitySessions'; since: ActivitySince }
  | ActivityShowCall
  | ActivityFoldersCall
  // Discover people (0.37.0): the four reads, the agent's Same person? (`people match -`, the request on stdin), a
  // person kept with identities no message names (`search add -`, on stdin), the names someone is also known as, the
  // pairs kept apart, and a Slack workspace's app manifest for Open its page. Each the person's own.
  | DiscoverPeopleCall
  | { kind: 'peopleMatch'; request: PeopleMatchRequestV1 }
  // The workspace in view, by its word: core keeps nothing seen outside it (discover people design §3).
  | { kind: 'searchAdd'; workspace: string; request: SearchAddRequestV1 }
  | { kind: 'searchAka'; personId: string; add?: string; remove?: string; hide?: string; show?: string }
  | { kind: 'searchApart'; a: string; b: string; why: 'not-them' | 'separated' }
  | { kind: 'searchApart'; a: string; b: string; forget: true }
  | { kind: 'searchApart'; list: true; person?: string }
  | { kind: 'slackManifest'; workspace: string; mode: 'read' | 'send' }
  // Discover workflows (0.37.0): the three reads, the ask (`workflow discover -`, the request on stdin) and a finding's
  // write-up. Each the person's own.
  | DiscoverWorkflowsCall
  // Kept findings (0.37.0): Discover's findings kept, read, written up, removed, restored, made, and found by meaning.
  | KeptFindingsCall
  // The event service's queue (0.30.0): its items and its counts, read; done, dismiss, reopen and clear, which change
  // only the person's own list, applied by the app itself (DA10). The item is `qi_` and 26 of Crockford's letters.
  | QueueListCall
  | { kind: 'queueCounts' }
  | { kind: 'queueDone'; itemId: string }
  | { kind: 'queueDismiss'; itemId: string }
  | { kind: 'queueReopen'; itemId: string }
  | { kind: 'queueClear' }
  // The event service's lanes (0.31.0): the lanes, read; and unbind, a tightening the app applies itself (DA10). The
  // lane is 1 to 40 of `[a-z0-9-]`. Binding is the person's: from 0.37.0, on a Mac, `Bridge.laneBind` (DA18 part 2);
  // elsewhere at a terminal (the `laneBind` terminal command below). It is never a `cli` call.
  | { kind: 'laneList' }
  | { kind: 'laneUnbind'; lane: string }
  // The event service's rules and deliveries (0.32.0): one rule's versions, read; Turn off and Remove, tightenings the
  // app applies itself (DA10). One delivery and its dry-run record, read; Try now and Stop trying, applied the same way.
  // A rule is a checked rule id; a delivery a word of letters, digits, `_` and `-`. Switching a rule on is never a call.
  | { kind: 'eventsRuleShow'; ruleId: string }
  | { kind: 'eventsRuleDisable'; ruleId: string }
  | { kind: 'eventsRuleRemove'; ruleId: string }
  | { kind: 'eventsDeliveryShow'; deliveryId: string }
  | { kind: 'eventsDryrunShow'; deliveryId: string }
  | { kind: 'eventsDeliveryRetry'; deliveryId: string }
  | { kind: 'eventsDeliveryDrop'; deliveryId: string }
  // Try again on a webhook delivery that gave up (0.37.0, screens rework §8): `delivery resend`, once, now — the person's
  // act. On a Mac it is `Bridge.deliveryResend` (DA18 part 2), never a `cli` call, which Rust refuses; this shape is the
  // terminal's (`atTerminal`), off a Mac or where the event service refuses the app.
  | { kind: 'eventsDeliveryResend'; deliveryId: string }
  // Judge setup and AI provider keys (0.32.0): the list, a key's removal, and the person's own setup, applied by the CLI
  // itself. A key is never a call's: `providerKeySet` below hands it to the CLI on stdin.
  | { kind: 'providerList' }
  | { kind: 'judgeRoutes' }
  | { kind: 'judgeLocalStatus'; url: string; model: string }
  // Getting a local model onto this Mac (0.37.0, screens rework §9): `judge local-pull`, as `ollama pull` does, at the
  // same loopback address and model words `judgeLocalStatus` takes. Only through `cliStream` (`src/local-pull.ts`).
  | { kind: 'judgeLocalPull'; url: string; model: string }
  | { kind: 'providerKeyRemove'; provider: KeyProvider }
  | JudgeSetupCall
  // Connections (0.32.0): core's channels, read; adding servers to one app — one, or from core 0.34.0 several in one
  // approval — prepared, then approved by the person in the app with `mcpInstallApproved`, only for the approval the app
  // prepared for that install (DA10's note of 2026-10-26), and taking one away, a tightening core applies at once.
  | { kind: 'channels' }
  | { kind: 'mcpInstall'; client: McpClient; server: McpServers }
  | { kind: 'mcpUninstall'; client: McpClient; server: McpServer }
  | { kind: 'mcpInstallApproved'; client: McpClient; server: McpServers; approvalId: string }
  // The Messages screen (0.32.0, spec §3.6): the event service's messages and one message, and core's activity by
  // message, each the person's read. Times are whole milliseconds, a page's `before` a time or the cursor the last page
  // gave, the event 32 hex digits, each id a Gmail message's or a Slack `<channel>/<ts>`, all checked in Rust.
  | { kind: 'eventsMessagesList'; since: number; before?: number | string; limit?: number }
  | { kind: 'eventsMessageShow'; eventId: string }
  | { kind: 'activityItems'; since: number; ids?: string[] }
  // The rule editor (0.33.0, design 2026-10-26-rules-that-act-0330 §3.1–§3.5): target versions, read; each target and the
  // rule the person wrote, handed to the CLI on stdin; the activation prepared, its preview read without a challenge,
  // and approved only by the person's press, for that digest; Analyse, of the rule or the draft; Settings → Integrations.
  | { kind: 'eventsTargetsList' }
  // From 0.37.0 an add says the workspace it belongs to (design 2026-11-06-workspaces WS19): left out, the event service takes
  // the only one there is, refuses with several unless it is a dry-run target, and an older one is asked nothing new.
  // From 0.37.0 too (screens rework §9) the document may be a webhook's, with a plain URL (`url: { kind: 'plain', value }`)
  // and nothing secret, checked in Rust; its signing secret, and a secret URL, are still made at the terminal.
  | { kind: 'eventsTargetAdd'; document: JsonDocument; tenant?: string }
  | { kind: 'eventsTargetUpdate'; document: JsonDocument }
  | { kind: 'eventsRuleCreate'; document: JsonDocument }
  | { kind: 'eventsRuleUpdate'; document: JsonDocument }
  | { kind: 'eventsRuleEnable'; ruleId: string; version: number }
  | { kind: 'eventsApprovalView'; approvalId: string; digest: string }
  | { kind: 'eventsRuleApprove'; approvalId: string; digest: string }
  | { kind: 'eventsRuleAnalyse'; ruleId: string; draft?: JsonDocument; provider?: AnalyseProvider; tenant?: string }
  | { kind: 'integrationShow'; integration: Integration; team?: string; connection?: string }
  | { kind: 'integrationSetAgentSessions'; relayHome: string }
  // Allow this folder (0.37.0, WS38): one more of the person's own folders a session may work in.
  | { kind: 'integrationAllowFolder'; folder: string }
  // A ticket for Claude Stream's link to add working folders (0.37.0, discover-projects §7.2 and its security reviews):
  // the person's own. Rust keeps the ticket for `openWorkingFoldersLink`; the window gets `{ link, expiresAt }` alone.
  | { kind: 'integrationFoldersTicket' }
  // Start sessions (0.37.0, native sessions design §7.9): off, a tightening applied at once; on, the person's act, which on
  // a Mac is `Bridge.sessionsOn` behind macOS's prompt and never a `cli` call (Rust refuses it), and this shape is the
  // terminal's (`atTerminal`) elsewhere.
  | { kind: 'integrationSessionsOff' }
  | { kind: 'integrationSessionsOn' }
  | { kind: 'sessionQueueList' }
  | { kind: 'sessionQueueDrop'; deliveryId: string }
  | { kind: 'judgeShow'; judgeId: string; version?: number }
  // Your agents (0.34.0, B1): the label's word, name and exceptions. A loosening is prepared without `appApproval`, then
  // approved by the person's press in the app with it, only for the approval the app prepared for that same change; a
  // tightening applies at once and never carries one.
  | { kind: 'labelWord'; word: LabelWord; appApproval?: string }
  | { kind: 'labelName'; name: string; appApproval?: string }
  | LabelRuleCall<'labelRuleAdd'>
  | LabelRuleCall<'labelRuleRemove'>
  // How agents sign (0.37.0): the label's icon, and a Slack workspace's name once, prepared and approved as the word is.
  | LabelIconCall
  | LabelRepeatNameCall
  | LabelPartsCall
  // Connections' Bring everything up to date (0.34.0): what is behind npm's latest release, read; `update` prepared, then
  // approved by the person in the app with `updateApproved`, only for the approval the app prepared for it.
  // With `noBackup` (0.37.0), Update without a backup after one failed: `update --no-backup`, prepared and approved the
  // same way, the person's origin checked by core.
  | { kind: 'updateCheck' }
  | { kind: 'update'; noBackup?: true }
  | { kind: 'updateApproved'; approvalId: string; noBackup?: true }
  // Events → Service's switch (0.34.0, design B4): switching on prepared, then approved only by the person's press in the
  // app, for that digest; switching off, a tightening applied at once once the person confirms.
  | { kind: 'eventsEnableAll' }
  | { kind: 'eventsCollectionApprove'; approvalId: string; digest: string }
  | { kind: 'eventsDisableAll' }
  // Each account's Agents here (0.34.0, spec 2026-10-26-desktop-0340 §B2): a Slack workspace's style, `labelled`
  // prepared and `app` applied at once by core; and each loosening the account page prepared, approved by the person in
  // the app with its `…Approved` call, only for the approval the app prepared for that very change, as mcpInstall's is.
  | { kind: 'labelStyle'; account: string; style: SlackStyle }
  | { kind: 'labelStyleApproved'; account: string; style: 'labelled'; approvalId: string }
  | { kind: 'behaviourAllowApproved'; account: string; acts: string; conversation?: string; approvalId: string }
  | { kind: 'behaviourClearApproved'; account: string; conversation?: string; approvalId: string }
  // Taking messages (0.35.0, design 2026-10-26-taking-messages §5, §9): every take, the person's read; Take back, Give
  // to… and I'll handle it, which move only the person's own coordination, applied at once (DA10); each account's
  // settings, read; and one change, a loosening prepared, then approved by the person in the app with `appApproval`,
  // only for the approval the app prepared for that very change. The account is a checked name, the message an id
  // `activity items` takes, the window a session key or a Claude Code session id, all checked in Rust.
  | { kind: 'takesList'; since: ActivitySince }
  | { kind: 'takesRelease'; account: string; message: string }
  | { kind: 'takesGive'; account: string; message: string; window: string }
  | { kind: 'takesKeep'; account: string; message: string }
  | { kind: 'taking' }
  | { kind: 'takingChange'; account: string; change: TakingSetting; appApproval?: string }
  // Search on this machine (0.35.0, design 2026-10-26-local-search §8, `search.rs`): core's `search …`, the person's
  // own, refused to agents and never an MCP tool (S13). Its reads; its upkeep; their own data (people joined, parted and
  // named); its three loosenings, prepared without `appApproval` and approved by the person's press in the app with it,
  // only for the approval the app prepared for that same change; and its tightenings, applied at once.
  | { kind: 'searchStatus' }
  | SearchQueryCall
  | { kind: 'searchPeople'; since?: number }
  | { kind: 'searchPerson'; personId: string; since?: number; limit?: number }
  | { kind: 'searchShow'; sourceId: string }
  | { kind: 'searchIndex'; budget?: number }
  | { kind: 'searchRebuild'; budget?: number }
  // From core 0.37.0, two people kept apart are refused (`KEPT_APART`); `forgetApart` joins them anyway, once the person
  // said so, and forgets the pairs.
  | { kind: 'searchLink'; personId: string; otherId: string; forgetApart?: true }
  | { kind: 'searchUnlink'; handle: string }
  | { kind: 'searchLabel'; personId: string; label: string }
  | { kind: 'searchOn'; appApproval?: string }
  | { kind: 'searchOff' }
  // One account, or from core 0.37.0 several, kept together under one approval (`KeptAccounts`: 1 to 32, each once).
  | { kind: 'searchAccountsAdd'; accounts: string[]; appApproval?: string }
  | { kind: 'searchAccountsRemove'; account: string }
  | { kind: 'searchModelSet'; address: string; model: SearchModelName; appApproval?: string }
  | { kind: 'searchModelNone' }
  | { kind: 'searchDeleteAll' }
  // Fill from the past 30 days (0.37.0, design 2026-11-11-sub-navigation T2): what it would read, by count, and then the
  // person's yes on People, a few reads a run, each through its account's own read.
  | { kind: 'searchFill' }
  | { kind: 'searchFillRun'; limit?: number }
  // MCP connections (0.35.0, single-server design §11, `mcp_connections.rs`): core's `connection …`. The list and one
  // connection, read; adding one, changing its parts, moving separate entries into one and undoing it, each prepared
  // without `appApproval` and approved by the person's press in the app with it, only for the approval the app prepared
  // for that same change (a change that only takes away applies at once); renaming, a new key and removing, at once —
  // but a remove whose entry shadows a wider one the agents in its folder would then use is prepared and approved too.
  | { kind: 'connectionList' }
  | { kind: 'connectionShow'; connectionId: string }
  | ConnectionAddCall
  | { kind: 'connectionChange'; connectionId: string; parts: ConnectionPartRequest[]; appApproval?: string }
  | { kind: 'connectionRename'; connectionId: string; name: string }
  | { kind: 'connectionKeyReplace'; connectionId: string }
  | { kind: 'connectionRemove'; connectionId: string; appApproval?: string }
  | { kind: 'connectionMigrate'; client?: McpClient; appApproval?: string }
  | { kind: 'connectionMigrateUndo'; connectionId: string; appApproval?: string }
  // Workflows (0.36.0, plan 2026-10-27-workflows-0360 I7): check, one version, and a try with chosen outcomes, each
  // document on stdin. Runs listed, shown and cancelled. Projects, listed, shown, added, changed, removed and found on
  // this Mac. Describe it, written nowhere. The step event catalogue. Subscribers, added and changed on stdin, removed
  // at once, and a subscription prepared, then approved by the person's press in the app, only for the one the app
  // prepared, for that digest. A run is wfr_ and 26 of Crockford's lowercase letters, a project 1 to 64 of [a-z0-9-].
  | { kind: 'eventsRuleCheck'; document: JsonDocument }
  | { kind: 'eventsRuleShowVersion'; ruleId: string; version: number }
  | { kind: 'eventsRuleTestFlow'; document: JsonDocument; example: string; outcomes: Record<string, string> }
  | { kind: 'eventsRunsList'; ruleId?: string; state?: RunState }
  | { kind: 'eventsRunShow'; runId: string }
  | { kind: 'eventsRunCancel'; runId: string; interrupt: boolean }
  | { kind: 'eventsProjectsList' }
  /** Active work's session reads (screens rework §10): the person's relay sessions, and one session's latest turn. */
  | { kind: 'eventsSessionsList' }
  | { kind: 'eventsSessionEvents'; session: string }
  /**
   * The sessions Agent Comms started (native sessions design 2026-11-21 §10): the list, one session's show — its record,
   * its transcript's tail, what its turn changed and its summary — its Stop, and a held summary dropped. Releasing one is
   * the person's act, `Bridge.summaryRelease`, never a `cli` call; Open session hands it over through `resumeSession`.
   */
  | { kind: 'eventsSessionsStarted' }
  | { kind: 'eventsSessionShow'; session: string }
  | { kind: 'eventsSessionStop'; session: string }
  | { kind: 'eventsSessionSummary'; answer: 'release' | 'drop'; runId: string; stepId: string }
  /** A session's own transcript's last lines (§10), by the activity session key core recorded. */
  | { kind: 'activityTranscript'; session: string }
  | { kind: 'eventsProjectShow'; projectId: string }
  | { kind: 'eventsProjectAdd'; document: JsonDocument; tenant?: string }
  | { kind: 'eventsProjectUpdate'; document: JsonDocument }
  | { kind: 'eventsProjectRemove'; projectId: string }
  | { kind: 'eventsProjectScan'; roots: string[] }
  // 0.37.0 (design 2026-11-06-workspaces WS24, WS33, WS38): what a folder is to a workspace, what uses a project, and a
  // project moved to another workspace. Each the person's; a folder is one whole path, checked in Rust.
  | { kind: 'eventsProjectFolder'; path: string; tenant: string }
  | { kind: 'eventsProjectUses'; projectId: string }
  | { kind: 'eventsProjectMove'; projectId: string; tenant: string }
  | EventsWorkflowDescribeCall
  // 0.37.0 round 4 (security review L7): `workflow describe --forget <session>` removes a conversation's Claude session,
  // with everything it read, from Claude's history on this Mac. The person's, as Describe it is.
  | { kind: 'eventsWorkflowDescribeForget'; session: string }
  // 0.37.0 round 3 (design 2026-10-29-describe-test-bench §2.4, §3.5, §4.3): test cases, real examples, a simpler version.
  | { kind: 'eventsWorkflowCasesList'; ruleId: string }
  | { kind: 'eventsWorkflowCaseShow'; caseId: string }
  | { kind: 'eventsWorkflowCaseAdd'; ruleId: string; input: WorkflowCaseInputV1 }
  | { kind: 'eventsWorkflowCaseUpdate'; caseId: string; input: WorkflowCaseInputV1 }
  | { kind: 'eventsWorkflowCaseRemove'; caseId: string }
  | { kind: 'eventsWorkflowCasesForgetReal'; ruleId: string }
  | { kind: 'eventsWorkflowCasesRun'; ruleId: string | null; request: CasesRunRequestV1 }
  | { kind: 'eventsWorkflowExamples'; request: ExamplesRequestV1 }
  | { kind: 'eventsWorkflowSimplify'; document: JsonDocument }
  | { kind: 'gmailSearch'; inbox: string; query: string; limit: number }
  | { kind: 'slackSearch'; workspace: string; query: string; limit: number }
  // 0.37.0 (owner feedback 2026-11-06): Slack's `people --ids`, read-only, the names Slack gives the people a workflow
  // names by id. The workspace is a checked account name, the ids 1 to 50 Slack user ids, none twice, checked in Rust.
  | { kind: 'slackPeople'; workspace: string; ids: string[] }
  // 0.37.0 (screens rework §9): Slack's `channels --ids`, read-only, the names Slack gives conversations the app would
  // otherwise show by id. The ids are 1 to 50 Slack conversation ids (`C…`, `G…`, `D…`), none twice, checked in Rust; a
  // direct message comes back with whose it is (`withUserId`), for `slackPeople` to name.
  | { kind: 'slackChannels'; workspace: string; ids: string[] }
  // 0.37.0 (screens rework, board `projects.html` Routing): Slack's own `channels --workspace <account> --limit 200`,
  // read-only, the conversations this account is in, for a project's Slack hints to be picked by name. Kept nowhere.
  | { kind: 'slackChannelList'; workspace: string }
  // Gmail and Slack sign-in from the app (0.37.0, screens rework §9, `sign_in.rs`): the channel's own `--start`, whose
  // link the app opens (`openLink`, Google's or Slack's sign-in page returning to this Mac, and nothing else), then
  // `--finish`, which waits a minute and says APPROVAL_PENDING while nobody has finished yet. A start that widens comes
  // back with its preview; the person approves it in the app, and the same start goes again with `appApproval`, only for
  // the approval the app prepared for it. `src/sign-in.ts` runs the whole of it.
  | SignInStartCall
  | SignInFinishCall
  // 0.37.0 (owner feedback 2026-11-11): one message's text, read for Messages to show on the person's screen and kept
  // nowhere: Gmail's `read`, and Slack's `thread` by the `<channel>/<ts>` Messages names it by, 1 to 200 at a time. The
  // account is a checked account name, the message a Gmail message's id or a Slack message, each checked in Rust.
  | { kind: 'gmailRead'; inbox: string; message: string }
  | { kind: 'slackThread'; workspace: string; message: string; limit: number }
  | { kind: 'eventsWorkflowEventsList' }
  | { kind: 'eventsSubscribersList' }
  | { kind: 'eventsSubscriberAdd'; document: JsonDocument; tenant?: string }
  | { kind: 'eventsSubscriberUpdate'; document: JsonDocument }
  | { kind: 'eventsSubscriberRemove'; subscriberId: string }
  | { kind: 'eventsSubscriberEnable'; subscriberId: string; version: number }
  | { kind: 'eventsSubscriberApprove'; approvalId: string; digest: string }
  // Workspaces (0.37.0, design 2026-11-06-workspaces §12, `tenants.rs`): core's `workspace …`. The list and one, read;
  // an empty one made and one nothing belongs to taken, applied at once; this Mac moved over and a workspace named, the
  // person's own. Each word is checked in Rust, and a label is plain text of at most 80 characters.
  | { kind: 'tenantsList' }
  | { kind: 'tenantShow'; word: string }
  | { kind: 'tenantAdd'; word: string; label?: string }
  | { kind: 'tenantRemove'; word: string }
  | { kind: 'tenantAdopt'; dryRun: boolean }
  | { kind: 'tenantLabel'; word: string; label: string }
  /**
   * Core `workspace move <account> <word>` (screens rework §4a): an account in no workspace put into one, for good. It
   * always comes back waiting, and is approved on the J2 card with `appApproval`.
   */
  | { kind: 'tenantMove'; account: string; word: string; appApproval?: string }
  /**
   * Core `channel install <channel> [--app-approval <id>]` (0.37.0, board `add-account.html`): a channel put on this Mac,
   * registered with no app. Always a change: without `appApproval` it comes back with core's preview; with it, on a Mac,
   * Rust runs it only once macOS has confirmed the device's owner (`channel_install.rs`).
   */
  | { kind: 'channelInstall'; channel: AccountsProduct; appApproval?: string }
  // Accounts named by who they are (0.37.0, design 2026-11-10-account-names §4, `tenants.rs`): core's `account names`,
  // read, and `account name`, the person's own, applied at once. The id is the account's name for agents, checked in Rust
  // against its kind; the label is 1 to 60 characters of plain text, and the identity is who the account was when named.
  | { kind: 'accountNames' }
  | { kind: 'accountName'; accountKind: NamedAccountKind; id: string; label: string; identity?: string }
  | { kind: 'accountNameReset'; accountKind: NamedAccountKind; id: string }
  // AI accounts and jobs (design §9, WS27, WS28): the events service's `ai …`, and core's `workspace jobs`. A press here
  // is the person's own approval, attested as judge setup is: there is no approval record. What stops is listed first, by
  // `eventsAiUses`, and taking one out applies at once. Adoption's second half runs after core's.
  | { kind: 'eventsAiList'; check?: true }
  | { kind: 'eventsAiEnable'; account: AiAccountId; tenants: AiWhere }
  | { kind: 'eventsAiDisable'; account: AiAccountId; tenants: AiWhere }
  | { kind: 'eventsAiUses'; account: AiAccountId; tenant?: string }
  | { kind: 'tenantJobs'; word: string; job: TenantJobName; value?: string }
  | { kind: 'eventsTenantAdopt'; dryRun: boolean; linearTenant?: string }
  // Linear connections (design WS25, WS26, §12): the events service's `linear …`, the person's own but for the list with no
  // teams. A key is never a call's word: the three that read one run through `linearKeyCall`, or at a terminal, which asks
  // for it there. Taking a team out and disconnecting apply at once, after `eventsLinearUses` has listed what stops.
  | { kind: 'eventsLinearList'; teams?: true }
  | LinearKeyCall
  | { kind: 'eventsLinearTeams'; connection: string; teamIds: string[] }
  | { kind: 'eventsLinearRemove'; connection: string }
  | { kind: 'eventsLinearUses'; connection: string; teamIds?: string[] }
  // Connecting with the organisation's Linear app (0.37.0, Linear app connect design D2, D7, D8): the events service's
  // `linear connect`, `linear add --flow --me` and `linear approve`, each the person's own, as `linear add` is. No key
  // rides with any: the flow holds the access in the event service, and the client id and port are the profile's. The
  // start's `url` opens once, in the browser, through `openLink`. Closing the sheet cancels the flow.
  | { kind: 'eventsLinearConnectStart'; tenant: string; again?: string }
  | { kind: 'eventsLinearConnectWait'; flowId: string }
  | { kind: 'eventsLinearConnectCancel'; flowId: string }
  | { kind: 'eventsLinearAddApproved'; tenant: string; name: string; teamIds: string[]; flowId: string; meId: string }
  | { kind: 'eventsLinearApprove'; connection: string; flowId: string }
  // Profiles in the app (0.37.0, design 2026-11-06-workspaces §11): core's `org …`, by a path, never by contents. The list,
  // one and whether its file still matches, read; adding one, a changed file and removing one prepared without
  // `appApproval`, and approved by the person's press in the app with it, only for the approval the app prepared for that
  // same change. A repair applies at once.
  | { kind: 'orgList' }
  | { kind: 'orgShow'; organisation: string }
  | { kind: 'orgCheck'; organisation: string }
  | { kind: 'orgAdd'; file: string; forOtherAddresses?: true; appApproval?: string }
  | { kind: 'orgUpdate'; organisation: string; source?: string; appApproval?: string }
  | { kind: 'orgRemove'; organisation: string; appApproval?: string }
  // Laya's two calls stay last: E2's frozen static boundary reads the list as ending with its disable.
  | { kind: 'eventsJudgeModelStatus' }
  | { kind: 'eventsJudgeKindDisable' };

/** The channels that sign in through a browser (`sign_in.rs`, `SignInChannel`). */
export type SignInChannel = 'gmail' | 'slack';

/** A Slack workspace's access (`sign_in.rs`, `SlackMode`). */
export type SlackSignInMode = 'read' | 'send';

/**
 * A sign-in's start: a new account (`again: false`) or one signed in again. Gmail takes no mode; adding a mailbox takes
 * no approval.
 */
export interface SignInStartCall {
  kind: 'signInStart';
  channel: SignInChannel;
  account: string;
  again: boolean;
  mode?: SlackSignInMode;
  appApproval?: string;
  /** A Slack own app's (0.37.0, DA18): its Client ID (adding only, with its port), and its loopback port. */
  clientId?: string;
  port?: number;
  /** Signs in with its client secret, on stdin: only `channelSecretCall` runs such a start. */
  clientSecret?: boolean;
}

/**
 * Resend's `account add <name> --key-stdin` (0.37.0, DA18): the key the person typed in Add an account, on stdin, only
 * through `channelSecretCall`. A change the app prepares, approved in the app with `appApproval`: Rust holds the key it was
 * prepared with for that approval, so the approve comes with none (`secret: null`).
 */
export interface ResendAccountAddCall {
  kind: 'resendAccountAdd';
  account: string;
  mode?: SlackSignInMode;
  send?: SendPolicy;
  domain?: string;
  appApproval?: string;
}

/** The calls that read a Slack own app's client secret or a Resend key on stdin: `Bridge.channelSecretCall` runs them. */
export type ChannelSecretCall = ResendAccountAddCall | (SignInStartCall & { clientSecret: true });

/** A sign-in's finish, by the flow id its start gave: `fl_…` for Gmail, `sfl_…` for Slack. */
export interface SignInFinishCall {
  kind: 'signInFinish';
  channel: SignInChannel;
  account: string;
  again: boolean;
  flowId: string;
}

/** How a send is approved, and how a loosening is (`account_changes.rs`). */
export type SendPolicy = 'chat' | 'confirm' | 'never';
export type ChangePolicy = 'chat' | 'confirm';

/** An account's policy change: at least one setting; the mode is a Resend account's only. */
export interface AccountPolicyCall {
  kind: 'accountPolicy';
  product: AccountsProduct;
  account: string;
  send?: SendPolicy;
  change?: ChangePolicy;
  mode?: SlackSignInMode;
  appApproval?: string;
}

/** One step of first run's install (`installer.rs`'s `Progress`): closed words, never the program's own. */
export interface InstallProgress {
  readonly step: 'fetch' | 'check' | 'install';
  readonly state: 'running' | 'done';
}

/**
 * How first run's install ended (`installer.rs`'s `InstallOutcome`). `command` is the app's own: exactly what it would
 * run, to copy where it cannot run it; `line` is core's message, cleaned and cut short in Rust, never raw output.
 */
export type InstallOutcome =
  | { readonly outcome: 'installed' }
  | { readonly outcome: 'needsYes'; readonly command: string }
  | { readonly outcome: 'notFound'; readonly command: string }
  | { readonly outcome: 'failed'; readonly exit: number | null; readonly line: string | null }
  | { readonly outcome: 'timedOut' }
  | { readonly outcome: 'stopped' };

/**
 * How Claude's or Codex's sign-in in the background ended (`ai_sign_in.rs`): it ended well, failed with its exit (one
 * that needs a terminal ends so), ran out of time, or was stopped.
 */
export type AiSignInOutcome =
  | { outcome: 'signedIn' }
  | { outcome: 'failed'; exit: number | null }
  | { outcome: 'timedOut' }
  | { outcome: 'stopped' };

/** What one CLI call came to (`runner::parse_output`). */
export type CliResult =
  | { status: 'ok'; exit: number; data: unknown }
  | {
      status: 'approvalPending';
      approvalId: string;
      preview: string;
      expiresAt: string | null;
      /** Which organisation profile it read, as fields: only a profile's change has them. */
      profile?: { organisation: string; label: string; sha256: string; brings?: unknown };
      /**
       * A batch of label changes (L10): each part that waits and the lines its approval binds, in core's words as Rust
       * read them from core's answer. The review compares them with the dry run the person read before answering.
       */
      label?: { waits: string[]; effects: string[] };
    }
  | { status: 'failed'; exit: number; code: string; message: string; hint: string | null }
  | { status: 'version'; version: string };

/** What the app found of agent-communications on this machine. */
export interface Installation {
  installed: boolean;
  version: string | null;
  present: Product[];
  folders: Folders;
  problem: string | null;
  /**
   * The person's home folder, as core reads it, or null (or left out) when it could not be read: a folder inside it is
   * shown with the home as `~` (0.31.0's Lanes).
   */
  home?: string | null;
}

export type AppErrorCode =
  | 'APP_REFUSED'
  | 'APP_NOT_INSTALLED'
  | 'APP_NO_NODE'
  | 'APP_NOT_BUILT'
  | 'APP_IO'
  | 'APP_TIMEOUT'
  | 'APP_UNSAFE_LAUNCHER';

/** A failure of the app's own: what a command's promise rejects with. */
export interface AppError {
  code: AppErrorCode;
  message: string;
}

/** What the terminal is opened with (DA6, DA10). */
export type TerminalCommand =
  | { kind: 'approve'; product: Product; approvalId: string }
  | { kind: 'change'; call: Call; revoke: string }
  | { kind: 'signIn'; product: Product; account: string; again: boolean }
  /** Laya's enablement, in the terminal only: its preview and approval happen there, never in the app (E2 Task 11). */
  | { kind: 'eventsJudgeKindEnable' }
  /** Turning on Jev or a local model server, in the terminal only, as Laya's enablement (0.27.1). */
  | { kind: 'judgeKindEnable'; judgeKind: EndpointJudgeKind }
  /**
   * Binding a lane to an agent window, which only the person does, at a terminal (0.31.0, B1): `lane bind <lane>
   * --window <id>`, the window an activity key or a Claude Code session id. The app never runs it.
   */
  | { kind: 'laneBind'; lane: string; window: string }
  /**
   * Approving a rule's activation the editor prepared (0.33.0), or switching the event service on (0.34.0), at a
   * terminal, where the app cannot attest the person in the app (Windows and Linux): the events service's `approve
   * <approval-id>`, which shows its preview and asks for its challenge there. Rust opens only an approval it recorded
   * for `eventsRuleEnable` or `eventsEnableAll`; the app never answers it.
   */
  | { kind: 'ruleApprove'; approvalId: string }
  /**
   * A person-only setup at a terminal, where the app cannot attest the person (0.33.0): judge setup, a provider's key
   * removed, where the relay is, an AI account's change or adoption's second half — the call's own words — and setting a
   * key, which the terminal asks for, hidden. One of the person's acts behind macOS's prompt (Try again on a delivery,
   * Start sessions on, Release on a held summary) opens here only off a Mac: on a Mac, Rust refuses it.
   */
  | {
      kind: 'atTerminal';
      call:
        | { kind: 'eventsSessionSummary'; answer: 'release'; runId: string; stepId: string }
        | Extract<
            Call,
            {
              kind:
                | 'judgeSetup'
                | 'providerKeyRemove'
                | 'integrationSetAgentSessions'
                | 'eventsAiEnable'
                | 'eventsAiDisable'
                | 'eventsTenantAdopt'
                | 'eventsLinearCheck'
                | 'eventsLinearKey'
                | 'eventsLinearTeams'
                | 'eventsLinearRemove'
                | 'eventsDeliveryResend'
                | 'integrationSessionsOn';
            }
          >;
    }
  | { kind: 'providerKeySet'; provider: KeyProvider }
  /**
   * A subscriber's secrets, made at a terminal only (0.36.0): a live subscriber's token, `subscriber token
   * create|rotate`, a webhook's signing secret, `subscriber secret create|rotate`, and its secret URL, `subscriber url
   * set`, each for one subscriber version. The terminal shows or asks for each; the app never has one.
   */
  | { kind: 'subscriberToken'; subscriberId: string; version: number; action: SecretAction }
  | { kind: 'subscriberSecret'; subscriberId: string; version: number; action: SecretAction }
  | { kind: 'subscriberUrl'; subscriberId: string; version: number }
  /**
   * Signing in to a subscription with its own program, at a terminal (board `AiAccounts`): `claude auth login` or
   * `codex login`, which Rust finds where the status check does. The call names only which; the app runs neither.
   */
  | { kind: 'aiSignIn'; account: SubscriptionId }
  /**
   * Open session of a session Agent Comms started (native sessions design 2026-11-21 §6.1): Rust runs `session hand-over
   * <id>` first, then opens `cd '<worktree>' && '<claude>' --resume <id> --permission-mode plan` in Terminal — or, with
   * `copy`, puts it on the pasteboard — built from the id and the hand-over's own answer, never from the window.
   */
  | { kind: 'resumeSession'; session: string; copy: boolean };

/** Why a command was copied rather than opened: no terminal, no safe line, or the person asked for it (Copy). */
export type CopyReason = 'noTerminal' | 'noSafeLine' | 'asked';

/** What opening the terminal came to. */
export type TerminalOutcome =
  | { outcome: 'opened'; via: string; revoked: boolean | null }
  | { outcome: 'copied'; reason: CopyReason; revoked: boolean | null };

export interface ProfileOpened {
  path: string;
  created: boolean;
}

export interface AppSettings {
  folders: FolderOverrides;
  resolved: Folders;
  /** `<data>/launch/core`, as the resolved data folder names it: the program every call starts. */
  launcher: string;
  /** Why the app would not run it — it is not there, or it is on a share or open to other users — or null. */
  launcherProblem: string | null;
  /** Whether the app starts at login, or null when macOS did not answer in time. */
  loginItem: boolean | null;
  loginItemAvailable: boolean;
}

export interface DeepLinkTarget {
  approvalId: string;
}

export type UpdaterStatus = 'off' | 'idle' | 'checking' | 'available' | 'none' | 'downloading' | 'ready' | 'error';

export interface UpdaterState {
  on: boolean;
  status: UpdaterStatus;
  version: string | null;
  message: string | null;
}

/** Where the event service the app runs stands (`event_service.rs`, `EventServiceStatus`). */
export type EventServiceStatus = 'unavailable' | 'stopped' | 'starting' | 'running' | 'stopping' | 'gaveUp';

/** Whether the service the app starts may read WhatsApp's database (D6): only asked when a WhatsApp account exists. */
export type FullDiskAccess = 'granted' | 'missing' | 'not-needed';

/** The event service as the app runs it (D2, D4, D5, D6, P1), from its supervisor. */
export interface EventServiceState {
  /** False on Windows, where the service does not run (B1-G). */
  available: boolean;
  /** The switch: whether the person wants it running. */
  wanted: boolean;
  status: EventServiceStatus;
  /** Who started the one running: the app, or a terminal (an adopted one). */
  startedBy: 'app' | 'terminal' | null;
  /** When the running one started, as an ISO time. */
  since: string | null;
  /** The running one's version, from the launcher's `.current` when it started. */
  version: string | null;
  /** The version installed now, when it differs from the running one's. */
  newerVersion: string | null;
  restarts: number;
  lastRestartAt: string | null;
  /** When a clean stop the app did not ask for turned the switch off (D4). */
  stoppedFromOutsideAt: string | null;
  /** The last lines of the service's log, only when the app gave up restarting it. */
  logTail: string[];
  /** Whether the first automatic start waits for the person's answer (P1). */
  firstStartQuestion: boolean;
  fullDiskAccess: FullDiskAccess;
  /** Asked to stop, twice, and still running: the app sends it no signal (the owner, 2026-11-28). */
  didNotStop: boolean;
}

/**
 * Which build of the app this is (0.32.0, `build_info.rs`): a release, or the local test build, whose identifier ends
 * in `.test`. `commit` (the short commit, then the branch pointing at it, if one does) and `builtAt` (an ISO time) are
 * what `local-test-release.sh` compiled in, and null in any other build.
 */
export interface AppBuild {
  identifier: string;
  isTest: boolean;
  /** A dev build (0.37 round 4): the release's identifier, on the real installation, from a commit compiled in. */
  isDev: boolean;
  commit: string | null;
  builtAt: string | null;
}

/** The events Rust emits to the window, and what each carries. */
export interface AppEvents {
  'deep-link': DeepLinkTarget;
  'window-visibility': { visible: boolean };
  updater: UpdaterState;
  'data-changed': null;
  /** The event service's state, whenever it changes. */
  'event-service:changed': EventServiceState;
  /** Quit was pressed, and the window is asked whether to keep the event service running (P3). */
  'quit-requested': null;
  /** A profile was dropped on its small window (workspaces design WS37): its path, and never its contents. */
  'profile-file-dropped': { path: string };
  /** What landed on the small window can't be taken, and why, in words to show. */
  'profile-file-refused': { reason: string };
}

/** A workflow's kept box positions, by box id (0.36.0, `positions.rs`): a step's id, or the gate's (`gate:keep` …). */
export type WorkflowPositions = Record<string, { x: number; y: number }>;

/**
 * Which way the graph reads, and so which of a workflow's kept places are meant (`positions.rs`'s `Direction`): top
 * to bottom, or left to right. Each keeps its own, as a box placed for a flow read across sits wrong in one read down.
 */
export type WorkflowDirection = 'down' | 'right';

/**
 * The person's five acts that are their own commands on a Mac (0.37.0, DA18 part 2), named as Rust's allow-list names
 * them: binding a lane, turning Laya on, Try again on a delivery that gave up, Start sessions on, and Release on a
 * started session's held summary. Never a `cli` call.
 */
export type PersonAct =
  | { kind: 'laneBind'; lane: string; window: string }
  | { kind: 'layaSetup' }
  | { kind: 'eventsDeliveryResend'; deliveryId: string }
  | { kind: 'integrationSessionsOn' }
  | { kind: 'eventsSessionSummary'; answer: 'release'; runId: string; stepId: string };

/** The thirty-eight commands — `ai_sign_in` behind two — one method each, named in camelCase, and a way to hear the app's events. */
export interface Bridge {
  installation(): Promise<Installation>;
  cli(call: Call): Promise<CliResult>;
  /**
   * Runs a streaming call (0.37.0 round 3 §1.11): each line the CLI writes before its result reaches `onFrame` as it
   * comes, parsed; the promise settles with the result as `cli`'s does. `id` names the call for `cliStreamCancel`.
   */
  cliStream(call: StreamCall, onFrame: (frame: unknown) => void): { id: string; result: Promise<CliResult> };
  /** Ends a streaming call: Stop. A call that already ended is no error. */
  cliStreamCancel(id: string): Promise<void>;
  openInTerminal(command: TerminalCommand): Promise<TerminalOutcome>;
  /**
   * Revokes the pending approval of one of the app's own previews, when it is cancelled or left behind: only one Rust
   * recorded for a change the app prepared. Core's answer comes back as it is.
   */
  revokePreview(approvalId: string): Promise<CliResult>;
  copyText(text: string): Promise<void>;
  openLink(url: string): Promise<void>;
  /**
   * Asks Claude Stream to add `folders` to its working folders (discover-projects design 2026-11-18 §7.2, §7.3, and its
   * security reviews): one to twenty whole absolute folders, each one the app's latest `eventsProjectFolder` read found
   * outside, and none the home folder or one holding it. Rust puts in the ticket `integrationFoldersTicket` just made,
   * which it kept and takes once, and opens Claude Stream's own link on a Mac in that Claude Stream, by its bundle id.
   * Claude Stream asks the person in its own dialog; nothing here learns the answer but a read again.
   */
  openWorkingFoldersLink(folders: readonly string[]): Promise<void>;
  /**
   * Open its folder (0.37.0): reveals a folder in Finder, on a Mac only, and only one a read of this app gave — a
   * session's in the activity log, or a project's — as that read gave it. Rust refuses any other path.
   */
  revealFolder(folder: string): Promise<void>;
  openProfile(target: { account?: string; conversation?: string }): Promise<ProfileOpened>;
  getSettings(): Promise<AppSettings>;
  setFolders(folders: FolderOverrides): Promise<AppSettings>;
  setLoginItem(on: boolean): Promise<AppSettings>;
  updaterState(): Promise<UpdaterState>;
  checkForUpdates(): Promise<UpdaterState>;
  installUpdate(): Promise<void>;
  takeDeepLink(): Promise<DeepLinkTarget | null>;
  eventServiceState(): Promise<EventServiceState>;
  /**
   * The switch: on starts the service (or adopts a running one), off stops it through the events CLI's stop. Each
   * answers at once, with what the supervisor recorded: on is `starting` until the watchdog has it running.
   */
  setEventService(on: boolean): Promise<EventServiceState>;
  /** Try again, after the app gave up restarting it. */
  eventServiceRetry(): Promise<EventServiceState>;
  /** Restart it on the version installed now. */
  restartEventService(): Promise<EventServiceState>;
  answerFirstStart(start: boolean): Promise<EventServiceState>;
  /** Opens System Settings at Full Disk Access. */
  openFullDiskAccess(): Promise<void>;
  /** The answer to the quit question; the app then quits. */
  answerQuit(keep: boolean, remember: boolean): Promise<void>;
  /**
   * Stores an AI provider's key (0.32.0), or Linear's (0.33.0): Rust hands it to the events CLI's `provider key set` on
   * stdin, never in argv, and keeps it only for that call. The window clears its field once this is called, and never
   * keeps the key.
   */
  providerKeySet(provider: KeyProvider, key: string): Promise<CliResult>;
  /**
   * Runs a Linear connection's check, add or new key (workspaces design WS25), with the person's key on the CLI's stdin as
   * `providerKeySet` hands one, and never in a call's words. The window reads the key from its field, and never keeps it.
   */
  linearKeyCall(call: LinearKeyCall, key: string): Promise<CliResult>;
  /**
   * A subscriber's or target's secret in the app (0.37.0, screens rework §8, `event_secret`): a token or signing secret
   * made, which comes back once as `shownOnce` for the one sheet that shows it; or a secret address set, which Rust hands
   * to the CLI on stdin, and never in its words. On a Mac only. The window reads an address from its field once and
   * empties it, and never keeps either.
   */
  eventSecret(secret: EventSecretRequest, address?: string): Promise<CliResult>;
  /**
   * The person's three other acts in the app on a Mac (0.37.0, DA18 part 2), each its own command and never a `cli` call:
   * Rust asks macOS for the device's owner first, with words it builds from the checked arguments, and runs the events
   * CLI only on its yes. Declined, or with no way to ask, nothing runs: `APP_NOT_CONFIRMED` or `APP_OWNER_UNAVAILABLE`.
   * Binding a lane hands the CLI the lane's name on stdin from Rust's own argument (routing design B1's note); Laya is
   * turned on through judge setup's path (`judge setup laya`); Try again sends a webhook delivery that gave up once more.
   */
  laneBind(lane: string, window: string): Promise<CliResult>;
  /**
   * A Slack own app's client secret or a Resend key typed in Add an account (0.37.0, DA18): the channel's own call that
   * reads it on stdin, with the secret beside it and never in its words. On a Mac only; the window reads the secret from
   * its field once, empties it, and keeps no copy. A change that comes back waiting leaves the secret in Rust, bound to
   * that approval for ten minutes at most; its answer (`appApproval`) comes with `null`, and takes it. Rust refuses an
   * answer with `null` once the key is no longer held, and the person types it again.
   */
  channelSecretCall(call: ChannelSecretCall, secret: string | null): Promise<CliResult>;
  layaSetup(): Promise<CliResult>;
  deliveryResend(deliveryId: string): Promise<CliResult>;
  /** Start sessions on (native sessions design §7.9): the person's act, as Laya's is. */
  sessionsOn(): Promise<CliResult>;
  /**
   * Release on a started session's held summary (native sessions design 2026-11-21 §5.3): `session summary release <run>
   * <step>`, the person's act, after macOS confirms the device's owner.
   */
  summaryRelease(runId: string, stepId: string): Promise<CliResult>;
  /** Which build this is: a release, or the local test build (0.32.0). */
  appBuild(): Promise<AppBuild>;
  /**
   * Where the designer kept a workflow's boxes for the graph read `direction` (0.36.0, workflows design W20; per
   * direction since the owner's word of 2026-11-04): the app's own, in its settings folder, never part of what is
   * approved and never sent to the event service. None kept is `{}`.
   */
  workflowPositions(ruleId: string, direction: WorkflowDirection): Promise<WorkflowPositions>;
  /**
   * Keeps where a workflow's boxes are for the graph read `direction`; `{}` forgets them. The other direction's are left
   * as they are. A box's place changes no workflow's bytes.
   */
  setWorkflowPositions(ruleId: string, direction: WorkflowDirection, positions: WorkflowPositions): Promise<void>;
  /** Choose file… (workspaces design WS37): a native dialog from Rust, and the path picked; null when nothing was. */
  pickProfileFile(): Promise<string | null>;
  /** Opens the small window a profile is dragged into; what lands there comes back as `profile-file-dropped`. */
  openProfileDrop(): Promise<void>;
  /** Choose folder… (workspaces design WS38): the same native dialog in its folder mode, and the path; null for none. */
  pickFolder(): Promise<string | null>;
  /**
   * The folder Agent Comms makes and keeps for a project with none of its own (the owner, 2026-11-14; WS38's addendum):
   * `~/Agent Comms/Projects/<projectId>`, made where it isn't there, and its real path. Rust checks the id and follows no
   * link on the way.
   */
  projectHomeFolder(projectId: string): Promise<string>;
  /**
   * Claude's or Codex's sign-in in the background (screens rework §9, DA17, `ai_sign_in.rs`): the program's own sign-in,
   * which opens the browser, run with no terminal and waited for (up to twenty minutes), under the id given back for
   * `aiSignInStop`. The outcome is closed words; read the account's status again (`eventsAiList`) to say whether it is
   * signed in. On macOS only, and refused in the test build.
   */
  aiSignIn(account: SubscriptionId): { id: string; outcome: Promise<AiSignInOutcome> };
  /**
   * Ends the sign-in `aiSignIn` named `id` (Cancel, or leaving the screen): at its next look, or, when it has not started
   * yet, before it starts. On macOS only.
   */
  aiSignInStop(id: string): Promise<void>;
  /**
   * First run's Install, step 1 (screens rework §9; `installer.rs`): the app runs core's `install` through npx, its one
   * fixed command built in Rust, and each step it reaches comes to `onProgress`. Nothing of the command comes from here:
   * only the run's id. On macOS only, never in the test build, and never where core is installed already.
   */
  installTools(onProgress: (progress: InstallProgress) => void): { id: string; outcome: Promise<InstallOutcome> };
  /** Ends the install `installTools` named `id` (Stop): its whole process group. */
  installToolsStop(id: string): Promise<void>;
  /** Calls `handler` with each `event`'s payload until the returned function is called. */
  on<E extends keyof AppEvents>(event: E, handler: (payload: AppEvents[E]) => void): Promise<() => void>;
}

/**
 * The answers, by kind, to a change the app prepared, beside those that carry `appApproval` (Rust's
 * `answers_app_approval`): the person's press in the app, which on a Mac is answered only as a set (`approval_set.rs`).
 * An event service activation the app prepared — a workflow's, watching switched on, a subscription — is one too
 * (0.37.0): Rust names it in its prompt from the call that prepared it.
 */
const APPROVED_KINDS: ReadonlySet<Call['kind']> = new Set<Call['kind']>([
  'mcpInstallApproved',
  'updateApproved',
  'updateLevelApproved',
  'updateRollbackApproved',
  'updateBackgroundJobApproved',
  'behaviourAllowApproved',
  'behaviourClearApproved',
  'labelStyleApproved',
  'accountRemoveApproved',
  'eventsRuleApprove',
  'eventsCollectionApprove',
  'eventsSubscriberApprove',
]);

/** Whether `call` answers, in the app, an approval the app prepared for a change. */
export function answersApproval(call: Call): boolean {
  const carried = (call as { appApproval?: unknown }).appApproval;
  return typeof carried === 'string' || APPROVED_KINDS.has(call.kind);
}

/**
 * A set of one's answer, as the one call it answered would have come back (security review of the set call, MED: on a
 * Mac Rust answers no change alone, so each goes as a set of one, behind its own prompt): applied, with what it said;
 * refused, with why — `APP_SET_TOO_LONG` where its words don't fit one prompt, and the terminal is offered.
 */
export function aloneResult(result: CliResult): CliResult {
  if (result.status !== 'ok') return result;
  const data = (typeof result.data === 'object' && result.data !== null ? result.data : {}) as {
    answered?: unknown;
    results?: unknown;
    failed?: { code?: unknown; message?: unknown; hint?: unknown } | null;
  };
  const failed = data.failed;
  if (failed !== null && failed !== undefined) {
    return {
      status: 'failed',
      exit: -1,
      code: typeof failed.code === 'string' ? failed.code : 'APP_REFUSED',
      message: typeof failed.message === 'string' ? failed.message : 'it was not applied',
      hint: typeof failed.hint === 'string' ? failed.hint : null,
    };
  }
  if (data.answered === 1 && Array.isArray(data.results))
    return { status: 'ok', exit: 0, data: data.results[0] ?? null };
  return {
    status: 'failed',
    exit: -1,
    code: 'APP_UNREADABLE_OUTPUT',
    message: 'its answer could not be read',
    hint: null,
  };
}

/** The bridge to the app's Rust side. Arguments are named as each command's Rust parameters are. */
export const tauriBridge: Bridge = {
  installation: () => invoke('installation'),
  // On a Mac an answer to a change the app prepared goes as a set of one, so macOS asks for the person first, naming
  // it in core's words; Rust refuses it alone there. Elsewhere it goes as it is, and core offers the terminal.
  cli: async (call) =>
    isMac() && call.kind !== 'approvalSetAnswer' && answersApproval(call)
      ? aloneResult(await invoke<CliResult>('cli', { call: { kind: 'approvalSetAnswer', answers: [call] } }))
      : invoke('cli', { call }),
  cliStream: (call, onFrame) => {
    const id = crypto.randomUUID();
    const channel = new Channel<unknown>();
    channel.onmessage = onFrame;
    return { id, result: invoke('cli_stream', { call, streamId: id, onFrame: channel }) };
  },
  cliStreamCancel: (id) => invoke('cli_stream_cancel', { streamId: id }),
  openInTerminal: (command) => invoke('open_in_terminal', { command }),
  revokePreview: (approvalId) => invoke('revoke_preview', { approvalId }),
  copyText: (text) => invoke('copy_text', { text }),
  openLink: (url) => invoke('open_link', { url }),
  openWorkingFoldersLink: (folders) => invoke('open_working_folders_link', { folders }),
  revealFolder: (folder) => invoke('reveal_folder', { folder }),
  openProfile: ({ account, conversation }) =>
    invoke('open_profile', { account: account ?? null, conversation: conversation ?? null }),
  getSettings: () => invoke('get_settings'),
  setFolders: (folders) => invoke('set_folders', { folders }),
  setLoginItem: (on) => invoke('set_login_item', { on }),
  updaterState: () => invoke('updater_state'),
  checkForUpdates: () => invoke('check_for_updates'),
  installUpdate: () => invoke('install_update'),
  takeDeepLink: () => invoke('take_deep_link'),
  eventServiceState: () => invoke('event_service_state'),
  setEventService: (on) => invoke('set_event_service', { on }),
  eventServiceRetry: () => invoke('event_service_retry'),
  restartEventService: () => invoke('restart_event_service'),
  answerFirstStart: (start) => invoke('answer_first_start', { start }),
  openFullDiskAccess: () => invoke('open_full_disk_access'),
  answerQuit: (keep, remember) => invoke('answer_quit', { keep, remember }),
  providerKeySet: (provider, key) => invoke('provider_key_set', { provider, key }),
  linearKeyCall: (call, key) => invoke('linear_key_call', { call, key }),
  eventSecret: (secret, address) => invoke('event_secret', { secret, address: address ?? null }),
  laneBind: (lane, window) => invoke('lane_bind', { lane, window }),
  channelSecretCall: (call, secret) => invoke('channel_secret_call', { call, secret }),
  layaSetup: () => invoke('laya_setup'),
  deliveryResend: (deliveryId) => invoke('delivery_resend', { deliveryId }),
  sessionsOn: () => invoke('sessions_on'),
  summaryRelease: (runId, stepId) => invoke('summary_release', { runId, stepId }),
  appBuild: () => invoke('app_build'),
  workflowPositions: (ruleId, direction) => invoke('workflow_positions', { ruleId, direction }),
  setWorkflowPositions: (ruleId, direction, positions) =>
    invoke('set_workflow_positions', { ruleId, direction, positions }),
  pickProfileFile: () => invoke('pick_profile_file'),
  openProfileDrop: () => invoke('open_profile_drop'),
  pickFolder: () => invoke('pick_folder'),
  projectHomeFolder: (projectId) => invoke('project_home_folder', { projectId }),
  aiSignIn: (account) => {
    const id = crypto.randomUUID();
    return { id, outcome: invoke('ai_sign_in', { account, id, stop: false }) };
  },
  installTools: (onProgress) => {
    const id = crypto.randomUUID();
    const channel = new Channel<InstallProgress>();
    channel.onmessage = onProgress;
    return { id, outcome: invoke('install_tools', { id, stop: false, onProgress: channel }) };
  },
  installToolsStop: async (id) => {
    await invoke('install_tools', { id, stop: true, onProgress: new Channel<InstallProgress>() });
  },
  // The account is the command's word; a stop is found by its id alone.
  aiSignInStop: async (id) => {
    await invoke('ai_sign_in', { account: 'claude', id, stop: true });
  },
  on: (event, handler) => listen(event, (message) => handler(message.payload as never)),
};

/** The acts a rule allows, as the CLI takes them: a comma list, or `none` when the list is empty. */
export function formatActs(acts: readonly string[]): string {
  return acts.length === 0 ? 'none' : acts.join(',');
}

/** A rejected command's error, as text for a person: the app's own `AppError`, or whatever the invoke threw. */
export function errorMessage(error: unknown): string {
  if (typeof error === 'object' && error !== null && typeof (error as { message?: unknown }).message === 'string') {
    return (error as { message: string }).message;
  }
  return String(error);
}
