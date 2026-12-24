import { createInterface } from 'node:readline/promises';
import {
  type AppOriginQuestion,
  agentMarker,
  appApproverOf,
  appsThatMay,
  CommsError,
  canPrompt,
  type DesktopOrigin,
  desktopAppOrigin,
  escapeForDisplay,
  isCommsError,
  isDangerous,
  resolvePaths,
  SESSION_BOARD_REFUSED,
  sessionBoardMayNot,
  withMarkerHint,
} from '@agentcomms/core';
import { Command, CommanderError, Option } from 'commander';
import type { CanonicalFullRuleDocument } from '../domain/activation-documents.ts';
import { ANALYSE_CHOICES_IN_WORDS, isAnalyseChoice } from '../domain/analyse-model.ts';
import {
  DESCRIBE_PROVIDERS,
  type DescribeFrameV2,
  type DescribeProvider,
  isDescribeProvider,
  isDescribeRequestV2,
  parseDescribeRequest,
  parseDescribeRequestV2,
  type WorkflowDescribeResultV2,
} from '../domain/describe-brief.ts';
import { judgeRouteById, judgeSubscriptionRouteById } from '../domain/judge-routes.ts';
import {
  type ApprovalAnswerOrigin,
  changeAtTerminal,
  isSetupJudgeKind,
  localSetupEndpoint,
  localSetupModel,
  PERSON_SETUP_ORIGINS,
  type PersonSetupOrigin,
  ruleApprovalWords,
  SESSION_BOARD_APPROVAL_ORIGIN,
  testBuildOutsideProfile,
} from '../domain/judge-setup.ts';
import { isJevProvider, JEV_PROVIDERS } from '../domain/judges.ts';
import type { LaneListResultV1 } from '../domain/lanes.ts';
import { isHostedJudgeKind, JUDGE_KIND_LAYA, JUDGE_KIND_TYPESAFE } from '../domain/lifecycle.ts';
import { EVENT_SECRET_PROVIDER_WORDS, isEventSecretProvider } from '../domain/providers.ts';
import { approvalViewForAgent } from '../mcp/agent-approval-view.ts';
import type { TerminalApprovalStart } from '../operations/approve.ts';
import {
  B3_SECRET_TERMINAL_ORIGIN,
  type B3ApprovalPreviewContext,
  type B3CliRegistrar,
  type B3ControlOperation,
  type B3PendingTargetSelectorV1,
  isB3SecretOperation,
  renderB3ApprovalPreviewV1,
} from '../operations/b3-contract.ts';
import type { PendingRuleJudgeTestSelector } from '../runtime/b3-pending-rule-judge-test.ts';
import { parseJudgeShowArguments } from '../runtime/judge-show.ts';
import { ruleShowForAgent } from '../runtime/rule-show.ts';
import { withinTestProfile } from '../runtime/test-profile.ts';
import { parseCaseInput, parseCasesRunRequest } from '../runtime/workflow/cases.ts';
import { RUN_STATES, type RunState } from '../runtime/workflow/run-show.ts';
import { assertHumanTerminal, dryRunRecordAsData, renderDryRunList, renderDryRunRecord } from '../targets/dry-run.ts';
import {
  assertNotMcpServer,
  MCP_SERVER_MARKER,
  markMcpServerProcess,
  renderQueueItem,
  renderQueueList,
} from '../targets/queue.ts';
import { VERSION } from '../version.ts';

/**
 * A function of a module this program does not import until the function is called. The program is made for every
 * command, its version and help too, so whatever it imports at the top every one of them loads: the operations, and
 * through them the MCP server, the owner's runtime and every channel's package, took seconds on a busy Mac before an
 * argument was read. Each command now loads what its action calls, when it calls it. A function that answered at once
 * answers a promise instead, and its callers await it.
 */
type Lazy<F> = F extends (...args: infer A) => infer R ? (...args: A) => Promise<Awaited<R>> : never;

function lazy<M, K extends keyof M>(load: () => Promise<M>, name: K): Lazy<M[K]> {
  const call = async (...args: unknown[]) => ((await load())[name] as (...args: unknown[]) => unknown)(...args);
  return call as Lazy<M[K]>;
}

const createEventsMcpServer = lazy(() => import('../mcp/server.ts'), 'createEventsMcpServer');
const integrationSet = lazy(() => import('../operations/agent-sessions.ts'), 'integrationSet');
const integrationFoldersTicket = lazy(() => import('../operations/agent-sessions.ts'), 'integrationFoldersTicket');
const sessionQueueDrop = lazy(() => import('../operations/agent-sessions.ts'), 'sessionQueueDrop');
const sessionQueueList = lazy(() => import('../operations/agent-sessions.ts'), 'sessionQueueList');
const nativeSession = lazy(() => import('../operations/native-sessions.ts'), 'nativeSession');
const relaySessionEvents = lazy(() => import('../operations/agent-sessions.ts'), 'relaySessionEvents');
const relaySessionShow = lazy(() => import('../operations/agent-sessions.ts'), 'relaySessionShow');
const relaySessionsList = lazy(() => import('../operations/agent-sessions.ts'), 'relaySessionsList');
const aiAccountsList = lazy(() => import('../operations/ai-accounts.ts'), 'aiAccountsList');
const aiDisable = lazy(() => import('../operations/ai-accounts.ts'), 'aiDisable');
const aiEnable = lazy(() => import('../operations/ai-accounts.ts'), 'aiEnable');
const aiUses = lazy(() => import('../operations/ai-accounts.ts'), 'aiUses');
const ruleAnalyse = lazy(() => import('../operations/analyse.ts'), 'ruleAnalyse');
const peopleMatch = lazy(() => import('../operations/people-match.ts'), 'peopleMatch');
const workflowDiscover = lazy(() => import('../operations/workflow-discover.ts'), 'workflowDiscover');
const workflowDiscoverWriteup = lazy(() => import('../operations/workflow-discover.ts'), 'workflowDiscoverWriteup');
const workflowFindingsList = lazy(() => import('../operations/discover-findings.ts'), 'workflowFindingsList');
const workflowFindingShow = lazy(() => import('../operations/discover-findings.ts'), 'workflowFindingShow');
const workflowFindingWriteup = lazy(() => import('../operations/discover-findings.ts'), 'workflowFindingWriteup');
const workflowFindingRemove = lazy(() => import('../operations/discover-findings.ts'), 'workflowFindingRemove');
const workflowFindingRestore = lazy(() => import('../operations/discover-findings.ts'), 'workflowFindingRestore');
const workflowFindingMade = lazy(() => import('../operations/discover-findings.ts'), 'workflowFindingMade');
const workflowFind = lazy(() => import('../operations/discover-findings.ts'), 'workflowFind');
const approvalView = lazy(() => import('../operations/approval-view.ts'), 'approvalView');
const approve = lazy(() => import('../operations/approve.ts'), 'approve');
const approveEnableAllFromApp = lazy(() => import('../operations/approve.ts'), 'approveEnableAllFromApp');
const approveRuleFromApp = lazy(() => import('../operations/approve.ts'), 'approveRuleFromApp');
const disclosureChallenge = lazy(() => import('../operations/approve.ts'), 'disclosureChallenge');
const pendingRuleJudgeTest = lazy(() => import('../operations/approve.ts'), 'pendingRuleJudgeTest');
const pendingTargetTest = lazy(() => import('../operations/approve.ts'), 'pendingTargetTest');
const catalogueList = lazy(() => import('../operations/catalogue.ts'), 'catalogueList');
const catalogueShow = lazy(() => import('../operations/catalogue.ts'), 'catalogueShow');
const decideHeld = lazy(() => import('../operations/deliveries.ts'), 'decideHeld');
const deliveriesList = lazy(() => import('../operations/deliveries.ts'), 'deliveriesList');
const deliveryShow = lazy(() => import('../operations/deliveries.ts'), 'deliveryShow');
const dropDelivery = lazy(() => import('../operations/deliveries.ts'), 'dropDelivery');
const heldList = lazy(() => import('../operations/deliveries.ts'), 'heldList');
const resendDelivery = lazy(() => import('../operations/deliveries.ts'), 'resendDelivery');
const retryDelivery = lazy(() => import('../operations/deliveries.ts'), 'retryDelivery');
const disableAll = lazy(() => import('../operations/disable-all.ts'), 'disableAll');
const doctor = lazy(() => import('../operations/doctor.ts'), 'doctor');
const dryrunList = lazy(() => import('../operations/dryrun.ts'), 'dryrunList');
const dryrunShow = lazy(() => import('../operations/dryrun.ts'), 'dryrunShow');
const enableAll = lazy(() => import('../operations/enable-all.ts'), 'enableAll');
const integrationShow = lazy(() => import('../operations/integrations.ts'), 'integrationShow');
const addJudge = lazy(() => import('../operations/judges.ts'), 'addJudge');
const budgetShow = lazy(() => import('../operations/judges.ts'), 'budgetShow');
const disableJudgeKind = lazy(() => import('../operations/judges.ts'), 'disableJudgeKind');
const enableJudgeKind = lazy(() => import('../operations/judges.ts'), 'enableJudgeKind');
const judgeKindsList = lazy(() => import('../operations/judges.ts'), 'judgeKindsList');
const judgeLocalStatus = lazy(() => import('../operations/judges.ts'), 'judgeLocalStatus');
const judgeLocalPull = lazy(() => import('../operations/judges.ts'), 'judgeLocalPull');
const judgeModelStatus = lazy(() => import('../operations/judges.ts'), 'judgeModelStatus');
const judgeRoutes = lazy(() => import('../operations/judges.ts'), 'judgeRoutes');
const judgeSetup = lazy(() => import('../operations/judges.ts'), 'judgeSetup');
const layaSetup = lazy(() => import('../operations/judges.ts'), 'layaSetup');
const judgeShow = lazy(() => import('../operations/judges.ts'), 'judgeShow');
const judgesList = lazy(() => import('../operations/judges.ts'), 'judgesList');
const judgeTest = lazy(() => import('../operations/judges.ts'), 'judgeTest');
const removeJudge = lazy(() => import('../operations/judges.ts'), 'removeJudge');
const removeJudgeModel = lazy(() => import('../operations/judges.ts'), 'removeJudgeModel');
const updateBudget = lazy(() => import('../operations/judges.ts'), 'updateBudget');
const updateJudge = lazy(() => import('../operations/judges.ts'), 'updateJudge');
const laneBind = lazy(() => import('../operations/lanes.ts'), 'laneBind');
const laneList = lazy(() => import('../operations/lanes.ts'), 'laneList');
const laneUnbind = lazy(() => import('../operations/lanes.ts'), 'laneUnbind');
const linearAdd = lazy(() => import('../operations/linear-connections.ts'), 'linearAdd');
const linearCheck = lazy(() => import('../operations/linear-connections.ts'), 'linearCheck');
const linearConnectionsList = lazy(() => import('../operations/linear-connections.ts'), 'linearConnectionsList');
const linearKeySet = lazy(() => import('../operations/linear-connections.ts'), 'linearKeySet');
const linearRemove = lazy(() => import('../operations/linear-connections.ts'), 'linearRemove');
const linearTeams = lazy(() => import('../operations/linear-connections.ts'), 'linearTeams');
const linearUses = lazy(() => import('../operations/linear-connections.ts'), 'linearUses');
const linearPeople = lazy(() => import('../operations/linear-connections.ts'), 'linearPeople');
const linearConnectStart = lazy(() => import('../operations/linear-connections.ts'), 'linearConnectStart');
const linearConnectWait = lazy(() => import('../operations/linear-connections.ts'), 'linearConnectWait');
const linearConnectCancel = lazy(() => import('../operations/linear-connections.ts'), 'linearConnectCancel');
const linearApprove = lazy(() => import('../operations/linear-connections.ts'), 'linearApprove');
const messageShow = lazy(() => import('../operations/messages.ts'), 'messageShow');
const messagesList = lazy(() => import('../operations/messages.ts'), 'messagesList');
const pause = lazy(() => import('../operations/pause.ts'), 'pause');
const resume = lazy(() => import('../operations/pause.ts'), 'resume');
const projectAdd = lazy(() => import('../operations/projects.ts'), 'projectAdd');
const projectFolder = lazy(() => import('../operations/projects.ts'), 'projectFolder');
const projectMove = lazy(() => import('../operations/projects.ts'), 'projectMove');
const projectRemove = lazy(() => import('../operations/projects.ts'), 'projectRemove');
const projectScan = lazy(() => import('../operations/projects.ts'), 'projectScan');
const projectShow = lazy(() => import('../operations/projects.ts'), 'projectShow');
const projectsList = lazy(() => import('../operations/projects.ts'), 'projectsList');
const projectUpdate = lazy(() => import('../operations/projects.ts'), 'projectUpdate');
const projectUses = lazy(() => import('../operations/projects.ts'), 'projectUses');
const providerKeyRemove = lazy(() => import('../operations/providers.ts'), 'providerKeyRemove');
const providerKeySet = lazy(() => import('../operations/providers.ts'), 'providerKeySet');
const providerList = lazy(() => import('../operations/providers.ts'), 'providerList');
const queueClear = lazy(() => import('../operations/queue.ts'), 'queueClear');
const queueCounts = lazy(() => import('../operations/queue.ts'), 'queueCounts');
const queueDismiss = lazy(() => import('../operations/queue.ts'), 'queueDismiss');
const queueDone = lazy(() => import('../operations/queue.ts'), 'queueDone');
const queueItems = lazy(() => import('../operations/queue.ts'), 'queueItems');
const queueList = lazy(() => import('../operations/queue.ts'), 'queueList');
const queueReopen = lazy(() => import('../operations/queue.ts'), 'queueReopen');
const queueShow = lazy(() => import('../operations/queue.ts'), 'queueShow');
const ruleCheck = lazy(() => import('../operations/rule-check.ts'), 'ruleCheck');
const ruleTest = lazy(() => import('../operations/rule-test.ts'), 'ruleTest');
const ruleTestRetained = lazy(() => import('../operations/rule-test.ts'), 'ruleTestRetained');
const createRule = lazy(() => import('../operations/rules.ts'), 'createRule');
const disableRule = lazy(() => import('../operations/rules.ts'), 'disableRule');
const enableRule = lazy(() => import('../operations/rules.ts'), 'enableRule');
const removeRule = lazy(() => import('../operations/rules.ts'), 'removeRule');
const ruleShow = lazy(() => import('../operations/rules.ts'), 'ruleShow');
const rulesList = lazy(() => import('../operations/rules.ts'), 'rulesList');
const updateRule = lazy(() => import('../operations/rules.ts'), 'updateRule');
const runOwner = lazy(() => import('../operations/run.ts'), 'run');
const runCancel = lazy(() => import('../operations/runs.ts'), 'runCancel');
const runShow = lazy(() => import('../operations/runs.ts'), 'runShow');
const runsList = lazy(() => import('../operations/runs.ts'), 'runsList');
const judgeKeyRotate = lazy(() => import('../operations/secrets.ts'), 'judgeKeyRotate');
const judgeKeySet = lazy(() => import('../operations/secrets.ts'), 'judgeKeySet');
const migrateSecrets = lazy(() => import('../operations/secrets.ts'), 'migrateSecrets');
const subscriberSecretCreate = lazy(() => import('../operations/secrets.ts'), 'subscriberSecretCreate');
const subscriberSecretRotate = lazy(() => import('../operations/secrets.ts'), 'subscriberSecretRotate');
const subscriberTokenCreate = lazy(() => import('../operations/secrets.ts'), 'subscriberTokenCreate');
const subscriberTokenRotate = lazy(() => import('../operations/secrets.ts'), 'subscriberTokenRotate');
const subscriberUrlSet = lazy(() => import('../operations/secrets.ts'), 'subscriberUrlSet');
const targetSecretCreate = lazy(() => import('../operations/secrets.ts'), 'targetSecretCreate');
const targetSecretRotate = lazy(() => import('../operations/secrets.ts'), 'targetSecretRotate');
const targetUrlSet = lazy(() => import('../operations/secrets.ts'), 'targetUrlSet');
const sourceShow = lazy(() => import('../operations/sources.ts'), 'sourceShow');
const sourcesList = lazy(() => import('../operations/sources.ts'), 'sourcesList');
const status = lazy(() => import('../operations/status.ts'), 'status');
const stop = lazy(() => import('../operations/stop.ts'), 'stop');
const addSubscriber = lazy(() => import('../operations/subscribers.ts'), 'addSubscriber');
const approveSubscriberFromApp = lazy(() => import('../operations/subscribers.ts'), 'approveSubscriberFromApp');
const enableSubscriber = lazy(() => import('../operations/subscribers.ts'), 'enableSubscriber');
const removeSubscriber = lazy(() => import('../operations/subscribers.ts'), 'removeSubscriber');
const subscribersList = lazy(() => import('../operations/subscribers.ts'), 'subscribersList');
const updateSubscriber = lazy(() => import('../operations/subscribers.ts'), 'updateSubscriber');
const targetResume = lazy(() => import('../operations/target-resume.ts'), 'targetResume');
const targetTest = lazy(() => import('../operations/target-test.ts'), 'targetTest');
const addTarget = lazy(() => import('../operations/targets.ts'), 'addTarget');
const removeTarget = lazy(() => import('../operations/targets.ts'), 'removeTarget');
const targetsList = lazy(() => import('../operations/targets.ts'), 'targetsList');
const updateTarget = lazy(() => import('../operations/targets.ts'), 'updateTarget');
const eventsTenantAdopt = lazy(() => import('../operations/tenants.ts'), 'eventsTenantAdopt');
const tenantUses = lazy(() => import('../operations/tenants.ts'), 'tenantUses');
const workflowCaseAdd = lazy(() => import('../operations/workflow-cases.ts'), 'workflowCaseAdd');
const workflowCaseRemove = lazy(() => import('../operations/workflow-cases.ts'), 'workflowCaseRemove');
const workflowCaseShow = lazy(() => import('../operations/workflow-cases.ts'), 'workflowCaseShow');
const workflowCasesForgetReal = lazy(() => import('../operations/workflow-cases.ts'), 'workflowCasesForgetReal');
const workflowCasesList = lazy(() => import('../operations/workflow-cases.ts'), 'workflowCasesList');
const workflowCasesRun = lazy(() => import('../operations/workflow-cases.ts'), 'workflowCasesRun');
const workflowCaseUpdate = lazy(() => import('../operations/workflow-cases.ts'), 'workflowCaseUpdate');
const workflowExamples = lazy(() => import('../operations/workflow-cases.ts'), 'workflowExamples');
const workflowDescribe = lazy(() => import('../operations/workflow-describe.ts'), 'workflowDescribe');
const workflowDescribeForget = lazy(() => import('../operations/workflow-describe.ts'), 'workflowDescribeForget');
const workflowEventsList = lazy(() => import('../operations/workflow-events.ts'), 'workflowEventsList');
const workflowEventsShow = lazy(() => import('../operations/workflow-events.ts'), 'workflowEventsShow');
const workflowSimplify = lazy(() => import('../operations/workflow-simplify.ts'), 'workflowSimplify');
const requireLaneName = lazy(() => import('../runtime/lanes.ts'), 'requireLaneName');
const requireLaneWindowId = lazy(() => import('../runtime/lanes.ts'), 'requireLaneWindowId');
const localJudgesNotChecked = lazy(() => import('../runtime/local-model-status.ts'), 'localJudgesNotChecked');
const parseMessagesQuery = lazy(() => import('../runtime/messages.ts'), 'parseMessagesQuery');
const requireEventId = lazy(() => import('../runtime/messages.ts'), 'requireEventId');
const parseQueueQuery = lazy(() => import('../runtime/queue.ts'), 'parseQueueQuery');
const requireQueueItemId = lazy(() => import('../runtime/queue.ts'), 'requireQueueItemId');
const parseRuleAnalyseArguments = lazy(() => import('../runtime/rule-analyse.ts'), 'parseRuleAnalyseArguments');
const parsePeopleMatchRequest = lazy(() => import('../domain/people-match.ts'), 'parsePeopleMatchRequest');
const parseWorkflowDiscoverRequest = lazy(
  () => import('../domain/workflow-discover.ts'),
  'parseWorkflowDiscoverRequest',
);
const parseWorkflowWriteupRequest = lazy(
  () => import('../domain/workflow-discover-writeup.ts'),
  'parseWorkflowWriteupRequest',
);
const parseKeptFindingsListRequest = lazy(
  () => import('../domain/discover-findings.ts'),
  'parseKeptFindingsListRequest',
);
const parseKeptFindingRequest = lazy(() => import('../domain/discover-findings.ts'), 'parseKeptFindingRequest');
const parseKeptFindingWriteupRequest = lazy(
  () => import('../domain/discover-findings.ts'),
  'parseKeptFindingWriteupRequest',
);
const parseKeptFindingMadeRequest = lazy(() => import('../domain/discover-findings.ts'), 'parseKeptFindingMadeRequest');
const parseWorkflowFindRequest = lazy(() => import('../domain/discover-findings.ts'), 'parseWorkflowFindRequest');
const parseExamplesRequest = lazy(() => import('../runtime/workflow/examples.ts'), 'parseExamplesRequest');

