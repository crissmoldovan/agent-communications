import { EventControlClient } from '../control/client.ts';
import type { PersonSetupOrigin } from '../domain/judge-setup.ts';
import type { NativeSessionLimits } from '../runtime/native-sessions.ts';

/*
 * The person's commands over the sessions Agent Comms started (native sessions design 2026-11-21 §10): `sessions
 * started`, `session show` (a started session's record, its transcript's tail and what its turn changed), `session stop`,
 * `session hand-over` and `session summary release|drop`, and the switch and limits of `integration set agent-sessions`. One owner wire, `native-session`, with its action: the person's alone —
 * refused inside an MCP server, in an agent's shell and from an origin not the person's — and no tool reaches it.
 */

interface Options {
  readonly stateDir?: string | undefined;
  readonly origin: PersonSetupOrigin;
}

/** What the person may ask of their started sessions, as the wire carries it. */
export type NativeSessionRequest =
  | { readonly action: 'list' }
  | { readonly action: 'show'; readonly session: string }
  | { readonly action: 'stop'; readonly session: string }
  | { readonly action: 'hand-over'; readonly session: string; readonly check?: true | undefined }
  | { readonly action: 'summary'; readonly run: string; readonly step: string; readonly answer: 'release' | 'drop' }
  | {
      readonly action: 'settings';
      readonly startSessions?: 'on' | 'off' | undefined;
      readonly limits?: Partial<NativeSessionLimits> | undefined;
    };

/** One operation for every row (as `integration show`'s rows share theirs): the request goes as it is. */
export async function nativeSession(request: NativeSessionRequest, options: Options): Promise<unknown> {
  const args = Object.fromEntries(Object.entries(request).filter(([, value]) => value !== undefined));
  return new EventControlClient({ stateDir: options.stateDir, clientName: options.origin }).request(
    'native-session',
    args,
  );
}
