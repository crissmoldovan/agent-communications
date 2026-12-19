import { randomUUID } from 'node:crypto';
import {
  aiAccountEnabledIn,
  assertAiAccount,
  CommsError,
  type Config,
  lookupName,
  openCore,
  parseOrganisation,
  resolvePaths,
  TENANT_PERSONAL,
  tenantJobsEnabled,
  tenantOfAccounts,
} from '@agentcomms/core';
import { EventControlClient } from '../control/client.ts';
import { MAX_CONTROL_FRAME_BYTES } from '../control/protocol.ts';
import { aiAccountOf } from '../domain/ai-accounts.ts';
import {
  CLAUDE_CLI_BOUND_MS,
  CLAUDE_SESSION_ID,
  type ClaudeTools,
  type ClaudeTurnAnswer,
  describeEnded,
  describeFolder,
  findClaude,
  isClaudeRefusal,
  runClaudeTurn,
} from '../domain/claude-cli.ts';
import {
  type DescribeFolders,
  type DescribeForgetResultV1,
  describeAncestorsClean,
  describeGateway,
  forgetDescribeSession,
  withDescribeTools,
} from '../domain/describe-agent.ts';
import {
  DESCRIBE_LIMITS,
  DESCRIBE_V2_LIMITS,
  type DescribeFrameV2,
  type DescribeProblemV1,
  type DescribePrompt,
  type DescribeProvider,
  type DescribeRequestV2,
  describeProblems,
  isDescribeProvider,
  isDescribeRequestV2,
  parseDescribeRequestV2,
  rawLineProblems,
  trimLinearParts,
  type WorkflowDescribeResultV1,
  type WorkflowDescribeResultV2,
} from '../domain/describe-brief.ts';
import { describeSkillsText } from '../domain/describe-skills.ts';
import type { PersonSetupOrigin } from '../domain/judge-setup.ts';
import { eventPaths } from '../runtime/paths.ts';

/**
 * Describe it (workflows design §11.4, W21): the person's words drafted into a workflow, written nowhere. On the
 * person's own Claude subscription, `claude` runs here, in the CLI process the person started — the event service only
 * gives the prompt and reads the answer back; with a key kept for Analyse, the event service asks the model itself. The
 * draft comes back with where each step came from, the model's questions, and the text's and `workflow check`'s
 * problems. Nothing is saved: a draft becomes a version only when the person saves it, and runs only once they approve.
 *
 * A conversation's turn (0.37.0 round 3, design 2026-10-29-describe-test-bench §1.2–§1.4, §1.11) is the turn loop here:
 * the brief, Claude's turn in the session (a new one, or the one the request names), the event service's read and
 * check, and — when the draft has parse errors or check problems — up to two repair turns of the same session, each
 * with the problems as the parser and checker word them. With a key the same loop runs statelessly, the event service
 * asking the model each round. Progress reaches `onFrame` as it happens: the session, then each stage, the answer's
 * length as it is written and its thinking; the CLI writes each as a line (`--progress ndjson`).
 *
 * Since round 4 (design 2026-10-30-describe-agent §3.1, §3.3) a conversation's turn on the person's own Claude can look
 * things up: when its request names accounts (`lookups`), each run of `claude` — the turn and its repairs — is given
 * the person's own `agentcomms` gateway in `--describe` mode, kept to those accounts, and the allow-listed tools, and its
 * first turn's brief takes the Describe skills as text. A key provider, a version 1 request and a
 * request with no accounts are run as round 3 runs them, with no tools at all.
 *
 * The person's alone: the CLI refuses the event service's MCP server, an agent's shell and, on macOS, a process the app
 * did not start; the owner takes it only from the person's origin; and no MCP tool reaches it.
 */