export interface EventsCliStreams {
  readonly stdin: NodeJS.ReadableStream & { readonly isTTY?: boolean };
  readonly stdout: NodeJS.WritableStream & { readonly isTTY?: boolean };
  readonly stderr: NodeJS.WritableStream & { readonly isTTY?: boolean };
}

export interface EventsCliDeps {
  readonly streams?: EventsCliStreams | undefined;
  readonly startMcp?: (() => Promise<void>) | undefined;
  /** Task 1 seam: later B3 commands share this typed owner path; it registers nothing yet. */
  readonly b3Registrar?: B3CliRegistrar | undefined;
  /** Test-only synthetic hidden-input seam. Production always uses the no-echo terminal reader below. */
  readonly readSecret?: ((prompt: string) => Promise<string>) | undefined;
  /** Tests supply an isolated marker environment; production uses the process environment. */
  readonly env?: NodeJS.ProcessEnv | undefined;
  /** Test-only: where this process came from (core's `desktopAppOrigin`), which production always asks. */
  readonly desktopOrigin?: ((question: AppOriginQuestion) => Promise<DesktopOrigin>) | undefined;
  /** Test-only: a shorter idle limit for the person's own `claude` than Describe it's 120 seconds, a shorter bound. */
  readonly claudeIdleMs?: number | undefined;
  readonly claudeBoundMs?: number | undefined;
  /** Test-only: what a local model server would say to an AI account's check, with no connection made. */
  readonly localModelAnswers?: (() => Promise<boolean>) | undefined;
  /** Test-only: what `run` starts, given the folders it pins; production starts the owner. */
  readonly runOwner?: ((options: RunFolders) => Promise<void>) | undefined;
  /** Test-only: how `linear connect` at a terminal opens Linear's approval page; production opens the browser. */
  readonly openBrowser?: ((url: string) => boolean) | undefined;
}

/** The folders `run` hands the owner: every one its flags or the environment pin, so none falls back to the home's. */
export interface RunFolders {
  readonly stateDir?: string;
  readonly configDir?: string;
  readonly dataDir?: string;
}

interface EventsCliOptions {
  readonly json?: boolean;
  readonly stateDir?: string;
  readonly configDir?: string;
  readonly dataDir?: string;
  readonly secretsDir?: string;
}

/**
 * D13: a terminal never receives a raw control, bidi or invisible character, whatever a stored document holds. The JSON
 * keeps the exact data: every such character is written as its `\uXXXX` escape (a surrogate pair for an astral one),
 * which a terminal shows as text and any JSON reader decodes back to the same value.
 */
export function terminalSafeJson(value: unknown): string {
  let out = '';
  for (const char of JSON.stringify(value) ?? 'null') {
    if (!isDangerous(char.codePointAt(0) ?? 0)) {
      out += char;
      continue;
    }
    for (let index = 0; index < char.length; index += 1)
      out += `\\u${char.charCodeAt(index).toString(16).padStart(4, '0')}`;
  }
  return out;
}

/** The approval preview a person reads before deciding: the B3 terminal renderer, with every dangerous character shown. */
export function renderApprovalViewForTerminal(result: unknown, context: B3ApprovalPreviewContext = {}): string {
  return escapeForDisplay(renderB3ApprovalPreviewV1(result, context).terminal);
}

/** Whether a ready view's rule adds a Linear issue: only then does the terminal ask whether a Linear key is kept. */
function previewHasLinear(result: unknown): boolean {
  if (typeof result !== 'object' || result === null) return false;
  const view = result as {
    readonly kind?: unknown;
    readonly preview?: { readonly rule?: { readonly targets?: unknown } };
  };
  const targets = view.kind === 'READY' ? view.preview?.rule?.targets : undefined;
  return (
    Array.isArray(targets) &&
    targets.some(
      (target) => typeof target === 'object' && target !== null && (target as { kind?: unknown }).kind === 'linear',
    )
  );
}

/**
 * Whether Linear can be asked about a workflow's teams: the old slot holds a key, or this Mac has a connection. The
 * approval says "not connected" only when neither does (workspaces design WS25).
 */
export async function linearIsKnown(options: { readonly stateDir?: string | undefined }): Promise<boolean> {
  const listed = (await providerList(options)) as {
    readonly providers: readonly { readonly id: string; readonly hasKey: boolean }[];
  };
  if (listed.providers.some((entry) => entry.id === 'linear' && entry.hasKey)) return true;
  return (await linearConnectionsList(options)).connections.length > 0;
}

/** The local judges of a ready view's rule whose server can't be asked now, bounded by the status read's own deadline. */
async function localNotCheckedIn(
  result: unknown,
): Promise<readonly { readonly address: string; readonly model: string }[] | undefined> {
  if (typeof result !== 'object' || result === null) return undefined;
  const { preview } = result as { preview?: { kind?: unknown; rule?: unknown } };
  if (preview?.kind !== 'rule') return undefined;
  try {
    return await localJudgesNotChecked(preview.rule as CanonicalFullRuleDocument);
  } catch {
    return undefined;
  }
}

/** Whether a ready view's rule sends to a lane: only then does the terminal read which window each lane is bound to. */
function previewHasLane(result: unknown): boolean {
  if (typeof result !== 'object' || result === null) return false;
  const view = result as {
    readonly kind?: unknown;
    readonly preview?: { readonly rule?: { readonly targets?: unknown } };
  };
  const targets = view.kind === 'READY' ? view.preview?.rule?.targets : undefined;
  return (
    Array.isArray(targets) &&
    targets.some((target) => typeof target === 'object' && target !== null && 'lane' in (target as object))
  );
}

/**
 * An optional test the owner refused is reported and the approval goes on to its challenge (CUE-475): declining the
 * test was always allowed, so a test that could not run must not end the approval for the person.
 */
async function optionalTest(label: Record<string, number>, test: () => Promise<unknown>): Promise<unknown> {
  try {
    return await test();
  } catch (error) {
    if (!isCommsError(error)) throw error;
    return { ...label, test: 'not run', reason: error.message };
  }
}

/** Runs the only interactive terminal approval path; the owner, not this client, made every pending-target selector. */
export async function runTerminalApprovalFlow(input: {
  readonly approvalId: string;
  readonly terminal: { question(prompt: string): Promise<string> };
  readonly start: (approvalId: string) => Promise<TerminalApprovalStart>;
  readonly testPendingTarget: (selector: B3PendingTargetSelectorV1) => Promise<unknown>;
  readonly testPendingRuleJudge?: ((selector: PendingRuleJudgeTestSelector) => Promise<unknown>) | undefined;
  readonly approve: (approvalId: string, answer: string) => Promise<unknown>;
  readonly print: (result: unknown) => void;
}): Promise<void> {
  const start = await input.start(input.approvalId);
  for (let index = 0; index < start.pendingTargetSelectors.length; index += 1) {
    const selector = start.pendingTargetSelectors[index];
    if (selector === undefined) continue;
    const answer = await input.terminal.question(
      `Test pending target ${index + 1} with the fixed synthetic payload before approving? [y/N] `,
    );
    if (/^\s*(?:y|yes)\s*$/iu.test(answer))
      input.print(await optionalTest({ pendingTarget: index + 1 }, () => input.testPendingTarget(selector)));
  }
  for (let index = 0; index < start.pendingRuleJudgeTestSelectors.length; index += 1) {
    const selector = start.pendingRuleJudgeTestSelectors[index];
    if (selector === undefined) continue;
    const answer = await input.terminal.question(
      `Test pending workflow judge ${index + 1} with the fixed synthetic payload before approving? [y/N] `,
    );
    const testPendingRuleJudge = input.testPendingRuleJudge;
    if (/^\s*(?:y|yes)\s*$/iu.test(answer) && testPendingRuleJudge !== undefined)
      input.print(await optionalTest({ pendingRuleJudge: index + 1 }, () => testPendingRuleJudge(selector)));
  }
  const answer = await input.terminal.question(
    `Type this approval challenge: ${escapeForDisplay(start.challenge)}\n> `,
  );
  input.print(await input.approve(input.approvalId, answer));
}

/** Retained dry-run listings as a person reads them: stored rule ids can hold any character a document allowed. */
export function renderDryRunListForTerminal(entries: Parameters<typeof renderDryRunList>[0]): string {
  return escapeForDisplay(renderDryRunList(entries));
}

/** One retained dry-run record as a person reads it; its body is already enveloped, its header ids are not. */
export function renderDryRunRecordForTerminal(record: Parameters<typeof renderDryRunRecord>[0]): string {
  return escapeForDisplay(renderDryRunRecord(record));
}

