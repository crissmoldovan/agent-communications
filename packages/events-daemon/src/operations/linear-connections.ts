import { linearAppSecret, openCore } from '@agentcomms/core';
import { EventControlClient } from '../control/client.ts';
import type { PersonSetupOrigin } from '../domain/judge-setup.ts';
import type { LinearConnectionSummaryV1, LinearConnectionV1 } from '../domain/linear-connections.ts';
import type { LinearConnectionCheckV1 } from '../runtime/linear-connections.ts';
import {
  type LinearAppCheckV1,
  type LinearConnectStartV1,
  linearNoApp,
  workspaceLinearApp,
} from '../runtime/linear-oauth.ts';
import type { LinearPeopleRequest, LinearPeopleResult } from '../runtime/linear-people.ts';

/*
 * Linear connections (design 2026-11-06-workspaces WS25, §12), at the terminal and in the app. The list is for anyone: id,
 * name, workspace and the Linear workspace's name, and never a team or a key. Everything else is the person's: the CLI
 * refuses an MCP server's process, an agent's shell and an unattested origin before it reaches these, the owner takes them
 * only from the person's origin, and no tool does. A key arrives as the person's hidden input or the app's stdin, never
 * argv, and leaves here only for the owner.
 */

type Options = { readonly stateDir?: string | undefined };
type AsPerson = Options & { readonly origin: PersonSetupOrigin };
type WithKey = AsPerson & { readonly hidden: string };

const asPerson = ({ stateDir, origin }: AsPerson) => new EventControlClient({ stateDir, clientName: origin });

/** Every connection on this Mac, in the words anyone may read. The person's own list adds each one's teams. */
export function linearConnectionsList(
  options: Options & { readonly teams?: boolean | undefined; readonly origin?: PersonSetupOrigin | undefined } = {},
): Promise<{ readonly connections: readonly LinearConnectionSummaryV1[] }> {
  const client =
    options.origin === undefined
      ? new EventControlClient({ stateDir: options.stateDir })
      : asPerson({ stateDir: options.stateDir, origin: options.origin });
  return client.request('linear-connections-list', options.teams === true ? { teams: true } : {}) as Promise<{
    readonly connections: readonly LinearConnectionSummaryV1[];
  }>;
}

/** `linear add --check`: what a key sees, and where it is connected if it is. It stores nothing. */
export function linearCheck(options: WithKey): Promise<LinearConnectionCheckV1> {
  return asPerson(options).request('linear-connection-check', {
    hidden: options.hidden,
  }) as Promise<LinearConnectionCheckV1>;
}

/**
 * Connects a Linear workspace in a workspace, with the teams workflows may use: with the person's key, or — approved in
 * Linear (design 2026-11-26-linear-app-connect D3) — with the approval `linear connect` started and who "you" are in
 * Linear, and no key at all.
 */
export function linearAdd(
  request: {
    readonly tenant: string;
    readonly name: string;
    readonly teamIds: readonly string[];
    readonly flowId?: string | undefined;
    readonly meId?: string | undefined;
  },
  options: AsPerson & { readonly hidden?: string | undefined },
): Promise<LinearConnectionV1> {
  const { flowId, meId, ...rest } = request;
  return asPerson(options).request(
    'linear-connection-add',
    flowId === undefined && meId === undefined ? { ...rest, hidden: options.hidden } : { ...rest, flowId, meId },
  ) as Promise<LinearConnectionV1>;
}

/** Approves an app connection again, with the approval `linear connect --again` started: its teams, name and workflows stay. */
export function linearApprove(
  request: { readonly id: string; readonly flowId: string },
  options: AsPerson,
): Promise<LinearConnectionV1> {
  return asPerson(options).request('linear-connection-approve', {
    id: request.id,
    flowId: request.flowId,
  }) as Promise<LinearConnectionV1>;
}

/** A new key for a connection, if it sees the same Linear workspace. */
export function linearKeySet(id: string, options: WithKey): Promise<LinearConnectionV1> {
  return asPerson(options).request('linear-connection-key', {
    id,
    hidden: options.hidden,
  }) as Promise<LinearConnectionV1>;
}

