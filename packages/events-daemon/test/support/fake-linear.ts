import { createHash } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import type tls from 'node:tls';
import type { LinearClientOptions } from '../../src/runtime/linear-client.ts';

/*
 * A loopback fake of Linear's GraphQL API, for the Linear target's tests (0.33.0 design §3.4). It answers the few
 * operations the event service sends — the workspace, a team's labels and states, a team's projects and members, an issue lookup and `issueCreate`, and
 * for a workflow's Linear change (0.36 §6.7) its lookup, `commentCreate` and `issueUpdate` — on
 * 127.0.0.1, and records each request. The client reaches it through its own seams: the resolver gives a global
 * address (never contacted), the TCP connect goes to the fake's port instead, and TLS is the plain socket, so the client
 * still prepares exactly `https://api.linear.app/graphql` with its pinned, global-only checks. Never the real Linear,
 * and every key a test gives is fake.
 */

export interface FakeLinearRequest {
  readonly operation: string;
  readonly authorization: string | undefined;
  readonly host: string | undefined;
  readonly variables: Record<string, unknown>;
}

export interface FakeLinearIssue {
  readonly id: string;
  readonly identifier: string;
  readonly url: string;
  readonly input: Record<string, unknown>;
}

/** A scripted answer: an HTTP status and a JSON body, or a dropped connection after the request was handled. */
/** A comment `commentCreate` made, as it was asked for. */
export interface FakeLinearComment {
  readonly id: string;
  readonly issueId: string;
  readonly body: string;
  /** The whole input, as it came: `createAsUser` among it on an app connection (design 2026-11-26 D6). */
  readonly input: Record<string, unknown>;
}

/** One form the token endpoint was sent (design 2026-11-26-linear-app-connect D2, D5), as it came. */
export type FakeLinearTokenRequest = Readonly<Record<string, string>>;

/** An `issueUpdate`, as it was asked for: the issue, and the input. */
export interface FakeLinearUpdate {
  readonly id: string;
  readonly input: Record<string, unknown>;
}

export type FakeLinearScript =
  | { readonly status: number; readonly body: unknown }
  | { readonly drop: true; readonly after?: 'handled' | 'unhandled' };

/** An issue as Linear would show it now: its state's name from the last `issueUpdate` that set one, and its comments. */
export interface FakeLinearIssueNow extends FakeLinearIssue {
  readonly state: string | null;
  readonly comments: readonly string[];
}

/** A Linear workspace one key sees: which one it is, and its teams (design 2026-11-06-workspaces WS25). */
export interface FakeLinearWorkspace {
  readonly key: string;
  readonly organization: { readonly id: string; readonly name: string; readonly urlKey: string };
  readonly teams: readonly { readonly id: string; readonly key: string; readonly name: string }[];
  /**
   * Whose key it is, as `viewer { email name }` answers (design 2026-11-10-account-names §3), with whatever values a test
   * gives, safe or not. Without it the viewer has no email or name, as before.
   */
  readonly viewer?: { readonly email?: unknown; readonly name?: unknown } | undefined;
  /** Its people, as `users` answers them, for the Linear app's "You in Linear" (design 2026-11-26 D2). */
  readonly people?:
    | readonly {
        readonly id: string;
        readonly name: string;
        readonly email: string;
        readonly active?: boolean;
        readonly app?: boolean;
      }[]
    | undefined;
}

export interface FakeLinearOptions {
  /** The workspace's one team, in place of FAKE_TEAM: its key names the issues it makes (`ACME-1`). */
  readonly team?: { readonly id: string; readonly key: string; readonly name: string } | undefined;
  /** More keys, each seeing a Linear workspace of its own, beside FAKE_LINEAR_KEY's. */
  readonly workspaces?: readonly FakeLinearWorkspace[] | undefined;
  /**
   * The Linear app's client secret, made up: given, the token endpoint answers as Linear does for an app approved with
   * `actor=app` (measured 2026-11-26) — 400 `invalid_client` to an exchange or a refresh without it, or with another, and
   * tokens only with it, PKCE's verifier still checked. Left out, it refuses any form that carries a secret, as before.
   */
  readonly clientSecret?: string | undefined;
}