/** Runs the intentionally small Task B1 command surface. */
export async function run(argv: readonly string[], deps: EventsCliDeps = {}): Promise<number> {
  const streams = deps.streams ?? { stdin: process.stdin, stdout: process.stdout, stderr: process.stderr };
  // The program's version is CLI metadata, not an operation. It is answered only as the sole argument: a program-wide
  // Commander `--version` would swallow the subcommands' own `--version <n>`, and positional parsing would break the
  // trailing `--json` every command documents.
  if (argv.length === 1 && (argv[0] === '--version' || argv[0] === '-V')) {
    streams.stdout.write(`${VERSION}\n`);
    return 0;
  }
  const env = deps.env ?? process.env;
  const program = new Command();
  runEnvironment.set(program, env);
  let ran = false;

  program
    .name('agent-events')
    .description('The local event-emission service: one foreground owner and local control clients.')
    .option('--json', 'write machine-readable output')
    .option('--no-color', 'never colour the output')
    .option('--config-dir <dir>', 'pin the configuration directory for this run')
    .option('--state-dir <dir>', 'pin the state directory for this run')
    .option('--data-dir <dir>', 'pin the data directory for this run')
    .option('--secrets-dir <dir>', 'pin the secrets directory for this run')
    .option('--downloads-dir <dir>', 'pin the downloads directory for this run')
    .configureOutput({
      writeOut: (text) => streams.stdout.write(escapeForDisplay(text)),
      writeErr: (text) => streams.stderr.write(escapeForDisplay(text)),
    })
    .exitOverride();

  program
    .command('status')
    .description('report whether the local event service has an owner')
    .action(async () => {
      ran = true;
      const result = await status(controlOptions(program));
      if (program.opts<EventsCliOptions>().json) streams.stdout.write(`${terminalSafeJson(result)}\n`);
      else streams.stdout.write(`Local event service owner: ${escapeForDisplay(String(result.owner))}\n`);
    });

  program
    .command('run')
    .description('start the foreground local event owner until it receives a clean stop request')
    .action(async () => {
      ran = true;
      await (deps.runOwner ?? runOwner)(runFolders(program));
    });

  program
    .command('stop')
    .description('ask the foreground owner to stop cleanly')
    .option('--for <why>', 'restore: a stop for a backup restore, which keeps the app’s switch on')
    .action(async (options: { for?: string }) => {
      ran = true;
      if (options.for !== undefined && options.for !== 'restore') {
        throw new CommsError('USAGE', '--for takes restore, or is left out');
      }
      const result = await stop({
        ...controlOptions(program),
        ...(options.for === 'restore' ? { for: 'restore' } : {}),
      });
      streams.stdout.write(`${terminalSafeJson(result)}\n`);
    });

  for (const [name, description, operation] of [
    ['pause', 'pause polling, evaluation and delivery claims without purging state', pause],
    ['resume', 'resume operational work retained by pause', resume],
    ['disable-all', 'disable collection, advance the global generation and purge B1 work', disableAll],
    ['enable-all', 'report the standing approval required before collection can be enabled', enableAll],
    [
      'doctor',
      'report content-free lineage, retry, recovery, judge authority, hold-clock and global switch health',
      doctor,
    ],
  ] as const) {
    program
      .command(name)
      .description(description)
      .action(async () => {
        ran = true;
        const result = await operation(controlOptions(program));
        if (program.opts<EventsCliOptions>().json) streams.stdout.write(`${terminalSafeJson(result)}\n`);
        else streams.stdout.write(`${terminalSafeJson(result)}\n`);
      });
  }

  const print = (result: unknown) => streams.stdout.write(`${terminalSafeJson(result)}\n`);
  const humanB3 = async (
    operation: B3ControlOperation,
    args: Record<string, unknown>,
    throughOwner: () => Promise<unknown>,
    /** Where the person is, for a secret operation: the terminal's label, or the attested app's (screens rework §8). */
    secretOrigin: string = B3_SECRET_TERMINAL_ORIGIN,
  ): Promise<unknown> =>
    deps.b3Registrar === undefined
      ? throughOwner()
      : deps.b3Registrar.owner.handle({
          operation,
          args,
          ...(isB3SecretOperation(operation) || operation === 'decideHeld' ? { origin: secretOrigin } : {}),
        });
  const assertHuman = (): void => assertHumanTerminal(env, streams, program.opts<EventsCliOptions>().json === true);
  const hidden = async (prompt: string): Promise<string> =>
    deps.readSecret === undefined ? readHiddenTerminal(streams, prompt) : deps.readSecret(prompt);
  /**
   * A subscriber's or target's secret operation's answer, to where the person is (screens rework §8): at a terminal, as
   * every human result is printed; to the attested app, one JSON line on the pipe the app opened — a generated value
   * once, beside its receipt — and never a terminal's words.
   */
  const printSecretResult = (result: unknown, origin: SecretOrigin): void => {
    if (origin === B3_SECRET_TERMINAL_ORIGIN) {
      printHumanResult(result);
      return;
    }
    if (isTerminalSecretReveal(result)) print({ receipt: result.receipt, shownOnce: result.terminalReveal });
    else print(result);
  };
  const printHumanResult = (result: unknown): void => {
    if (isTerminalSecretReveal(result)) {
      // This is deliberately the sole renderer that ever receives a generated credential.  It runs only after the
      // terminal gate and prints it once, followed by the receipt-shaped record that audit/log/result paths accept.
      streams.stdout.write(`Generated credential (shown once): ${result.terminalReveal}\n`);
      print(result.receipt);
      return;
    }
    if (isRenderedResult(result)) {
      streams.stdout.write(`${escapeForDisplay(result.rendered)}\n`);
      return;
    }
    if (isMigrationResult(result)) {
      streams.stdout.write(`Moved ${result.moved} event secret references.\n`);
      if (result.leftovers.length > 0) {
        streams.stdout.write('Leftover references (retry this migration before rotating):\n');
        for (const reference of result.leftovers) streams.stdout.write(`${escapeForDisplay(reference)}\n`);
      }
      return;
    }
    print(result);
  };
  const jsonArgument = (value: string, name: string): unknown => {
    try {
      return JSON.parse(value);
    } catch {
      throw new CommsError('USAGE', `${name} must be valid JSON`);
    }
  };
  // A document given as `-` is read from stdin (0.33.0 design §3.1): the desktop app hands the rule its editor made,
  // and each target it needs, to `rule create|update -` and `target add|update -` there, so no document rides in argv.
  const documentArgument = async (value: string, name: string): Promise<unknown> =>
    value === '-' ? jsonArgument(await stdinDocument(streams, name), name) : jsonArgument(value, name);
  const catalogueArgument = (
    value: string,
  ): { readonly type: string; readonly version: number; readonly exampleIndex: number } => {
    const match = /^([a-z][a-z0-9]*(?:\.[a-z][a-z0-9-]*)+)@(\d+):(\d+)$/.exec(value);
    if (!match) throw new CommsError('USAGE', 'catalogue example must be type@version:index');
    const version = Number(match[2]);
    const exampleIndex = Number(match[3]);
    if (!Number.isSafeInteger(version) || version < 1 || !Number.isSafeInteger(exampleIndex) || exampleIndex < 0)
      throw new CommsError('USAGE', 'catalogue example must contain a positive version and a non-negative index');
    return { type: match[1] as string, version, exampleIndex };
  };

  const approval = program.command('approval').description('view the authoritative pending disclosure approval');
  approval
    .command('view <approval-id>')
    .requiredOption('--digest <digest>')
    .action(async (approvalId: string, options) => {
      ran = true;
      // An agent's shell, or a program inside the event service's MCP server, gets the agent view: the preview alone,
      // with no challenge issued or shown, as events_approval_view gives it (security review of 0.34.0, finding 3). A
      // marker is a speed bump: a shell without one runs as the person.
      if (agentMarker(env) !== null || (env[MCP_SERVER_MARKER] ?? '') !== '') {
        print(
          approvalViewForAgent(
            await approvalView(approvalId, options.digest as string, { ...controlOptions(program), agentView: true }),
          ),
        );
        return;
      }
      const result = await approvalView(approvalId, options.digest as string, controlOptions(program));
      if (program.opts<EventsCliOptions>().json) print(result);
      else {
        // A rule that sends to a lane already bound adds what that window will read: the preview names the window.
        let lanes: B3ApprovalPreviewContext['lanes'];
        if (previewHasLane(result)) {
          try {
            lanes = ((await laneList(controlOptions(program))) as LaneListResultV1).lanes;
          } catch {
            lanes = undefined;
          }
        }
        // A Linear target's team and labels are checked against Linear only while a Linear key is kept: say when not.
        let linearConnected: boolean | undefined;
        if (previewHasLinear(result)) {
          try {
            linearConnected = await linearIsKnown(controlOptions(program));
          } catch {
            linearConnected = undefined;
          }
        }
        // A local judge's server is asked at preparing, and refused there if it runs the model elsewhere. One that can't be
        // asked is said to be so, here, in the person's own process: it is not passed as fine.
        const localNotChecked = await localNotCheckedIn(result);
        streams.stdout.write(`${renderApprovalViewForTerminal(result, { lanes, linearConnected, localNotChecked })}\n`);
      }
    });
  const catalogue = program.command('catalogue').description('inspect the local event catalogue');
  catalogue.command('list').action(async () => {
    ran = true;
    print(await catalogueList(controlOptions(program)));
  });
  catalogue.command('show <type>').action(async (type: string) => {
    ran = true;
    print(await catalogueShow(type, controlOptions(program)));
  });

  const sources = program.command('sources').description('inspect configured event sources');
  sources.command('list').action(async () => {
    ran = true;
    print(await sourcesList(controlOptions(program)));
  });
  program
    .command('source')
    .description('inspect one configured event source')
    .command('show <source>')
    .action(async (source: string) => {
      ran = true;
      print(await sourceShow(source, controlOptions(program)));
    });

  // One word (workflows design 2026-10-27, W22): a workflow is what the event service stores as a rule version, and the
  // command line says so. `rules` and `rule` stay as aliases, so scripts and the desktop app keep working; the variable
  // names, like every identifier inside, keep saying rule.
  const rules = program.command('workflows').alias('rules').description('inspect immutable local workflow versions');
  rules
    .command('list')
    .option('--removed', 'list removed workflows too, each row saying whether its workflow was removed')
    .action(async (options: { readonly removed?: boolean }) => {
      ran = true;
      print(await rulesList({ ...controlOptions(program), ...(options.removed === true ? { removed: true } : {}) }));
    });
  const rule = program.command('workflow').alias('rule').description('create, inspect and control immutable workflows');
  rule
    .command('show <workflow-id>')
    .option('--version <version>', 'that one version alone, as a run of it draws its graph')
    .action(async (ruleId: string, options: { readonly version?: string }) => {
      ran = true;
      const shown = await ruleShow(ruleId, {
        ...controlOptions(program),
        ...(options.version === undefined ? {} : { version: parseVersion(options.version) }),
      });
      // An agent's shell, or a program inside the event service's MCP server, reads a route step's projects by id and
      // name, without their folders, as events_rule_show gives them (security review of 0.36.0, M3).
      print(agentMarker(env) !== null || (env[MCP_SERVER_MARKER] ?? '') !== '' ? ruleShowForAgent(shown) : shown);
    });
  rule.command('create <document>').action(async (document: string) => {
    ran = true;
    print(await createRule(await documentArgument(document, 'workflow document'), controlOptions(program)));
  });
  rule.command('update <document>').action(async (document: string) => {
    ran = true;
    print(await updateRule(await documentArgument(document, 'workflow document'), controlOptions(program)));
  });
  rule.command('enable <workflow-id> <version>').action(async (ruleId: string, version: string) => {
    ran = true;
    print(await enableRule(ruleId, parseVersion(version), controlOptions(program)));
  });
  for (const [name, operation] of [
    ['disable', disableRule],
    ['remove', removeRule],
  ] as const) {
    rule.command(`${name} <workflow-id>`).action(async (ruleId: string) => {
      ran = true;
      print(await operation(ruleId, controlOptions(program)));
    });
  }
  rule.command('test <document> <catalogue-example>').action(async (document: string, catalogueExample: string) => {
    ran = true;
    // A workflow with a flow is walked over the example (0.36.0 §7.7): each step named answers as asked, every other
    // with its first outcome. `-` reads the document from stdin, as the app gives it.
    const outcomes = outcomeArguments(ruleTestCommand.opts<{ readonly outcome: string[] }>().outcome);
    print(
      await ruleTest(await documentArgument(document, 'workflow document'), catalogueArgument(catalogueExample), {
        ...controlOptions(program),
        ...(outcomes === undefined ? {} : { outcomes }),
      }),
    );
  });
  // The command just made: the guarded line above is left as it is, and its option is added here.
  const ruleTestCommand = rule.commands.at(-1) as Command;
  ruleTestCommand
    .description('try a workflow on a catalogue example; a flow is walked, each effect a would, with no I/O')
    .option(
      '--outcome <step=outcome>',
      'the outcome a step of the flow answers with (repeat for more); every other step answers its first',
      collect,
      [],
    );
  rule
    .command('test-retained <event-id>')
    .addOption(
      new Option(
        '--workflow <workflow-id>',
        'the workflow to try on the retained event, at the version --version names (required)',
      ),
    )
    .addOption(new Option('--rule <workflow-id>').hideHelp())
    .requiredOption('--version <version>')
    .action(async (eventId: string, options, command: Command) => {
      ran = true;
      // `--workflow` is required, and the hidden `--rule` it replaced still names the same workflow (W22). Checked
      // before the terminal is, as Commander checks a required option.
      const ruleId = workflowOption(options, command, true) as string;
      assertHuman();
      const ruleVersion = parseVersion(options.version as string);
      printHumanResult(
        await humanB3('ruleTestRetained', { eventId, ruleId, ruleVersion }, () =>
          ruleTestRetained(eventId, ruleId, ruleVersion, controlOptions(program)),
        ),
      );
    });
  rule
    .command('check <document>')
    .description('check a workflow document as the event service reads it, every problem named; - reads it from stdin')
    .action(async (document: string) => {
      ran = true;
      // The person's own check says why, and what fixes it. Anyone else, an agent's shell included, gets kinds and steps.
      const origin = await personSetupOrigin('check a workflow', {
        action: 'projects',
        terminal: 'output',
        unattested: 'accept',
      }).catch(() => undefined);
      print(
        await ruleCheck(await documentArgument(document, 'workflow document'), {
          ...controlOptions(program),
          ...(origin === undefined ? {} : { origin }),
        }),
      );
    });
  // A simpler version (0.37.0 round 3 §4.3): content-free and writing nothing, so CLI and MCP alike, as check is.
  rule
    .command('simplify <document>')
    .description(
      'propose a simpler workflow that does the same: steps nothing reaches, checks that decide nothing, a repeated check, a one-branch split — each change alone and all together; - reads the document from stdin; nothing is saved',
    )
    .action(async (document: string) => {
      ran = true;
      print(await workflowSimplify(await documentArgument(document, 'workflow document'), controlOptions(program)));
    });
  // A workflow's runs (0.36.0 workflows design §7.6, §11.1): `runs`, not `run`, which starts the service. Each command is
  // the person's alone, from the app or their terminal: personSetupOrigin refuses the event service's MCP server, an
  // agent's shell and, on macOS, a process the app did not start, before anything is asked; the owner takes them only
  // from the person's origin; and no tool reads or cancels a run.
  const asPersonForRuns = (what: string) =>
    personSetupOrigin(what, {
      where: "Workflows, a workflow's Runs",
      action: 'runs',
      terminal: 'output',
      // Nothing here loosens anything: a list and a run are read, and a cancel is a tightening.
      unattested: 'accept',
    });
  const runs = program
    .command('runs')
    .description("a workflow's runs: list them, show one, cancel one (a person only)");
  runs
    .command('list')
    .description(
      'list the runs, newest first, at most 200: their state, version and what each waits on (a person only)',
    )
    .option('--workflow <workflow-id>', "only this workflow's runs")
    .option('--state <state>', `only the runs in this state: ${RUN_STATES.join(', ')}`)
    .action(async (options: { readonly workflow?: string; readonly state?: string }) => {
      ran = true;
      const origin = await asPersonForRuns("list your workflows' runs");
      if (options.state !== undefined && !(RUN_STATES as readonly string[]).includes(options.state))
        throw new CommsError('USAGE', `a run's state is ${RUN_STATES.join(', ')}`);
      print(
        await runsList({
          ...controlOptions(program),
          origin,
          ruleId: options.workflow,
          state: options.state as RunState | undefined,
        }),
      );
    });
  runs
    .command('show <run-id>')
    .description(
      "show one run of the version it started on: its path, each step's outcome, output and wait, and the events it raised (a person only)",
    )
    .action(async (runId: string) => {
      ran = true;
      const origin = await asPersonForRuns('see a run');
      print(await runShow(runId, { ...controlOptions(program), origin }));
    });
  runs
    .command('cancel <run-id>')
    .description(
      'cancel a live run at once: its waiting deliveries and undelivered events are cancelled and what it kept purged (a person only)',
    )
    .option('--interrupt', 'also interrupt the turn it gave a session; without it, that turn runs on')
    .action(async (runId: string, options: { readonly interrupt?: boolean }) => {
      ran = true;
      const origin = await asPersonForRuns('cancel a run');
      print(await runCancel(runId, { interrupt: options.interrupt === true }, { ...controlOptions(program), origin }));
    });

  // A workflow's test cases (0.37.0 round 3, design 2026-10-29-describe-test-bench §2.4): messages run through a
  // workflow with nothing sent. A case can hold a real message, so each command is the person's alone, from the app or
  // their terminal, as runs are: personSetupOrigin refuses the event service's MCP server, an agent's shell and, on
  // macOS, a process the app did not start, before anything is read; the owner takes them only from the person's origin.
  const asPersonForCases = (what: string) =>
    personSetupOrigin(what, {
      where: "Workflows, a workflow's Test panel",
      action: 'cases',
      terminal: 'output',
      // Nothing here loosens anything: a case is the person's own test, and running one sends, starts and writes nothing.
      unattested: 'accept',
    });
  const cases = rule
    .command('cases')
    .description("a workflow's test cases: messages run through it with nothing sent (a person only)");
  cases
    .command('list <workflow-id>')
    .description("list a workflow's test cases, oldest first, each with its last result (a person only)")
    .action(async (ruleId: string) => {
      ran = true;
      const origin = await asPersonForCases("list a workflow's test cases");
      print(await workflowCasesList(ruleId, { ...controlOptions(program), origin }));
    });
  cases
    .command('show <case-id>')
    .description('show one test case: its message, answers, what should happen and its last result (a person only)')
    .action(async (caseId: string) => {
      ran = true;
      const origin = await asPersonForCases('see a test case');
      print(await workflowCaseShow(caseId, { ...controlOptions(program), origin }));
    });
  cases
    .command('add <workflow-id> <case>')
    .description('add a test case to a workflow, at most 200 a workflow; - reads it from stdin as JSON (a person only)')
    .action(async (ruleId: string, caseText: string) => {
      ran = true;
      const origin = await asPersonForCases('add a test case');
      // The owner reads it again; reading it here first gives a bad case its exit (64) before anything is asked.
      const input = parseCaseInput(await documentArgument(caseText, 'test case'));
      print(await workflowCaseAdd(ruleId, input, { ...controlOptions(program), origin }));
    });
  cases
    .command('update <case-id> <case>')
    .description("replace a test case's fields; - reads them from stdin as JSON (a person only)")
    .action(async (caseId: string, caseText: string) => {
      ran = true;
      const origin = await asPersonForCases('change a test case');
      const input = parseCaseInput(await documentArgument(caseText, 'test case'));
      print(await workflowCaseUpdate(caseId, input, { ...controlOptions(program), origin }));
    });
  cases
    .command('remove <case-id>')
    .description('remove one test case (a person only)')
    .action(async (caseId: string) => {
      ran = true;
      const origin = await asPersonForCases('remove a test case');
      print(await workflowCaseRemove(caseId, { ...controlOptions(program), origin }));
    });
  cases
    .command('forget-real <workflow-id>')
    .description('remove every test case of a workflow copied from a real message (a person only)')
    .action(async (ruleId: string) => {
      ran = true;
      const origin = await asPersonForCases('forget the real messages kept as test cases');
      print(await workflowCasesForgetReal(ruleId, { ...controlOptions(program), origin }));
    });
  cases
    .command('run <request>')
    .description(
      "run test cases with nothing sent; - reads { document, caseIds, cases, realJudges, keep } from stdin — a null document is the workflow's latest version, null caseIds all its cases, and realJudges false: in this release a test answers for the judges, and never asks them (a person only)",
    )
    .option('--workflow <workflow-id>', 'the workflow whose kept cases run, and whose latest version they run on')
    .action(async (requestText: string, options: { readonly workflow?: string }) => {
      ran = true;
      const origin = await asPersonForCases('run test cases');
      const request = parseCasesRunRequest(await documentArgument(requestText, 'cases run request'));
      print(await workflowCasesRun(options.workflow, request, { ...controlOptions(program), origin }));
    });
  // Real examples (§3.5): the person's own messages, classified against a workflow's trigger. The event service never
  // searches Gmail or Slack itself: the app searches with the channel's own read-only command and hands the hits in.
  rule
    .command('examples <request>')
    .description(
      "find real messages that might be examples of a workflow: - reads { document, words, since, limit, hits } from stdin; hits null looks through what the event service still holds for the trigger's accounts, else classifies the hits given; nothing is sent (a person only)",
    )
    .action(async (requestText: string) => {
      ran = true;
      const origin = await asPersonForCases('look for real examples of a workflow');
      const request = await parseExamplesRequest(await documentArgument(requestText, 'examples request'));
      print(await workflowExamples(request, { ...controlOptions(program), origin }));
    });

  // Discover workflows (discover workflows design 2026-11-22 §5, §6, §8): what came again and again in one group the app
  // read — a Slack conversation, a mail correspondent, or a conversation only past sessions saw — asked of the workspace's
  // Analyse account, or the one picked under Run on, with no tools; what it finds is kept, sealed (kept findings design
  // 2026-11-23 §5). It is the person's, as people match is: from the app (attested on macOS) or a terminal whose output
  // they read; the event service's MCP server, an agent's shell and, on macOS, a process the app did not start are refused
  // before anything is read or sent, and no MCP tool reaches it, since it sends the person's own messages to an AI
  // account. It makes no workflow.
  const asPersonForDiscover = (what: string) =>
    personSetupOrigin(what, {
      where: 'Workflows, Discover workflows',
      action: 'discover',
      terminal: 'output',
      // Nothing here loosens anything: a discover makes no workflow, and a kept finding only waits for the person.
      unattested: 'accept',
    });
  const discover = rule
    .command('discover')
    .argument('<request>')
    .description(
      "what came again and again in one group, asked of the workspace's Analyse AI account with no tools: - reads { workspace, provider?, group, authors, items, facts } from stdin, every name and text sent inside one envelope and each item's ref kept, never sent; it answers at most 3 findings, each with its fingerprint, its texts enveloped and where it is kept, keeps them sealed, and makes no workflow (a person only)",
    )
    .action(async (requestText: string) => {
      ran = true;
      const origin = await asPersonForDiscover('discover workflows');
      // The owner reads it again; checking here first gives a bad request its exit (64) before anything is sent.
      const request = await parseWorkflowDiscoverRequest(
        await documentArgument(requestText, 'workflow discover request'),
      );
      print(await workflowDiscover(request, { ...controlOptions(program), origin }));
    });
  // The write-up of one finding (discover hand-over design 2026-11-22 §4): what was seen, asked of the AI that found it
  // with no tools — the person's, as discover is, refused the same way before anything is read or sent. It makes nothing.
  discover
    .command('writeup')
    .argument('<request>')
    .description(
      'what was seen in one finding, written up by the AI that found it with no tools: - reads { workspace, provider?, finding, group, authors, items, facts } from stdin, every name and text sent inside one envelope; it answers seven parts of short lines, each counted from the ids it sent, and the examples, every text enveloped, and makes nothing (a person only)',
    )
    .action(async (requestText: string) => {
      ran = true;
      const origin = await asPersonForDiscover('write up what was seen');
      // The owner reads it again; checking here first gives a bad request its exit (64) before anything is sent.
      const request = await parseWorkflowWriteupRequest(
        await documentArgument(requestText, 'workflow discover writeup request'),
      );
      print(await workflowDiscoverWriteup(request, { ...controlOptions(program), origin }));
    });

  // Kept findings (kept findings design 2026-11-23 §6–§9, §12): what Discover found, kept sealed by the event service,
  // listed, opened, written up, removed and restored, made into a workflow, and found beside the workflows. Each is the
  // person's, as Discover is: from the app (attested on macOS) or a terminal whose output they read; the event service's
  // MCP server, an agent's shell and, on macOS, a process the app did not start are refused before anything is read, and
  // no MCP tool reaches them, since a kept finding holds the person's own messages.
  const asPersonForFindings = (what: string) =>
    personSetupOrigin(what, {
      where: 'Workflows, Found by Discover',
      action: 'discover',
      terminal: 'output',
      // Nothing here loosens anything: a kept finding only waits for the person, and find reads.
      unattested: 'accept',
    });
  const workspaceOption = 'the workspace the finding was found in (required)';
  rule
    .command('findings')
    .description("Discover's kept findings (a person only)")
    .command('list')
    .description(
      "list a workspace's kept findings, found most recently first, each its title and place enveloped, its count, mark and the workflow made from it (a person only)",
    )
    .option('--workspace <word>', 'the workspace (required)')
    .action(async (options: { readonly workspace?: string }) => {
      ran = true;
      const origin = await asPersonForFindings("list Discover's findings");
      const request = await parseKeptFindingsListRequest({ workspace: options.workspace });
      print(await workflowFindingsList(request, { ...controlOptions(program), origin }));
    });
  const finding = rule.command('finding').description("one of Discover's kept findings (a person only)");
  finding
    .command('show <id>')
    .description(
      'show one kept finding, every text enveloped, with its write-up and examples, and clear its mark (a person only)',
    )
    .option('--workspace <word>', workspaceOption)
    .action(async (id: string, options: { readonly workspace?: string }) => {
      ran = true;
      const origin = await asPersonForFindings('see a finding Discover kept');
      const request = await parseKeptFindingRequest({ workspace: options.workspace, id });
      print(await workflowFindingShow(request, { ...controlOptions(program), origin }));
    });
  finding
    .command('writeup <id>')
    .description(
      "what was seen in a kept finding: the kept write-up, or one asked once of the AI that found it, or the workspace's Analyse AI account, with no tools, and kept (a person only)",
    )
    .option('--workspace <word>', workspaceOption)
    .option('--provider <provider>', 'Run on: the AI account to ask, when one was picked')
    .action(async (id: string, options: { readonly workspace?: string; readonly provider?: string }) => {
      ran = true;
      const origin = await asPersonForFindings('write up what was seen');
      const request = await parseKeptFindingWriteupRequest({
        workspace: options.workspace,
        id,
        ...(options.provider === undefined ? {} : { provider: options.provider }),
      });
      print(await workflowFindingWriteup(request, { ...controlOptions(program), origin }));
    });
  finding
    .command('remove <id>')
    .description('Not useful: hide a kept finding at once; it is deleted 30 seconds later (a person only)')
    .option('--workspace <word>', workspaceOption)
    .action(async (id: string, options: { readonly workspace?: string }) => {
      ran = true;
      const origin = await asPersonForFindings('remove a finding Discover kept');
      const request = await parseKeptFindingRequest({ workspace: options.workspace, id });
      print(await workflowFindingRemove(request, { ...controlOptions(program), origin }));
    });
  finding
    .command('restore <id>')
    .description('Undo a Not useful within 30 seconds (a person only)')
    .option('--workspace <word>', workspaceOption)
    .action(async (id: string, options: { readonly workspace?: string }) => {
      ran = true;
      const origin = await asPersonForFindings('bring back a finding Discover kept');
      const request = await parseKeptFindingRequest({ workspace: options.workspace, id });
      print(await workflowFindingRestore(request, { ...controlOptions(program), origin }));
    });
  finding
    .command('made <id>')
    .description(
      'say a workflow was made from a kept finding: it leaves the list and find, and stays for its examples (a person only)',
    )
    .addOption(new Option('--workflow <workflow-id>', 'the workflow made from it (required)'))
    .addOption(new Option('--rule <workflow-id>').hideHelp())
    .option('--workspace <word>', workspaceOption)
    .action(async (id: string, options: { readonly workspace?: string }, command: Command) => {
      ran = true;
      // `--workflow` names it; the hidden `--rule` it replaced still does (W22). One missing is the request's own
      // refusal below (64), before anyone is asked.
      const ruleId = workflowOption(options, command, false);
      const origin = await asPersonForFindings('say a workflow was made from a finding');
      const request = await parseKeptFindingMadeRequest({ workspace: options.workspace, id, ruleId });
      print(await workflowFindingMade(request, { ...controlOptions(program), origin }));
    });
  rule
    .command('find')
    .argument('<request>')
    .description(
      "find a workspace's workflows and Discover's kept findings by words, or by meaning on this Mac's own model: - reads { workspace, words } from stdin, words at most 500 characters; it answers each group closest first (a person only)",
    )
    .action(async (requestText: string) => {
      ran = true;
      const origin = await asPersonForFindings('find workflows and findings');
      const request = await parseWorkflowFindRequest(await documentArgument(requestText, 'workflow find request'));
      print(await workflowFind(request, { ...controlOptions(program), origin }));
    });

  rule
    .command('analyse <workflow-id>')
    .description(
      "suggest improvements to a workflow, or to a draft of it, from its own text and its last 30 days' content-free counts (a person)",
    )
    .option(
      '--draft <source>',
      'analyse a draft workflow document instead of the stored version: - reads it from stdin',
    )
    .option('--tenant <word>', 'the workspace a draft with no accounts yet is for')
    .option(
      '--provider <provider>',
      `what Analyse's model runs on: ${ANALYSE_CHOICES_IN_WORDS} (claude and codex: your own signed-in subscription)`,
    )
    .action(async (ruleId: string, options: Record<string, unknown>) => {
      ran = true;
      // Analyse is a person's act (0.33.0 §3.3): it runs when they press it, on their own key. As `provider key set`
      // is, it is taken only from the Agent Comms app (attested on macOS) or an interactive terminal — one whose output
      // the person reads, since a draft may come on stdin — and an agent's shell and the MCP server are refused before
      // anything is read or sent (security review of 0.33.0, finding 10).
      const origin = await personSetupOrigin('analyse a workflow', {
        where: 'Workflows, Analyse',
        action: 'analyse',
        terminal: 'output',
        // It changes nothing: Windows and Linux keep `provider key set`'s former rule for it (second look of 0.33.0).
        unattested: 'accept',
      });
      const provider = options.provider as string | undefined;
      if (provider !== undefined && !isAnalyseChoice(provider))
        throw new CommsError('USAGE', `Analyse's provider is ${ANALYSE_CHOICES_IN_WORDS}`);
      let draft: Readonly<Record<string, unknown>> | undefined;
      if (options.draft !== undefined) {
        if (options.draft !== '-') throw new CommsError('USAGE', '--draft reads the draft from stdin: give it -');
        draft = await draftInput(streams);
      }
      // The owner reads these again; checking here first gives a bad argument its exit (64) without the owner.
      await parseRuleAnalyseArguments({ ruleId, ...(draft === undefined ? {} : { draft }), provider });
      print(
        await ruleAnalyse(ruleId, {
          ...controlOptions(program),
          origin,
          draft,
          provider,
          ...(options.tenant === undefined ? {} : { tenant: options.tenant as string }),
        }),
      );
    });

  // Describe it (0.36.0 workflows design §11.4, W21): the person's words drafted into a workflow, written nowhere. It is
  // the person's, as Analyse is: from the app (attested on macOS) or a terminal whose output they read; the event
  // service's MCP server, an agent's shell and, on macOS, a process the app did not start are refused before anything
  // is read or sent. Their own `claude` runs here, in this process, never in the event service. Since 0.37.0 (round 3,
  // design 2026-10-29-describe-test-bench §1.11) a conversation's turn can write its progress as it works: with
  // `--progress ndjson`, one JSON frame a line, then the result as the last line, `{ "frame": "result", "result": … }`.
  rule
    .command('describe')
    .description(
      'draft a workflow from your words on stdin — { words, example?, answers?, draft? } as JSON, a conversation’s turn { v: 2, words, turns, draft, session }, or the words alone — by your Claude, OpenRouter or Anthropic; nothing is saved (a person)',
    )
    .option(
      '--provider <provider>',
      `who drafts it: ${DESCRIBE_PROVIDERS.join(', ')}; your Claude first when it is found`,
    )
    .option('--tenant <word>', 'the workspace this draft is for; with none, the one its accounts belong to')
    .option('--progress <format>', 'write what it is doing as it works, one JSON frame a line: ndjson')
    .option(
      '--forget <session>',
      'remove one Describe it conversation, and what it read, from Claude’s history on this Mac, by its session id',
    )
    .action(async (options: Record<string, unknown>) => {
      ran = true;
      const origin = await personSetupOrigin('describe a workflow', {
        where: 'Workflows, Describe it in the designer',
        action: 'describe',
        terminal: 'output',
        // It changes nothing: as Analyse, Windows and Linux take it from an unattested origin.
        unattested: 'accept',
      });
      // Forgetting a conversation (0.37.0 round 4, security review L7): the person's too, past the same check, and
      // nothing else on the line: no words are read and no Claude is run.
      const forget = options.forget as string | undefined;
      if (forget !== undefined) {
        if (options.provider !== undefined || options.progress !== undefined)
          throw new CommsError('USAGE', '--forget forgets a conversation, and takes no provider or progress');
        print(await workflowDescribeForget(forget, { ...controlOptions(program), env }));
        return;
      }
      const provider = options.provider as string | undefined;
      if (provider !== undefined && !isDescribeProvider(provider))
        throw new CommsError('USAGE', `Describe it's provider is ${DESCRIBE_PROVIDERS.join(', ')}`);
      const progress = options.progress as string | undefined;
      if (progress !== undefined && progress !== 'ndjson')
        throw new CommsError('USAGE', 'Describe it writes its progress as ndjson');
      const request = await describeInput(streams);
      // The owner reads it again; checking here first gives a bad request its exit (64) before anything is sent.
      if (isDescribeRequestV2(request)) parseDescribeRequestV2(request);
      else parseDescribeRequest(request);
      // Stop (§1.3): the app ends this process with SIGTERM, a terminal with Ctrl-C. Either ends `claude`'s whole group
      // and the turn, which says so; the conversation is kept in Claude's session.
      const stop = new AbortController();
      const ended = () => stop.abort();
      const signals = ['SIGTERM', 'SIGINT', 'SIGHUP'] as const;
      for (const name of signals) process.on(name, ended);
      const frame = (value: DescribeFrameV2) => streams.stdout.write(`${terminalSafeJson(value)}\n`);
      try {
        const result = await workflowDescribe(
          request,
          { provider: provider as DescribeProvider | undefined, tenant: options.tenant as string | undefined },
          {
            ...controlOptions(program),
            // The gateway a turn looks things up through is pinned to the folders this run is (round 4 §3.1).
            ...describeFolders(program),
            origin,
            env,
            signal: stop.signal,
            ...(progress === undefined ? {} : { onFrame: frame }),
            claudeIdleMs: deps.claudeIdleMs,
            claudeBoundMs: deps.claudeBoundMs,
          },
        );
        if (progress === undefined) print(result);
        else frame({ frame: 'result', result: result as WorkflowDescribeResultV2 });
      } finally {
        for (const name of signals) process.removeListener(name, ended);
      }
    });

  const targets = program.command('targets').description('inspect immutable local event target versions');
  targets.command('list').action(async () => {
    ran = true;
    print(await targetsList(controlOptions(program)));
  });
  const target = program.command('target').description('create, inspect and revoke immutable dry-run targets');
  target
    .command('add <document>')
    .option(
      '--workspace <word>',
      'the workspace it belongs to; left out, the only one there is, refused with several unless it is a dry-run target. A Linear target that names no connection takes the only one in this workspace; refused with several or none',
    )
    .action(async (document: string, options: { readonly workspace?: string }) => {
      ran = true;
      print(
        await addTarget(await documentArgument(document, 'target document'), {
          ...controlOptions(program),
          tenant: options.workspace,
        }),
      );
    });
  target.command('update <document>').action(async (document: string) => {
    ran = true;
    print(await updateTarget(await documentArgument(document, 'target document'), controlOptions(program)));
  });
  target.command('remove <target-id>').action(async (targetId: string) => {
    ran = true;
    print(await removeTarget(targetId, controlOptions(program)));
  });
  target
    .command('test <target-id>')
    .requiredOption('--version <version>')
    .action(async (targetId: string, options) => {
      ran = true;
      print(await targetTest(targetId, parseVersion(options.version as string), controlOptions(program)));
    });
  target
    .command('resume <target-id>')
    .requiredOption('--version <version>')
    .action(async (targetId: string, options) => {
      ran = true;
      assertHuman();
      const targetVersion = parseVersion(options.version as string);
      printHumanResult(
        await humanB3('targetResume', { targetId, targetVersion }, () =>
          targetResume(targetId, targetVersion, controlOptions(program)),
        ),
      );
    });
  const targetSecret = target.command('secret').description('create or rotate terminal-only webhook signing material');
  targetSecret
    .command('create <target-id>')
    .requiredOption('--version <version>')
    .action(async (targetId: string, options) => {
      ran = true;
      const origin = await personSecretOrigin(
        "make a webhook target's signing secret",
        secretWords(['target', 'secret', 'create'], targetId, options.version),
      );
      const version = parseVersion(options.version as string);
      printSecretResult(
        await humanB3(
          'targetSecretCreate',
          { targetId, version },
          () => targetSecretCreate(targetId, version, { ...controlOptions(program), origin }),
          origin,
        ),
        origin,
      );
    });
  targetSecret
    .command('rotate <target-id>')
    .requiredOption('--version <version>')
    .action(async (targetId: string, options) => {
      ran = true;
      const origin = await personSecretOrigin(
        "make a webhook target's signing secret",
        secretWords(['target', 'secret', 'rotate'], targetId, options.version),
      );
      const version = parseVersion(options.version as string);
      printSecretResult(
        await humanB3(
          'targetSecretRotate',
          { targetId, version },
          () => targetSecretRotate(targetId, version, { ...controlOptions(program), origin }),
          origin,
        ),
        origin,
      );
    });
  const targetUrl = target
    .command('url')
    .description('set a concealed webhook URL into a new immutable target version');
  targetUrl
    .command('set <target-id>')
    .option('--predecessor-version <version>')
    .option('--draft <inert-target-document>')
    .requiredOption('--new-version <version>')
    .action(async (targetId: string, options) => {
      ran = true;
      const origin = await personSecretOrigin(
        "set a webhook target's secret address",
        secretWords(['target', 'url', 'set'], targetId, options.newVersion, '--new-version'),
      );
      const predecessorVersion =
        options.predecessorVersion === undefined ? undefined : parseVersion(options.predecessorVersion as string);
      const inertDraft =
        options.draft === undefined
          ? undefined
          : (jsonArgument(options.draft as string, 'inert target draft') as Record<string, unknown>);
      const newVersion = parseVersion(options.newVersion as string);
      const value = await secretAddress(origin);
      const args = {
        targetId,
        ...(predecessorVersion === undefined ? {} : { predecessorVersion }),
        ...(inertDraft === undefined ? {} : { inertDraft }),
        newVersion,
        hidden: value,
      };
      printSecretResult(
        await humanB3(
          'targetUrlSet',
          args,
          () =>
            targetUrlSet(
              targetId,
              { predecessorVersion, inertDraft, newVersion },
              { ...controlOptions(program), hidden: value, origin },
            ),
          origin,
        ),
        origin,
      );
    });

  const subscribers = program
    .command('subscribers')
    .description('inspect immutable subscriber versions: live on this Mac, or by signed webhook');
  subscribers
    .command('list')
    .description('list every subscriber version, with the workspace its subscriber is in, or null for one in none')
    .action(async () => {
      ran = true;
      print(await subscribersList(controlOptions(program)));
    });
  const subscriber = program
    .command('subscriber')
    .description('create, update, enable and revoke immutable subscribers: live on this Mac, or by signed webhook');
  // A document given as `-` is read from stdin (0.36.0, plan I7): the app hands the subscriber it made there.
  subscriber
    .command('add <document>')
    .option('--workspace <word>', 'the workspace it belongs to; left out, the only one there is, refused with several')
    .action(async (document: string, options: { readonly workspace?: string }) => {
      ran = true;
      print(
        await addSubscriber(await documentArgument(document, 'subscriber document'), {
          ...controlOptions(program),
          tenant: options.workspace,
        }),
      );
    });
  subscriber.command('update <document>').action(async (document: string) => {
    ran = true;
    print(await updateSubscriber(await documentArgument(document, 'subscriber document'), controlOptions(program)));
  });
  subscriber.command('remove <subscriber-id>').action(async (subscriberId: string) => {
    ran = true;
    print(await removeSubscriber(subscriberId, controlOptions(program)));
  });
  const subscriberToken = subscriber.command('token').description('create or rotate a terminal-only SSE bearer token');
  for (const [name, operation, request] of [
    ['create', subscriberTokenCreate, 'subscriberTokenCreate'],
    ['rotate', subscriberTokenRotate, 'subscriberTokenRotate'],
  ] as const) {
    subscriberToken
      .command(`${name} <subscriber-id>`)
      .requiredOption('--version <version>')
      .action(async (subscriberId: string, options) => {
        ran = true;
        const origin = await personSecretOrigin(
          "make a live subscriber's token",
          secretWords(['subscriber', 'token', name], subscriberId, options.version),
        );
        const version = parseVersion(options.version as string);
        printSecretResult(
          await humanB3(
            request,
            { subscriberId, version },
            () => operation(subscriberId, version, { ...controlOptions(program), origin }),
            origin,
          ),
          origin,
        );
      });
  }
  // Workflow events (0.36.0, W29): a subscriber version given events is inert until the person approves it. `enable`
  // prepares that approval — an agent may — and the person approves it with `approve` at a terminal or `subscriber
  // approve` from the app; a webhook subscriber's signing secret and secret URL are made at the terminal only.
  subscriber
    .command('enable <subscriber-id> <version>')
    .description("prepare the person's approval of an inert subscriber version's events; nothing is approved here")
    .action(async (subscriberId: string, version: string) => {
      ran = true;
      print(await enableSubscriber(subscriberId, parseVersion(version), controlOptions(program)));
    });
  subscriber
    .command('approve <approval-id>')
    .description("approve a subscriber version's events from the Agent Comms app, after its preview, as the person")
    .requiredOption('--digest <digest>', 'the fingerprint of the activation the preview showed')
    .action(async (approvalId: string, options: { readonly digest: string }) => {
      ran = true;
      // As for a workflow: Windows and Linux attest nothing, so there the person is sent to their terminal; the owner
      // refuses the same origin too.
      const origin = await personSetupOrigin("approve a subscriber's events", {
        where: 'Deliveries, Subscribers, Approve',
        action: 'approve',
        unattested: { words: ruleApprovalWords(approvalId) },
      });
      print(await approveSubscriberFromApp(approvalId, options.digest, { ...controlOptions(program), origin }));
    });
  const subscriberSecret = subscriber
    .command('secret')
    .description("create or rotate a webhook subscriber's terminal-only signing secret");
  for (const [name, operation, request] of [
    ['create', subscriberSecretCreate, 'subscriberSecretCreate'],
    ['rotate', subscriberSecretRotate, 'subscriberSecretRotate'],
  ] as const) {
    subscriberSecret
      .command(`${name} <subscriber-id>`)
      .requiredOption('--version <version>')
      .action(async (subscriberId: string, options) => {
        ran = true;
        const origin = await personSecretOrigin(
          "make a webhook subscriber's signing secret",
          secretWords(['subscriber', 'secret', name], subscriberId, options.version),
        );
        const version = parseVersion(options.version as string);
        printSecretResult(
          await humanB3(
            request,
            { subscriberId, version },
            () => operation(subscriberId, version, { ...controlOptions(program), origin }),
            origin,
          ),
          origin,
        );
      });
  }
  subscriber
    .command('url')
    .description("set a webhook subscriber's concealed URL into a new immutable version")
    .command('set <subscriber-id>')
    .requiredOption('--version <version>', 'the new version to make, from the newest one before it')
    .action(async (subscriberId: string, options) => {
      ran = true;
      const origin = await personSecretOrigin(
        "set a webhook subscriber's secret address",
        secretWords(['subscriber', 'url', 'set'], subscriberId, options.version),
      );
      const version = parseVersion(options.version as string);
      const value = await secretAddress(origin);
      printSecretResult(
        await humanB3(
          'subscriberUrlSet',
          { subscriberId, version, hidden: value },
          () => subscriberUrlSet(subscriberId, version, { ...controlOptions(program), hidden: value, origin }),
          origin,
        ),
        origin,
      );
    });

  // The step event catalogue (W25, Appendix W.3): every schema's words and closed outputs, content-free.
  const workflowEvents = program
    .command('workflow-events')
    .description('the step event catalogue: the events each step kind can raise, and what they carry');
  workflowEvents.command('list').action(async () => {
    ran = true;
    print(await workflowEventsList(controlOptions(program)));
  });
  workflowEvents.command('show <schema>').action(async (schema: string) => {
    ran = true;
    print(await workflowEventsShow(schema, controlOptions(program)));
  });

  const judges = program.command('judges').description('inspect immutable content-free judge metadata');
  judges.command('list').action(async () => {
    ran = true;
    print(await judgesList(controlOptions(program)));
  });
  const judge = program.command('judge').description('manage immutable judges and run fixed synthetic tests');
  judge
    .command('show <judge-id>')
    .description("show one judge version's exact canonical document, its digest and its state; never a key")
    .option('--version <version>', 'that version, rather than the newest live one')
    .action(async (judgeId: string, options) => {
      ran = true;
      const version = options.version === undefined ? undefined : parseVersion(options.version as string);
      // The owner reads these again; checking here first gives a bad argument its exit (64) without the owner.
      parseJudgeShowArguments({ judgeId, ...(version === undefined ? {} : { version }) });
      print(await judgeShow(judgeId, { ...controlOptions(program), version }));
    });
  judge.command('add <document>').action(async (document: string) => {
    ran = true;
    const parsed = jsonArgument(document, 'judge document');
    print(await humanB3('addJudge', { document: parsed }, () => addJudge(parsed, controlOptions(program))));
  });
  judge.command('update <document>').action(async (document: string) => {
    ran = true;
    const parsed = jsonArgument(document, 'judge document');
    print(await humanB3('updateJudge', { document: parsed }, () => updateJudge(parsed, controlOptions(program))));
  });
  judge.command('remove <judge-id>').action(async (judgeId: string) => {
    ran = true;
    print(await humanB3('removeJudge', { judgeId }, () => removeJudge(judgeId, controlOptions(program))));
  });
  judge
    .command('test <judge-id>')
    .requiredOption('--version <version>')
    .action(async (judgeId: string, options) => {
      ran = true;
      print(await judgeTest(judgeId, parseVersion(options.version as string), controlOptions(program)));
    });
  const budget = program.command('budget').description('inspect or prepare the immutable global judge budget');
  budget.command('show').action(async () => {
    ran = true;
    print(await budgetShow(controlOptions(program)));
  });
  budget.command('update <document>').action(async (document: string) => {
    ran = true;
    const parsed = jsonArgument(document, 'budget document');
    print(await humanB3('updateBudget', { document: parsed }, () => updateBudget(parsed, controlOptions(program))));
  });
  const judgeKinds = judge
    .command('kinds')
    .description('list each judge kind as disabled or enabled, or Laya as unavailable here with its reason');
  judgeKinds.command('list').action(async () => {
    ran = true;
    print(await judgeKindsList(controlOptions(program)));
  });
  const judgeKind = judge.command('kind').description('prepare enablement or immediately disable one judge kind');
  judgeKind.command('enable <kind>').action(async (kind: string) => {
    ran = true;
    print(await humanB3('enableJudgeKind', { kind }, () => enableJudgeKind(kind, controlOptions(program))));
  });
  judgeKind.command('disable <kind>').action(async (kind: string) => {
    ran = true;
    print(await humanB3('disableJudgeKind', { kind }, () => disableJudgeKind(kind, controlOptions(program))));
  });
  const judgeModel = judge
    .command('model')
    .description('report the local Laya runtime and model state, or remove its files while Laya is disabled');
  judgeModel.command('status').action(async () => {
    ran = true;
    print(await judgeModelStatus(controlOptions(program)));
  });
  judgeModel.command('remove').action(async () => {
    ran = true;
    print(await removeJudgeModel(controlOptions(program)));
  });
  judge
    .command('routes')
    .description(
      "list the models a judge can use, each hosted route that serves one, where it sends and what is kept, and this Mac's",
    )
    .action(async () => {
      ran = true;
      print(await judgeRoutes());
    });
  judge
    .command('local-status')
    .description(
      'say whether a local model server answers at an address on this machine, its version, and whether it has the model; sends no message',
    )
    .requiredOption('--url <url>', 'the server, as http://127.0.0.1:<port> or http://[::1]:<port>')
    .option('--model <name>', 'the model to look for; nimble if none is named')
    .action(async (options: { url: string; model?: string }) => {
      ran = true;
      print(await judgeLocalStatus({ url: options.url, model: options.model }));
    });
  judge
    .command('local-pull')
    .description(
      'get a model onto the local model server at an address on this machine, as `ollama pull` does, and say how far it has got; sends only the model’s name',
    )
    .requiredOption('--url <url>', 'the server, as http://127.0.0.1:<port> or http://[::1]:<port>')
    .option('--model <name>', 'the model to get; nimble if none is named')
    .option('--progress <format>', 'write each step as it goes, one JSON frame a line: ndjson')
    .action(async (options: { url: string; model?: string; progress?: string }) => {
      ran = true;
      if (options.progress !== undefined && options.progress !== 'ndjson')
        throw new CommsError('USAGE', 'a pull writes its progress as ndjson');
      // Stop: the app ends this process with SIGTERM, a terminal with Ctrl-C. The connection closes, and Ollama stops
      // the pull it was making for it; what it already has is kept for the next pull.
      const stop = new AbortController();
      const ended = () => stop.abort();
      const signals = ['SIGTERM', 'SIGINT', 'SIGHUP'] as const;
      for (const name of signals) process.on(name, ended);
      const frame = (value: unknown) => streams.stdout.write(`${terminalSafeJson(value)}\n`);
      try {
        const result = await judgeLocalPull(
          { url: options.url, model: options.model },
          { signal: stop.signal, ...(options.progress === undefined ? {} : { onProgress: frame }) },
        );
        if (options.progress === undefined) print(result);
        else frame({ frame: 'result', result });
      } finally {
        for (const name of signals) process.removeListener(name, ended);
      }
    });
  const judgeKey = judge.command('key').description('set or rotate a terminal-only hosted judge credential');
  for (const [name, operation, request] of [
    ['set', judgeKeySet, 'judgeKeySet'],
    ['rotate', judgeKeyRotate, 'judgeKeyRotate'],
  ] as const) {
    judgeKey
      .command(`${name} <judge-id>`)
      .requiredOption('--version <version>')
      .action(async (judgeId: string, options) => {
        ran = true;
        assertHuman();
        const version = parseVersion(options.version as string);
        const value = await hidden('Judge key');
        printHumanResult(
          await humanB3(request, { judgeId, version, hidden: value }, () =>
            operation(judgeId, version, { ...controlOptions(program), hidden: value }),
          ),
        );
      });
  }

  // The person's own setup (owner decision 2026-10-26): Jev or a local model server set up and turned on in one step,
  // and the AI provider keys Jev uses. The app runs these; a person may run them at a terminal. After the release's
  // security review (2026-10-26) each is taken only from where the person is: an interactive terminal, or the Agent
  // Comms app — on macOS one core's `desktopAppOrigin` finds started this process (a speed bump against agents, not a
  // boundary against code running as the person); on Windows and Linux, which check nothing (a known limit), a process
  // without an agent's marker, said to be unattested.
  // An agent's shell, the event service's MCP server, and on macOS a pipe the app did not start are refused before
  // anything is read or sent, and no MCP tool performs them.
  // Person-only reads and acts an agent has no tool for (security review of 0.33.0, finding 10): an agent's shell is
  // refused too, by its agent marker — a speed bump against agents, not a boundary against code running as the person.
  const refuseAgentShell = (what: string, where: string): void => {
    const marker = agentMarker(env);
    if (marker !== null)
      throw new CommsError(
        'APPROVAL_REQUIRED',
        `only a person can ${what}, in the app or at their terminal, not an agent`,
        {
          details: { marker },
          hint: `Ask the person to do it in the app: ${where}.`,
        },
      );
  };
  interface PersonOriginOptions {
    readonly where?: string;
    readonly action?:
      | 'setup'
      | 'relay'
      | 'analyse'
      | 'approve'
      | 'projects'
      | 'runs'
      | 'describe'
      | 'cases'
      | 'people'
      | 'discover';
    // `prompt`: a terminal the person types into (a key is their hidden input); `output`: one whose output they read.
    readonly terminal?: 'prompt' | 'output';
    /**
     * An unattested origin (Windows, Linux): a change is refused there and sent to the terminal, with the event
     * service's words to type (`words`); only `rule analyse`, which changes nothing, takes it (second look of 0.33.0).
     */
    readonly unattested?: { readonly words: string } | 'accept';
    /**
     * Session Board's app is taken too (0.39.0): only for answering an approval the person was shown there — `rule
     * approve` and `collection approve`. Left out, it is refused as any other program is.
     */
    readonly acceptSessionBoard?: true;
  }
  async function personSetupOrigin(
    what: string,
    options: PersonOriginOptions & { readonly acceptSessionBoard: true },
  ): Promise<ApprovalAnswerOrigin>;
  async function personSetupOrigin(
    what: string,
    options?: PersonOriginOptions & { readonly acceptSessionBoard?: never },
  ): Promise<PersonSetupOrigin>;
  async function personSetupOrigin(what: string, options: PersonOriginOptions = {}): Promise<ApprovalAnswerOrigin> {
    // Judging is set up in the workspace's settings, AI part (screens rework 2026-11-16: Judges left the sidebar).
    const where = options.where ?? 'Workspace settings, AI, Judging, and AI accounts';
    const action = options.action ?? 'setup';
    const terminal = options.terminal ?? 'prompt';
    assertNotMcpServer(env, action);
    const marker = agentMarker(env);
    if (marker !== null)
      throw new CommsError(
        'APPROVAL_REQUIRED',
        `only a person can ${what}, in the app or at their terminal, not an agent`,
        {
          details: { marker },
          hint: `Ask the person to do it in the app: ${where}.`,
        },
      );
    if (
      terminal === 'prompt'
        ? canPrompt(env, streams, { json: program.opts<EventsCliOptions>().json === true })
        : readsOutput(env, streams)
    )
      return PERSON_SETUP_ORIGINS.terminal;
    // The folders this run is for, found only when the app's origin is checked: a test build speaks only for a marked
    // test profile's config folder, and only when every other folder the act touches is in that profile too — here
    // the state folder, whose event service the act goes to (security review of 0.34.0, finding 1). Core's
    // `desktopAppOrigin` takes them as `folders` (core 0.34.0); the same check runs here as well, so a core without it,
    // and a test's injected origin, are held to it too, as they are to refusing Session Board's app. The event service
    // checks its own state folder as well.
    const configDir = () => program.opts<EventsCliOptions>().configDir ?? resolvePaths({ env }).configDir;
    const stateDir = () => program.opts<EventsCliOptions>().stateDir ?? resolvePaths({ env }).stateDir;
    const question: AppOriginQuestion = {
      get configDir() {
        return configDir();
      },
      get folders() {
        return [{ what: 'state folder', path: stateDir() }];
      },
      ...(options.acceptSessionBoard === true ? { acceptSessionBoard: true } : {}),
    };
    const found = await (deps.desktopOrigin ?? desktopAppOrigin)(question);
    const origin: DesktopOrigin =
      found.ok && found.build === 'test' && !withinTestProfile(configDir(), stateDir())
        ? { ok: false, reason: 'outside-test-profile', outside: 'state folder' }
        : found.ok && appApproverOf(found) === 'session-board' && options.acceptSessionBoard !== true
          ? { ok: false, reason: SESSION_BOARD_REFUSED }
          : found;
    if (origin.ok) {
      const app = appApproverOf(origin);
      if (app === 'session-board') return SESSION_BOARD_APPROVAL_ORIGIN;
      return app === 'desktop-app' ? PERSON_SETUP_ORIGINS.desktopApp : PERSON_SETUP_ORIGINS.desktopAppTestBuild;
    }
    if (origin.reason === 'outside-test-profile') {
      const outside = (origin as { readonly outside?: unknown }).outside;
      throw testBuildOutsideProfile(typeof outside === 'string' ? outside : 'a folder it touches');
    }
    if (origin.reason === 'unattested-platform') {
      if (options.unattested === 'accept') return PERSON_SETUP_ORIGINS.desktopAppUnattested;
      throw changeAtTerminal(what, options.unattested?.words ?? 'command, with the same words');
    }
    // Neither yes nor no: codesign ran out of time on a busy Mac. Still refused, and said as that, not as an agent.
    if (origin.reason === 'check-timed-out')
      throw new CommsError(
        'TRANSIENT',
        `this Mac was too busy to check in time that ${appsThatMay(options)} started this, so nothing was done`,
        { details: { reason: origin.reason }, hint: 'Try again in a moment.' },
      );
    throw new CommsError(
      'APPROVAL_REQUIRED',
      `only a person can ${what}: in ${appsThatMay(options)}, or at an interactive terminal${sessionBoardMayNot(origin)}`,
      {
        details: { reason: origin.reason },
        // The place named is Agent Comms' own, so where two apps may, it says whose.
        hint: `Do it in ${options.acceptSessionBoard === true ? 'the Agent Comms app' : 'the app'}: ${where}; or run this at your own terminal.`,
      },
    );
  }
  // A subscriber's or target's token, signing secret or secret address (D2's secret operations; screens rework §8), from
  // where the person is: an interactive terminal, exactly as before — the agent-marker and TTY checks, `--json` refused,
  // hidden input read there and a generated value shown there once — or, on macOS, the Agent Comms app core's
  // `desktopAppOrigin` found started this process (the release, or the test build in its own test profile), which hands a
  // secret address on stdin and reads a generated value once from the pipe it opened. The event service's MCP server and
  // an agent's shell are refused first; Windows and Linux attest nothing, so there these stay the terminal's.
  const personSecretOrigin = async (what: string, words: string): Promise<SecretOrigin> => {
    assertNotMcpServer(env, 'secret');
    if (
      agentMarker(env) !== null ||
      canPrompt(env, streams, { json: program.opts<EventsCliOptions>().json === true })
    ) {
      assertHuman();
      return B3_SECRET_TERMINAL_ORIGIN;
    }
    const origin = await personSetupOrigin(what, { where: 'Event subscribers, Secrets', unattested: { words } });
    if (origin !== PERSON_SETUP_ORIGINS.desktopApp && origin !== PERSON_SETUP_ORIGINS.desktopAppTestBuild)
      throw new CommsError(
        'APPROVAL_REQUIRED',
        `only a person can ${what}: in the Agent Comms app, or at an interactive terminal`,
      );
    return origin;
  };
  /** A secret address: at a terminal, the person's hidden input; from the attested app, one line on its stdin. */
  const secretAddress = (origin: SecretOrigin): Promise<string> =>
    origin === B3_SECRET_TERMINAL_ORIGIN ? hidden('Webhook URL') : secretAddressInput(streams);
  judge
    .command('setup <kind>')
    .description(
      'set up and turn on Jev (typesafe), another hosted decision model (decision-model), a model server on this machine (local-endpoint) or Laya (laya) in one step, as the person',
    )
    .option('--provider <provider>', `Jev's provider: ${JEV_PROVIDERS.join(', ')}; typesafe if none is named`)
    .option('--route <id>', 'the route a hosted judge uses, from judge routes; a decision model needs one')
    .option('--url <url>', "the local model server's URL: http://127.0.0.1:<port> or http://[::1]:<port>")
    .option('--model <name>', "the local model server's model (default nimble)")
    .action(async (kind: string, options: Record<string, unknown>) => {
      ran = true;
      // Laya, the local judge (screens rework §8): turned on by the person through the same path, with no options.
      if (kind === JUDGE_KIND_LAYA) {
        const origin = await personSetupOrigin('turn Laya on', {
          where: 'AI, Judging',
          unattested: { words: 'judge setup laya' },
        });
        if (['provider', 'route', 'url', 'model'].some((option) => options[option] !== undefined))
          throw new CommsError('USAGE', 'Laya’s setup takes no options');
        print(await layaSetup({ ...controlOptions(program), origin }));
        return;
      }
      const origin = await personSetupOrigin('set up a judge', {
        unattested: { words: `judge setup ${isSetupJudgeKind(kind) ? kind : '<kind>'}, with the same options` },
      });
      if (!isSetupJudgeKind(kind))
        throw new CommsError('USAGE', 'judge setup takes typesafe, decision-model or local-endpoint');
      const provider = options.provider as string | undefined;
      const route = options.route as string | undefined;
      const url = options.url as string | undefined;
      const model = options.model as string | undefined;
      // The words are checked here too, so a mistyped one exits 64 without reaching the owner.
      if (isHostedJudgeKind(kind)) {
        if (url !== undefined || model !== undefined)
          throw new CommsError('USAGE', 'a hosted judge takes --route or --provider, not --url or --model');
        if (kind === JUDGE_KIND_TYPESAFE && provider !== undefined && !isJevProvider(provider))
          throw new CommsError('USAGE', `Jev’s provider is ${JEV_PROVIDERS.join(', ')}`);
        if (route !== undefined && (judgeRouteById(route) ?? judgeSubscriptionRouteById(route))?.kind !== kind)
          throw new CommsError('USAGE', `that is not a ${kind} route; judge routes lists them`);
        if (kind !== JUDGE_KIND_TYPESAFE && route === undefined)
          throw new CommsError('USAGE', 'a decision model takes --route; judge routes lists them');
      } else {
        if (provider !== undefined || route !== undefined)
          throw new CommsError('USAGE', 'a local model server takes --url, not --provider or --route');
        localSetupEndpoint(url);
        localSetupModel(model);
      }
      print(await judgeSetup(kind, { provider, route, url, model }, { ...controlOptions(program), origin }));
    });

  const providers = program
    .command('provider')
    .description(
      'the providers whose keys the event service keeps — TypeSafe, OpenRouter, Vercel AI Gateway, OpenAI and Anthropic for judges and Analyse, Linear for a Linear target — and whether each has a key',
    );
  providers
    .command('list')
    .description('list each provider and whether it has a key; never a key')
    .action(async () => {
      ran = true;
      print(await providerList(controlOptions(program)));
    });
  const providerKey = providers.command('key').description("set or remove a provider's key, as the person");
  providerKey
    .command('set <provider>')
    .description('store a provider key, read from your hidden input or the app’s stdin, never from argv')
    .action(async (provider: string) => {
      ran = true;
      const origin = await personSetupOrigin("set a provider's key", {
        unattested: {
          words: `provider key set ${isEventSecretProvider(provider) ? provider : '<provider>'}, which asks for the key, hidden`,
        },
      });
      if (!isEventSecretProvider(provider))
        throw new CommsError('USAGE', `the provider is ${EVENT_SECRET_PROVIDER_WORDS}`);
      const value = await providerKeyInput(streams, deps.readSecret, origin === PERSON_SETUP_ORIGINS.terminal);
      print(await providerKeySet(provider, { ...controlOptions(program), hidden: value, origin }));
    });
  providerKey
    .command('remove <provider>')
    .description(
      'remove a provider key, and the copy its Jev judges hold. For linear: a Linear connection keeps its own key, so its targets go on adding issues; only with no connection on this Mac does a Linear target then add no issue',
    )
    .action(async (provider: string) => {
      ran = true;
      const origin = await personSetupOrigin("remove a provider's key", {
        unattested: { words: `provider key remove ${isEventSecretProvider(provider) ? provider : '<provider>'}` },
      });
      if (!isEventSecretProvider(provider))
        throw new CommsError('USAGE', `the provider is ${EVENT_SECRET_PROVIDER_WORDS}`);
      const removed = await providerKeyRemove(provider, {
        ...controlOptions(program),
        ...configFolder(program),
        env,
        origin,
      });
      print(removed);
      // The result says it as a number. A person reading "no key" should not take that for Linear being off.
      const keeping = (removed as { connectionsWithKey?: unknown } | null)?.connectionsWithKey;
      if (typeof keeping === 'number' && keeping > 0 && program.opts<EventsCliOptions>().json !== true)
        streams.stderr.write(
          `${keeping === 1 ? '1 Linear connection keeps a key' : `${keeping} Linear connections keep a key`} of its own, so what uses it goes on adding issues. Disconnect it to stop that: linear remove.\n`,
        );
    });

  // AI accounts (workspaces design WS8 to WS12): where each may be used. Listing is for anyone; enabling one, taking one
  // out and seeing what that stops are the person's, and no tool reaches them.
  const ai = program.command('ai').description('the AI accounts on this Mac, and the workspaces each may be used in');
  ai.command('list')
    .description('each AI account, whether it has a key, and where it is enabled')
    .option(
      '--check',
      'also ask each program here whether it is signed in, and the local model server if it answers; for you, at your terminal or in the app, also who each subscription is signed in as',
    )
    .action(async (options: { readonly check?: boolean }) => {
      ran = true;
      const check = options.check === true;
      // Who a subscription is signed in as is the person's to see (design 2026-11-10-account-names §3). An MCP server's
      // process, an agent's shell and an origin that is not the person's still hear yes or no, and nothing more.
      const identity =
        check &&
        (await personSetupOrigin('see who each AI subscription is signed in as', {
          where: 'AI accounts',
          terminal: 'output',
          unattested: 'accept',
        }).then(
          () => true,
          () => false,
        ));
      print(
        await aiAccountsList({
          ...controlOptions(program),
          env,
          ...(check ? { check: true } : {}),
          ...(identity ? { identity: true } : {}),
        }),
      );
    });
  const aiWhere = (options: { readonly all?: boolean; readonly workspace?: readonly string[] }, verb: string) => {
    const words = options.workspace ?? [];
    if ((options.all === true) === words.length > 0)
      throw new CommsError('USAGE', `${verb} says --all, or one or more --workspace, and not both`);
    return options.all === true ? ('all' as const) : words;
  };
  ai.command('enable <account>')
    .description('enable an AI account, as the person: in all workspaces, those added later too, or in the ones named')
    .option('--all', 'every workspace, and any added later')
    .option('--workspace <word...>', 'only these workspaces')
    .action(async (account: string, options: { readonly all?: boolean; readonly workspace?: readonly string[] }) => {
      ran = true;
      const origin = await personSetupOrigin('enable an AI account', {
        where: 'AI accounts',
        terminal: 'output',
        unattested: { words: `ai enable ${/^[a-z]+$/u.test(account) ? account : '<account>'}, in your terminal` },
      });
      const where = aiWhere(options, 'ai enable');
      print(
        await aiEnable(
          { account, in: where },
          { ...controlOptions(program), ...configFolder(program), env, origin, localAnswers: deps.localModelAnswers },
        ),
      );
    });
  ai.command('disable <account>')
    .description('take an AI account out, as the person, of every workspace or the ones named; it applies at once')
    .option('--all', 'every workspace')
    .option('--workspace <word...>', 'only these workspaces')
    .action(async (account: string, options: { readonly all?: boolean; readonly workspace?: readonly string[] }) => {
      ran = true;
      const origin = await personSetupOrigin('take an AI account out of a workspace', {
        where: 'AI accounts',
        terminal: 'output',
        unattested: { words: `ai disable ${/^[a-z]+$/u.test(account) ? account : '<account>'}, in your terminal` },
      });
      const where = aiWhere(options, 'ai disable');
      print(
        await aiDisable({ account, in: where }, { ...controlOptions(program), ...configFolder(program), env, origin }),
      );
    });
  ai.command('uses <account>')
    .description('the active workflows that stop if this AI account is taken out, as the person')
    .option('--workspace <word>', 'only those in this workspace')
    .action(async (account: string, options: { readonly workspace?: string }) => {
      ran = true;
      const origin = await personSetupOrigin('see what uses an AI account', {
        where: 'AI accounts',
        terminal: 'output',
        unattested: 'accept',
      });
      print(
        await aiUses(
          { account, ...(options.workspace === undefined ? {} : { tenant: options.workspace }) },
          { ...controlOptions(program), env, origin },
        ),
      );
    });

  // Linear connections (workspaces design WS25, §12): anyone may list them, with no team and no key. Every other command
  // is the person's, and no tool reaches them; a key is their hidden input or the app's stdin, never argv.
  const linear = program
    .command('linear')
    .description('the Linear workspaces connected in each workspace, each with a key of its own');
  const linearWhere = 'the workspace’s Linear page';
  /** A Linear approval's id, as `linear connect` prints it. */
  const LINEAR_FLOW = /^lfl_[2-7A-HJKMNP-TV-Z]{16}$/u;
  const teamList = (value: string): readonly string[] => value.split(',').flatMap((id) => id.trim() || []);
  linear
    .command('list')
    .description('each connection: its id and name, its workspace, and the Linear workspace’s name; never a key')
    .option('--teams', 'also each one’s teams, and whose key it holds (a person only)')
    .action(async (options: { readonly teams?: boolean }) => {
      ran = true;
      if (options.teams !== true) {
        print(await linearConnectionsList(controlOptions(program)));
        return;
      }
      const origin = await personSetupOrigin('see which teams a Linear connection may use', {
        where: linearWhere,
        terminal: 'output',
        unattested: 'accept',
      });
      print(await linearConnectionsList({ ...controlOptions(program), teams: true, origin }));
    });
  linear
    .command('add')
    .description(
      'connect a Linear workspace in a workspace, as the person: the key comes from your hidden input or the app’s stdin, never from argv',
    )
    .requiredOption('--workspace <word>', 'the workspace it belongs to')
    .option('--check', 'only say what the key sees, and whose key it is, and store nothing')
    .option('--name <name>', 'what to call this connection')
    .option('--teams <ids>', 'the teams workflows may use, by their ids, separated by commas')
    .option(
      '--flow <flow>',
      'connect with the approval linear connect started, approved in Linear: no key is asked for',
    )
    .option('--me <user>', 'with --flow: who you are in that Linear workspace, by the id linear connect --wait listed')
    .action(
      async (options: {
        readonly workspace: string;
        readonly check?: boolean;
        readonly name?: string;
        readonly teams?: string;
        readonly flow?: string;
        readonly me?: string;
      }) => {
        ran = true;
        // Approved in Linear (design 2026-11-26-linear-app-connect D3, D7): the approval and who you are, never a key.
        if (options.flow !== undefined || options.me !== undefined) {
          if (
            options.check === true ||
            options.flow === undefined ||
            options.me === undefined ||
            options.name === undefined ||
            options.teams === undefined
          )
            throw new CommsError('USAGE', 'linear add --flow says --name, --teams and --me, and never --check');
          if (!LINEAR_FLOW.test(options.flow))
            throw new CommsError('USAGE', 'a Linear approval is named by the lfl_ id linear connect printed');
          const approved = await personSetupOrigin('connect a Linear workspace', {
            where: linearWhere,
            terminal: 'output',
            unattested: { words: 'linear connect, in your terminal' },
          });
          print(
            await linearAdd(
              {
                tenant: options.workspace,
                name: options.name,
                teamIds: teamList(options.teams),
                flowId: options.flow,
                meId: options.me,
              },
              { ...controlOptions(program), origin: approved },
            ),
          );
          return;
        }
        const origin = await personSetupOrigin('connect a Linear workspace', {
          where: linearWhere,
          unattested: { words: 'linear add, which asks for the key, hidden' },
        });
        if (options.check !== true && (options.name === undefined || options.teams === undefined))
          throw new CommsError('USAGE', 'linear add says --name and --teams, unless it only says --check');
        const hidden = await providerKeyInput(streams, deps.readSecret, origin === PERSON_SETUP_ORIGINS.terminal);
        const asPerson = { ...controlOptions(program), hidden, origin };
        print(
          options.check === true
            ? await linearCheck(asPerson)
            : await linearAdd(
                {
                  tenant: options.workspace,
                  name: options.name as string,
                  teamIds: teamList(options.teams as string),
                },
                asPerson,
              ),
        );
      },
    );
  // Connect Linear with the organisation's Linear app (design 2026-11-26-linear-app-connect D7): the person approves the
  // app in their browser, for their own Linear account, and no key is asked for. The app and its port are the
  // workspace's organisation profile's, never a flag's.
  linear
    .command('connect')
    .description(
      'connect a Linear workspace with the organisation’s Linear app, as the person: you approve it in your browser, and no key is asked for',
    )
    .option('--workspace <word>', 'the workspace it belongs to, whose organisation profile names the app')
    .option('--again <connection>', 'approve an app connection again, keeping its teams, name and workflows')
    .option('--wait <flow>', 'wait for the approval linear connect started, and say what it sees')
    .option('--cancel <flow>', 'end the approval linear connect started')
    .action(
      async (options: {
        readonly workspace?: string;
        readonly again?: string;
        readonly wait?: string;
        readonly cancel?: string;
      }) => {
        ran = true;
        const forms = [options.workspace, options.wait, options.cancel].filter((each) => each !== undefined);
        if (forms.length !== 1 || (options.again !== undefined && options.workspace === undefined))
          throw new CommsError('USAGE', 'linear connect says --workspace (with --again, or not), --wait or --cancel');
        const flow = options.wait ?? options.cancel;
        if (flow !== undefined && !LINEAR_FLOW.test(flow))
          throw new CommsError('USAGE', 'a Linear approval is named by the lfl_ id linear connect printed');
        if (flow !== undefined) {
          const origin = await personSetupOrigin('approve the Linear app', {
            where: linearWhere,
            terminal: 'output',
            unattested: 'accept',
          });
          const asPerson = { ...controlOptions(program), origin };
          print(
            options.wait !== undefined
              ? await linearConnectWait(flow, asPerson)
              : await linearConnectCancel(flow, asPerson),
          );
          return;
        }
        const origin = await personSetupOrigin('approve the Linear app', {
          where: linearWhere,
          terminal: 'output',
          unattested: { words: 'linear connect, in your terminal' },
        });
        const tenant = options.workspace as string;
        const started = await linearConnectStart(
          { tenant, ...(options.again === undefined ? {} : { again: options.again }) },
          { ...controlOptions(program), ...configFolder(program), env, origin },
        );
        // At a terminal the approval is seen through: the browser opened, Linear's answer waited for, and the teams,
        // "You in Linear" and the name asked here. Otherwise — the app, `--json` — the start is printed, for its next step.
        if (!canPrompt(env, streams, { json: program.opts<EventsCliOptions>().json === true })) {
          print(started);
          return;
        }
        const asPerson = { ...controlOptions(program), origin };
        const say = (line: string) => streams.stderr.write(`${line}\n`);
        say('Approve Agent Comms in Linear, in your browser:');
        say(started.url);
        const opened = await import('./browser.ts').then(({ openLinearApproval }) =>
          (deps.openBrowser ?? ((url: string) => openLinearApproval(url, process.platform, env)))(started.url),
        );
        if (!opened) say('Open that address in your browser.');
        say('Waiting for Linear…');
        try {
          const check = await linearConnectWait(started.flowId, asPerson);
          if (options.again !== undefined) {
            print(await linearApprove({ id: options.again, flowId: started.flowId }, asPerson));
            return;
          }
          if (check.connectedIn !== null)
            throw new CommsError('USAGE', `That Linear workspace is already connected in ${check.connectedIn}`, {
              details: { reason: 'LINEAR_WORKSPACE_CONNECTED', tenant: check.connectedIn },
            });
          print(await linearAdd(await askApprovedConnection(check, started.flowId, tenant), asPerson));
        } catch (error) {
          // A refusal, or a question left: the approval goes, and its port with it.
          await linearConnectCancel(started.flowId, asPerson).catch(() => undefined);
          throw error;
        }
      },
    );
  /** The teams, who "you" are in Linear and the name, asked at the terminal, as the app's sheet asks them. */
  const askApprovedConnection = async (
    check: {
      readonly organization: { readonly name: string };
      readonly teams: readonly { readonly id: string; readonly key: string; readonly name: string }[];
      readonly people: readonly { readonly id: string; readonly name: string; readonly email: string }[];
      readonly suggestedMeId: string | null;
    },
    flowId: string,
    tenant: string,
  ) => {
    const say = (line: string) => streams.stderr.write(`${escapeForDisplay(line)}\n`);
    const pick = (answer: string, count: number): readonly number[] | null => {
      const picked = answer.split(',').flatMap((each) => each.trim() || []);
      const numbers = picked.map(Number);
      return numbers.every((each) => Number.isInteger(each) && each >= 1 && each <= count) ? numbers : null;
    };
    say(`Linear workspace: ${check.organization.name}`);
    for (const [index, team] of check.teams.entries()) say(`  ${index + 1}. ${team.name} (${team.key})`);
    const teamsTyped = await typedAtTerminal(
      streams,
      'Teams workflows may use, by number, separated by commas [all]: ',
    );
    const teams = teamsTyped === '' ? check.teams.map((_, index) => index + 1) : pick(teamsTyped, check.teams.length);
    if (teams === null) throw new CommsError('USAGE', 'teams are chosen by their numbers, separated by commas');
    if (check.people.length === 0)
      throw new CommsError('USAGE', 'Linear listed no one in that workspace who could be you');
    for (const [index, one] of check.people.entries())
      say(`  ${index + 1}. ${one.name} <${one.email}>${one.id === check.suggestedMeId ? ' (you?)' : ''}`);
    const suggested = check.people.findIndex((one) => one.id === check.suggestedMeId) + 1;
    const meTyped = await typedAtTerminal(
      streams,
      `You in Linear, by number${suggested > 0 ? ` [${suggested}]` : ''}: `,
    );
    const me = meTyped === '' && suggested > 0 ? [suggested] : pick(meTyped, check.people.length);
    if (me === null || me.length !== 1) throw new CommsError('USAGE', 'you are one of them, by its number');
    const named = check.organization.name.slice(0, 80);
    const nameTyped = await typedAtTerminal(streams, `Name [${escapeForDisplay(named)}]: `);
    return {
      tenant,
      name: nameTyped === '' ? named : nameTyped,
      teamIds: teams.map((index) => check.teams[index - 1]?.id as string),
      flowId,
      meId: check.people[(me[0] as number) - 1]?.id as string,
    };
  };
  linear
    .command('approve <connection>')
    .description(
      'approve an app connection again, as the person, with the approval linear connect --again started: its teams, name and workflows stay',
    )
    .requiredOption('--flow <flow>', 'the approval linear connect --again started, approved in Linear')
    .action(async (connection: string, options: { readonly flow: string }) => {
      ran = true;
      if (!LINEAR_FLOW.test(options.flow))
        throw new CommsError('USAGE', 'a Linear approval is named by the lfl_ id linear connect printed');
      const origin = await personSetupOrigin('approve a Linear connection again', {
        where: linearWhere,
        terminal: 'output',
        unattested: { words: `linear connect --again ${connection}, in your terminal` },
      });
      print(await linearApprove({ id: connection, flowId: options.flow }, { ...controlOptions(program), origin }));
    });
  linear
    .command('key <connection>')
    .description(
      'replace a connection’s key, as the person: from your hidden input or the app’s stdin, never from argv; one that sees another Linear workspace is refused',
    )
    .action(async (connection: string) => {
      ran = true;
      const origin = await personSetupOrigin('replace a Linear connection’s key', {
        where: linearWhere,
        unattested: { words: 'linear key, which asks for the key, hidden' },
      });
      const hidden = await providerKeyInput(streams, deps.readSecret, origin === PERSON_SETUP_ORIGINS.terminal);
      print(await linearKeySet(connection, { ...controlOptions(program), hidden, origin }));
    });
  linear
    .command('teams <connection>')
    .description('the teams workflows may use, as the person; taking one out applies at once')
    .requiredOption('--teams <ids>', 'every team workflows may use from now, by their ids, separated by commas')
    .action(async (connection: string, options: { readonly teams: string }) => {
      ran = true;
      const origin = await personSetupOrigin('change a Linear connection’s teams', {
        where: linearWhere,
        terminal: 'output',
        unattested: { words: 'linear teams, with the same teams, in your terminal' },
      });
      print(
        await linearTeams({ id: connection, teamIds: teamList(options.teams) }, { ...controlOptions(program), origin }),
      );
    });
  linear
    .command('remove <connection>')
    .description('disconnect a Linear workspace, as the person; its key goes, and the workflows using it stop, at once')
    .action(async (connection: string) => {
      ran = true;
      const origin = await personSetupOrigin('disconnect a Linear workspace', {
        where: linearWhere,
        terminal: 'output',
        unattested: { words: 'linear remove, in your terminal' },
      });
      print(await linearRemove(connection, { ...controlOptions(program), origin }));
    });
  linear
    .command('uses <connection>')
    .description(
      'the active workflows that stop if this is disconnected, or some of its teams taken out, as the person',
    )
    .option('--team <id...>', 'only those that use these teams')
    .action(async (connection: string, options: { readonly team?: readonly string[] }) => {
      ran = true;
      const origin = await personSetupOrigin('see what uses a Linear connection', {
        where: linearWhere,
        terminal: 'output',
        unattested: 'accept',
      });
      print(await linearUses({ id: connection, teamIds: options.team }, { ...controlOptions(program), origin }));
    });
  // Discover people (design 2026-11-20 §3, §9): one batch of who a connection's Linear workspace holds, the person's.
  linear
    .command('people <connection>')
    .description(
      'who a Linear connection’s workspace holds, and who is on issues updated lately, a batch at a time, as the person',
    )
    .option('--since <when>', '7d, 30d, 90d or an ISO time', '30d')
    .option('--cursor <cursor>', 'continue from the last answer')
    .action(async (connection: string, options: { readonly since: string; readonly cursor?: string }) => {
      ran = true;
      const origin = await personSetupOrigin('see who a Linear connection’s workspace holds', {
        where: linearWhere,
        terminal: 'output',
        unattested: 'accept',
      });
      print(
        await linearPeople(
          { connection, since: options.since, ...(options.cursor === undefined ? {} : { cursor: options.cursor }) },
          { ...controlOptions(program), origin },
        ),
      );
    });

  // People match (discover people design 2026-11-20 §6): which of the rows Discover people found are probably one person,
  // asked of the workspace's Analyse account, or the one picked under Run on, with no tools. It is the person's, as
  // Analyse is: from the app (attested on macOS) or a terminal whose output they read; the event service's MCP server,
  // an agent's shell and, on macOS, a process the app did not start are refused before anything is read or sent, and no
  // MCP tool reaches it, since no agent may decide who is who. It writes nothing.
  const people = program
    .command('people')
    .description('who is who, among the people a workspace talks with (a person)');
  people
    .command('match <request>')
    .description(
      "which rows are probably the same person, asked of the workspace's Analyse AI account with no tools: - reads { workspace, provider?, rows, apart } from stdin; each row's names, handle words and counts only; it answers groups of row ids, a reason and a confidence, and writes nothing (a person only)",
    )
    .action(async (requestText: string) => {
      ran = true;
      const origin = await personSetupOrigin('match people', {
        where: 'People, Discover people',
        action: 'people',
        terminal: 'output',
        // It changes nothing: as Analyse, Windows and Linux take it from an unattested origin.
        unattested: 'accept',
      });
      // The owner reads it again; checking here first gives a bad request its exit (64) before anything is sent.
      const request = await parsePeopleMatchRequest(await documentArgument(requestText, 'people match request'));
      print(await peopleMatch(request, { ...controlOptions(program), origin }));
    });

  // Adoption's second half (workspaces design WS30): what core's half cannot do. The person's, once, and safe to run again.
  const workspace = program.command('workspace').description('what this event service has to do with workspaces');
  workspace
    .command('uses <word>')
    .description(
      'how many projects, targets, subscribers, Linear connections and workflows belong to a workspace: counts, and no names',
    )
    .action(async (word: string) => {
      ran = true;
      print(await tenantUses(word, controlOptions(program)));
    });
  workspace
    .command('adopt')
    .description(
      'finish moving this Mac over to workspaces, as the person: where its projects, targets and subscribers belong, which AI accounts its workflows use, the one Linear key as a connection, and any workflow that crosses; what did not finish is listed, and it runs again safely',
    )
    .option('--dry-run', 'say what it would do, and write nothing')
    .option('--linear-workspace <word>', 'where the one Linear key is connected, when its workflows do not say')
    .action(async (options: { readonly dryRun?: boolean; readonly linearWorkspace?: string }) => {
      ran = true;
      const origin = await personSetupOrigin('move this Mac over to workspaces', {
        where: 'Workspaces',
        terminal: 'output',
        unattested: { words: 'workspace adopt, in your terminal' },
      });
      print(
        await eventsTenantAdopt(
          { dryRun: options.dryRun === true, linear: { tenant: options.linearWorkspace } },
          { ...controlOptions(program), ...configFolder(program), env, origin, localAnswers: deps.localModelAnswers },
        ),
      );
    });

  // A rule's activation, approved in the app after its preview (0.33.0 design §3.1): the person's own act, as judge
  // setup is, from the same origins. At a terminal the person approves with `approve`, which asks for the challenge.
  rule
    .command('approve <approval-id>')
    .description(
      "approve a workflow's activation from the Agent Comms app, or the Session Board app, after its preview, as the person",
    )
    .requiredOption('--digest <digest>', 'the fingerprint of the activation the preview showed')
    .action(async (approvalId: string, options: { readonly digest: string }) => {
      ran = true;
      // Windows and Linux attest nothing: a standing disclosure is approved there at the terminal, never on a missing
      // marker alone (security review of 0.33.0, finding 2). The owner refuses the same origin too.
      const origin = await personSetupOrigin('approve a workflow', {
        where: 'Workflows, Review and approve',
        action: 'approve',
        // Session Board's app shows the person this approval's preview and hands in their answer.
        acceptSessionBoard: true,
        unattested: { words: ruleApprovalWords(approvalId) },
      });
      print(await approveRuleFromApp(approvalId, options.digest, { ...controlOptions(program), origin }));
    });

  // Switching the event service on, approved in the app after the preview of what `enable-all` prepared (0.34.0 design
  // B4): the person's own act, as a rule's approval is, from the same origins. At a terminal the person approves with
  // `approve`, which asks for the challenge; switching off is `disable-all`, which applies at once.
  const collection = program
    .command('collection')
    .description(
      'the event service watching your accounts: switched on by the approval enable-all prepares, off at once with disable-all',
    );
  collection
    .command('approve <approval-id>')
    .description(
      'approve switching the event service on — the approval enable-all prepared — from the Agent Comms app, or the Session Board app, after its preview, as the person',
    )
    .requiredOption('--digest <digest>', 'the fingerprint of the activation the preview showed')
    .action(async (approvalId: string, options: { readonly digest: string }) => {
      ran = true;
      // As for a rule: Windows and Linux attest nothing, so there the person is sent to their terminal; the owner
      // refuses the same origin too.
      const origin = await personSetupOrigin('switch the event service on', {
        where: 'Settings, Watching your accounts, Switch on',
        action: 'approve',
        // Session Board's app shows the person this approval's preview and hands in their answer.
        acceptSessionBoard: true,
        unattested: { words: ruleApprovalWords(approvalId) },
      });
      print(await approveEnableAllFromApp(approvalId, options.digest, { ...controlOptions(program), origin }));
    });

  // Settings → Integrations: what the person's Linear key can see (0.33.0 design §3.4), and where their claude-stream
  // relay is (§3.5) — theirs to set, from the app or their terminal, like an AI provider's key — and the items waiting
  // for a busy session, theirs to read and drop.
  const integration = program
    .command('integration')
    .description(
      'the services a workflow can act in — Linear, and agent-sessions (your claude-stream relay) — and what each can see (a person only)',
    );
  integration
    .command('show <integration>')
    .description(
      'linear: whether a key is kept, its workspace and teams (with --team, that team’s labels); agent-sessions: Claude Code’s version and sign-in, Start sessions, the limits, the folders, and where the relay is',
    )
    .option('--team <key>', 'linear: a team, by its key (such as CUE) or its id, whose labels to list')
    .option('--connection <id>', 'linear: what this one Linear connection’s key sees, by its lnc_ id')
    .action(async (name: string, options: { readonly team?: string; readonly connection?: string }) => {
      ran = true;
      // The person's view, at a terminal or in the app: never inside an MCP server's process, nor an agent's shell.
      assertNotMcpServer(env, name === 'agent-sessions' ? 'relay' : 'integration');
      refuseAgentShell(
        name === 'agent-sessions' ? 'see where your claude-stream relay is' : 'see what your Linear key can see',
        name === 'agent-sessions' ? 'Settings → Integrations → Agent sessions' : linearWhere,
      );
      if (name === 'agent-sessions') {
        if (options.team !== undefined || options.connection !== undefined)
          throw new CommsError('USAGE', 'integration show agent-sessions takes no --team or --connection');
        print(await integrationShow(name, controlOptions(program)));
        return;
      }
      if (name !== 'linear') throw new CommsError('USAGE', 'the integration is linear or agent-sessions');
      // One connection's read uses that connection's key, so it asks what `linear uses` asks. It changes nothing, so an
      // origin nothing attests may read it, as `linear uses` may: the rule editor's Linear step reads a team's labels this way.
      const origin =
        options.connection === undefined
          ? undefined
          : await personSetupOrigin('see what a Linear connection’s key sees', {
              where: linearWhere,
              terminal: 'output',
              unattested: 'accept',
            });
      print(
        await integrationShow(name, {
          ...controlOptions(program),
          team: options.team,
          connection: options.connection,
          origin,
        }),
      );
    });
  integration
    .command('set <integration>')
    .description(
      'set where the relay is, or a folder a file part may be read from (a person, at a terminal or in the app)',
    )
    .option('--relay-home <path>', "the relay's home folder, where its control.token is; default for the defaults")
    .option('--relay-port <port>', "the relay's port; default for the Pilot app's record, else 4318")
    .option('--allow-folder <path>', 'a folder a session’s file parts may be read from (repeat for more)', collect, [])
    .option('--remove-folder <path>', 'a folder to take off that list (repeat for more)', collect, [])
    .option('--start-sessions <on|off>', 'let workflows start Claude Code sessions, or stop them at once')
    .option('--turns-per-workflow-hour <n>', 'the most turns one workflow’s sessions take an hour (0 to 20)')
    .option('--turns-per-hour <n>', 'the most turns all sessions take an hour on this Mac (0 to 60)')
    .option('--turns-at-once <n>', 'the most turns running at once (0 to 3)')
    .option('--turns-per-sender-hour <n>', 'the most turns one sender’s messages start an hour (0 to 10)')
    .option('--waiting-max <n>', 'the most items waiting for one session (0 to 5)')
    .option('--turn-minutes <n>', 'how long one turn may run, in minutes (1 to 60)')
    .action(async (name: string, options: Record<string, unknown>) => {
      ran = true;
      if (name !== 'agent-sessions') throw new CommsError('USAGE', 'integration set takes agent-sessions');
      const limitFlags = [
        ['turnsPerWorkflowHour', 'turnsPerWorkflowHour'],
        ['turnsPerHour', 'turnsPerHour'],
        ['turnsAtOnce', 'turnsAtOnce'],
        ['turnsPerSenderHour', 'turnsPerSenderHour'],
        ['waitingMax', 'waitingMax'],
        ['turnMinutes', 'turnMinutes'],
      ] as const;
      const limits = Object.fromEntries(
        limitFlags.flatMap(([flag, name]) => (options[flag] === undefined ? [] : [[name, Number(options[flag])]])),
      );
      // The sessions' switch and limits (native sessions design 2026-11-21 §7.7, §7.9): their own wire, on their own.
      if (options.startSessions !== undefined || Object.keys(limits).length > 0) {
        if (
          options.relayHome !== undefined ||
          options.relayPort !== undefined ||
          (options.allowFolder as string[]).length > 0 ||
          (options.removeFolder as string[]).length > 0
        )
          throw new CommsError(
            'USAGE',
            'set Start sessions and the limits on their own, apart from the folders and the relay',
          );
        const startSessions = options.startSessions as string | undefined;
        if (startSessions !== undefined && startSessions !== 'on' && startSessions !== 'off')
          throw new CommsError('USAGE', '--start-sessions is on or off');
        const origin = await personSetupOrigin('turn agent sessions on or off, or change their limits', {
          where: 'Settings → Integrations → Agent sessions',
          action: 'relay',
          unattested: { words: 'integration set agent-sessions, with the same options' },
        });
        print(
          await nativeSession(
            {
              action: 'settings',
              ...(startSessions === undefined ? {} : { startSessions }),
              ...(Object.keys(limits).length === 0 ? {} : { limits }),
            },
            { ...controlOptions(program), origin },
          ),
        );
        return;
      }
      const origin = await personSetupOrigin('change where Agent Comms finds your claude-stream relay', {
        where: 'Settings → Integrations → Agent sessions',
        action: 'relay',
        unattested: { words: 'integration set agent-sessions, with the same options' },
      });
      const port = options.relayPort as string | undefined;
      print(
        await integrationSet(
          name,
          {
            ...(options.relayHome === undefined ? {} : { relayHome: options.relayHome as string }),
            ...(port === undefined ? {} : { relayPort: port === 'default' ? 'default' : parseRelayPort(port) }),
            ...((options.allowFolder as string[]).length === 0
              ? {}
              : { allowFolders: options.allowFolder as string[] }),
            ...((options.removeFolder as string[]).length === 0
              ? {}
              : { removeFolders: options.removeFolder as string[] }),
          },
          { ...controlOptions(program), origin },
        ),
      );
    });
  // Claude Stream's link to add working folders (discover projects design §7.3), with a single-use ticket its relay mints:
  // the person's, from the app or their terminal, never an agent's shell or the event service's MCP server. The ticket is
  // printed in the JSON result alone.
  integration
    .command('folders-ticket <integration>')
    .description(
      "a single-use ticket for Claude Stream's link to add working folders, and the link (a person, at a terminal or in the app)",
    )
    .action(async (name: string) => {
      ran = true;
      if (name !== 'agent-sessions') throw new CommsError('USAGE', 'integration folders-ticket takes agent-sessions');
      const origin = await personSetupOrigin('ask Claude Stream to add working folders', {
        where: 'Projects › Discover',
        action: 'relay',
        terminal: 'output',
        unattested: 'accept',
      });
      print(await integrationFoldersTicket(name, { ...controlOptions(program), origin }));
    });
  // Projects (0.36.0 workflows design §8.1): the GitHub repositories on this Mac, their folders, a profile and hints.
  // Each command is the person's alone, from the app or their terminal: personSetupOrigin refuses the event service's
  // MCP server, an agent's shell and, on macOS, a process the app did not start, before anything is read; the owner
  // takes them only from the person's origin; and no tool reads or changes a project (taking design T7).
  const asPerson = (what: string) =>
    personSetupOrigin(what, {
      where: 'Projects',
      action: 'projects',
      terminal: 'output',
      // Nothing here approves anything: a project's folders become authority only inside a workflow's own approval.
      unattested: 'accept',
    });
  program
    .command('projects')
    .description('the GitHub repositories on this Mac a workflow can route to (a person only)')
    .command('list')
    .description(
      'list every project, with its folders, profile and hints, and the relay sessions working in it, busy or idle (a person only)',
    )
    .action(async () => {
      ran = true;
      const origin = await asPerson('list your projects');
      print(await projectsList({ ...controlOptions(program), origin }));
    });
  const project = program
    .command('project')
    .description(
      'add, show, change, remove or find a project: a GitHub repository, its folders on this Mac, a profile and hints (a person only)',
    );
  project
    .command('show <project-id>')
    .description('show one project, with the relay sessions working in it, busy or idle (a person only)')
    .action(async (projectId: string) => {
      ran = true;
      const origin = await asPerson('see a project');
      print(await projectShow(projectId, { ...controlOptions(program), origin }));
    });
  project
    .command('add <document>')
    .description(
      'add a project from its JSON document { projectId, name, repo, profile, hints, folders }, or - to read it from stdin; repo is a GitHub repository, or null for any folder (a person only)',
    )
    .option('--workspace <word>', 'the workspace it belongs to; left out, the only one there is, refused with several')
    .action(async (document: string, options: { readonly workspace?: string }) => {
      ran = true;
      const origin = await asPerson('add a project');
      print(
        await projectAdd(await documentArgument(document, 'project document'), {
          ...controlOptions(program),
          origin,
          tenant: options.workspace,
        }),
      );
    });
  project
    .command('update <document>')
    .description(
      'change a project from its JSON document { projectId, name, repo, profile, hints, folders }, or - to read it from stdin (a person only)',
    )
    .option(
      '--workspace <word>',
      'move it to this workspace instead, at once: the document is then { projectId } alone, and the workflows in the old one that use it stop',
    )
    .action(async (document: string, options: { readonly workspace?: string }) => {
      ran = true;
      if (options.workspace === undefined) {
        const origin = await asPerson('change a project');
        print(
          await projectUpdate(await documentArgument(document, 'project document'), {
            ...controlOptions(program),
            origin,
          }),
        );
        return;
      }
      const origin = await asPerson('move a project to another workspace');
      const named = (await documentArgument(document, 'project document')) as { readonly projectId?: unknown };
      if (typeof named !== 'object' || named === null || Object.keys(named).join() !== 'projectId')
        throw new CommsError('USAGE', 'moving a project takes { projectId } alone');
      print(await projectMove(named.projectId as string, options.workspace, { ...controlOptions(program), origin }));
    });
  project
    .command('folder <path>')
    .description(
      'what this folder is to a workspace: in a project, in another workspace’s, a checkout, a plain folder, or not allowed, and so what can be made from it (a person only)',
    )
    .option('--workspace <word>', 'the workspace asked about; left out, the only one there is, refused with several')
    .action(async (path: string, options: { readonly workspace?: string }) => {
      ran = true;
      const origin = await asPerson('see what a folder is to a workspace');
      print(await projectFolder(path, options.workspace, { ...controlOptions(program), origin }));
    });
  project
    .command('uses <project-id>')
    .description(
      'the active workflows that name this project or a folder of it, which stop if it moves (a person only)',
    )
    .action(async (projectId: string) => {
      ran = true;
      const origin = await asPerson('see what uses a project');
      print(await projectUses(projectId, { ...controlOptions(program), origin }));
    });
  project
    .command('remove <project-id>')
    .description(
      'remove a project and its folders; a workflow that chose among them then finds it changed (a person only)',
    )
    .action(async (projectId: string) => {
      ran = true;
      const origin = await asPerson('remove a project');
      print(await projectRemove(projectId, { ...controlOptions(program), origin }));
    });
  project
    .command('scan')
    .description(
      'find the GitHub checkouts under the folders sessions may work in, else ~/work and ~/code, to 4 folders down; reads no file (a person only)',
    )
    .option('--root <path>', 'a folder to look under instead (repeat for more, at most 8)', collect, [])
    .action(async (options: { readonly root: string[] }) => {
      ran = true;
      const origin = await asPerson('look for your projects');
      print(await projectScan(options.root, { ...controlOptions(program), origin }));
    });
  // Active work's session reads (screens rework design 2026-11-16 §10): your relay's agent sessions, one session's
  // snapshot, and its latest turn's last activities, read by the event service for the screen and stored nowhere. Each
  // is the person's, from the app or their terminal: personSetupOrigin refuses the event service's MCP server, an agent's
  // shell and, on macOS, a process the app did not start, before anything is asked; and no tool reads them.
  // A started session's id, as Agent Comms picks one (`NATIVE_SESSION_ID`), here so the program loads no domain module.
  const STARTED_SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
  const asSessionReader = (what: string) =>
    personSetupOrigin(what, { where: 'Active work', action: 'relay', terminal: 'output', unattested: 'accept' });
  const sessionsCommand = program
    .command('sessions')
    .description('the agent sessions in your claude-stream relay, and those Agent Comms started (a person only)');
  sessionsCommand
    .command('list')
    .description(
      "list your relay's sessions, newest first: each one's state, folder, provider and own session id; its title enveloped (a person only)",
    )
    .action(async () => {
      ran = true;
      const origin = await asSessionReader('see your agent sessions');
      print(await relaySessionsList({ ...controlOptions(program), origin }));
    });
  const relaySession = program
    .command('session')
    .description('one agent session: one Agent Comms started, or one in your claude-stream relay (a person only)');
  relaySession
    .command('show <session-id>')
    .description(
      "show one session: for one Agent Comms started (its id), its record, each turn's outcome, the files its last turn changed and what it was refused, its summary and its transcript's last lines; for a relay session (sess_…), its snapshot (a person only)",
    )
    .action(async (sessionId: string) => {
      ran = true;
      const origin = await asSessionReader('see an agent session');
      // A session Agent Comms started is named by the UUID it picked (native sessions design 2026-11-21 §10); a relay
      // session by its sess_ id, until Claude Stream's client goes (§11).
      print(
        STARTED_SESSION_ID.test(sessionId)
          ? await nativeSession({ action: 'show', session: sessionId }, { ...controlOptions(program), origin })
          : await relaySessionShow(sessionId, { ...controlOptions(program), origin }),
      );
    });
  relaySession
    .command('events <session-id>')
    .description(
      "show what one relay session's latest turn did last: what it was asked, what it said and ran, every text enveloped; read for you, stored nowhere (a person only)",
    )
    .action(async (sessionId: string) => {
      ran = true;
      const origin = await asSessionReader('see what an agent session is doing');
      print(await relaySessionEvents(sessionId, { ...controlOptions(program), origin }));
    });
  sessionsCommand
    .command('started')
    .description(
      'list the sessions Agent Comms started, newest first: each one’s workflow, worktree, mode, state and turns (a person only)',
    )
    .action(async () => {
      ran = true;
      const origin = await asSessionReader('see your agent sessions');
      print(await nativeSession({ action: 'list' }, { ...controlOptions(program), origin }));
    });
  relaySession
    .command('stop <session-id>')
    .description('stop the turn a started session is running (a person only)')
    .action(async (session: string) => {
      ran = true;
      const origin = await asSessionReader('stop an agent session');
      print(await nativeSession({ action: 'stop', session }, { ...controlOptions(program), origin }));
    });
  relaySession
    .command('hand-over <session-id>')
    .description(
      'hand a started session to you between turns: Agent Comms gives it no more work, and you open it in Plan mode (a person only)',
    )
    .option('--check', 'say what it would open with, and hand over nothing')
    .action(async (session: string, options: { readonly check?: boolean }) => {
      ran = true;
      const origin = await asSessionReader('take over an agent session');
      print(
        await nativeSession(
          { action: 'hand-over', session, ...(options.check === true ? { check: true } : {}) },
          { ...controlOptions(program), origin },
        ),
      );
    });
  relaySession
    .command('summary <answer> <run> <step>')
    .description('release a held summary (it goes as it is) or drop it (it goes empty) (a person only)')
    .action(async (answer: string, run: string, step: string) => {
      ran = true;
      if (answer !== 'release' && answer !== 'drop')
        throw new CommsError('USAGE', 'session summary takes release or drop');
      // Releasing sends on what looked like a secret: a loosening, refused where nothing attests the person (§5.3).
      const origin =
        answer === 'release'
          ? await personSetupOrigin('release a held summary', {
              where: 'Active work',
              action: 'relay',
              unattested: { words: 'session summary release, with the same run and step' },
            })
          : await asSessionReader('drop a held summary');
      print(await nativeSession({ action: 'summary', run, step, answer }, { ...controlOptions(program), origin }));
    });
  const sessionQueue = program
    .command('session-queue')
    .description('the matches waiting for a busy agent session, each passed on when the session’s run ends');
  sessionQueue
    .command('list')
    .description('list every match waiting for a busy session, oldest first: ids and times (a person)')
    .action(async () => {
      ran = true;
      assertNotMcpServer(env, 'sessions');
      // Every session's waiting matches are the person's; a bound window sees its own lane's with its MCP tool.
      refuseAgentShell('list the matches waiting for every session', 'Deliveries');
      print(await sessionQueueList(controlOptions(program)));
    });
  sessionQueue
    .command('drop <delivery-id>')
    .description('drop a waiting match: its delivery is cancelled and what it held purged, at once (a person)')
    .action(async (deliveryId: string) => {
      ran = true;
      assertNotMcpServer(env, 'sessions');
      refuseAgentShell('drop a match waiting for a session', 'Deliveries');
      print(await sessionQueueDrop(deliveryId, controlOptions(program)));
    });

  const deliveries = program.command('deliveries').description('inspect content-free delivery metadata');
  deliveries.command('list').action(async () => {
    ran = true;
    print(await deliveriesList(controlOptions(program)));
  });
  const delivery = program.command('delivery').description('show, retry, send again or drop one exact delivery');
  delivery
    .command('show <delivery-id>')
    .description('show one delivery: its decision, the event and its source ids, and its target (a person only)')
    .action(async (deliveryId: string) => {
      ran = true;
      // The person's view, at a terminal or in the app (0.32.0, §3.5): never inside an MCP server's process.
      assertNotMcpServer(env, 'delivery');
      print(await deliveryShow(deliveryId, controlOptions(program)));
    });
  delivery.command('retry <delivery-id>').action(async (deliveryId: string) => {
    ran = true;
    print(await retryDelivery(deliveryId, controlOptions(program)));
  });
  // Sending again a webhook delivery that gave up (screens rework §8): the person's own act, from the attested app or an
  // interactive terminal. An agent's shell, the event service's MCP server and, on macOS, a pipe the app did not start are
  // refused before anything is sent; Windows and Linux attest nothing, so there it is the terminal's. No tool does it.
  delivery
    .command('resend <delivery-id>')
    .description('send again a webhook delivery that gave up, once, now (a person only)')
    .action(async (deliveryId: string) => {
      ran = true;
      const named = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u.test(deliveryId);
      const origin = await personSetupOrigin('send a delivery again', {
        where: 'Deliveries, Try again',
        unattested: {
          words: `delivery resend ${named ? deliveryId : '<delivery-id>'}`,
        },
      });
      // At a terminal the person confirms it by typing the delivery's short id, as binding asks for the lane's name
      // (security review of phase 7b, L6): the app's Do it in Terminal opens these words there, and nothing else stood
      // between that and a send. The app itself asks macOS for the device's owner before it runs this.
      if (origin === PERSON_SETUP_ORIGINS.terminal) {
        const short = shortDeliveryId(named ? deliveryId : '');
        const typed = await typedAtTerminal(
          streams,
          `Sending delivery ${short} again tries it once more, now.\nType ${short} to send it: `,
        );
        if (short === '' || typed !== short)
          throw new CommsError('APPROVAL_REQUIRED', `the id typed was not ${short}, so nothing was sent`);
      }
      print(await resendDelivery(deliveryId, { ...controlOptions(program), origin }));
    });
  delivery.command('drop <delivery-id>').action(async (deliveryId: string) => {
    ran = true;
    // Stopping a delivery that will be tried again is the person's: inside an MCP server's process the owner refuses it.
    const insideMcpServer = (env[MCP_SERVER_MARKER] ?? '') !== '';
    print(await dropDelivery(deliveryId, { ...controlOptions(program), insideMcpServer }));
  });
  const held = program.command('held').description('inspect typed held decisions');
  held.command('list').action(async () => {
    ran = true;
    print(await heldList(controlOptions(program)));
  });
  held.command('decide <decision-id> <accept|reject>').action(async (decisionId: string, decision: string) => {
    ran = true;
    assertHuman();
    if (decision !== 'accept' && decision !== 'reject')
      throw new CommsError('USAGE', 'held decision is accept or reject');
    printHumanResult(
      await humanB3('decideHeld', { decisionId, decision }, () =>
        decideHeld(decisionId, decision, controlOptions(program)),
      ),
    );
  });

  // The dry-run log (0.32.0, owner feedback §3.5; events design D7: "at the terminal or in the app"): the person's, at a
  // terminal or in the app, which runs it with --json. Like the queue's content reads (Q1), it refuses inside an MCP
  // server's process. With --json a record is data, for the app to render as outside text; a terminal gets it enveloped.
  // The rule version that made a record, for which of its fields the sender controls; null when it cannot be read.
  const dryRunRule = async (record: { readonly ruleId: string; readonly ruleVersion: number }) => {
    try {
      const versions = (await ruleShow(record.ruleId, controlOptions(program))) as readonly {
        readonly document?: { readonly version?: unknown; readonly event?: unknown; readonly mapping?: unknown };
      }[];
      const document = versions.find((entry) => entry.document?.version === record.ruleVersion)?.document;
      const event = document?.event as { readonly type?: unknown; readonly version?: unknown } | undefined;
      if (typeof event?.type !== 'string' || typeof event.version !== 'number') return null;
      return { event: { type: event.type, version: event.version }, mapping: document?.mapping };
    } catch (error) {
      if (isCommsError(error)) return null;
      throw error;
    }
  };
  const dryrun = program
    .command('dryrun')
    .description('read the dry-run log: what a dry-run target would have delivered, kept 24 hours at most');
  dryrun
    .command('list')
    .description('list the dry-run log without what it holds (a person, at a terminal or in the app)')
    .action(async () => {
      ran = true;
      assertNotMcpServer(env, 'dryrun');
      const entries = await dryrunList(controlOptions(program));
      if (program.opts<EventsCliOptions>().json) print(entries);
      else streams.stdout.write(`${renderDryRunListForTerminal(entries)}\n`);
    });
  dryrun
    .command('show <delivery-id>')
    .description(
      'show one dry-run record: the exact event it would have delivered (a person, at a terminal or in the app)',
    )
    .action(async (deliveryId: string) => {
      ran = true;
      assertNotMcpServer(env, 'dryrun');
      const record = await dryrunShow(deliveryId, controlOptions(program));
      if (program.opts<EventsCliOptions>().json) print(dryRunRecordAsData(record, await dryRunRule(record)));
      else streams.stdout.write(`${renderDryRunRecordForTerminal(record)}\n`);
    });

  // The action queue (action queue design §4.4, §8). list and show give a person the content, at a terminal or in the
  // app (which runs them with --json); they refuse inside an MCP server's process (Q1). The rest are content-free.
  const queue = program
    .command('queue')
    .description('work through the action queue: what your workflows sent to it, and what you have done with it');
  const queueFilters = async (options: Record<string, unknown>, withSince: boolean, command: Command) => {
    // The filter keeps its identifier, `rule`; the person names the workflow with `--workflow` (W22).
    const workflow = workflowOption(options, command, false);
    const filters = {
      ...(options.state === undefined ? {} : { state: options.state as string }),
      ...(workflow === undefined ? {} : { rule: workflow }),
      ...(options.channel === undefined ? {} : { channel: options.channel as string }),
      ...(withSince && options.since !== undefined ? { since: options.since as string } : {}),
      ...(options.limit === undefined ? {} : { limit: parseLimit(options.limit as string) }),
    };
    // The owner parses these again; checking here first gives a bad argument its exit (64) without the owner.
    await parseQueueQuery(filters, Date.now(), { since: withSince });
    return filters;
  };
  const printQueue = (result: unknown, render: () => string): void => {
    if (program.opts<EventsCliOptions>().json) print(result);
    else streams.stdout.write(`${escapeForDisplay(render())}\n`);
  };
  queue
    .command('list')
    .description('list queue items with what they say, newest first (a person at a terminal or in the app)')
    .option('--state <state>', 'open (the default), done, dismissed or all')
    .option('--workflow <workflow-id>', "only this workflow's items")
    .addOption(new Option('--rule <workflow-id>').hideHelp())
    .option('--channel <channel>', 'gmail, slack, resend or whatsapp')
    .option('--since <when>', 'an ISO time, or a span back from now such as 7d or 12h')
    .option('--limit <n>', 'at most this many items (1 to 500, default 50)')
    .action(async (options: Record<string, unknown>, command: Command) => {
      ran = true;
      assertNotMcpServer(env);
      const result = await queueList(await queueFilters(options, true, command), controlOptions(program));
      printQueue(result, () => renderQueueList(result));
    });
  queue
    .command('show <item-id>')
    .description('show one queue item with what it says (a person at a terminal or in the app)')
    .action(async (itemId: string) => {
      ran = true;
      assertNotMcpServer(env);
      const result = await queueShow(await requireQueueItemId(itemId), controlOptions(program));
      printQueue(result, () => renderQueueItem(result.item));
    });
  queue
    .command('items')
    .description('list queue items without what they say: ids, workflows, channels, accounts, states and times')
    .option('--state <state>', 'open (the default), done, dismissed or all')
    .option('--workflow <workflow-id>', "only this workflow's items")
    .addOption(new Option('--rule <workflow-id>').hideHelp())
    .option('--channel <channel>', 'gmail, slack, resend or whatsapp')
    .option('--limit <n>', 'at most this many items (1 to 500, default 50)')
    .action(async (options: Record<string, unknown>, command: Command) => {
      ran = true;
      print(await queueItems(await queueFilters(options, false, command), controlOptions(program)));
    });
  queue
    .command('counts')
    .description('count open, done and dismissed queue items, and each workflow’s open items')
    .action(async () => {
      ran = true;
      print(await queueCounts(controlOptions(program)));
    });
  for (const [name, description, operation] of [
    ['done', 'mark one queue item done', queueDone],
    ['dismiss', 'dismiss one queue item', queueDismiss],
    ['reopen', 'reopen a done or dismissed queue item', queueReopen],
  ] as const) {
    queue
      .command(`${name} <item-id>`)
      .description(description)
      .action(async (itemId: string) => {
        ran = true;
        print(await operation(await requireQueueItemId(itemId), controlOptions(program)));
      });
  }
  queue
    .command('clear')
    .description('remove done and dismissed queue items now; open items stay (a person at a terminal or in the app)')
    .action(async () => {
      ran = true;
      // An agent must not be able to make the person's queue disappear: clear is the terminal's and the app's.
      assertNotMcpServer(env, 'clear');
      print(await queueClear(controlOptions(program)));
    });

  // Routing's lanes (routing design 2026-10-25, §6): every lane and the window bound to it, binding — the person's act
  // at a terminal, which refuses inside the event service's MCP server (B1) — and unbinding, applied at once.
  const lane = program
    .command('lane')
    .description(
      'bind a lane — a queue your workflows send to — to the one agent window woken for its items, and unbind it',
    );
  lane
    .command('list')
    .description('list every lane, its workflows, channels and open items, and the agent window bound to it')
    .action(async () => {
      ran = true;
      print(await laneList(controlOptions(program)));
    });
  lane
    .command('bind <lane>')
    .description(
      'bind a lane to one agent window, by the id events_lane_whoami gives (a person, at a terminal or in the app)',
    )
    .requiredOption('--window <id>', "the window's Claude Code session id, or its activity session key")
    .action(async (name: string, options: Record<string, unknown>) => {
      ran = true;
      assertNotMcpServer(env, 'bind');
      const laneName = await requireLaneName(name);
      const window = await requireLaneWindowId(options.window);
      // From the Agent Comms app (screens rework §8, B1's note of 2026-11-16): on macOS, the app core's
      // `desktopAppOrigin` finds started this process, with the lane's name on stdin, which the app sends only once
      // macOS has confirmed the device's owner (desktop design DA18 part 2). An agent's shell is refused first; Windows
      // and Linux attest nothing, so there it is the terminal's.
      if (agentMarker(env) === null && !canPrompt(env, streams, { json: false })) {
        const origin = await personSetupOrigin('bind a lane', {
          where: 'Settings, Your agents, Sessions',
          unattested: { words: `lane bind ${laneName} --window ${window}` },
        });
        const typed = await typedLaneName(streams);
        if (typed !== laneName)
          throw new CommsError('APPROVAL_REQUIRED', `the name typed was not ${laneName}, so nothing was bound`);
        print(await laneBind(laneName, window, { ...controlOptions(program), origin }));
        return;
      }
      // Binding lets one agent window read a lane, so it is a person's act (B1): an agent's shell is refused, and so
      // is anything without an interactive terminal, as dryrun show is; then the person types the lane's name. The
      // prompt goes to stderr, so --json still prints only the result.
      assertHumanTerminal(env, streams, false, {
        agent: 'only a person at an interactive terminal can bind a lane, not an agent',
        terminal: 'binding a lane needs an interactive terminal, where you type the lane’s name',
      });
      const terminal = createInterface({ input: streams.stdin, output: streams.stderr, terminal: false });
      let typed: string;
      try {
        // The first line typed is the answer; a terminal that closes before one is typed answers nothing, which binds
        // nothing. A line typed ahead of the prompt is read too: 'line' comes before 'close'.
        typed = await new Promise<string>((resolve) => {
          terminal.once('line', resolve);
          terminal.once('close', () => resolve(''));
          streams.stderr.write(
            `Binding lane ${laneName} lets the agent window ${window} be woken for, and read, every new item in it.\nType the lane’s name to bind it: `,
          );
        });
      } finally {
        terminal.close();
      }
      if (typed.trim() !== laneName)
        throw new CommsError('APPROVAL_REQUIRED', `the name typed was not ${laneName}, so nothing was bound`);
      print(await laneBind(laneName, window, controlOptions(program)));
    });
  lane
    .command('unbind <lane>')
    .description('unbind a lane from its window at once; its watches end')
    .action(async (name: string) => {
      ran = true;
      print(await laneUnbind(await requireLaneName(name), controlOptions(program)));
    });

  // A story per message (0.32.0 §3.6): what happened to each message the event service observed — each rule's decision,
  // each delivery, its queue item and that item's history. The person's, at a terminal or in the app (which runs it with
  // --json); it refuses inside an MCP server's process, as the queue's content reads do.
  const messages = program
    .command('messages')
    .description('what happened to each message the event service observed: matched, judged, delivered, queued, read');
  messages
    .command('list')
    .description('list observed messages newest first, each with its decisions, deliveries and queue item (a person)')
    .option('--since <ms>', 'the oldest observation time, in milliseconds since 1970 (default: 30 days back)')
    .option('--before <ms|next>', 'only messages observed before this time, or the next an earlier page gave')
    .option('--limit <n>', 'at most this many messages (1 to 500, default 100)')
    .action(async (options: Record<string, unknown>) => {
      ran = true;
      assertNotMcpServer(env, 'messages');
      const filters = {
        ...(options.since === undefined ? {} : { since: parseMilliseconds(options.since as string, '--since') }),
        ...(options.before === undefined ? {} : { before: parseBefore(options.before as string) }),
        ...(options.limit === undefined ? {} : { limit: parseLimit(options.limit as string) }),
      };
      // The owner parses these again; checking here first gives a bad argument its exit (64) without the owner.
      await parseMessagesQuery(filters, Date.now());
      print(await messagesList(filters, controlOptions(program)));
    });
  program
    .command('message')
    .description('one message the event service observed, by its event id')
    .command('show <event-id>')
    .description('show one message, with every line of its queue item’s history (a person)')
    .action(async (eventId: string) => {
      ran = true;
      assertNotMcpServer(env, 'messages');
      print(await messageShow(await requireEventId(eventId), controlOptions(program)));
    });

  program
    .command('approve <approval-id>')
    .description('approve a standing disclosure by typing its challenge at this terminal, after optional target tests')
    .action(async (approvalId: string) => {
      ran = true;
      const options = program.opts<EventsCliOptions>();
      const marker = agentMarker(env);
      if (marker !== null)
        throw new CommsError('APPROVAL_REQUIRED', 'only a person can approve standing disclosure, not an agent', {
          details: { marker },
        });
      if (!canPrompt(env, streams, { json: options.json === true })) {
        throw new CommsError('APPROVAL_REQUIRED', 'approving standing disclosure needs an interactive terminal');
      }
      const terminal = createInterface({ input: streams.stdin, output: streams.stdout });
      try {
        await runTerminalApprovalFlow({
          approvalId,
          terminal,
          start: (id) => disclosureChallenge(id, controlOptions(program)),
          testPendingTarget: (selector) => pendingTargetTest(selector, controlOptions(program)),
          testPendingRuleJudge: (selector) => pendingRuleJudgeTest(selector, controlOptions(program)),
          approve: (id, answer) => approve(id, answer, controlOptions(program)),
          print,
        });
      } finally {
        terminal.close();
      }
    });

  program
    .command('mcp')
    .description('serve the MCP interface over standard input and output')
    .option('--session', 'serve a started session its own item tools only, with the token in its env (native sessions)')
    .action(async (options: { readonly session?: boolean }) => {
      ran = true;
      // Every program this server starts inherits the mark, so none of them can read the queue's content (Q1).
      markMcpServerProcess(env, 'events');
      if (deps.startMcp) await deps.startMcp();
      else
        await (
          await createEventsMcpServer({
            ...controlOptions(program),
            ...(options.session === true ? { session: true } : {}),
          })
        ).connectStdio();
    });

  const secrets = program.command('secrets').description('migrate the daemon-owned secret backend at a human terminal');
  secrets
    .command('migrate')
    .requiredOption('--to <keychain|file>')
    .action(async (options) => {
      ran = true;
      assertHuman();
      const to = options.to as string;
      if (to !== 'file' && to !== 'keychain')
        throw new CommsError('USAGE', 'secret migration destination is file or keychain');
      printHumanResult(await humanB3('migrateSecrets', { to }, () => migrateSecrets(to, controlOptions(program))));
    });

  try {
    await program.parseAsync([...argv], { from: 'user' });
    if (!ran) program.outputHelp();
    return 0;
  } catch (error) {
    if (error instanceof CommanderError) return error.exitCode;
    if (isCommsError(error)) {
      streams.stderr.write(`${escapeForDisplay(error.message)}\n`);
      // A refusal an agent's marker caused says which variable it was, and how a person clears it (0.35.0 re-review).
      const hint = withMarkerHint(error).hint;
      if (hint !== undefined) streams.stderr.write(`${escapeForDisplay(hint)}\n`);
      return error.exitCode;
    }
    streams.stderr.write(`${escapeForDisplay(error instanceof Error ? error.message : String(error))}\n`);
    return 1;
  }
}