/** The teams workflows may use. Taking one out applies at once, and stops the workflows `linearUses` lists. */
export function linearTeams(
  request: { readonly id: string; readonly teamIds: readonly string[] },
  options: AsPerson,
): Promise<LinearConnectionV1> {
  return asPerson(options).request('linear-connection-teams', { ...request }) as Promise<LinearConnectionV1>;
}

/** Disconnects, at once: its key goes, and the workflows `linearUses` lists stop. */
export function linearRemove(id: string, options: AsPerson): Promise<{ readonly id: string; readonly removed: true }> {
  return asPerson(options).request('linear-connection-remove', { id }) as Promise<{
    readonly id: string;
    readonly removed: true;
  }>;
}

/** The active workflows that stop if this is disconnected, or with `teamIds` if those teams are taken out. */
export function linearUses(
  request: { readonly id: string; readonly teamIds?: readonly string[] | undefined },
  options: AsPerson,
): Promise<{ readonly id: string; readonly workflows: readonly { readonly ruleId: string }[] }> {
  return asPerson(options).request('linear-connection-uses', {
    id: request.id,
    ...(request.teamIds === undefined ? {} : { teamIds: request.teamIds }),
  }) as Promise<{ readonly id: string; readonly workflows: readonly { readonly ruleId: string }[] }>;
}

/**
 * Discover people (design 2026-11-20 §3, §9): one batch of who a connection's Linear workspace holds and its issues
 * name. The person's read alone: the owner takes it only from their origin, and no tool reaches it.
 */
export function linearPeople(request: LinearPeopleRequest, options: AsPerson): Promise<LinearPeopleResult> {
  return asPerson(options).request('linear-people', {
    connection: request.connection,
    since: request.since,
    ...(request.cursor === undefined ? {} : { cursor: request.cursor }),
  }) as Promise<LinearPeopleResult>;
}

/*
 * Connect Linear with the organisation's Linear app (design 2026-11-26-linear-app-connect D2, D7): the person's alone, at
 * their terminal or in the app, as `linear add` is. The client id and the port come from the workspace's organisation
 * profile, read here through core, and never from a flag; the event service reads the profile again before it listens.
 * So does the app's client secret, when the profile carries it: read from the person's own secret store, here in their
 * process, and handed to the event service in the request, never in argv, and never printed.
 */

type WithConfig = AsPerson & { readonly configDir?: string | undefined; readonly env?: NodeJS.ProcessEnv | undefined };

/** Starts an approval: Linear's approval page for the person's browser, and the flow's id to wait on. */
export async function linearConnectStart(
  request: { readonly tenant: string; readonly again?: string | undefined },
  options: WithConfig,
): Promise<LinearConnectStartV1> {
  const core = openCore({
    env: options.env ?? process.env,
    pathOverrides: {
      ...(options.stateDir === undefined ? {} : { stateDir: options.stateDir }),
      ...(options.configDir === undefined ? {} : { configDir: options.configDir }),
    },
  });
  const app = workspaceLinearApp(await core.config.load(), request.tenant);
  if (app === null) throw linearNoApp(request.tenant);
  const clientSecret = app.hasSecret ? await linearAppSecret(request.tenant, { core }) : null;
  return asPerson(options).request('linear-connect-start', {
    tenant: request.tenant,
    clientId: app.clientId,
    redirectPort: app.redirectPort,
    ...(request.again === undefined ? {} : { again: request.again }),
    ...(clientSecret === null ? {} : { clientSecret }),
  }) as Promise<LinearConnectStartV1>;
}

/** What the approval sees, once the person approved it in Linear: the workspace, its teams and people. Stores nothing. */
export function linearConnectWait(flowId: string, options: AsPerson): Promise<LinearAppCheckV1> {
  return asPerson(options).request('linear-connect-wait', { flowId }) as Promise<LinearAppCheckV1>;
}

/** Ends an approval: its listener closes, its port frees and its tokens go. */
export function linearConnectCancel(
  flowId: string,
  options: AsPerson,
): Promise<{ readonly flowId: string; readonly cancelled: true }> {
  return asPerson(options).request('linear-connect-cancel', { flowId }) as Promise<{
    readonly flowId: string;
    readonly cancelled: true;
  }>;
}