export interface FakeLinear {
  readonly requests: FakeLinearRequest[];
  /** Every form the OAuth token endpoint was sent, in order. */
  readonly tokenRequests: FakeLinearTokenRequest[];
  /**
   * What Linear gives the browser once the person approves the app: a code for `workspace` (the fake's own by default),
   * bound to the PKCE `challenge` when one is given, which the exchange's verifier must then match.
   */
  grant(options?: { readonly challenge?: string; readonly workspace?: FakeLinearWorkspace }): string;
  /** Ends every token the fake gave: an app removed in Linear, or a refresh token's 30 days run out. */
  revokeTokens(): void;
  readonly issues: FakeLinearIssue[];
  readonly comments: FakeLinearComment[];
  readonly updates: FakeLinearUpdate[];
  /** Hosts the client resolved, TCP peers it asked for, and the names it verified TLS as. */
  readonly lookups: string[];
  readonly peers: string[];
  readonly tlsNames: string[];
  /** The next answers to `operation`, in order, before the fake answers as Linear would. */
  script(operation: string, ...answers: FakeLinearScript[]): void;
  /** The issue with this identifier as Linear would show it now, or undefined when none was made. */
  issue(identifier: string): FakeLinearIssueNow | undefined;
  clientOptions(): LinearClientOptions;
  close(): Promise<void>;
}

export const FAKE_LINEAR_KEY = 'fake-linear-key';
export const FAKE_ORGANIZATION = {
  id: '6d9a1f30-2b4c-4e5d-8a6b-7c8d9e0f1a2b',
  name: 'Example Workspace',
  urlKey: 'example',
} as const;
export const FAKE_VIEWER_ID = '5f0c3e2a-1b2c-4d3e-8f4a-5b6c7d8e9f00';
/** The Linear app's own user, `viewer` for a token approved with `actor=app`. */
export const FAKE_APP_USER_ID = '7a6b5c4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d';
export const FAKE_TEAM = { id: '0b6a6f0e-8a8e-4c55-9d7c-6a1c0f8b8c11', key: 'CUE', name: 'Example Team' } as const;
export const FAKE_LABELS = [
  { id: '3e1f8a52-7c1d-4a8e-9f00-2b6c1d4e5f60', name: 'Billing' },
  { id: '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d', name: 'Urgent' },
] as const;

/** The fake team's workflow states, as Linear's `team.states` gives them (workflows design §4.2). */
export const FAKE_STATES = [
  { id: '7d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d', name: 'In Progress', type: 'started' },
  { id: '8e2d3c4b-5f6a-4b7c-9d8e-0f1a2b3c4d5e', name: 'Done', type: 'completed' },
  { id: '9f3e4d5c-6a7b-4c8d-8e9f-1a2b3c4d5e6f', name: 'Canceled', type: 'canceled' },
] as const;

/** The fake team's projects, as Linear's `team.projects` gives them (design 2026-11-22-describe-linear §4.1). */
export const FAKE_PROJECTS = [
  { id: '5d2c1b0a-9e8f-4d7c-8b6a-5f4e3d2c1b0a', name: 'Website', state: 'started' },
  { id: '3b0a9f8e-7d6c-4b5a-8f4e-3d2c1b0a9f8e', name: 'App', state: 'planned' },
] as const;

/** The fake team's members, people only, as `integration show --team` gives them (§4.1). The key's own user is one. */
export const FAKE_MEMBERS = [
  { id: '5f0c3e2a-1b2c-4d3e-8f4a-5b6c7d8e9f00', name: 'Sam Example', active: true },
  { id: '2a9f8e7d-6c5b-4a4f-9e3d-2c1b0a9f8e7d', name: 'Jo Example', active: true },
] as const;

function operationOf(query: unknown): string {
  return typeof query === 'string' ? (/^\s*(?:query|mutation)\s+([A-Za-z0-9_]+)/u.exec(query)?.[1] ?? '') : '';
}