/**
 * The state directory a control client looks in: the one pinned for this run, or the one the environment this CLI was
 * given resolves to. A caller that passes its own `env` to `run` reaches its own owner, never the one the process
 * environment names.
 */
function controlOptions(program: Command): { stateDir?: string } {
  const { stateDir } = program.opts<EventsCliOptions>();
  if (stateDir !== undefined) return { stateDir };
  const env = runEnvironment.get(program);
  return env === undefined ? {} : { stateDir: resolvePaths({ env }).stateDir };
}

/** The configuration folder, when a flag pins it: the operations that write it open core there, and else from the env. */
function configFolder(program: Command): { configDir?: string } {
  const { configDir } = program.opts<EventsCliOptions>();
  return configDir === undefined ? {} : { configDir };
}

/**
 * The folders Describe it's look-ups are pinned to (0.37.0 round 4, design 2026-10-30-describe-agent §3.1), beside the
 * state folder `controlOptions` gives: each one this run's flags pin. The rest are the environment's, which the
 * operation resolves from the same environment only for a turn that looks things up — so the gateway a turn starts
 * reads this installation, a test profile's when it is one, and no other.
 */
function describeFolders(program: Command): { configDir?: string; dataDir?: string; secretsDir?: string } {
  const { configDir, dataDir, secretsDir } = program.opts<EventsCliOptions>();
  return {
    ...(configDir === undefined ? {} : { configDir }),
    ...(dataDir === undefined ? {} : { dataDir }),
    ...(secretsDir === undefined ? {} : { secretsDir }),
  };
}