interface Options {
  readonly stateDir?: string | undefined;
  /** The folders this CLI is pinned to, beside the state folder: the gateway a turn looks things up through gets them. */
  readonly configDir?: string | undefined;
  readonly dataDir?: string | undefined;
  readonly secretsDir?: string | undefined;
  /** Who is asking, as the CLI found it: the terminal, or the app. */
  readonly origin: PersonSetupOrigin;
  /** The CLI's environment: where `claude` is found, and what it keeps. */
  readonly env?: NodeJS.ProcessEnv | undefined;
  /** Each frame of a conversation's turn as it happens (§1.11; round 4 §2). */
  readonly onFrame?: ((frame: DescribeFrameV2) => void) | undefined;
  /** Stop (§1.3): ends `claude`'s group and the turn. */
  readonly signal?: AbortSignal | undefined;
  /** Test seams: a shorter idle limit or outer bound, a smaller cap. */
  readonly claudeIdleMs?: number | undefined;
  readonly claudeBoundMs?: number | undefined;
  readonly claudeMaxOutputBytes?: number | undefined;
}

/** How a provider is named on a stage line that waits for it (§1.3). */
const PROVIDER_NAMES: Readonly<Record<Exclude<DescribeProvider, 'claude-cli'>, string>> = {
  openrouter: 'OpenRouter',
  anthropic: 'Anthropic',
};

/**
 * Room in one control frame for what a turn sends — a key's whole conversation, a resumed turn's request, a repair —
 * with some to spare for the frame's own fields.
 */
export const DESCRIBE_FRAME_BYTES: number = MAX_CONTROL_FRAME_BYTES - 4096;
const REPAIR_FRAME_BYTES = DESCRIBE_FRAME_BYTES;

/**
 * A conversation's request as one control frame holds it, beside `with_`, what goes with it (design
 * 2026-11-22-describe-linear §5.2): as it is when it fits; else its answers turns' `linear` parts trimmed as the app
 * trims one, the oldest first (`trimLinearParts`). Never refused for them: a request still too large is too large for
 * what else it holds.
 */
export function fitDescribeRequest(
  request: DescribeRequestV2,
  with_: Readonly<Record<string, unknown>>,
): DescribeRequestV2 {
  const size = (fitted: DescribeRequestV2) => Buffer.byteLength(JSON.stringify({ request: fitted, ...with_ }));
  let fitted = request;
  for (let over = size(fitted) - DESCRIBE_FRAME_BYTES; over > 0; over = size(fitted) - DESCRIBE_FRAME_BYTES) {
    const next = trimLinearParts(fitted, over);
    if (next === fitted) break;
    fitted = next;
  }
  return fitted;
}

/** A conversation's request, read strictly and fitted to one control frame with what goes with it. */
function fittedRequest(request: unknown, with_: Readonly<Record<string, unknown>>): DescribeRequestV2 {
  return fitDescribeRequest(parseDescribeRequestV2(request), with_);
}

/** "2 problems", "a problem": a stage line's detail. */
const counted = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** The lines of a draft refused for writing `raw` JSON, from the refusal's details; null for any other error. */
function rawRefusal(error: unknown): number[] | null {
  if (!(error instanceof CommsError) || typeof error.details !== 'object' || error.details === null) return null;
  const details = error.details as { readonly reason?: unknown; readonly lines?: unknown };
  if (details.reason !== 'DESCRIBE_RAW_LINES' || !Array.isArray(details.lines)) return null;
  return details.lines.filter((line): line is number => Number.isSafeInteger(line) && line >= 1);
}

/** What a repair turn tells the model when its answer was not the draft's JSON object at all. */
export const UNREADABLE_ANSWER_PROBLEM =
  'Your answer was not the JSON object the brief asks for. Answer with that object alone, with no words before or after it.';

/**
 * The problems a refused answer is repaired with (the owner, 2026-10-30): the lines a draft may not hold, or an answer
 * that was not a draft at all, which the event service marks `answer: 'unreadable'`; null for any other refusal, which
 * the turn ends with.
 */
function refusalProblems(error: unknown): DescribeProblemV1[] | null {
  const lines = rawRefusal(error);
  if (lines !== null) return rawLineProblems(lines);
  if (!(error instanceof CommsError) || typeof error.details !== 'object' || error.details === null) return null;
  return (error.details as { readonly answer?: unknown }).answer === 'unreadable'
    ? [{ line: null, column: null, step: null, message: UNREADABLE_ANSWER_PROBLEM }]
    : null;
}

