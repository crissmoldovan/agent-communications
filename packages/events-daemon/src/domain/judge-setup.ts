import { type AppApprover, CommsError } from '@agentcomms/core';
import { parseIpLiteral } from '../network/address-policy.ts';
import { isCloudModelName } from './judge-routes.ts';
import { type CanonicalJudgeBudgetDocument, JUDGE_BUDGET_ID } from './judges.ts';
import {
  type HostedJudgeKind,
  isHostedJudgeKind,
  JUDGE_KIND_DECISION_MODEL,
  JUDGE_KIND_LOCAL_ENDPOINT,
  JUDGE_KIND_TYPESAFE,
} from './lifecycle.ts';

/*
 * `judge setup` (owner decision 2026-10-26): the person sets up and turns on Jev, or a model server on this machine, in
 * one step, from the desktop app or their own terminal. These are the step's fixed choices, shared by the CLI, which
 * checks its words before it reaches the owner, and the owner, which checks them again.
 */

/**
 * The origins the person's own setup commands carry (owner decision 2026-10-26): `judge setup`, `provider key set` and
 * `provider key remove`, each saying where the CLI found the person (after the release's security review, 2026-10-26):
 * - `desktop-app`: started by the Agent Comms release app, as core's `desktopAppOrigin` found (macOS);
 * - `desktop-app-test-build`: started by the local test build, for its own marked test profile only (macOS);
 * - `desktop-app-unattested`: on Windows and Linux, which attest nothing — a process without an agent's marker;
 * - `terminal`: an interactive terminal, where a key is the person's hidden input.
 * The CLI refuses an agent's shell, the event service's MCP server, and on macOS a pipe the app did not start, before it
 * ever sends one; the owner accepts these operations from no other origin, and audits which it was. Like every client
 * name it is a caller's label, not a capability: same-user token holders stay inside the owner's trust boundary.
 */
export type PersonSetupOrigin =
  | 'person-setup:desktop-app'
  | 'person-setup:desktop-app-test-build'
  | 'person-setup:desktop-app-unattested'
  | 'person-setup:terminal';

export const PERSON_SETUP_ORIGINS: Readonly<{
  desktopApp: 'person-setup:desktop-app';
  desktopAppTestBuild: 'person-setup:desktop-app-test-build';
  desktopAppUnattested: 'person-setup:desktop-app-unattested';
  terminal: 'person-setup:terminal';
}> = Object.freeze({
  desktopApp: 'person-setup:desktop-app',
  desktopAppTestBuild: 'person-setup:desktop-app-test-build',
  desktopAppUnattested: 'person-setup:desktop-app-unattested',
  terminal: 'person-setup:terminal',
} as const);

/**
 * Session Board's release, answering an approval it showed the person (0.39.0): `rule approve` and `collection approve`
 * and nothing else. Not one of `PERSON_SETUP_ORIGINS`: `personSetupApprover` answers null for it, so everything that asks
 * for the person's own origin — set-up, secrets, reads kept from agents — refuses it without having to know of it.
 */
export const SESSION_BOARD_APPROVAL_ORIGIN = 'person-approval:session-board';

/** Where an approval the person was shown is answered from: their own origins, or Session Board's app. */
export type ApprovalAnswerOrigin = PersonSetupOrigin | typeof SESSION_BOARD_APPROVAL_ORIGIN;

/** Who the person's setup was approved by, as its audit line says: the attested app, the app unattested, or a terminal. */
export type PersonSetupApprover = 'desktop-app' | 'desktop-app (test build)' | 'desktop-app (unattested)' | 'terminal';

/**
 * The approvers a person-only change's result may name (0.33.0, the second look): an unattested origin changes nothing —
 * it is sent to the terminal — so only the attested app, its test build, or a terminal.
 */
export const PERSON_CHANGE_APPROVERS: readonly PersonSetupApprover[] = Object.freeze([
  'desktop-app',
  'desktop-app (test build)',
  'terminal',
] as const);

/** Who answered an approval the person was shown: the person's own approvers, or Session Board's app (0.39.0). */
export type ApprovalAnswerApprover = PersonSetupApprover | 'session-board';

/** The apps an approval's result may name: the attested app, its test build, or Session Board's app (0.39.0). */
export const APPROVAL_ANSWER_APPS: readonly AppApprover[] = Object.freeze([
  'desktop-app',
  'desktop-app (test build)',
  'session-board',
] as const);

/** The approver of an approval the person was shown: as `personSetupApprover`, and Session Board's app beside them. */
export function approvalAnswerApprover(origin: string | undefined): ApprovalAnswerApprover | null {
  return origin === SESSION_BOARD_APPROVAL_ORIGIN ? 'session-board' : personSetupApprover(origin);
}

