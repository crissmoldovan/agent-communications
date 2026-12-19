import { EventControlClient } from '../control/client.ts';
import type { PersonSetupOrigin } from '../domain/judge-setup.ts';
import type { PeopleMatchRequest, PeopleMatchResult } from '../domain/people-match.ts';

type Options = { readonly stateDir?: string | undefined };

/**
 * People match (discover people design 2026-11-20 §6): which of the rows Discover people found are probably one person,
 * asked of the workspace's Analyse account, or the one picked under Run on, with no tools. It is sent row ids, names,
 * handle words and counts, and answers groups of row ids with a closed reason and a confidence; nothing is joined until
 * the person says so. The person's own, at a terminal or in the app: the CLI refuses it inside an MCP server's process
 * and an agent's shell, and no MCP tool reaches it, since no agent may decide who is who.
 */
export async function peopleMatch(
  request: PeopleMatchRequest,
  options: Options & {
    /** The person's origin, as the CLI checked it: the owner takes people match from nobody else. */
    readonly origin?: PersonSetupOrigin | undefined;
  } = {},
): Promise<PeopleMatchResult> {
  return (await new EventControlClient({
    stateDir: options.stateDir,
    ...(options.origin === undefined ? {} : { clientName: options.origin }),
  }).request('people-match', {
    workspace: request.workspace,
    ...(request.provider === undefined ? {} : { provider: request.provider }),
    rows: request.rows,
    apart: request.apart,
  })) as PeopleMatchResult;
}