/**
 * The folders `run` starts the owner with. The configuration and data folders go too, not only the state folder: an
 * owner given only its state folder read the configuration, its event secrets and WhatsApp from the home's own
 * folders, so a test profile's event service (`scripts/local-test-release.sh`, which pins all three) saw the real
 * installation's accounts (0.37 round 3).
 */
function runFolders(program: Command): RunFolders {
  const flags = program.opts<EventsCliOptions>();
  // The state folder as every control command finds it; the configuration and data folders only when a flag pins them:
  // without one, the owner's own core resolves them from its environment, as it always has, so nothing here looks in a
  // home folder no flag or variable named.
  const { stateDir } = controlOptions(program);
  return {
    ...(stateDir === undefined ? {} : { stateDir }),
    ...(flags.configDir === undefined ? {} : { configDir: flags.configDir }),
    ...(flags.dataDir === undefined ? {} : { dataDir: flags.dataDir }),
  };
}

/** The environment each program was made with, read by `controlOptions` outside `run`'s closure. */
const runEnvironment = new WeakMap<Command, NodeJS.ProcessEnv>();

function parseLimit(value: string): number {
  const limit = Number(value);
  if (!/^\d+$/u.test(value) || !Number.isSafeInteger(limit)) throw new CommsError('USAGE', '--limit is a whole number');
  return limit;
}

