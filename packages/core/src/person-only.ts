import { agentMarker } from './cli-runtime.ts';
import { type DesktopOrigin, sessionBoardMayNot } from './desktop-origin.ts';
import { CommsError } from './errors.ts';
import { MCP_SERVER_MARKER, mcpServerOf } from './mcp-marker.ts';

/**
 * Refuses, as exit 10, inside an MCP server's process and under an agent's marker: what only a person does, at a terminal
 * or in the app. `what` finishes "only a person can …". `hint` says what to do instead, and `agentHint` says it to a shell
 * an agent runs, when that differs.
 *
 * A speed bump against agents, not a boundary: a shell runs as the person, and code running as the person can do what the
 * person can. Kept out of `operations/`, because the parity check stands in for every function a surface imports from
 * there, and a guard stood in for refuses nothing.
 */
export function refusePersonOnly(env: NodeJS.ProcessEnv, what: string, hint: string, agentHint: string = hint): void {
  if (mcpServerOf(env) !== undefined) {
    throw new CommsError(
      'APPROVAL_REQUIRED',
      `only a person can ${what}, at a terminal or in the app — an MCP server's process cannot`,
      { hint, details: { reason: 'MCP_SERVER_PROCESS', marker: MCP_SERVER_MARKER } },
    );
  }
  const marker = agentMarker(env);
  if (marker !== null) {
    throw new CommsError('APPROVAL_REQUIRED', `only a person can ${what}, at a terminal or in the app, not an agent`, {
      hint: agentHint,
      details: { reason: 'AGENT_MARKER', marker },
    });
  }
}

/**
 * What the event service's `personSetupOrigin` asks, for an act of core's: first the markers, as above, then an interactive
 * terminal whose output a person reads, or the Agent Comms app by its running code. A marker's absence says nothing by
 * itself: it can be cleared, and an agent the list does not know sets none. Still a speed bump, as above: a shell can make
 * itself a terminal. `what` finishes "only a person can …". `origin` asks for Agent Comms' own app alone: these are acts,
 * not answers to an approval, so Session Board's app is refused them (0.39.0).
 */
export async function assertPersonOrigin(input: {
  readonly env: NodeJS.ProcessEnv;
  readonly what: string;
  readonly hint: string;
  readonly output: { readonly isTTY?: boolean | undefined };
  readonly origin: () => Promise<DesktopOrigin>;
}): Promise<void> {
  const { env, what, hint } = input;
  refusePersonOnly(env, what, hint);
  const inCi = env.CI !== undefined && env.CI !== '' && env.CI !== '0' && env.CI !== 'false';
  if (!inCi && input.output.isTTY === true) return;
  const origin = await input.origin();
  if (origin.ok) return;
  if (origin.reason === 'unattested-platform')
    throw new CommsError(
      'APPROVAL_REQUIRED',
      `nothing on this platform attests that the Agent Comms app started this, so ${what} at your terminal`,
      {
        details: { reason: 'ORIGIN_UNATTESTED' },
        hint: 'In the app, press Do it in Terminal; or run this at your own terminal.',
      },
    );
  // Neither yes nor no: codesign ran out of time on a busy Mac. Still refused, and said as that, not as an agent.
  if (origin.reason === 'check-timed-out')
    throw new CommsError(
      'TRANSIENT',
      'this Mac was too busy to check in time that the Agent Comms app started this, so nothing was done',
      { details: { reason: origin.reason }, hint: 'Try again in a moment.' },
    );
  if (origin.reason === 'outside-test-profile')
    throw new CommsError(
      'APPROVAL_REQUIRED',
      `the Agent Comms test build changes only its own test profile, and this command's ${origin.outside ?? 'folder'} is not in it: run it with the test profile's folders, or use Agent Comms itself`,
      { details: { reason: origin.reason, outside: origin.outside ?? 'a folder it touches' } },
    );
  throw new CommsError(
    'APPROVAL_REQUIRED',
    `only a person can ${what}: in the Agent Comms app, or at an interactive terminal${sessionBoardMayNot(origin)}`,
    {
      details: { reason: origin.reason },
      hint: 'Do it in the app, or run this at your own terminal.',
    },
  );
}

/**
 * Whether the Agent Comms app itself started this process, for a read only the person's own surface gets — what a send
 * the preflight raised says, in `approvals list` (WS36; the security review of feat/0.37-left2, finding 1).
 * No for an MCP server's process and under an agent's marker, before anything is checked; otherwise the app's running
 * code, as its own approvals are attested (`desktopAppOrigin`); Session Board's app is not it (0.39.0). Never a refusal:
 * a no only leaves that text out. The same speed bump as above, not a boundary against code running as the person.
 */
export async function attestedApp(input: {
  readonly env: NodeJS.ProcessEnv;
  readonly origin: () => Promise<DesktopOrigin>;
}): Promise<boolean> {
  if (mcpServerOf(input.env) !== undefined || agentMarker(input.env) !== null) return false;
  return (await input.origin()).ok;
}
