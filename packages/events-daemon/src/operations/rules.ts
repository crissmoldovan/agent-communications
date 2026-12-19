import { EventControlClient } from '../control/client.ts';
import type { LaneWindowIdentity } from '../domain/lanes.ts';

type Options = { readonly stateDir?: string | undefined };

/**
 * Every workflow's versions. A removed workflow is left out; with `removed` (0.37.0) it is listed too, and every row says
 * whether its workflow was removed.
 */
export async function rulesList(options: Options & { readonly removed?: boolean | undefined } = {}): Promise<unknown> {
  return new EventControlClient({ stateDir: options.stateDir }).request(
    'rules-list',
    options.removed === true ? { removed: true } : {},
  );
}

/**
 * Every version of one rule. `caller` is the agent window an MCP call comes from: a version with a lane target other
 * than that window's own comes without its `counts7d` (review of 0.32.0, finding 8). The CLI passes none.
 */
export async function ruleShow(
  ruleId: string,
  options: Options & {
    readonly caller?: LaneWindowIdentity | undefined;
    /** One version alone (0.36.0): the one a run of it draws its graph from. */
    readonly version?: number | undefined;
  } = {},
): Promise<unknown> {
  return new EventControlClient({ stateDir: options.stateDir }).request('rule-show', {
    ruleId,
    ...(options.version === undefined ? {} : { version: options.version }),
    ...(options.caller === undefined ? {} : { caller: options.caller }),
  });
}

export async function createRule(document: unknown, options: Options = {}): Promise<unknown> {
  return new EventControlClient({ stateDir: options.stateDir }).request('rule-create', { document });
}

export async function updateRule(document: unknown, options: Options = {}): Promise<unknown> {
  return new EventControlClient({ stateDir: options.stateDir }).request('rule-update', { document });
}

export async function enableRule(ruleId: string, version: number, options: Options = {}): Promise<unknown> {
  return new EventControlClient({ stateDir: options.stateDir }).request('rule-enable', { ruleId, version });
}

export async function disableRule(ruleId: string, options: Options = {}): Promise<unknown> {
  return new EventControlClient({ stateDir: options.stateDir }).request('rule-disable', { ruleId });
}

export async function removeRule(ruleId: string, options: Options = {}): Promise<unknown> {
  return new EventControlClient({ stateDir: options.stateDir }).request('rule-remove', { ruleId });
}