/** The attested app an approver is, for the approval's record; undefined for a terminal, or an app nothing attests. */
export function appOfApprover(approver: ApprovalAnswerApprover): AppApprover | undefined {
  return approver === 'terminal' || approver === 'desktop-app (unattested)' ? undefined : approver;
}

/** The approver an origin names, or null for any other client. */
export function personSetupApprover(origin: string | undefined): PersonSetupApprover | null {
  switch (origin) {
    case PERSON_SETUP_ORIGINS.desktopApp:
      return 'desktop-app';
    case PERSON_SETUP_ORIGINS.desktopAppTestBuild:
      return 'desktop-app (test build)';
    case PERSON_SETUP_ORIGINS.desktopAppUnattested:
      return 'desktop-app (unattested)';
    case PERSON_SETUP_ORIGINS.terminal:
      return 'terminal';
    default:
      return null;
  }
}

/**
 * The surface a person-only change's audit line names (security review of 0.34.0, finding 2): `app` only for an attested
 * app — the release, Session Board's, or the test build in its own test profile — and `cli` for a terminal. Any other
 * caller (a control client of no known origin, the app unattested, a test build elsewhere) names none, and the line's
 * reason says why.
 */
export function personSetupSurface(
  approver: ApprovalAnswerApprover | null,
  testProfile: () => boolean,
): 'app' | 'cli' | undefined {
  switch (approver) {
    case 'terminal':
      return 'cli';
    case 'desktop-app':
    case 'session-board':
      return 'app';
    case 'desktop-app (test build)':
      return testProfile() ? 'app' : undefined;
    default:
      return undefined;
  }
}

const APPROVAL_ID_WORD = /^ap_[0-9A-HJKMNP-TV-Z]{26}$/u;

/**
 * Why a person-only change is sent to the terminal (security reviews of 0.33.0, finding 2 and its second look): on
 * Windows and Linux nothing attests that the Agent Comms app started the command, so a process without an agent's
 * marker is not enough to make the person's change — approve a standing disclosure, set up a judge, set or remove a
 * key, repoint the relay. The refusal is `APPROVAL_REQUIRED` (exit 10) — the app reads it as "do it in the terminal" —
 * with its own reason, `ORIGIN_UNATTESTED`, and names the event service's own words to type there. (The suite never
 * spells its binary in a runtime message: the app opens the located command itself, as Bind in Terminal does.)
 */
export function changeAtTerminal(
  what: string,
  words: string,
  details: Readonly<Record<string, string>> = {},
): CommsError {
  return new CommsError(
    'APPROVAL_REQUIRED',
    `nothing on this platform attests that the Agent Comms app started this, so ${what} at your terminal, with the event service's ${words}`,
    {
      details: { reason: 'ORIGIN_UNATTESTED', ...details },
      hint: 'In the app, press Do it in Terminal; or run the event service’s command at your own terminal.',
    },
  );
}

/**
 * The words `rule approve` and `collection approve` send the person to type: the approval's own `approve <approval-id>`.
 */
export function ruleApprovalWords(approvalId: unknown): string {
  const id = typeof approvalId === 'string' && APPROVAL_ID_WORD.test(approvalId) ? approvalId : '<approval-id>';
  return `approve ${id}, which shows its preview and asks for its challenge`;
}

/** `rule approve`'s refusal of an unattested origin, as the owner gives it. */
export function ruleApprovalAtTerminal(approvalId: unknown): CommsError {
  return changeAtTerminal('approve a workflow', ruleApprovalWords(approvalId), {
    approvalId: typeof approvalId === 'string' && APPROVAL_ID_WORD.test(approvalId) ? approvalId : '<approval-id>',
  });
}

/**
 * `collection approve`'s refusal of an unattested origin (0.34.0 design B4), as the CLI and the owner give it: switching
 * the event service on is approved at the terminal there, with the approval's own `approve <approval-id>`.
 */
export function enableAllApprovalAtTerminal(approvalId: unknown): CommsError {
  return changeAtTerminal('switch the event service on', ruleApprovalWords(approvalId), {
    approvalId: typeof approvalId === 'string' && APPROVAL_ID_WORD.test(approvalId) ? approvalId : '<approval-id>',
  });
}

/**
 * `subscriber approve`'s refusal of an unattested origin (0.36.0, W29): a subscription is approved at the terminal there,
 * with the approval's own `approve <approval-id>`.
 */
export function subscriptionApprovalAtTerminal(approvalId: unknown): CommsError {
  return changeAtTerminal("approve a subscriber's events", ruleApprovalWords(approvalId), {
    approvalId: typeof approvalId === 'string' && APPROVAL_ID_WORD.test(approvalId) ? approvalId : '<approval-id>',
  });
}