/**
 * `workflow describe [--provider claude-cli|openrouter|anthropic]`, its request `{ words, example?, answers?, draft? }`
 * (version 1) or a conversation's turn `{ v: 2, words, turns, draft, session }` (version 2). With no provider named, the
 * person's own Claude is used when it is found on this Mac, else the first key kept for Analyse (§11.4, Q14).
 */
export async function workflowDescribe(
  request: unknown,
  choice: { readonly provider?: DescribeProvider | undefined; readonly tenant?: string | undefined },
  options: Options,
): Promise<WorkflowDescribeResultV1 | WorkflowDescribeResultV2> {
  try {
    return await describeTurn(request, choice, options);
  } catch (error) {
    // Stopped while the event service was asked, or before `claude` started: the same words as a stopped turn.
    if (options.signal?.aborted === true) throw describeEnded('DESCRIBE_STOPPED');
    throw error;
  }
}

/**
 * The workspace a turn is for: the one named; else, as an older app names none, the one its accounts belong to, the look-ups
 * it names, or every account here. Accounts of two workspaces name none, and the person is asked (WS13).
 */
function turnWorkspace(config: Config, named: string | undefined, lookups: readonly string[]): string {
  if (named !== undefined) {
    if (parseOrganisation(named) === null) throw new CommsError('USAGE', 'a workspace is named by its word');
    return named;
  }
  // A name connected nowhere says nothing here: the gateway leaves it out, and says so.
  const looked = lookups.flatMap(
    (name) => lookupName(config, 'inbox', name)?.id ?? lookupName(config, 'account', name)?.id ?? [],
  );
  const ids =
    looked.length > 0
      ? looked
      : [...Object.values(config.inboxes), ...Object.values(config.accounts)].map(({ id }) => id);
  if (ids.length === 0) return TENANT_PERSONAL;
  const tenant = tenantOfAccounts(config, ids);
  if (tenant === null)
    throw new CommsError('USAGE', 'these accounts are not all in one workspace, so say which this draft is for', {
      hint: 'Name it with --tenant <word>.',
    });
  return tenant;
}

