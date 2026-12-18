import { EventControlClient } from '../control/client.ts';

type Options = { readonly stateDir?: string | undefined };

export async function targetsList(options: Options = {}): Promise<unknown> {
  return new EventControlClient({ stateDir: options.stateDir }).request('targets-list');
}

/**
 * A new target belongs to a workspace (workspaces design WS19): `tenant`, or the only one there is, and it is refused with
 * several. A dry-run target touches nothing, so it needs none. With `tenant` (WS26), a Linear target that names no
 * connection gets the workspace's one, and is refused when there are several or none. A target's workspace is a row beside
 * it, so its document and digest don't move.
 */
export async function addTarget(
  document: unknown,
  options: Options & { readonly tenant?: string | undefined } = {},
): Promise<unknown> {
  return new EventControlClient({ stateDir: options.stateDir }).request('target-add', {
    document,
    ...(options.tenant === undefined ? {} : { tenant: options.tenant }),
  });
}

export async function updateTarget(document: unknown, options: Options = {}): Promise<unknown> {
  return new EventControlClient({ stateDir: options.stateDir }).request('target-update', { document });
}

export async function removeTarget(targetId: string, options: Options = {}): Promise<unknown> {
  return new EventControlClient({ stateDir: options.stateDir }).request('target-remove', { targetId });
}