/** The test build's request to an event service whose state folder is not a test profile's (0.34.0 review, finding 1). */
export function testBuildElsewhere(): CommsError {
  return new CommsError(
    'APPROVAL_REQUIRED',
    'the Agent Comms test build changes only its own test profile, and this event service is not one: use Agent Comms itself, or your terminal',
    { details: { reason: 'NOT_A_TEST_PROFILE' } },
  );
}

/**
 * The CLI's refusal of a test build's command that touches a folder outside its test profile (security review of 0.34.0,
 * finding 1) — here the state folder, whose event service the act would reach — with core's reason for it,
 * `outside-test-profile`, and which folder in `details.outside`.
 */
export function testBuildOutsideProfile(outside: string): CommsError {
  return new CommsError(
    'APPROVAL_REQUIRED',
    `the Agent Comms test build changes only its own test profile, and this command's ${outside} is not in it: run it with the test profile's folders, or use Agent Comms itself`,
    { details: { reason: 'outside-test-profile', outside } },
  );
}

/** The kinds `judge setup` sets up. Laya is not one: no release offers it yet. */
export type SetupJudgeKind = HostedJudgeKind | typeof JUDGE_KIND_LOCAL_ENDPOINT;
export const SETUP_JUDGE_KINDS: readonly SetupJudgeKind[] = Object.freeze([
  JUDGE_KIND_TYPESAFE,
  JUDGE_KIND_LOCAL_ENDPOINT,
  JUDGE_KIND_DECISION_MODEL,
]);

export function isSetupJudgeKind(value: unknown): value is SetupJudgeKind {
  return typeof value === 'string' && (SETUP_JUDGE_KINDS as readonly string[]).includes(value);
}

/** The judge each kind's setup makes and keeps: Jev, as the README names it, the person's local server, or their model. */
export const SETUP_JUDGE_IDS: Readonly<Record<SetupJudgeKind, string>> = Object.freeze({
  typesafe: 'jev',
  [JUDGE_KIND_LOCAL_ENDPOINT]: 'local-model',
  [JUDGE_KIND_DECISION_MODEL]: JUDGE_KIND_DECISION_MODEL,
});

/** The prompt templates the judges are made with, as the README's Jev document and the local examples name them. */
export const SETUP_PROMPT_TEMPLATES: Readonly<Record<SetupJudgeKind, string>> = Object.freeze({
  typesafe: 'typesafe-jev-noul-v1',
  [JUDGE_KIND_LOCAL_ENDPOINT]: 'local-noul-v1',
  [JUDGE_KIND_DECISION_MODEL]: 'decision-noul-v1',
});

/** Ollama's System One path, the only one a local `noul` judge is called at (provider record, read 2026-10-10). */
export const LOCAL_SYSTEM_ONE_PATH = '/v1/systemone';

/** The model a local server's judge names when the person names none: the first Ollama's decision page lists. */
export const DEFAULT_LOCAL_MODEL = 'nimble';

/**
 * The daemon-wide ceilings setup approves when there is no judge budget yet, overall and for the judge's provider: 60
 * calls in any rolling hour, a million input tokens in any rolling 30 days, two calls at a time. The README's budget.
 */
export const DEFAULT_SETUP_LIMITS: Readonly<{
  callsPerRollingHour: number;
  inputTokensPerRolling30Days: number;
  concurrency: number;
}> = Object.freeze({
  callsPerRollingHour: 60,
  inputTokensPerRolling30Days: 1_000_000,
  concurrency: 2,
});

/** The person's words for a local model server: `http://127.0.0.1:<port>` or `http://[::1]:<port>`, and nothing else. */
export interface LocalSetupEndpoint {
  /** The System One URL the judge calls: the server's origin and `/v1/systemone`. */
  readonly endpoint: string;
  readonly address: '127.0.0.1' | '::1';
}

/**
 * Reads a local model server's URL: plain HTTP to the literal `127.0.0.1` or `[::1]`, an explicit port, and no path but
 * `/` or `/v1/systemone`. A hostname (`localhost` too), HTTPS, another address, a user, a query or a fragment is
 * refused, with the reason. The refusal is a usage error: the person's words are wrong, nothing ran.
 */