/** A whole number of milliseconds since 1970, as `--since` and `--before` take one. */
function parseMilliseconds(value: string, flag: string): number {
  const at = Number(value);
  if (!/^\d{1,16}$/u.test(value) || !Number.isSafeInteger(at))
    throw new CommsError('USAGE', `${flag} is a time in whole milliseconds since 1970`);
  return at;
}

/** `--before`: whole milliseconds, or the `next` cursor an earlier page of `messages list` gave, as it gave it. */
function parseBefore(value: string): number | string {
  return /^\d+$/u.test(value) ? parseMilliseconds(value, '--before') : value;
}

function parseVersion(value: string): number {
  const version = Number(value);
  if (!Number.isSafeInteger(version) || version < 1)
    throw new CommsError('USAGE', 'a version must be a positive integer');
  return version;
}

/**
 * The workflow a command names (W22): `--workflow`, or the hidden `--rule` it replaced, which scripts and the desktop
 * app still pass. Both naming different workflows is a usage error. A required one that is missing is refused in
 * Commander's own words for a missing required option, which name `--workflow`.
 */
function workflowOption(options: Record<string, unknown>, command: Command, required: boolean): string | undefined {
  const { workflow, rule } = options as { readonly workflow?: string; readonly rule?: string };
  if (workflow !== undefined && rule !== undefined && workflow !== rule)
    throw new CommsError('USAGE', 'name the workflow once, with --workflow <workflow-id>');
  const named = workflow ?? rule;
  if (named === undefined && required)
    command.error("error: required option '--workflow <workflow-id>' not specified", {
      code: 'commander.missingMandatoryOptionValue',
    });
  return named;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isRenderedResult(value: unknown): value is { readonly rendered: string } {
  return isRecord(value) && typeof value.rendered === 'string';
}

function isMigrationResult(value: unknown): value is { readonly moved: number; readonly leftovers: readonly string[] } {
  return (
    isRecord(value) &&
    typeof value.moved === 'number' &&
    Array.isArray(value.leftovers) &&
    value.leftovers.every((reference) => typeof reference === 'string')
  );
}

function isTerminalSecretReveal(
  value: unknown,
): value is { readonly receipt: Record<string, unknown>; readonly terminalReveal: string } {
  return isRecord(value) && isRecord(value.receipt) && typeof value.terminalReveal === 'string';
}

/** Commander's repeatable option: each value given, in order. */
/** `--outcome <step>=<outcome>`, each once: the steps of a flow a test answers for (0.36.0 §7.7). */
function outcomeArguments(values: readonly string[] | undefined): Readonly<Record<string, string>> | undefined {
  if (values === undefined || values.length === 0) return undefined;
  const outcomes: Record<string, string> = {};
  for (const value of values) {
    const match = /^([a-z][a-z0-9-]{0,31})=([a-z][a-z-]{0,31})$/u.exec(value);
    if (match === null) throw new CommsError('USAGE', '--outcome is a step and its outcome: step=outcome');
    const [, step, outcome] = match as unknown as [string, string, string];
    if (Object.hasOwn(outcomes, step)) throw new CommsError('USAGE', `--outcome names the step ${step} twice`);
    Object.defineProperty(outcomes, step, { value: outcome, enumerable: true });
  }
  return outcomes;
}

function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}