async function describeTurn(
  request: unknown,
  choice: { readonly provider?: DescribeProvider | undefined; readonly tenant?: string | undefined },
  options: Options,
): Promise<WorkflowDescribeResultV1 | WorkflowDescribeResultV2> {
  const env = options.env ?? process.env;
  const frame = options.onFrame ?? (() => undefined);
  const signal = options.signal ?? new AbortController().signal;
  const client = new EventControlClient({ stateDir: options.stateDir, clientName: options.origin });
  const v2 = isDescribeRequestV2(request);
  const named = v2 ? (parseDescribeRequestV2(request).lookups?.accounts ?? []) : [];
  const config = await openCore({
    env,
    pathOverrides: {
      ...(options.stateDir === undefined ? {} : { stateDir: options.stateDir }),
      ...(options.configDir === undefined ? {} : { configDir: options.configDir }),
    },
  }).config.load();
  const tenant = turnWorkspace(config, choice.tenant, named);
  // The one named first, then the workspace's job (WS28). What is asked for is refused unless it is enabled here, and
  // before anything starts: `claude` is not spawned, and no key is read.
  const job = tenantJobsEnabled(config, tenant).describe;
  const wanted: DescribeProvider | undefined =
    choice.provider ?? (job === 'claude' ? 'claude-cli' : isDescribeProvider(job) ? job : undefined);
  if (wanted !== undefined) assertAiAccount(config, { tenant, account: aiAccountOf({ describe: wanted }) });
  // With neither, the person's own Claude when it is found and enabled here, else the first key that is.
  const claude =
    wanted === 'claude-cli' || (wanted === undefined && aiAccountEnabledIn(config, 'claude', tenant))
      ? await findClaude(env)
      : null;
  const provider = wanted ?? (claude === null ? undefined : 'claude-cli');
  if (provider !== 'claude-cli') {
    if (!v2)
      return (await client.request(
        'workflow-describe',
        { request, tenant, ...(provider === undefined ? {} : { provider }) },
        { signal },
      )) as WorkflowDescribeResultV1;
    return keyTurn(
      client,
      fittedRequest(request, { tenant, ...(provider === undefined ? {} : { provider }) }),
      provider,
      frame,
      signal,
      tenant,
    );
  }
  if (claude === null)
    throw new CommsError('PROVIDER_UNAVAILABLE', 'Claude Code was not found on this Mac', {
      details: { reason: 'CLAUDE_NOT_FOUND' },
      hint: 'Install and sign in to Claude Code, or describe it with a key kept for Analyse: --provider openrouter or --provider anthropic.',
    });
  // The folders a pin leaves open are the environment's, resolved only when one is needed.
  let resolved: ReturnType<typeof resolvePaths> | undefined;
  const paths = () => {
    resolved ??= resolvePaths({ env });
    return resolved;
  };
  const stateDir = options.stateDir ?? paths().stateDir;
  const folder = await describeFolder(stateDir);
  // Look-ups only for a conversation that names accounts (round 4 §3.5). Before anything is sent: no folder above the
  // describe folder holds instructions Claude would read (L2), and the gateway can start.
  const lookups = v2 ? parseDescribeRequestV2(request).lookups : null;
  const folders = (): DescribeFolders => ({
    configDir: options.configDir ?? paths().configDir,
    stateDir,
    dataDir: options.dataDir ?? paths().dataDir,
    secretsDir: options.secretsDir ?? paths().secretsDir,
  });
  if (lookups !== null) await describeAncestorsClean(folder, env.HOME);
  const gateway =
    lookups === null ? null : await describeGateway({ folders: folders(), tenant, accounts: lookups.accounts });
  // The whole of one person's turn, repairs and all, has one outer bound (§1.3).
  const deadline = Date.now() + (options.claudeBoundMs ?? CLAUDE_CLI_BOUND_MS);
  const run = (
    prompt: DescribePrompt,
    session: { readonly id: string; readonly resume: boolean },
    tools: ClaudeTools | null,
  ) =>
    runClaudeTurn({
      claude,
      prompt: prompt.user,
      system: prompt.system,
      session,
      folder,
      env,
      onFrame: frame,
      signal,
      tools,
      idleMs: options.claudeIdleMs,
      boundMs: Math.max(1, deadline - Date.now()),
      maxOutputBytes: options.claudeMaxOutputBytes,
      // Where the event service finds `claude`'s group if this CLI is killed mid-turn (LOW 6).
      groups: eventPaths(stateDir).root,
    });
  // Each run of `claude` — the turn, a repair — has its own server file, made before it and gone after it. A first
  // turn's brief takes the Describe skills after it, as text (§3.3, M1): the session holds them for every later turn.
  const turn = (prompt: DescribePrompt, session: { readonly id: string; readonly resume: boolean }) =>
    gateway === null
      ? run(prompt, session, null)
      : withDescribeTools(folder, gateway, (tools) =>
          run(
            prompt.system === '' ? prompt : { ...prompt, system: `${prompt.system}\n\n${describeSkillsText()}` },
            session,
            tools,
          ),
        );
  if (!v2) {
    // A version 1 request is one stateless turn, in a session of its own, answered version 1.
    const prompt = (await client.request('workflow-describe-brief', { request, tenant }, { signal })) as DescribePrompt;
    const answer = await turn(prompt, { id: randomUUID(), resume: false });
    return (await client.request(
      'workflow-describe',
      {
        request,
        tenant,
        provider: 'claude-cli',
        answer: answer.text,
        ...(answer.model === null ? {} : { model: answer.model }),
      },
      { signal },
    )) as WorkflowDescribeResultV1;
  }
  return claudeTurn(client, fittedRequest(request, { tenant, mode: 'resume' }), {
    frame,
    signal,
    folder,
    turn,
    tenant,
  });
}

