import { EventControlClient } from '../control/client.ts';
import type { PersonSetupOrigin } from '../domain/judge-setup.ts';
import type { IntegrationShowResultV1 } from '../runtime/linear-integration.ts';
import type { AgentSessionsShownV1 } from '../runtime/native-programs.ts';

type Options = { readonly stateDir?: string | undefined };

/*
 * Settings → Integrations (0.33.0 design §3.4). `integration show linear` is the person's read, at a terminal or in the
 * app: the CLI refuses it inside an MCP server's process, and no MCP tool calls it. With a team, it also lists the
 * labels an issue in that team can carry.
 */

/**
 * Whether a Linear key is kept, and the workspace and teams it sees — and, for `team`, its labels. Never the key. With
 * `connection` (workspaces design §12), the same for one Linear connection's key. For `agent-sessions` (0.33.0 design
 * §3.5): the folders a session may work in and where the person's claude-stream relay is; and for native sessions
 * (design 2026-11-21 §9.4, §10), the programs — Claude Code's version, sign-in and status, Codex not offered — Start
 * sessions, the limits of §7.7 and the turns started this hour.
 */
export async function integrationShow(
  integration: string,
  options: Options & {
    readonly team?: string | undefined;
    readonly connection?: string | undefined;
    /** Who the person is, for `--connection`, whose read uses that connection's key: the wire asks. */
    readonly origin?: PersonSetupOrigin | undefined;
  } = {},
): Promise<IntegrationShowResultV1 | AgentSessionsShownV1> {
  const client =
    options.origin === undefined
      ? new EventControlClient({ stateDir: options.stateDir })
      : new EventControlClient({ stateDir: options.stateDir, clientName: options.origin });
  return (await client.request('integration-show', {
    integration,
    ...(options.team === undefined ? {} : { team: options.team }),
    ...(options.connection === undefined ? {} : { connection: options.connection }),
  })) as IntegrationShowResultV1 | AgentSessionsShownV1;
}
