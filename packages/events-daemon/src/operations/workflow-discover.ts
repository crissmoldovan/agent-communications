import { EventControlClient } from '../control/client.ts';
import { MAX_CONTROL_FRAME_BYTES } from '../control/protocol.ts';
import type { PersonSetupOrigin } from '../domain/judge-setup.ts';
import type { WorkflowDiscoverRequest, WorkflowDiscoverResult } from '../domain/workflow-discover.ts';
import type { WorkflowWriteupRequest, WorkflowWriteupResult } from '../domain/workflow-discover-writeup.ts';

type Options = {
  readonly stateDir?: string | undefined;
  /** The person's origin, as the CLI checked it: the owner takes Discover workflows from nobody else. */
  readonly origin?: PersonSetupOrigin | undefined;
};

/** Room in a control frame for what travels beside the request: its version, id, operation and the session's words. */
const FRAME_ROOM_BYTES = 2048;

function client(options: Options): EventControlClient {
  return new EventControlClient({
    stateDir: options.stateDir,
    ...(options.origin === undefined ? {} : { clientName: options.origin }),
  });
}

/**
 * Discover workflows (discover workflows design 2026-11-22 §5): what came again and again in one group the app read — a
 * Slack conversation, a mail correspondent, or a conversation only past sessions saw — asked of the workspace's Analyse
 * account, or the one picked under Run on, with no tools. It is sent opaque ids, the group's, items' and facts' names
 * and texts inside one envelope, this workspace's workflows and the group's kept findings; it answers at most three
 * findings, each with its fingerprint, its texts enveloped and where it is kept (kept findings design 2026-11-23 §5), and
 * makes no workflow. Each item's ref is kept with it and never sent. The person's own, at a terminal or in the app: the CLI refuses
 * it inside an MCP server's process and an agent's shell, and no MCP tool reaches it, since it sends the person's own
 * messages to an AI account.
 */
export async function workflowDiscover(
  request: WorkflowDiscoverRequest,
  options: Options = {},
): Promise<WorkflowDiscoverResult> {
  const args = {
    workspace: request.workspace,
    ...(request.provider === undefined ? {} : { provider: request.provider }),
    group: request.group,
    authors: request.authors,
    items: request.items,
    facts: request.facts,
  };
  // A group too big for one control frame is a limit, as one too big for the model is: the app asks again with fewer
  // items, and nothing is sent.
  if (Buffer.byteLength(JSON.stringify(args)) > MAX_CONTROL_FRAME_BYTES - FRAME_ROOM_BYTES)
    return { kind: 'failed', code: 'LIMIT' };
  return (await client(options).request('workflow-discover', args)) as WorkflowDiscoverResult;
}

/**
 * The write-up of one finding (discover hand-over design 2026-11-22 §4): what was seen, asked of the AI that found it —
 * or the workspace's Analyse account — over that finding's own items and facts, with no tools. It is sent opaque ids and
 * the finding's, group's, items' and facts' names and texts inside one envelope; it answers seven parts of short lines,
 * each counted by the event service from the ids it sent, and the examples, every text enveloped, and makes nothing. The
 * person's own, as Discover is: the CLI refuses it inside an MCP server's process and an agent's shell, and no MCP tool
 * reaches it. A request too big for one control frame is a limit, and nothing is sent.
 */
export async function workflowDiscoverWriteup(
  request: WorkflowWriteupRequest,
  options: Options = {},
): Promise<WorkflowWriteupResult> {
  const args = {
    workspace: request.workspace,
    ...(request.provider === undefined ? {} : { provider: request.provider }),
    finding: request.finding,
    group: request.group,
    authors: request.authors,
    items: request.items,
    facts: request.facts,
  };
  if (Buffer.byteLength(JSON.stringify(args)) > MAX_CONTROL_FRAME_BYTES - FRAME_ROOM_BYTES)
    return { kind: 'failed', code: 'LIMIT' };
  return (await client(options).request('workflow-discover-writeup', args)) as WorkflowWriteupResult;
}