function parseRelayPort(value: string): number {
  if (!/^[1-9][0-9]{0,4}$/u.test(value) || Number(value) > 65_535)
    throw new CommsError('USAGE', "the relay's port is a whole number from 1 to 65535, or default");
  return Number(value);
}

/** The most a document read from stdin may be: well past any rule, and short of filling memory. */
const STDIN_DOCUMENT_MAX_BYTES = 1024 * 1024;

/** A JSON document from stdin, as `-` names it: at most 1 MiB, its text as given. */
async function stdinDocument(streams: EventsCliStreams, name: string): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of streams.stdin) {
    const bytes = Buffer.from(chunk as Uint8Array);
    total += bytes.byteLength;
    if (total > STDIN_DOCUMENT_MAX_BYTES) throw new CommsError('USAGE', `${name} on stdin is at most 1 MiB`);
    chunks.push(bytes);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (text.trim() === '') throw new CommsError('USAGE', `${name} is required, on stdin`);
  return text;
}

/**
 * Whether the person reads this run's output at a terminal: its output is a terminal's, and it is not CI. A command whose
 * input may be a pipe (Analyse's draft) asks this rather than whether it can prompt.
 */
function readsOutput(env: NodeJS.ProcessEnv, streams: EventsCliStreams): boolean {
  if (env.CI && env.CI !== '0' && env.CI !== 'false') return false;
  return Boolean(streams.stdout.isTTY);
}

