/**
 * The fixed reads the screens open with most, in one place, so the screen that makes one and the preloading that makes
 * it ahead (`preload.ts`) make the very same call, and so meet in the readings the screens keep (`readKept`).
 */
import type { AccountsProduct, Call } from './ipc.ts';

/** The event service's own version: read once by the shared reads, which every screen that gates on it uses. */
export const EVENTS_VERSION_READ: Call = { kind: 'version', product: 'events-daemon' };
/** AI accounts, as `ai list` says them: Workspace's AI part and AI accounts. */
export const AI_LIST: Call = { kind: 'eventsAiList' };
/** The judges: Judges, a workflow's editor. */
export const JUDGES_LIST: Call = { kind: 'judgesList' };
/** The judge kinds: Judges. */
export const JUDGE_KINDS_LIST: Call = { kind: 'judgeKindsList' };
/** Linear's connections with their teams: Linear, and a workspace's Linear part. */
export const LINEAR_CONNECTIONS: Call = { kind: 'eventsLinearList', teams: true };
/** Workflows, their deliveries and runs: Workflows, Deliveries. */
export const RULES_LIST: Call = { kind: 'eventsRules' };
export const DELIVERIES_LIST: Call = { kind: 'eventsDeliveries' };
export const RUNS_LIST: Call = { kind: 'eventsRunsList' };
/** The queue's open items: Queue, Overview. */
export const QUEUE_OPEN_LIST: Call = { kind: 'queueList', state: 'open', limit: 200 };
/** The names the person gave accounts: everywhere an account is named. */
export const ACCOUNT_NAMES: Call = { kind: 'accountNames' };
/** The organisation profiles: All workspaces. */
export const ORG_LIST: Call = { kind: 'orgList' };
/** Who takes messages, and the standing approvals: Settings, Messages. */
export const TAKING_READ: Call = { kind: 'taking' };
export const STANDING_LIST: Call = { kind: 'standingList' };
/** The AI providers with a key: Judges' set-up. */
export const PROVIDER_LIST: Call = { kind: 'providerList' };

/** One channel's accounts: Workspace's accounts, and everywhere an account is named. */
export function accountsRead(product: AccountsProduct): Call {
  return { kind: 'accounts', product };
}

/** How far back Messages reads: the last 30 days, the activity log's default retention. */
export const MESSAGES_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/** How many events one page of Messages reads: the event service's default. */
export const MESSAGES_LIMIT = 100;

/** The most events one `messages list` reads (`allowlist.rs`, `MESSAGES_LIMIT_MAX`): People's Waiting for you. */
export const MESSAGES_LIMIT_MAX = 500;

/** How many days Search keeps until its status says: Activity's 30 (`search.ts`, `retentionDays`). */
export const SEARCH_DAYS = 30;

/**
 * The event service's newest `limit` messages since `since`: Messages' first page, Not taken's, People's Waiting for you.
 * A window read, kept by the day it starts (`keptKey`).
 */
export function messagesRead(since: number, limit: number): Call {
  return { kind: 'eventsMessagesList', since, limit };
}

/** What agents did since `since`, by message: Messages, People's Waiting for you. A window read, as `messagesRead`. */
export function activityRead(since: number): Call {
  return { kind: 'activityItems', since };
}

/** Core's takes over their own 30 days: Messages, Not taken, a story's Who has it. */
export const TAKES_LIST: Call = { kind: 'takesList', since: '30d' };

/** What Search on this Mac keeps, and the people its messages are from: People, Ask, Settings → Search on this Mac. */
export const SEARCH_STATUS: Call = { kind: 'searchStatus' };
export const SEARCH_PEOPLE: Call = { kind: 'searchPeople' };