export async function startFakeLinear(options: FakeLinearOptions = {}): Promise<FakeLinear> {
  const team = options.team ?? FAKE_TEAM;
  const workspaces: readonly FakeLinearWorkspace[] = [
    { key: FAKE_LINEAR_KEY, organization: FAKE_ORGANIZATION, teams: [team] },
    ...(options.workspaces ?? []),
  ];
  const requests: FakeLinearRequest[] = [];
  const issues: FakeLinearIssue[] = [];
  const comments: FakeLinearComment[] = [];
  const updates: FakeLinearUpdate[] = [];
  const scripts = new Map<string, FakeLinearScript[]>();
  const tokenRequests: FakeLinearTokenRequest[] = [];
  /** Codes not yet exchanged, refresh tokens not yet used, and live access tokens, each with its workspace. */
  const codes = new Map<string, { readonly workspace: FakeLinearWorkspace; readonly challenge: string | null }>();
  const refreshes = new Map<string, FakeLinearWorkspace>();
  const accesses = new Map<string, FakeLinearWorkspace>();
  let issued = 0;
  const issue = (workspace: FakeLinearWorkspace) => {
    issued += 1;
    const access = `fake-access-${issued}`;
    const refresh = `fake-refresh-${issued}`;
    accesses.set(access, workspace);
    refreshes.set(refresh, workspace);
    return {
      access_token: access,
      refresh_token: refresh,
      token_type: 'Bearer',
      expires_in: 86399,
      scope: 'read write',
    };
  };
  const oauthToken = (form: FakeLinearTokenRequest): { status: number; body: unknown } => {
    const refused = { status: 400, body: { error: 'invalid_grant', error_description: 'not a grant this fake gave' } };
    if (options.clientSecret !== undefined) {
      if (form.client_id === undefined || form.client_secret !== options.clientSecret)
        return { status: 400, body: { error: 'invalid_client', error_description: 'Invalid client credentials' } };
    } else if (form.client_id === undefined || form.client_secret !== undefined) return refused;
    if (form.grant_type === 'authorization_code') {
      const grant = codes.get(form.code ?? '');
      if (grant === undefined || form.redirect_uri === undefined || form.code_verifier === undefined) return refused;
      if (
        grant.challenge !== null &&
        createHash('sha256').update(form.code_verifier).digest('base64url') !== grant.challenge
      )
        return refused;
      codes.delete(form.code ?? '');
      return { status: 200, body: issue(grant.workspace) };
    }
    if (form.grant_type === 'refresh_token') {
      const workspace = refreshes.get(form.refresh_token ?? '');
      if (workspace === undefined) return refused;
      // Each renewal gives a new pair, and the old refresh token is spent.
      refreshes.delete(form.refresh_token ?? '');
      return { status: 200, body: issue(workspace) };
    }
    return { status: 400, body: { error: 'unsupported_grant_type' } };
  };
  const lookups: string[] = [];
  const peers: string[] = [];
  const tlsNames: string[] = [];

  const answer = (
    operation: string,
    variables: Record<string, unknown>,
    seen: FakeLinearWorkspace,
    query: string,
    /** Who `viewer` is: the key's own user, or the Linear app's for a token approved with `actor=app`. */
    viewerId: string = FAKE_VIEWER_ID,
  ): { status: number; body: unknown } => {
    const inWorkspace = seen.teams.some(({ id }) => id === variables.team);
    switch (operation) {
      case 'AgentCommsLinearWorkspace':
        return {
          status: 200,
          body: {
            data: {
              // As GraphQL does, the viewer's email and name come back only when the question asks for them.
              viewer: {
                ...(/viewer\s*\{[^}]*\bemail\b[^}]*\bname\b/u.test(query) ? (seen.viewer ?? {}) : {}),
                organization: seen.organization,
              },
              teams: { nodes: [...seen.teams, { id: 'not-a-uuid', key: 'BAD', name: 'dropped' }] },
            },
          },
        };
      case 'AgentCommsLinearAppPeople':
        return {
          status: 200,
          body: {
            data: {
              users: {
                nodes: (seen.people ?? []).map((person) => ({ active: true, app: false, ...person })),
                pageInfo: { hasNextPage: false, endCursor: null },
              },
            },
          },
        };
      case 'AgentCommsLinearLabels':
        return {
          status: 200,
          body: {
            data: {
              team: inWorkspace ? { labels: { nodes: [FAKE_LABELS[0]] } } : null,
              issueLabels: { nodes: [FAKE_LABELS[1], FAKE_LABELS[0]] },
            },
          },
        };
      case 'AgentCommsLinearStates':
        return {
          status: 200,
          body: {
            data: {
              // Linear's `position` orders a state within its type.
              team: inWorkspace
                ? { states: { nodes: FAKE_STATES.map((state, position) => ({ ...state, position })) } }
                : null,
            },
          },
        };
      case 'AgentCommsLinearProjects':
        return {
          status: 200,
          body: {
            data: {
              team: inWorkspace
                ? {
                    projects: {
                      nodes: [
                        ...FAKE_PROJECTS.map(({ id, name, state }) => ({
                          id,
                          name,
                          archivedAt: null,
                          status: { type: state },
                        })),
                        // Archived: Linear leaves it out unless asked; the event service does too, if it comes.
                        {
                          id: '4c1b0a9f-8e7d-4c6b-9a5f-4e3d2c1b0a9f',
                          name: 'Old site',
                          archivedAt: '2026-01-02T03:04:05.000Z',
                          status: { type: 'completed' },
                        },
                      ],
                    },
                  }
                : null,
            },
          },
        };
      case 'AgentCommsLinearMembers':
        return {
          status: 200,
          body: {
            data: {
              team: inWorkspace
                ? {
                    members: {
                      nodes: [
                        ...FAKE_MEMBERS.map(({ id, name, active }) => ({
                          id,
                          name,
                          displayName: name.toLowerCase(),
                          active,
                          app: false,
                        })),
                        {
                          id: '0e7d6c5b-4a3f-4e2d-9c1b-0a9f8e7d6c5b',
                          name: 'Example Bot',
                          displayName: 'bot',
                          active: true,
                          app: true,
                        },
                      ],
                    },
                  }
                : null,
            },
          },
        };
      case 'AgentCommsLinearIssueLookup': {
        const found = issues.filter((issue) => issue.id === variables.id);
        return {
          status: 200,
          body: {
            data: {
              viewer: { id: viewerId },
              issues: { nodes: found.map(({ id, identifier, url }) => ({ id, identifier, url })) },
            },
          },
        };
      }
      case 'AgentCommsLinearIssueCreate': {
        const input = variables.input as Record<string, unknown>;
        if (issues.some((issue) => issue.id === input.id))
          return {
            status: 400,
            body: { errors: [{ message: 'Entity already exists', extensions: { code: 'INVALID_INPUT' } }] },
          };
        const identifier = `${team.key}-${issues.length + 1}`;
        const issue = {
          id: input.id as string,
          identifier,
          // Linear's address ends with the title's words; the event service keeps it without them.
          url: `https://linear.app/example/issue/${identifier}/${String(input.title)
            .toLowerCase()
            .replaceAll(/[^a-z0-9]+/gu, '-')}`,
          input,
        };
        issues.push(issue);
        return {
          status: 200,
          body: {
            data: { issueCreate: { success: true, issue: { id: issue.id, identifier, url: issue.url } } },
          },
        };
      }
      case 'AgentCommsLinearChangeLookup': {
        // Every issue is the fake team's.
        const found = issues.filter((issue) => issue.id === variables.issue);
        return {
          status: 200,
          body: {
            data: {
              viewer: { id: viewerId },
              issues: { nodes: found.map(({ id }) => ({ id, team: { id: team.id } })) },
              comments: {
                nodes: comments.filter((comment) => comment.id === variables.comment).map(({ id }) => ({ id })),
              },
            },
          },
        };
      }
      case 'AgentCommsLinearCommentCreate': {
        const input = variables.input as Record<string, unknown>;
        if (comments.some((comment) => comment.id === input.id))
          return {
            status: 400,
            body: { errors: [{ message: 'Entity already exists', extensions: { code: 'INVALID_INPUT' } }] },
          };
        if (!issues.some((issue) => issue.id === input.issueId))
          return {
            status: 400,
            body: { errors: [{ message: 'Entity not found', extensions: { code: 'ENTITY_NOT_FOUND' } }] },
          };
        const comment = { id: String(input.id), issueId: String(input.issueId), body: String(input.body), input };
        comments.push(comment);
        return { status: 200, body: { data: { commentCreate: { success: true, comment: { id: comment.id } } } } };
      }
      case 'AgentCommsLinearIssueUpdate': {
        if (!issues.some((issue) => issue.id === variables.id))
          return {
            status: 400,
            body: { errors: [{ message: 'Entity not found', extensions: { code: 'ENTITY_NOT_FOUND' } }] },
          };
        updates.push({ id: String(variables.id), input: variables.input as Record<string, unknown> });
        return { status: 200, body: { data: { issueUpdate: { success: true } } } };
      }
      default:
        return {
          status: 400,
          body: { errors: [{ message: 'unknown', extensions: { code: 'GRAPHQL_VALIDATION_FAILED' } }] },
        };
    }
  };

  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      let parsed: { query?: unknown; variables?: Record<string, unknown> } = {};
      try {
        parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        // An unreadable body is answered as Linear would, below.
      }
      if (request.method === 'POST' && request.url === '/oauth/token') {
        const form = Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString('utf8')));
        tokenRequests.push(form);
        const scripted = scripts.get('oauth/token')?.shift();
        if (scripted !== undefined && 'drop' in scripted) {
          request.socket.destroy();
          return;
        }
        const { status, body } = scripted ?? oauthToken(form);
        response.writeHead(status, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify(body));
        return;
      }
      const operation = operationOf(parsed.query);
      const query = typeof parsed.query === 'string' ? parsed.query : '';
      const variables = parsed.variables ?? {};
      requests.push({ operation, authorization: request.headers.authorization, host: request.headers.host, variables });
      const authorization = request.headers.authorization ?? '';
      const bearer = authorization.startsWith('Bearer ') ? accesses.get(authorization.slice(7)) : undefined;
      const seen = bearer ?? workspaces.find(({ key }) => key === authorization);
      const viewerOf = bearer === undefined ? FAKE_VIEWER_ID : FAKE_APP_USER_ID;
      if (request.method !== 'POST' || request.url !== '/graphql' || seen === undefined) {
        response.writeHead(seen !== undefined ? 404 : 401, {
          'Content-Type': 'application/json',
        });
        response.end(
          JSON.stringify({
            errors: [{ message: 'Authentication required', extensions: { code: 'AUTHENTICATION_ERROR' } }],
          }),
        );
        return;
      }
      const scripted = scripts.get(operation)?.shift();
      if (scripted !== undefined && 'drop' in scripted) {
        if (scripted.after === 'handled') answer(operation, variables, seen, query, viewerOf);
        request.socket.destroy();
        return;
      }
      const { status, body } = scripted ?? answer(operation, variables, seen, query, viewerOf);
      // Chunked, as a real server may answer; the client reads either.
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as net.AddressInfo).port;

  return {
    requests,
    tokenRequests,
    grant(grantOptions = {}) {
      issued += 1;
      const code = `fake-code-${issued}`;
      codes.set(code, {
        workspace: grantOptions.workspace ?? (workspaces[0] as FakeLinearWorkspace),
        challenge: grantOptions.challenge ?? null,
      });
      return code;
    },
    revokeTokens() {
      accesses.clear();
      refreshes.clear();
    },
    issues,
    comments,
    updates,
    lookups,
    peers,
    tlsNames,
    script(operation, ...answers) {
      scripts.set(operation, [...(scripts.get(operation) ?? []), ...answers]);
    },
    issue(identifier) {
      const issue = issues.find((candidate) => candidate.identifier === identifier);
      if (issue === undefined) return undefined;
      const stateId = updates
        .filter((update) => update.id === issue.id && typeof update.input.stateId === 'string')
        .at(-1)?.input.stateId;
      return {
        ...issue,
        state: FAKE_STATES.find((state) => state.id === stateId)?.name ?? null,
        comments: comments.filter((comment) => comment.issueId === issue.id).map((comment) => comment.body),
      };
    },
    clientOptions() {
      return {
        resolver: {
          async lookup(hostname: string) {
            lookups.push(hostname);
            return ['8.8.8.8'];
          },
        },
        tcpConnect: (options) =>
          new Promise<net.Socket>((resolve, reject) => {
            peers.push(`${options.host}:${options.port}`);
            const socket = net.connect({ host: '127.0.0.1', port });
            socket.once('connect', () => resolve(socket));
            socket.once('error', reject);
          }),
        tlsConnect: async (options) => {
          tlsNames.push(`${options.servername ?? ''}/${options.certificateHost}`);
          return options.socket as unknown as tls.TLSSocket;
        },
      };
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