/** Analyse's draft (0.33.0 §3.3): one JSON rule document on stdin, as the app's editor sends it. */
async function draftInput(streams: EventsCliStreams): Promise<Readonly<Record<string, unknown>>> {
  const { ANALYSE_DRAFT_MAX_BYTES } = await import('../runtime/rule-analyse.ts');
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of streams.stdin) {
    const bytes = Buffer.from(chunk as Uint8Array);
    total += bytes.byteLength;
    if (total > ANALYSE_DRAFT_MAX_BYTES)
      throw new CommsError('USAGE', `a draft is at most ${ANALYSE_DRAFT_MAX_BYTES} bytes of JSON`);
    chunks.push(bytes);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw new CommsError('USAGE', 'the draft on stdin must be one JSON workflow document');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
    throw new CommsError('USAGE', 'the draft on stdin must be one JSON workflow document');
  return parsed as Readonly<Record<string, unknown>>;
}

/**
 * What Describe it is asked, on stdin (0.36.0 §11.4): one JSON object `{ words, example?, answers?, draft? }`, or plain
 * words, which are the words alone. At most the largest request a draft rides in.
 */
/** The most `workflow describe` reads on stdin: the parsers bound each part within it. */
const DESCRIBE_INPUT_MAX_BYTES = 524_288;

async function describeInput(streams: EventsCliStreams): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  // A conversation's turn holds the first words, up to forty turns, ten examples and the draft (0.37.0 round 3).
  const most = DESCRIBE_INPUT_MAX_BYTES;
  // At a terminal nothing is piped in: say what it waits for, rather than wait in silence.
  if (streams.stdin.isTTY === true)
    streams.stderr.write('Say what should happen, in your words. End with Ctrl-D on a line of its own.\n');
  for await (const chunk of streams.stdin) {
    const bytes = Buffer.from(chunk as Uint8Array);
    total += bytes.byteLength;
    if (total > most) throw new CommsError('USAGE', 'what Describe it is asked is too large');
    chunks.push(bytes);
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  } catch {
    throw new CommsError('USAGE', 'what Describe it is asked is UTF-8 text');
  }
  if (text.trimStart().startsWith('{')) {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new CommsError('USAGE', 'what Describe it is asked is one JSON object, or your words alone');
    }
  }
  return { words: text.replace(/\r?\n$/u, '') };
}

/** The most a provider key read from the app's stdin may be. */
const PROVIDER_KEY_MAX_BYTES = 4096;

/**
 * Where the person is for a subscriber's or target's secret operation (screens rework §8): an interactive terminal,
 * labelled as D2's terminal operations always were, or the attested desktop app — the release, or the test build.
 */
type SecretOrigin =
  | typeof B3_SECRET_TERMINAL_ORIGIN
  | (typeof PERSON_SETUP_ORIGINS)['desktopApp']
  | (typeof PERSON_SETUP_ORIGINS)['desktopAppTestBuild'];

/** A secret operation's own words, for the terminal it is sent to where nothing attests the app: ids checked, or a slot. */
function secretWords(command: readonly string[], id: string, version: unknown, flag = '--version'): string {
  const word = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/u.test(id) ? id : '<id>';
  const number = typeof version === 'string' && /^[1-9][0-9]{0,8}$/u.test(version) ? version : '<version>';
  return `${command.join(' ')} ${word} ${flag} ${number}`;
}

/** The most the lane's name typed in the app may be, on stdin: a lane is at most 40 characters. */
const TYPED_LANE_MAX_BYTES = 256;

/**
 * The lane's name the person typed in the Agent Comms app (screens rework §8, B1's note): its stdin, one line, its line
 * ending dropped and spaces at either end too, as the terminal's answer is trimmed. An empty answer binds nothing.
 */
async function typedLaneName(streams: EventsCliStreams): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of streams.stdin) {
    const bytes = Buffer.from(chunk as Uint8Array);
    total += bytes.byteLength;
    if (total > TYPED_LANE_MAX_BYTES) throw new CommsError('USAGE', 'the lane’s name typed is too long');
    chunks.push(bytes);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  const lines = text.split(/\r?\n/u);
  if (lines.filter((line) => line !== '').length > 1) throw new CommsError('USAGE', 'the lane’s name is one line');
  return (lines[0] ?? '').trim();
}

/** A delivery's short id, as the person types it to confirm a send at a terminal: its first 8 characters. */
function shortDeliveryId(deliveryId: string): string {
  return deliveryId.slice(0, 8);
}

/**
 * The first line the person types at an interactive terminal, trimmed, after `prompt` on stderr, so `--json` still
 * prints only the result; a terminal that closes before a line is typed answers ''.
 */
async function typedAtTerminal(streams: EventsCliStreams, prompt: string): Promise<string> {
  const terminal = createInterface({ input: streams.stdin, output: streams.stderr, terminal: false });
  try {
    // A line typed ahead of the prompt is read too: 'line' comes before 'close'.
    return (
      await new Promise<string>((resolve) => {
        terminal.once('line', resolve);
        terminal.once('close', () => resolve(''));
        streams.stderr.write(prompt);
      })
    ).trim();
  } finally {
    terminal.close();
  }
}

/** The most a secret address read from the app's stdin may be: well past any webhook URL. */
const SECRET_ADDRESS_MAX_BYTES = 8192;

/**
 * A secret address from the attested app (screens rework §8): its stdin — one line, at most 8 KiB, its line ending
 * dropped — as a provider key comes. Never argv, never echoed; the owner checks it as it checks one typed at a terminal.
 */
async function secretAddressInput(streams: EventsCliStreams): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of streams.stdin) {
    const bytes = Buffer.from(chunk as Uint8Array);
    total += bytes.byteLength;
    if (total > SECRET_ADDRESS_MAX_BYTES) throw new CommsError('USAGE', 'a secret address is at most 8192 bytes');
    chunks.push(bytes);
  }
  const value = Buffer.concat(chunks)
    .toString('utf8')
    .replace(/\r?\n$/u, '');
  if (value.length === 0) throw new CommsError('USAGE', 'the secret address is required, on stdin');
  if (/[\r\n]/u.test(value)) throw new CommsError('USAGE', 'a secret address is one line');
  return value;
}

/**
 * A provider key, from the person (owner decision 2026-10-26): at an interactive terminal their hidden input, exactly
 * as `judge key set` reads one, and never a pipe; from the desktop app, which `personSetupOrigin` found started this
 * process, its stdin — one line, at most 4 KiB, its line ending dropped. Never argv, and never echoed.
 */
async function providerKeyInput(
  streams: EventsCliStreams,
  readSecret: ((prompt: string) => Promise<string>) | undefined,
  atTerminal: boolean,
): Promise<string> {
  if (atTerminal) return readSecret !== undefined ? readSecret('API key') : readHiddenTerminal(streams, 'API key');
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of streams.stdin) {
    const bytes = Buffer.from(chunk as Uint8Array);
    total += bytes.byteLength;
    if (total > PROVIDER_KEY_MAX_BYTES) throw new CommsError('USAGE', 'a provider key is at most 4096 bytes');
    chunks.push(bytes);
  }
  const value = Buffer.concat(chunks)
    .toString('utf8')
    .replace(/\r?\n$/u, '');
  if (value.length === 0) throw new CommsError('USAGE', 'the provider key is required, on stdin');
  if (/[\r\n]/u.test(value)) throw new CommsError('USAGE', 'a provider key is one line');
  return value;
}

/** Reads one terminal-only value in raw mode. Nothing is echoed, written to a history, or accepted from a pipe. */
function readHiddenTerminal(streams: EventsCliStreams, prompt: string): Promise<string> {
  const input = streams.stdin as EventsCliStreams['stdin'] & {
    setRawMode?: (enabled: boolean) => void;
    resume?: () => void;
  };
  if (input.setRawMode === undefined)
    return Promise.reject(new CommsError('APPROVAL_REQUIRED', 'secret input needs an interactive terminal'));
  streams.stdout.write(`${prompt}: `);
  return new Promise<string>((resolve, reject) => {
    let value = '';
    const done = (error?: Error): void => {
      input.off('data', onData);
      input.off('error', onError);
      input.setRawMode?.(false);
      streams.stdout.write('\n');
      if (error !== undefined) reject(error);
      else if (value.length === 0) reject(new CommsError('USAGE', 'secret input is required'));
      else resolve(value);
    };
    const onError = (error: Error): void => done(error);
    const onData = (chunk: string | Uint8Array): void => {
      for (const character of Buffer.from(chunk).toString('utf8')) {
        if (character === '\r' || character === '\n') {
          done();
          return;
        }
        if (character === '\u0003') {
          done(new CommsError('APPROVAL_REQUIRED', 'secret input was cancelled'));
          return;
        }
        if (character === '\u007f' || character === '\b') value = value.slice(0, -1);
        else value += character;
      }
    };
    input.on('data', onData);
    input.once('error', onError);
    input.setRawMode?.(true);
    input.resume?.();
  });
}