export function localSetupEndpoint(value: unknown): LocalSetupEndpoint {
  const refuse = (why: string): never => {
    throw new CommsError(
      'USAGE',
      `the local model server's URL ${why}; give http://127.0.0.1:<port> or http://[::1]:<port>`,
    );
  };
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) return refuse('is required');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return refuse('is not a URL');
  }
  if (url.protocol !== 'http:') refuse('must be plain http, on this machine');
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '' || value.includes('?'))
    refuse('has a user, a query or a fragment');
  const hostname =
    url.hostname.startsWith('[') && url.hostname.endsWith(']') ? url.hostname.slice(1, -1) : url.hostname;
  let address: string;
  try {
    address = parseIpLiteral(hostname).address;
  } catch {
    return refuse('must name the address 127.0.0.1 or ::1, not a hostname');
  }
  if (address !== '127.0.0.1' && address !== '::1') refuse('must be on this machine: 127.0.0.1 or ::1');
  if (url.port === '') refuse('needs its port');
  if (url.pathname !== '/' && url.pathname !== LOCAL_SYSTEM_ONE_PATH)
    refuse(`has a path other than ${LOCAL_SYSTEM_ONE_PATH}`);
  const host = address === '::1' ? '[::1]' : '127.0.0.1';
  return {
    endpoint: `http://${host}:${url.port}${LOCAL_SYSTEM_ONE_PATH}`,
    address: address === '::1' ? '::1' : '127.0.0.1',
  };
}

/** A local model name, as a judge document holds it: 1 to 128 of letters, digits and `._:/-`, and never a cloud one. */
/**
 * Whether a model's name names a registry before it: a first part, before its first `/`, with a `.` or a `:` in it, or
 * `localhost`, as Ollama and Docker read a host (`registry.example.net/ns/m:tag`, `localhost:5000/m`). A name from
 * Ollama's own library has none (`nimble`, `qwen2.5:7b`, `org/model_v1`), so only those are taken: a pull from the app
 * never fetches from a host somebody else named.
 */
export function namesARegistry(name: string): boolean {
  const slash = name.indexOf('/');
  if (slash === -1) return false;
  const first = name.slice(0, slash);
  return first.includes('.') || first.includes(':') || first.toLowerCase() === 'localhost';
}

export function localSetupModel(value: unknown): string {
  if (value === undefined) return DEFAULT_LOCAL_MODEL;
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/u.test(value))
    throw new CommsError('USAGE', "the local model's name is 1 to 128 letters, digits and . _ : / -");
  if (namesARegistry(value))
    throw new CommsError(
      'USAGE',
      "that name starts with a registry's host: name a model from Ollama's library, such as nimble or qwen3:0.6b",
    );
  if (isCloudModelName(value))
    throw new CommsError(
      'USAGE',
      'that is a cloud model, so what a workflow asks it would leave this machine: name a model that runs here',
    );
  return value;
}

/** The judge document setup wants, without its version: a hosted judge on its route, or the local server's. */
export function setupJudgeDocument(
  input:
    | {
        readonly kind: HostedJudgeKind;
        readonly route: { readonly provider: string; readonly model: string; readonly endpoint: string };
      }
    | {
        readonly kind: typeof JUDGE_KIND_LOCAL_ENDPOINT;
        readonly endpoint: LocalSetupEndpoint;
        readonly model: string;
      },
): Record<string, unknown> {
  if (isHostedJudgeKind(input.kind)) {
    const { route } = input as {
      readonly route: { readonly provider: string; readonly model: string; readonly endpoint: string };
    };
    return {
      judgeId: SETUP_JUDGE_IDS[input.kind],
      kind: input.kind,
      provider: route.provider,
      model: route.model,
      endpoint: route.endpoint,
      promptTemplate: SETUP_PROMPT_TEMPLATES[input.kind],
      protocol: 'noul',
    };
  }
  const { endpoint, model } = input as { readonly endpoint: LocalSetupEndpoint; readonly model: string };
  return {
    judgeId: SETUP_JUDGE_IDS[JUDGE_KIND_LOCAL_ENDPOINT],
    kind: JUDGE_KIND_LOCAL_ENDPOINT,
    provider: 'ollama',
    model,
    endpoint: endpoint.endpoint,
    approvedAddressSet: [endpoint.address],
    promptTemplate: SETUP_PROMPT_TEMPLATES[JUDGE_KIND_LOCAL_ENDPOINT],
    protocol: 'noul',
  };
}

/**
 * The budget setup approves for `provider`: the default when there is none, or the active one with the provider's
 * default ceiling added when it has none for it. `null` when the active budget already covers the provider.
 */
export function setupBudgetDocument(
  active: CanonicalJudgeBudgetDocument | null,
  provider: string,
  nextVersion: number,
): CanonicalJudgeBudgetDocument | null {
  if (active?.providers.some((entry) => entry.provider === provider)) return null;
  const providers = [...(active?.providers ?? []), { provider, ...DEFAULT_SETUP_LIMITS }].sort((left, right) =>
    left.provider < right.provider ? -1 : left.provider > right.provider ? 1 : 0,
  );
  return {
    budgetId: JUDGE_BUDGET_ID,
    version: nextVersion,
    global: active?.global ?? { ...DEFAULT_SETUP_LIMITS },
    providers,
  };
}
