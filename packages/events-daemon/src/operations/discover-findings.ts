import { EventControlClient } from '../control/client.ts';
import type {
  KeptFindingChangeResult,
  KeptFindingMadeRequest,
  KeptFindingRequest,
  KeptFindingShowResult,
  KeptFindingsListRequest,
  KeptFindingsListResult,
  KeptFindingWriteupRequest,
  KeptFindingWriteupResult,
  WorkflowFindRequest,
  WorkflowFindResult,
} from '../domain/discover-findings.ts';
import type { PersonSetupOrigin } from '../domain/judge-setup.ts';

/*
 * Kept findings (kept findings design 2026-11-23 §6–§9, §12): what Discover workflows found and kept, sealed, in the event
 * service — listed, opened, written up, removed and restored, made into a workflow, and found by words or meaning beside
 * the workspace's workflows. Each is the person's own, at a terminal or in the app, as Discover is: the CLI refuses it
 * inside an MCP server's process and an agent's shell, the owner takes it only from the person's origin, and no MCP tool
 * reaches it, since a kept finding holds the person's own messages.
 */

type Options = {
  readonly stateDir?: string | undefined;
  /** The person's origin, as the CLI checked it: the owner takes kept findings from nobody else. */
  readonly origin?: PersonSetupOrigin | undefined;
};

function client(options: Options): EventControlClient {
  return new EventControlClient({
    stateDir: options.stateDir,
    ...(options.origin === undefined ? {} : { clientName: options.origin }),
  });
}

/** The workspace's kept findings, found most recently first; one made into a workflow carries it (design §9, §11). */
export async function workflowFindingsList(
  request: KeptFindingsListRequest,
  options: Options = {},
): Promise<KeptFindingsListResult> {
  return (await client(options).request('workflow-findings-list', {
    workspace: request.workspace,
  })) as KeptFindingsListResult;
}

/** One kept finding for its page, every text enveloped, and its mark cleared (design §8). */
export async function workflowFindingShow(
  request: KeptFindingRequest,
  options: Options = {},
): Promise<KeptFindingShowResult> {
  return (await client(options).request('workflow-finding-show', {
    workspace: request.workspace,
    id: request.id,
  })) as KeptFindingShowResult;
}

/** What was seen in a kept finding: the kept write-up, or one asked of the AI that found it and kept (design §8). */
export async function workflowFindingWriteup(
  request: KeptFindingWriteupRequest,
  options: Options = {},
): Promise<KeptFindingWriteupResult> {
  return (await client(options).request('workflow-finding-writeup', {
    workspace: request.workspace,
    id: request.id,
    ...(request.provider === undefined ? {} : { provider: request.provider }),
  })) as KeptFindingWriteupResult;
}

/** Not useful (design §6): hidden at once, gone for good 30 seconds later. */
export async function workflowFindingRemove(
  request: KeptFindingRequest,
  options: Options = {},
): Promise<KeptFindingChangeResult> {
  return (await client(options).request('workflow-finding-remove', {
    workspace: request.workspace,
    id: request.id,
  })) as KeptFindingChangeResult;
}

/** Undo of Not useful (design §6): brought back while it is still there. */
export async function workflowFindingRestore(
  request: KeptFindingRequest,
  options: Options = {},
): Promise<KeptFindingChangeResult> {
  return (await client(options).request('workflow-finding-restore', {
    workspace: request.workspace,
    id: request.id,
  })) as KeptFindingChangeResult;
}

/** Made into a workflow (design §9): it leaves the list's group and find, and stays for its examples. */
export async function workflowFindingMade(
  request: KeptFindingMadeRequest,
  options: Options = {},
): Promise<KeptFindingChangeResult> {
  return (await client(options).request('workflow-finding-made', {
    workspace: request.workspace,
    id: request.id,
    ruleId: request.ruleId,
  })) as KeptFindingChangeResult;
}

/** Find (design §7): the workspace's workflows and kept findings, closest first, by words or meaning on this Mac. */
export async function workflowFind(request: WorkflowFindRequest, options: Options = {}): Promise<WorkflowFindResult> {
  return (await client(options).request('workflow-find', {
    workspace: request.workspace,
    words: request.words,
  })) as WorkflowFindResult;
}
