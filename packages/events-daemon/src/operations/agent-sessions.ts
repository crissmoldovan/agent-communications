import { EventControlClient } from '../control/client.ts';
import type { PersonSetupOrigin } from '../domain/judge-setup.ts';
import type { LaneWindowIdentity } from '../domain/lanes.ts';
import type { AgentSessionsFoldersTicketV1, AgentSessionsIntegrationV1 } from '../runtime/agent-sessions.ts';
import type { SessionQueueDropResultV1, SessionQueueListResultV1 } from '../runtime/session-queue.ts';
import type {
  RelaySessionEventsResultV1,
  RelaySessionShowResultV1,
  RelaySessionsListResultV1,
} from '../runtime/session-reads.ts';

/*
 * Agent sessions through claude-stream (0.33.0 design §3.5). Where Agent Comms finds the person's relay is the
 * person's: `integration show agent-sessions` (with Linear's, in `integrations.ts`) and `integration set agent-sessions`
 * run from the app or their terminal, the CLI refuses
 * the event service's MCP server and an agent's shell first, and no MCP tool reads or sets it. The busy queue is the
 * person's to read and drop from; over MCP the event service's server passes the window it runs in as `caller`, and a
 * bound window sees only its own lane's items (routing B4).
 */

interface Options {
  readonly stateDir?: string | undefined;
  /** The agent window asking, as the event service's MCP server works it out; absent for the person. */
  readonly caller?: LaneWindowIdentity | undefined;
}

/** The settings of `integration set agent-sessions`; each one given replaces its setting. */
export interface AgentSessionsSettingsArgs {
  readonly relayHome?: string | undefined;
  readonly relayPort?: number | 'default' | undefined;
  readonly allowFolders?: readonly string[] | undefined;
  readonly removeFolders?: readonly string[] | undefined;
}

/** Sets where the relay is, or a folder a file part may be read from: the person's own, from their origin only. */
export async function integrationSet(
  integration: string,
  settings: AgentSessionsSettingsArgs,
  options: Options & { readonly origin: PersonSetupOrigin },
): Promise<AgentSessionsIntegrationV1> {
  const args = Object.fromEntries(Object.entries(settings).filter(([, value]) => value !== undefined));
  return (await new EventControlClient({ stateDir: options.stateDir, clientName: options.origin }).request(
    'integration-set',
    { integration, ...args },
  )) as AgentSessionsIntegrationV1;
}

/**
 * A single-use ticket for Claude Stream's add-working-folders link (discover projects design §7.3), with the link itself:
 * the person's, from their origin only. The ticket is in the result alone.
 */
export async function integrationFoldersTicket(
  integration: string,
  options: Options & { readonly origin: PersonSetupOrigin },
): Promise<AgentSessionsFoldersTicketV1> {
  return (await new EventControlClient({ stateDir: options.stateDir, clientName: options.origin }).request(
    'integration-folders-ticket',
    { integration },
  )) as AgentSessionsFoldersTicketV1;
}

/** The items waiting for a busy session: every one for the person, a bound window's own lane's for a window. */
export async function sessionQueueList(options: Options = {}): Promise<SessionQueueListResultV1> {
  return (await new EventControlClient({ stateDir: options.stateDir }).request(
    'session-queue-list',
    options.caller === undefined ? {} : { caller: options.caller },
  )) as SessionQueueListResultV1;
}

/** Drops a waiting item: its delivery is cancelled and its sealed record purged — the person's, at once. */
export async function sessionQueueDrop(deliveryId: string, options: Options = {}): Promise<SessionQueueDropResultV1> {
  return (await new EventControlClient({ stateDir: options.stateDir }).request('session-queue-drop', {
    deliveryId,
  })) as SessionQueueDropResultV1;
}

/*
 * Active work's session reads (screens rework design 2026-11-16 §10): the person's agent sessions in their claude-stream
 * relay, one session's snapshot, and its latest turn's last activities — asked of the event service, which reads the
 * relay with its own client and answers for the screen only, storing nothing. Each is the person's, from the app or their
 * terminal: the CLI refuses the event service's MCP server and an agent's shell first, the owner takes them only from the
 * person's origin, and no MCP tool calls any of them, so no agent reads another session's activity through them.
 */

/** Who is asking, as the CLI found it: the terminal, or the app. */
interface PersonOptions {
  readonly stateDir?: string | undefined;
  readonly origin: PersonSetupOrigin;
}

function personClient(options: PersonOptions): EventControlClient {
  return new EventControlClient({ stateDir: options.stateDir, clientName: options.origin });
}

/** The relay's sessions, newest first, or why there are none to show. */
export async function relaySessionsList(options: PersonOptions): Promise<RelaySessionsListResultV1> {
  return (await personClient(options).request('relay-sessions-list', {})) as RelaySessionsListResultV1;
}

/** One relay session's snapshot: how it stands, its newest turns, and how many of its requests wait for the person. */
export async function relaySessionShow(session: string, options: PersonOptions): Promise<RelaySessionShowResultV1> {
  return (await personClient(options).request('relay-session-show', { session })) as RelaySessionShowResultV1;
}

/** One relay session as it stands, and its latest turn's last activities, every text enveloped. */
export async function relaySessionEvents(session: string, options: PersonOptions): Promise<RelaySessionEventsResultV1> {
  return (await personClient(options).request('relay-session-events', { session })) as RelaySessionEventsResultV1;
}