/** A conversation's turn on the person's own Claude (§1.2, §1.4): its session's turn, then up to two repairs. */
async function claudeTurn(
  client: EventControlClient,
  request: DescribeRequestV2,
  context: {
    readonly frame: (frame: DescribeFrameV2) => void;
    readonly signal: AbortSignal;
    readonly folder: string;
    readonly tenant: string;
    readonly turn: (
      prompt: DescribePrompt,
      session: { readonly id: string; readonly resume: boolean },
    ) => Promise<ClaudeTurnAnswer>;
  },
): Promise<WorkflowDescribeResultV2> {
  const { frame, signal } = context;
  const brief = async (mode: 'whole' | 'resume', repair?: readonly DescribeProblemV1[]) =>
    (await client.request(
      'workflow-describe-brief',
      { request, tenant: context.tenant, mode, ...(repair === undefined ? {} : { repair }) },
      { signal },
    )) as DescribePrompt;
  let session = { id: request.session ?? randomUUID(), resume: request.session !== null };
  frame({ frame: 'session', id: session.id, folder: context.folder });
  frame({ frame: 'stage', stage: 'reading' });
  frame({ frame: 'stage', stage: 'names' });
  let prompt = await brief(session.resume ? 'resume' : 'whole');
  frame({ frame: 'stage', stage: 'writing' });
  let answer: ClaudeTurnAnswer;
  try {
    answer = await context.turn(prompt, session);
  } catch (error) {
    // A session Claude no longer has (never saved, or removed) starts again under its id, with the whole conversation.
    if (!isClaudeRefusal(error, 'CLAUDE_SESSION_GONE')) throw error;
    session = { id: session.id, resume: false };
    prompt = await brief('whole');
    answer = await context.turn(prompt, session);
  }
  let repairs = 0;
  for (;;) {
    frame({ frame: 'stage', stage: 'checking' });
    let result: WorkflowDescribeResultV2 | null = null;
    let problems: DescribeProblemV1[];
    try {
      result = (await client.request(
        'workflow-describe',
        {
          request,
          tenant: context.tenant,
          provider: 'claude-cli',
          answer: answer.text,
          ...(answer.model === null ? {} : { model: answer.model }),
        },
        { signal },
      )) as WorkflowDescribeResultV2;
      problems = describeProblems(result);
    } catch (error) {
      const found = refusalProblems(error);
      if (found === null || repairs >= DESCRIBE_V2_LIMITS.repairs) throw error;
      problems = found;
    }
    if (result !== null && (problems.length === 0 || repairs >= DESCRIBE_V2_LIMITS.repairs))
      return finished({ ...result, session: answer.session, repairs }, frame);
    repairs += 1;
    frame({ frame: 'stage', stage: 'repairing', detail: counted(problems.length, 'problem', 'problems') });
    // The repair is the same session's next turn: it holds the draft the problems are in.
    const repair = await brief('resume', problems);
    frame({ frame: 'stage', stage: 'writing' });
    try {
      answer = await context.turn(repair, { id: answer.session.id, resume: true });
    } catch (error) {
      // A repair that ends early — Claude silent, the bound, a failure — leaves the draft it was repairing, with its
      // problems, as the last repair does (the owner, 2026-11-02, lost a draft to a repair that never started on a
      // busy Mac). Stop is the person's, and ends the turn as it says.
      if (result === null || isClaudeRefusal(error, 'DESCRIBE_STOPPED')) throw error;
      return finished({ ...result, session: answer.session, repairs }, frame);
    }
  }
}

/** A conversation's turn with a key (§1.2, §1.4): stateless, the event service asking the model each round. */
async function keyTurn(
  client: EventControlClient,
  request: DescribeRequestV2,
  provider: Exclude<DescribeProvider, 'claude-cli'> | undefined,
  frame: (frame: DescribeFrameV2) => void,
  signal: AbortSignal,
  tenant: string,
): Promise<WorkflowDescribeResultV2> {
  const waiting = () =>
    frame({
      frame: 'stage',
      stage: 'waiting-provider',
      ...(provider === undefined ? {} : { detail: PROVIDER_NAMES[provider] }),
    });
  frame({ frame: 'stage', stage: 'reading' });
  frame({ frame: 'stage', stage: 'names' });
  let repair: readonly DescribeProblemV1[] | undefined;
  let repairDraft: string | undefined;
  let repairs = 0;
  for (;;) {
    waiting();
    let result: WorkflowDescribeResultV2 | null = null;
    let problems: DescribeProblemV1[];
    try {
      const args = {
        request,
        tenant,
        ...(provider === undefined ? {} : { provider }),
        ...(repair === undefined ? {} : { repair }),
      };
      // The person's draft and the draft the problems are in both go; when the two are too much for one request, the
      // problems go alone, to be fixed in the person's draft.
      const withDraft = repairDraft === undefined ? args : { ...args, repairDraft };
      const fits =
        repairDraft === undefined ||
        (Buffer.byteLength(repairDraft) <= DESCRIBE_LIMITS.textBytes &&
          Buffer.byteLength(JSON.stringify(withDraft)) <= REPAIR_FRAME_BYTES);
      result = (await client.request('workflow-describe', fits ? withDraft : args, {
        signal,
      })) as WorkflowDescribeResultV2;
      frame({ frame: 'stage', stage: 'checking' });
      problems = describeProblems(result);
    } catch (error) {
      const found = refusalProblems(error);
      if (found === null || repairs >= DESCRIBE_V2_LIMITS.repairs) throw error;
      problems = found;
    }
    if (result !== null && (problems.length === 0 || repairs >= DESCRIBE_V2_LIMITS.repairs))
      return finished({ ...result, repairs }, frame);
    repairs += 1;
    frame({ frame: 'stage', stage: 'repairing', detail: counted(problems.length, 'problem', 'problems') });
    // The model holds nothing: the draft the problems are in goes again, and the problems with it. That draft is the
    // model's as the event service read it back, with the person's values in it: the request stays the person's, so
    // the event service sends it through the placeholders it read it back with, never with their values (security
    // review of 0.37.0 round 3, M1). A draft refused for raw lines never comes back, so its repair redrafts from the
    // draft before it.
    if (result !== null) repairDraft = result.text;
    repair = problems;
  }
}

/**
 * The result, after the stage that says how many questions it asks, when it asks any. The app offers one team list a
 * turn (design 2026-11-22-describe-linear §5.3): when the repairs left a second pick, only the first keeps it.
 */
function finished(given: WorkflowDescribeResultV2, frame: (frame: DescribeFrameV2) => void): WorkflowDescribeResultV2 {
  const first = given.questions.findIndex((question) => question.pick !== null);
  const result = given.questions.some((question, index) => question.pick !== null && index !== first)
    ? {
        ...given,
        questions: given.questions.map((question, index) => (index === first ? question : { ...question, pick: null })),
      }
    : given;
  if (result.questions.length > 0)
    frame({ frame: 'stage', stage: 'asking', detail: counted(result.questions.length, 'question', 'questions') });
  return result;
}

/**
 * `workflow describe --forget <session>` (0.37.0 round 4, security review L7): one Describe it conversation removed from
 * Claude's history on this Mac — what the agent read in it included — for the describe folder alone, and nothing else.
 * The person's alone, as Describe it is: the CLI refuses the event service's MCP server, an agent's shell and, on macOS,
 * a process the app did not start before it is reached. It writes nothing of Agent Comms' own and asks no owner.
 */
export async function workflowDescribeForget(
  session: string,
  options: { readonly stateDir?: string | undefined; readonly env?: NodeJS.ProcessEnv | undefined },
): Promise<DescribeForgetResultV1> {
  const env = options.env ?? process.env;
  if (typeof session !== 'string' || !CLAUDE_SESSION_ID.test(session))
    throw new CommsError('USAGE', 'a Describe it conversation is forgotten by its session’s id, a UUID');
  return forgetDescribeSession({
    stateDir: options.stateDir ?? resolvePaths({ env }).stateDir,
    session,
    sessionId: CLAUDE_SESSION_ID,
    env,
  });
}
