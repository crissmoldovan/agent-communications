import {
  canonicalDisclosureBinding,
  canonicalJson,
  type DisclosureActivationKind,
  type DisclosureBinding,
  type DisclosureVersionKind,
  neutralise,
  SESSION_LINE_KINDS,
  SESSION_LINES_MAX,
  SESSION_RUN_OUTCOMES,
  SESSION_TOOL_VERBS,
} from '@agentcomms/core';
import {
  describeFlow,
  describeRule,
  isJsonValue,
  type JsonValue,
  SIMPLIFY_RULES,
  STEP_KINDS,
  STEP_OUTCOMES,
  WORKFLOW_EVENT_CATALOGUE_V1,
} from '@agentcomms/events';
import { identityEmail } from '../domain/account-identity.ts';
import {
  type ActivationDocumentV1,
  type CanonicalFullRuleDocument,
  canonicalFullRuleDocument,
  canonicalJudge,
  canonicalSubscriber,
  canonicalTarget,
  type JudgeBudgetDocument,
  normaliseActivationDocument,
  type SessionTargetDocument,
  type SubscriberDocument,
  type TargetDocument,
  targetLane,
} from '../domain/activation-documents.ts';
import { ACTIVATION_FAILURE_CODES, type ActivationFailureCode } from '../domain/activation-failure-codes.ts';
import type { AiAccountsListedV1, AiAccountUsesResultV1 } from '../domain/ai-accounts.ts';
import {
  ANALYSE_CHOICES,
  ANALYSE_PROVIDERS,
  ANALYSE_ROUTES,
  type AnalyseChoice,
  isAnalyseChoice,
} from '../domain/analyse-model.ts';
import {
  DESCRIBE_LIMITS,
  type DescribeProvider,
  isDescribeProvider,
  type WorkflowDescribeResultV1,
} from '../domain/describe-brief.ts';
import {
  KEPT_FINDING_ID,
  KEPT_LIMITS,
  KEPT_TEXT_FIELDS,
  type KeptFindingChangeResult,
  type KeptFindingMadeRequest,
  type KeptFindingRequest,
  type KeptFindingShowResult,
  type KeptFindingsListRequest,
  type KeptFindingsListResult,
  type KeptFindingWriteupRequest,
  type KeptFindingWriteupResult,
  type WorkflowFindRequest,
  type WorkflowFindResult,
} from '../domain/discover-findings.ts';
import { boundFlowJudges } from '../domain/flow.ts';
import {
  JUDGE_SUBSCRIPTION_ROUTES,
  judgeRouteFor,
  judgeRouteHosts,
  judgeRouteKeeps,
  judgeSubscriptionRouteFor,
} from '../domain/judge-routes.ts';
import { PERSON_CHANGE_APPROVERS, type SetupJudgeKind } from '../domain/judge-setup.ts';
import type { CanonicalJudgeDocument, JevProvider } from '../domain/judges.ts';
import {
  isActivityKey,
  isClaudeCodeSessionId,
  isLaneName,
  type LaneBindingV1,
  type LaneBindResultV1,
  type LaneListResultV1,
  type LaneUnbindResultV1,
} from '../domain/lanes.ts';
import {
  isHostedJudgeKind,
  JUDGE_KIND_DECISION_MODEL,
  JUDGE_KIND_LAYA,
  JUDGE_KIND_LOCAL_ENDPOINT,
  JUDGE_KIND_TYPESAFE,
} from '../domain/lifecycle.ts';
import { linearChangeTargetDisclosure } from '../domain/linear-change-target.ts';
import type { LinearConnectionSummaryV1, LinearConnectionV1 } from '../domain/linear-connections.ts';
import { isLinearId, isLinearPriority, isLinearStateType, linearTargetDisclosure } from '../domain/linear-target.ts';
import {
  CHAIN_DECISION_OUTCOMES,
  HOLD_ENDED_DECISION_OUTCOMES,
  isEventId,
  isMessagesCursor,
  isThreadKey,
  MESSAGE_DECISION_OUTCOMES,
  MESSAGE_DELIVERY_STATES,
  MESSAGE_TARGET_KINDS,
  MESSAGES_LIST_MAX_LIMIT,
  type MessageShowResultV1,
  type MessagesListResultV1,
  WALL_DECISION_OUTCOMES,
} from '../domain/messages.ts';
import {
  PEOPLE_MATCH_FAILURES,
  PEOPLE_MATCH_LIMITS,
  PEOPLE_MATCH_REASONS,
  PEOPLE_MATCH_ROW_ID,
  type PeopleMatchRequest,
  type PeopleMatchResult,
} from '../domain/people-match.ts';
import {
  PROJECT_SCAN_SKIP_REASONS,
  type ProjectRemoveResultV1,
  type ProjectScanResultV1,
  type ProjectsListResultV1,
  type ProjectUsesResultV1,
  type ProjectV1,
} from '../domain/projects.ts';
import { type EventSecretProvider, isEventSecretProvider } from '../domain/providers.ts';
import {
  isQueueItemId,
  QUEUE_CHANNELS,
  QUEUE_JUDGE_ANSWERS,
  QUEUE_JUDGE_STATES,
  QUEUE_LINK_KINDS,
  QUEUE_STATES,
  type QueueChannel,
  type QueueStateFilter,
} from '../domain/queue-target.ts';
import {
  ANALYSE_STEP_KINDS,
  ANALYSE_WINDOW_DAYS,
  RULE_ANALYSE_PARTS,
  type RuleAnalyseResultV1,
} from '../domain/rule-analyse.ts';
import {
  WORKFLOW_DISCOVER_AUTHOR_ID,
  WORKFLOW_DISCOVER_FACT_ID,
  WORKFLOW_DISCOVER_FAILURES,
  WORKFLOW_DISCOVER_FINDINGS_MAX,
  WORKFLOW_DISCOVER_ITEM_ID,
  WORKFLOW_DISCOVER_KEY,
  WORKFLOW_DISCOVER_LIMITS,
  WORKFLOW_DISCOVER_STEPS,
  WORKFLOW_DISCOVER_TEXT_FIELDS,
  type WorkflowDiscoverRequest,
  type WorkflowDiscoverResult,
} from '../domain/workflow-discover.ts';
import {
  type WorkflowWriteupRequest,
  type WorkflowWriteupResult,
  WRITEUP_DIDS_MOST,
  WRITEUP_ITEMS_MOST,
  WRITEUP_NEED_KINDS,
  WRITEUP_PART_LINES,
  WRITEUP_PARTS,
  WRITEUP_TEXT_FIELDS,
} from '../domain/workflow-discover-writeup.ts';
import { ADD_WORKING_FOLDERS_LINKS, FOLDERS_TICKET } from '../domain/working-folders-link.ts';
import type { AgentSessionsFoldersTicketV1, AgentSessionsIntegrationV1 } from '../runtime/agent-sessions.ts';
import {
  type B3ControlWireOperation,
  type DesktopControlWireOperation,
  isB3ControlWireOperation,
  OWNER_CONTROL_WIRE_OPERATIONS,
} from '../runtime/control-operation-registry.ts';
import type { DeliveryShowResultV1 } from '../runtime/delivery-show.ts';
import type { WorkflowEventsListResultV1, WorkflowEventsShowResultV1 } from '../runtime/events/catalogue.ts';
import type {
  EnableAllApprovalResultV1,
  JudgeSetupResultV1,
  LayaSetupResultV1,
  ProviderKeyResultV1,
  ProviderListResultV1,
  RuleApprovalResultV1,
  SubscriptionApprovalResultV1,
} from '../runtime/judge-setup.ts';
import type { JudgeShowResultV1 } from '../runtime/judge-show.ts';
import type { LinearConnectionCheckV1 } from '../runtime/linear-connections.ts';
import type { IntegrationShowResultV1 } from '../runtime/linear-integration.ts';
import type { LinearAppCheckV1, LinearConnectStartV1 } from '../runtime/linear-oauth.ts';
import type { LinearPeopleResult } from '../runtime/linear-people.ts';
import { type AgentSessionsShownV1, NATIVE_PROGRAM_STATUSES } from '../runtime/native-programs.ts';
import {
  NATIVE_LIMIT_RANGES,
  NATIVE_LIST_MAX,
  NATIVE_SHOW_CHANGED_MAX,
  NATIVE_SHOW_HELD_MAX,
  NATIVE_SHOW_REFUSED_MAX,
  NATIVE_SHOW_TURNS_MAX,
  type NativeSessionResultV1,
} from '../runtime/native-session-control.ts';
import { NATIVE_HELD_MAX } from '../runtime/native-sessions.ts';
import type { ProjectFolderState } from '../runtime/projects.ts';
import type {
  QueueClearResultV1,
  QueueCountsResultV1,
  QueueItemsResultV1,
  QueueItemV1,
  QueueListResultV1,
  QueueStateChangeResultV1,
} from '../runtime/queue.ts';
import type { TighteningPreview } from '../runtime/queue-tightening.ts';
import type { SessionQueueDropResultV1, SessionQueueListResultV1 } from '../runtime/session-queue.ts';
import {
  isRelaySessionId,
  type RelaySessionEventsResultV1,
  type RelaySessionShowResultV1,
  type RelaySessionsListResultV1,
} from '../runtime/session-reads.ts';
import type { DeliveryRepresentation } from '../runtime/target-delivery.ts';
import type { TenantAdoptPlanV1, TenantUsesV1 } from '../runtime/tenant-control.ts';
import {
  CASE_ID,
  CASE_LIMITS,
  type CasesRunRequestV1,
  type CasesRunResultV1,
  EXAMPLES_LIMIT,
  parseCaseInput,
  parseCaseMessage,
  parseRealSource,
  REAL_JUDGE_CALLS_MAX,
  type WorkflowCaseInputV1,
  type WorkflowCasesListResultV1,
  type WorkflowCaseV1,
} from '../runtime/workflow/cases.ts';
import type { ExamplesRequestV1, ExamplesResultV1 } from '../runtime/workflow/examples.ts';
import type { FlowTestResultV1, RuleCheckResultV1 } from '../runtime/workflow/flow-test.ts';
import {
  RUN_EVENT_STATES,
  RUN_ID_PATTERN,
  RUN_STATES,
  RUN_STEP_STATES,
  RUN_SUMMARY_SESSIONS,
  RUN_WAIT_KINDS,
  RUNS_LIST_MAX,
  type RunCancelResultV1,
  type RunShowResultV1,
  type RunState,
  type RunsListResultV1,
} from '../runtime/workflow/run-show.ts';
import type { WorkflowSimplifyResultV1 } from '../runtime/workflow/simplify.ts';
import { renderLayaJudgePreviewV3 } from './b3-control-v3.ts';
import type { DoctorReportV1 } from './doctor.ts';
import type { NativeSessionRequest } from './native-sessions.ts';

/**
 * The data-only promise B3 makes before any public B3 registration exists. Task 5 consumes these rows when it wires
 * Commander and MCP; Task 9 adds the language-neutral schema and vectors without changing their vocabulary.
 */
export const B3_EXCEPTION_REASON_SECRET =
  'secret material must never enter model input or output; the person completes this operation at the terminal or app.';

/** C may replace this only after the daemon verifies its future non-forgeable secret-window capability. */
export const B3_SECRET_TERMINAL_ORIGIN = 'interactive-terminal';

/** The data-only capability rows have exactly these publication states. */
export const B3_CAPABILITY_STATUSES: readonly ['both', 'exception'] = Object.freeze(['both', 'exception'] as const);
export type B3CapabilityStatus = (typeof B3_CAPABILITY_STATUSES)[number];

export interface B3CapabilityContract {
  readonly id: `events-daemon.${string}`;
  readonly cli: string;
  readonly mcp: string | null;
  readonly operation: string;
  readonly status: B3CapabilityStatus;
  readonly reason?: string | undefined;
  readonly secret?: true | undefined;
}

/** Closed by the owner dispatcher’s registry; registrar/owner seams cannot invent a second control wire name. */
export type B3ControlOperation = B3ControlWireOperation;

/**
 * The complete set of daemon capabilities a desktop control client can invoke. `run` and the MCP-server entry
 * point are deliberately absent: they start processes rather than call a running owner's control protocol. The
 * contract drift test derives this set from capabilities.json, which is the repository-wide authority.
 */
export const B3_DESKTOP_CONTROL_OPERATIONS: readonly DesktopControlWireOperation[] = Object.freeze(
  OWNER_CONTROL_WIRE_OPERATIONS.filter((entry) => entry.desktopCallable).map(
    ({ wireOperation }) => wireOperation as DesktopControlWireOperation,
  ),
);

export type B3DesktopControlOperation = DesktopControlWireOperation;

const both = <
  const Id extends `events-daemon.${string}`,
  const Cli extends string,
  const Mcp extends string,
  const Operation extends B3ControlOperation,
>(
  id: Id,
  cli: Cli,
  mcp: Mcp,
  operation: Operation,
) =>
  ({
    id,
    cli,
    mcp,
    operation,
    status: 'both',
  }) as const satisfies B3CapabilityContract;

const exception = <
  const Id extends `events-daemon.${string}`,
  const Cli extends string,
  const Operation extends B3ControlOperation,
>(
  id: Id,
  cli: Cli,
  operation: Operation,
  reason: string,
  secret?: true,
): B3CapabilityContract & { readonly id: Id; readonly cli: Cli; readonly operation: Operation } =>
  ({
    id,
    cli,
    mcp: null,
    operation,
    status: 'exception',
    reason,
    ...(secret ? { secret } : {}),
  }) as const;

export const B3_CAPABILITIES: readonly B3CapabilityContract[] = Object.freeze([
  both(
    'events-daemon.approval.view',
    'approval view <approval-id> --digest <digest>',
    'events_approval_view',
    'approvalView',
  ),
  both('events-daemon.rule.test', 'workflow test <document> <catalogue-example>', 'events_rule_test', 'ruleTest'),
  exception(
    'events-daemon.rule.test-retained',
    'workflow test-retained <event-id> --workflow <workflow-id> --version <n>',
    'ruleTestRetained',
    'Retained sender content may be selected only by a person outside model context.',
  ),
  both('events-daemon.target.test', 'target test <target-id> --version <n>', 'events_target_test', 'targetTest'),
  exception(
    'events-daemon.target.resume',
    'target resume <target-id> --version <n>',
    'targetResume',
    'A person, not model context, decides to reopen a degraded target reset barrier.',
  ),
  both('events-daemon.subscribers.list', 'subscribers list', 'events_subscribers_list', 'subscribersList'),
  both('events-daemon.subscriber.add', 'subscriber add <document>', 'events_subscriber_add', 'addSubscriber'),
  both(
    'events-daemon.subscriber.update',
    'subscriber update <document>',
    'events_subscriber_update',
    'updateSubscriber',
  ),
  both(
    'events-daemon.subscriber.remove',
    'subscriber remove <subscriber-id>',
    'events_subscriber_remove',
    'removeSubscriber',
  ),
  both('events-daemon.judges.list', 'judges list', 'events_judges_list', 'judgesList'),
  both('events-daemon.judge.add', 'judge add <document>', 'events_judge_add', 'addJudge'),
  both('events-daemon.judge.update', 'judge update <document>', 'events_judge_update', 'updateJudge'),
  both('events-daemon.judge.remove', 'judge remove <judge-id>', 'events_judge_remove', 'removeJudge'),
  both('events-daemon.judge.test', 'judge test <judge-id> --version <n>', 'events_judge_test', 'judgeTest'),
  both('events-daemon.budget.show', 'budget show', 'events_budget_show', 'budgetShow'),
  both('events-daemon.budget.update', 'budget update <document>', 'events_budget_update', 'updateBudget'),
  both('events-daemon.judge-kinds.list', 'judge kinds list', 'events_judge_kinds_list', 'judgeKindsList'),
  both('events-daemon.judge-kind.enable', 'judge kind enable <kind>', 'events_judge_kind_enable', 'enableJudgeKind'),
  both(
    'events-daemon.judge-kind.disable',
    'judge kind disable <kind>',
    'events_judge_kind_disable',
    'disableJudgeKind',
  ),
  both('events-daemon.judge-model.status', 'judge model status', 'events_judge_model_status', 'judgeModelStatus'),
  both('events-daemon.judge-model.remove', 'judge model remove', 'events_judge_model_remove', 'removeJudgeModel'),
  both('events-daemon.deliveries.list', 'deliveries list', 'events_deliveries_list', 'deliveriesList'),
  both('events-daemon.delivery.retry', 'delivery retry <delivery-id>', 'events_delivery_retry', 'retryDelivery'),
  both('events-daemon.delivery.drop', 'delivery drop <delivery-id>', 'events_delivery_drop', 'dropDelivery'),
  both('events-daemon.held.list', 'held list', 'events_held_list', 'heldList'),
  exception(
    'events-daemon.held.decide',
    'held decide <decision-id> <accept|reject>',
    'decideHeld',
    'A held model decision can be resolved only by a person at terminal/app, never by model context.',
  ),
  exception(
    'events-daemon.target-secret.create',
    'target secret create <target-id> --version <n>',
    'targetSecretCreate',
    B3_EXCEPTION_REASON_SECRET,
    true,
  ),
  exception(
    'events-daemon.target-secret.rotate',
    'target secret rotate <target-id> --version <n>',
    'targetSecretRotate',
    B3_EXCEPTION_REASON_SECRET,
    true,
  ),
  exception(
    'events-daemon.target-url.set',
    'target url set <target-id> (--predecessor-version <n> | --draft <inert-target-document>) --new-version <n>',
    'targetUrlSet',
    B3_EXCEPTION_REASON_SECRET,
    true,
  ),
  exception(
    'events-daemon.subscriber-token.create',
    'subscriber token create <subscriber-id> --version <n>',
    'subscriberTokenCreate',
    B3_EXCEPTION_REASON_SECRET,
    true,
  ),
  exception(
    'events-daemon.subscriber-token.rotate',
    'subscriber token rotate <subscriber-id> --version <n>',
    'subscriberTokenRotate',
    B3_EXCEPTION_REASON_SECRET,
    true,
  ),
  exception(
    'events-daemon.subscriber-secret.create',
    'subscriber secret create <subscriber-id> --version <n>',
    'subscriberSecretCreate',
    B3_EXCEPTION_REASON_SECRET,
    true,
  ),
  exception(
    'events-daemon.subscriber-secret.rotate',
    'subscriber secret rotate <subscriber-id> --version <n>',
    'subscriberSecretRotate',
    B3_EXCEPTION_REASON_SECRET,
    true,
  ),
  exception(
    'events-daemon.subscriber-url.set',
    'subscriber url set <subscriber-id> --version <n>',
    'subscriberUrlSet',
    B3_EXCEPTION_REASON_SECRET,
    true,
  ),
  exception(
    'events-daemon.judge-key.set',
    'judge key set <judge-id> --version <n>',
    'judgeKeySet',
    B3_EXCEPTION_REASON_SECRET,
    true,
  ),
  exception(
    'events-daemon.judge-key.rotate',
    'judge key rotate <judge-id> --version <n>',
    'judgeKeyRotate',
    B3_EXCEPTION_REASON_SECRET,
    true,
  ),
  exception(
    'events-daemon.secrets.migrate',
    'secrets migrate --to keychain|file',
    'migrateSecrets',
    B3_EXCEPTION_REASON_SECRET,
    true,
  ),
]);

export const B3_SECRET_OPERATIONS: ReadonlySet<B3ControlOperation> = new Set(
  B3_CAPABILITIES.filter((capability) => capability.secret === true).map(
    ({ operation }) => operation as B3ControlOperation,
  ),
);

/** The owner accepts only the B3 operation vocabulary that its future CLI/MCP registrars may expose. */
export function isB3ControlOperation(value: string): value is B3ControlOperation {
  return isB3ControlWireOperation(value);
}

export function isB3SecretOperation(value: B3ControlOperation): boolean {
  return B3_SECRET_OPERATIONS.has(value);
}

export const B3_APPROVAL_VIEW_VARIANTS: readonly ['READY', 'STALE_APPROVAL', 'DIGEST_MISMATCH', 'CHALLENGE_EXPIRED'] =
  Object.freeze(['READY', 'STALE_APPROVAL', 'DIGEST_MISMATCH', 'CHALLENGE_EXPIRED'] as const);

export type B3ApprovalViewVariant = (typeof B3_APPROVAL_VIEW_VARIANTS)[number];

/** Human-only held-decision actions; C consumes this vocabulary without re-declaring it. */
export const B3_HELD_DECISIONS: readonly ['accept', 'reject'] = Object.freeze(['accept', 'reject'] as const);
export type B3HeldDecision = (typeof B3_HELD_DECISIONS)[number];

/** Secret-store destinations are data-only labels, never a secret value or credential. */
export const B3_SECRET_BACKENDS: readonly ['file', 'keychain'] = Object.freeze(['file', 'keychain'] as const);
export type B3SecretBackend = (typeof B3_SECRET_BACKENDS)[number];

/** The one pending-target request is only valid on a person-facing approval surface. */
export const B3_PENDING_TARGET_APPROVAL_SURFACES: readonly ['terminal-approval', 'app-approval-screen'] = Object.freeze(
  ['terminal-approval', 'app-approval-screen'] as const,
);
export type B3PendingTargetApprovalSurface = (typeof B3_PENDING_TARGET_APPROVAL_SURFACES)[number];

/** An owner-built binding to one target in a still-pending rule activation. */
export interface B3PendingTargetSelectorV1 {
  readonly kind: 'pending-activation';
  readonly activationId: string;
  readonly ruleId: string;
  readonly ruleVersion: number;
  readonly targetId: string;
  readonly targetVersion: number;
  readonly approvalId: string;
  readonly digest: string;
  readonly challenge: string;
}

export const B3_JUDGE_UNAVAILABLE_VARIANTS: readonly [
  { readonly code: 'E_REQUIRED'; readonly phase: 'E' },
  { readonly code: 'E2_REQUIRED'; readonly phase: 'E2' },
] = Object.freeze([
  { code: 'E_REQUIRED', phase: 'E' },
  { code: 'E2_REQUIRED', phase: 'E2' },
] as const);

export type B3JudgeUnavailable = (typeof B3_JUDGE_UNAVAILABLE_VARIANTS)[number];

/** The closed result discriminants which E/E2 later produce behind these same operations. */
export const B3_UNAVAILABLE_RESULT_KINDS: readonly ['unavailable'] = Object.freeze(['unavailable'] as const);
export type B3UnavailableResultKind = (typeof B3_UNAVAILABLE_RESULT_KINDS)[number];

export type B3JudgeUnavailableV1 = Readonly<{ readonly kind: B3UnavailableResultKind } & B3JudgeUnavailable>;
export type B3ERequiredUnavailableV1 = Extract<B3JudgeUnavailableV1, { readonly code: 'E_REQUIRED' }>;
export type B3E2RequiredUnavailableV1 = Extract<B3JudgeUnavailableV1, { readonly code: 'E2_REQUIRED' }>;

/** Before E there are no held decisions, but this remains a typed result rather than a missing operation. */
export const B3_HELD_LIST_RESULTS: readonly [{ readonly kind: 'held-list'; readonly decisions: readonly [] }] =
  Object.freeze([{ kind: 'held-list', decisions: [] }] as const);
export type B3HeldListV1 = (typeof B3_HELD_LIST_RESULTS)[number];

/** `held decide` remains a human-only B3 exception and has no pre-E producer. */
export const B3_HOLDS_UNAVAILABLE_RESULTS: readonly [
  { readonly kind: 'unavailable'; readonly code: 'HOLDS_UNAVAILABLE'; readonly phase: 'E' },
] = Object.freeze([{ kind: 'unavailable', code: 'HOLDS_UNAVAILABLE', phase: 'E' }] as const);
export type B3HoldsUnavailableV1 = (typeof B3_HOLDS_UNAVAILABLE_RESULTS)[number];

/** The only data secret controls can expose before C supplies a verified capability. */
export const B3_SECRET_CAPABILITY_UNAVAILABLE_RESULTS: readonly [
  { readonly kind: 'unavailable'; readonly code: 'APP_SECRET_CAPABILITY_UNAVAILABLE' },
] = Object.freeze([{ kind: 'unavailable', code: 'APP_SECRET_CAPABILITY_UNAVAILABLE' }] as const);
export type B3SecretCapabilityUnavailableV1 = (typeof B3_SECRET_CAPABILITY_UNAVAILABLE_RESULTS)[number];

type B3ApprovalViewReadyV1 = {
  readonly kind: Extract<B3ApprovalViewVariant, 'READY'>;
  readonly approvalId: string;
  readonly digest: string;
  readonly preview: ActivationDocumentV1;
  /**
   * A subscription's preview (0.36.0, W29): the subscriber version it names, and what it receives, in which namespaces,
   * where it goes and whether it gets what senders wrote. Present only for a subscription.
   */
  readonly subscription?: { readonly subscriber: SubscriberDocument; readonly words: string } | undefined;
  /**
   * The sessions a pending version starts (native sessions design 2026-11-21 §8, §9.2): each start step's lines, which
   * the person reads before Approve. Present only for a version that starts one, in the person's view.
   */
  readonly nativeSessions?:
    | { readonly steps: readonly { readonly step: string; readonly lines: readonly string[] }[] }
    | undefined;
  /** One complete owner-built selector for each target in a pending rule preview; enable-all has none. */
  readonly pendingTargetSelectors: readonly B3PendingTargetSelectorV1[];
  readonly challenge: {
    readonly approvalId: string;
    readonly digest: string;
    readonly challenge: string;
    readonly expiresAt: number;
  };
};

type B3ApprovalViewTerminalV1 = {
  readonly [Kind in Exclude<B3ApprovalViewVariant, 'READY'>]: { readonly kind: Kind };
}[Exclude<B3ApprovalViewVariant, 'READY'>];

/** Every approval discriminant is obtained from B3_APPROVAL_VIEW_VARIANTS, never duplicated here. */
export type B3ApprovalViewResultV1 = B3ApprovalViewReadyV1 | B3ApprovalViewTerminalV1;

export const B3_OWNER_STATES: readonly ['running', 'not-running'] = Object.freeze(['running', 'not-running'] as const);
export type B3OwnerState = (typeof B3_OWNER_STATES)[number];
export const B3_ACTIVATION_STATUSES: readonly ['pending', 'pending-completion', 'completed', 'failed', 'cancelled'] =
  Object.freeze(['pending', 'pending-completion', 'completed', 'failed', 'cancelled'] as const);
export type B3ActivationStatus = (typeof B3_ACTIVATION_STATUSES)[number];
/** The activation document vocabulary is also `ActivationRuntime`'s `IntentKind`. */
export const B3_INTENT_KINDS: readonly ['rule', 'judge-budget', 'judge-kind', 'enable-all', 'subscription'] =
  Object.freeze(['rule', 'judge-budget', 'judge-kind', 'enable-all', 'subscription'] as const);
export type B3IntentKind = (typeof B3_INTENT_KINDS)[number];

/** The core disclosure grammar is the binding authority; B3 only publishes its exact closed vocabulary. */
export const B3_DISCLOSURE_ACTIVATION_KINDS: readonly [
  'rule',
  'judge-budget',
  'judge-kind',
  'enable-all',
  'subscription',
] = Object.freeze([
  'rule',
  'judge-budget',
  'judge-kind',
  'enable-all',
  'subscription',
] as const satisfies readonly DisclosureActivationKind[]);
export type B3DisclosureActivationKind = (typeof B3_DISCLOSURE_ACTIVATION_KINDS)[number];
export const B3_DISCLOSURE_VERSION_KINDS: readonly [
  'rule',
  'target',
  'subscriber',
  'judge',
  'judge-budget',
  'judge-kind',
] = Object.freeze([
  'rule',
  'target',
  'subscriber',
  'judge',
  'judge-budget',
  'judge-kind',
] as const satisfies readonly DisclosureVersionKind[]);
export type B3DisclosureVersionKind = (typeof B3_DISCLOSURE_VERSION_KINDS)[number];
/** The status summary intentionally shares the writer/doctor failure-code source. */
export const B3_ACTIVATION_FAILURE_CODES: readonly ActivationFailureCode[] = ACTIVATION_FAILURE_CODES;
export type B3ActivationFailureCode = (typeof B3_ACTIVATION_FAILURE_CODES)[number];
export const B3_OWNER_RESULT_KINDS: readonly ['delivery-retried', 'delivery-dropped'] = Object.freeze([
  'delivery-retried',
  'delivery-dropped',
] as const);
export type B3OwnerResultKind = (typeof B3_OWNER_RESULT_KINDS)[number];
export const B3_RULE_TEST_AGENTIC_RESULTS: readonly ['not-evaluated'] = Object.freeze(['not-evaluated'] as const);
export type B3RuleTestAgenticResult = (typeof B3_RULE_TEST_AGENTIC_RESULTS)[number];
export const B3_RULE_TEST_OUTCOMES: readonly ['matched', 'condition-false', 'mapping-rejected'] = Object.freeze([
  'matched',
  'condition-false',
  'mapping-rejected',
] as const);
export type B3RuleTestOutcome = (typeof B3_RULE_TEST_OUTCOMES)[number];
export const B3_DELIVERY_REPRESENTATIONS: readonly ['plain', 'enveloped'] = Object.freeze([
  'plain',
  'enveloped',
] as const satisfies readonly DeliveryRepresentation[]);
export type B3DeliveryRepresentation = (typeof B3_DELIVERY_REPRESENTATIONS)[number];

type B3LifecycleResultV1 = Readonly<{ enabled: boolean; paused: boolean; switchGeneration: number }>;
type B3DisclosureBindingResultV1 = Readonly<{
  digest: string;
  activationIntentId: string;
  activationKind: B3DisclosureActivationKind;
  versions: readonly Readonly<{ kind: B3DisclosureVersionKind; id: string; version: number }>[];
}>;
type B3PreparedActivationResultV1 = Readonly<{
  intentId: string;
  approvalId: string;
  binding: B3DisclosureBindingResultV1;
  kind: B3IntentKind;
  status: 'pending';
  replacementOfVersion?: string | undefined;
}>;
type B3VersionResultV1<Kind extends 'rule' | 'target' | 'subscriber', Document> = Readonly<{
  id: string;
  kind: Kind;
  objectId: string;
  version: number;
  document: Document;
  digest: string;
  state: null;
}>;
/** A created subscriber version: `inert` when it is given events, as `subscribers list` says (0.36.0, W29). */
type B3SubscriberVersionResultV1 = Omit<B3VersionResultV1<'subscriber', SubscriberDocument>, 'state'> &
  Readonly<{ state: null | 'inert' }>;
/** A created rule version; one that narrows the active version carries its tightening's preview (action queue Q6). */
type B3RuleVersionResultV1 = B3VersionResultV1<'rule', CanonicalFullRuleDocument> &
  Readonly<{ tightening?: TighteningPreview }>;
type B3RuleTestResultV1 = Readonly<{
  agentic: B3RuleTestAgenticResult;
  outcome: B3RuleTestOutcome;
  rendered: string;
}>;
type B3TargetTestResultV1 = Readonly<{
  attempts: number;
  targetId: string;
  targetVersion: number;
}>;
type B3TargetResumeResultV1 = Readonly<{
  id: string;
  resetEpoch: number;
}>;
type B3DeliveryRetryResultV1 = Readonly<{
  kind: Extract<B3OwnerResultKind, 'delivery-retried'>;
  deliveryId: string;
  nextAt: number;
}>;
/** A webhook delivery that gave up, sent again by the person (screens rework §8): due now, with one more try. */
type B3DeliveryResendResultV1 = Readonly<{
  kind: 'delivery-resent';
  deliveryId: string;
  nextAt: number;
}>;
type B3DeliveryDropResultV1 = Readonly<{
  kind: Extract<B3OwnerResultKind, 'delivery-dropped'>;
  deliveryId: string;
}>;
type B3DryRunShowResultV1 = Readonly<{
  deliveryId: string;
  ruleId: string;
  ruleVersion: number;
  targetId: string;
  targetVersion: number;
  eventId: string;
  accountId: string;
  deliveredAt: number;
  expiresAt: number;
  record: Readonly<{
    cloudEventBytes: string;
    untrusted: readonly string[];
    representation: B3DeliveryRepresentation;
  }>;
}>;

/** Every formerly-generic owner result is now attached to its exact owner control wire. */
type B3OrdinaryControlResultsByOperationV1 = {
  readonly status: Readonly<{
    owner: B3OwnerState;
    enabled: boolean;
    paused: boolean;
    switchGeneration: number;
    activationIntents: readonly Readonly<{
      status: B3ActivationStatus;
      failureCode: B3ActivationFailureCode | null;
      count: number;
    }>[];
  }>;
  readonly stop: Readonly<{ stopping: true }>;
  readonly pause: B3LifecycleResultV1;
  readonly resume: B3LifecycleResultV1;
  readonly 'disable-all': B3LifecycleResultV1;
  readonly 'enable-all': B3PreparedActivationResultV1;
  readonly 'catalogue-list': readonly Readonly<{ type: string; version: number }>[];
  readonly 'catalogue-show': Readonly<{ type: string; version: number; channel: string }>;
  readonly 'sources-list': readonly Readonly<{ source: string; accounts: readonly JsonValue[] }>[];
  readonly 'source-show': Readonly<{ source: string; accounts: readonly JsonValue[] }>;
  readonly 'rules-list': readonly JsonValue[];
  readonly 'rule-show': readonly JsonValue[];
  readonly 'rule-create': B3RuleVersionResultV1;
  readonly 'rule-update': B3RuleVersionResultV1;
  readonly 'rule-enable': B3PreparedActivationResultV1;
  readonly 'rule-disable': Readonly<{ ruleId: string; disabled: true }>;
  readonly 'rule-remove': Readonly<{ ruleId: string; disabled: true }>;
  readonly 'targets-list': readonly JsonValue[];
  readonly 'target-add': B3VersionResultV1<'target', TargetDocument>;
  readonly 'target-update': B3VersionResultV1<'target', TargetDocument>;
  readonly 'target-remove': Readonly<{ targetId: string; removed: true }>;
  readonly approve: Readonly<{ intentId: string; status: 'completed'; usedAt: string }>;
  /** A workflow with a flow is walked (0.36.0 §7.7): its path, and each step's would, prompt, issue and events. */
  readonly ruleTest: B3RuleTestResultV1 | FlowTestResultV1;
  readonly ruleTestRetained: B3RuleTestResultV1 | FlowTestResultV1;
  readonly targetTest: B3TargetTestResultV1;
  readonly targetResume: B3TargetResumeResultV1;
  readonly subscribersList: readonly JsonValue[];
  readonly addSubscriber: B3SubscriberVersionResultV1;
  readonly updateSubscriber: B3SubscriberVersionResultV1;
  readonly removeSubscriber: Readonly<{ subscriberId: string; removed: true }>;
  readonly deliveriesList: readonly JsonValue[];
  readonly retryDelivery: B3DeliveryRetryResultV1;
  readonly dropDelivery: B3DeliveryDropResultV1;
  readonly 'dryrun-list': readonly JsonValue[];
  readonly 'dryrun-show': B3DryRunShowResultV1;
  readonly 'delivery-show': DeliveryShowResultV1;
  readonly 'delivery-resend': B3DeliveryResendResultV1;
  readonly 'queue-list': QueueListResultV1;
  readonly 'queue-show': Readonly<{ item: QueueItemV1 }>;
  readonly 'queue-items': QueueItemsResultV1;
  readonly 'queue-counts': QueueCountsResultV1;
  readonly 'queue-done': QueueStateChangeResultV1;
  readonly 'queue-dismiss': QueueStateChangeResultV1;
  readonly 'queue-reopen': QueueStateChangeResultV1;
  readonly 'queue-clear': QueueClearResultV1;
  readonly 'lane-list': LaneListResultV1;
  readonly 'lane-bind': LaneBindResultV1;
  readonly 'lane-unbind': LaneUnbindResultV1;
  readonly 'messages-list': MessagesListResultV1;
  readonly 'message-show': MessageShowResultV1;
  readonly 'judge-setup': JudgeSetupResultV1;
  readonly 'laya-setup': LayaSetupResultV1;
  readonly 'rule-approve': RuleApprovalResultV1;
  readonly 'enable-all-approve': EnableAllApprovalResultV1;
  /** Content-free: who a subscription is signed in as is added only by the person's own CLI, never on the wire. */
  readonly 'ai-accounts-list': AiAccountsListedV1;
  readonly 'ai-accounts-uses': AiAccountUsesResultV1;
  readonly 'tenant-adopt-plan': TenantAdoptPlanV1;
  readonly 'linear-connections-list': { readonly connections: readonly LinearConnectionSummaryV1[] };
  readonly 'linear-connection-check': LinearConnectionCheckV1;
  readonly 'linear-connection-add': LinearConnectionV1;
  readonly 'linear-connection-key': LinearConnectionV1;
  readonly 'linear-connection-teams': LinearConnectionV1;
  /** An app connection approved again (design 2026-11-26-linear-app-connect D3). */
  readonly 'linear-connection-approve': LinearConnectionV1;
  readonly 'linear-connection-remove': { readonly id: string; readonly removed: true };
  readonly 'linear-connection-uses': {
    readonly id: string;
    readonly workflows: readonly { readonly ruleId: string }[];
  };
  /** Discover people (design 2026-11-20 §3): a batch of who a connection's Linear workspace holds; names enveloped. */
  readonly 'linear-people': LinearPeopleResult;
  /**
   * Connect Linear with the organisation's Linear app (design 2026-11-26-linear-app-connect D2): Linear's approval page
   * for the person's browser; what the approval sees, never a token; and a flow ended.
   */
  readonly 'linear-connect-start': LinearConnectStartV1;
  readonly 'linear-connect-wait': LinearAppCheckV1;
  readonly 'linear-connect-cancel': { readonly flowId: string; readonly cancelled: true };
  readonly 'provider-list': ProviderListResultV1;
  readonly 'provider-key-set': ProviderKeyResultV1;
  readonly 'provider-key-remove': ProviderKeyResultV1;
  readonly 'integration-show': IntegrationShowResultV1 | AgentSessionsShownV1;
  readonly 'projects-list': ProjectsListResultV1;
  readonly 'project-show': ProjectV1;
  readonly 'project-add': ProjectV1;
  readonly 'project-update': ProjectV1;
  readonly 'project-move': ProjectV1;
  readonly 'project-folder': ProjectFolderState;
  readonly 'project-uses': ProjectUsesResultV1;
  readonly 'tenant-uses': TenantUsesV1;
  readonly 'project-remove': ProjectRemoveResultV1;
  readonly 'project-scan': ProjectScanResultV1;
  readonly 'integration-set': AgentSessionsIntegrationV1;
  readonly 'integration-folders-ticket': AgentSessionsFoldersTicketV1;
  readonly 'session-queue-list': SessionQueueListResultV1;
  readonly 'session-queue-drop': SessionQueueDropResultV1;
  readonly 'rule-analyse': RuleAnalyseResultV1;
  readonly 'runs-list': RunsListResultV1;
  readonly 'run-show': RunShowResultV1;
  readonly 'run-cancel': RunCancelResultV1;
  readonly 'rule-check': RuleCheckResultV1;
  readonly 'workflow-describe': WorkflowDescribeResultV1;
  readonly 'judge-show': JudgeShowResultV1;
  readonly 'subscriber-enable': B3PreparedActivationResultV1;
  readonly 'subscriber-approve': SubscriptionApprovalResultV1;
  readonly 'workflow-events-list': WorkflowEventsListResultV1;
  readonly 'workflow-events-show': WorkflowEventsShowResultV1;
  /** A workflow's test cases (0.37.0 round 3 §2.4): the person's, from the app or their terminal. */
  readonly 'workflow-cases-list': WorkflowCasesListResultV1;
  readonly 'workflow-case-show': WorkflowCaseV1;
  readonly 'workflow-case-add': WorkflowCaseV1;
  readonly 'workflow-case-update': WorkflowCaseV1;
  readonly 'workflow-case-remove': Readonly<{ caseId: string; removed: true }>;
  readonly 'workflow-cases-forget-real': Readonly<{ ruleId: string; forgotten: number }>;
  readonly 'workflow-cases-run': CasesRunResultV1;
  readonly 'workflow-examples': ExamplesResultV1;
  readonly 'workflow-simplify': WorkflowSimplifyResultV1;
  /** People match (discover people design 2026-11-20 §6): groups of row ids, no account, or a closed failure. */
  readonly 'people-match': PeopleMatchResult;
  /** Discover workflows (discover workflows design 2026-11-22 §5, §6): findings, no account, or a closed failure. */
  readonly 'workflow-discover': WorkflowDiscoverResult;
  /** The write-up of one finding (discover hand-over design 2026-11-22 §4): what was seen, no account, or a failure. */
  readonly 'workflow-discover-writeup': WorkflowWriteupResult;
  /** Kept findings (kept findings design 2026-11-23 §6–§9, §12): listed, opened, written up, changed, and found. */
  readonly 'workflow-findings-list': KeptFindingsListResult;
  readonly 'workflow-finding-show': KeptFindingShowResult;
  readonly 'workflow-finding-writeup': KeptFindingWriteupResult;
  readonly 'workflow-finding-remove': KeptFindingChangeResult;
  readonly 'workflow-finding-restore': KeptFindingChangeResult;
  readonly 'workflow-finding-made': KeptFindingChangeResult;
  readonly 'workflow-find': WorkflowFindResult;
  /** Active work's session reads (screens rework design 2026-11-16 §10): the person's, for the screen only. */
  readonly 'relay-sessions-list': RelaySessionsListResultV1;
  readonly 'relay-session-show': RelaySessionShowResultV1;
  readonly 'relay-session-events': RelaySessionEventsResultV1;
  /** The sessions Agent Comms started (native sessions design 2026-11-21 §10): the person's, by the request's action. */
  readonly 'native-session': NativeSessionResultV1;
};

/**
 * A result is not interchangeable merely because its JSON shape happens to be valid.  This is the TypeScript half
 * of the schema's per-operation result union: a desktop consumer cannot attach, for example, a doctor report to
 * `status` or an E2 state to `approvalView`.
 */
type B3SpecialControlResultsByOperationV1 = {
  readonly approvalView: B3ApprovalViewResultV1;
  readonly doctor: DoctorReportV1;
  readonly judgesList: B3ERequiredUnavailableV1;
  readonly addJudge: B3ERequiredUnavailableV1;
  readonly updateJudge: B3ERequiredUnavailableV1;
  readonly removeJudge: B3ERequiredUnavailableV1;
  readonly judgeTest: B3ERequiredUnavailableV1;
  readonly budgetShow: B3ERequiredUnavailableV1;
  readonly updateBudget: B3ERequiredUnavailableV1;
  readonly judgeKindsList: B3ERequiredUnavailableV1;
  readonly enableJudgeKind: B3JudgeUnavailableV1;
  readonly disableJudgeKind: B3JudgeUnavailableV1;
  readonly judgeModelStatus: B3E2RequiredUnavailableV1;
  readonly removeJudgeModel: B3E2RequiredUnavailableV1;
  readonly heldList: B3HeldListV1;
  readonly decideHeld: B3HoldsUnavailableV1;
  readonly targetSecretCreate: B3SecretCapabilityUnavailableV1;
  readonly targetSecretRotate: B3SecretCapabilityUnavailableV1;
  readonly targetUrlSet: B3SecretCapabilityUnavailableV1;
  readonly subscriberTokenCreate: B3SecretCapabilityUnavailableV1;
  readonly subscriberTokenRotate: B3SecretCapabilityUnavailableV1;
  readonly subscriberSecretCreate: B3SecretCapabilityUnavailableV1;
  readonly subscriberSecretRotate: B3SecretCapabilityUnavailableV1;
  readonly subscriberUrlSet: B3SecretCapabilityUnavailableV1;
  readonly judgeKeySet: B3SecretCapabilityUnavailableV1;
  readonly judgeKeyRotate: B3SecretCapabilityUnavailableV1;
  readonly migrateSecrets: B3SecretCapabilityUnavailableV1;
};

/** Every desktop control has one closed result branch; no JSON-object catch-all remains. */
export type B3ControlResultByOperationV1 = {
  readonly [Operation in B3DesktopControlOperation]: Operation extends keyof B3SpecialControlResultsByOperationV1
    ? B3SpecialControlResultsByOperationV1[Operation]
    : Operation extends keyof B3OrdinaryControlResultsByOperationV1
      ? B3OrdinaryControlResultsByOperationV1[Operation]
      : never;
};

export type B3ControlResultV1 = B3ControlResultByOperationV1[B3DesktopControlOperation];

/** Runtime coverage source: a desktop wire has exactly one result branch and vector. */
export const B3_CONTROL_V1_RESULT_OPERATIONS: readonly B3DesktopControlOperation[] = B3_DESKTOP_CONTROL_OPERATIONS;

export type B3ControlResultOperationV1 = (typeof B3_CONTROL_V1_RESULT_OPERATIONS)[number];

/** The stable data-only error vocabulary; messages and provider detail deliberately do not cross this contract. */
export const B3_CONTROL_ERROR_CODES: readonly ['USAGE', 'BAD_DATA', 'APPROVAL_VOID', 'NOT_FOUND', 'CONFIG'] =
  Object.freeze(['USAGE', 'BAD_DATA', 'APPROVAL_VOID', 'NOT_FOUND', 'CONFIG'] as const);

export type B3ControlErrorCodeV1 = (typeof B3_CONTROL_ERROR_CODES)[number];

export interface B3ControlErrorV1 {
  readonly code: B3ControlErrorCodeV1;
}

/**
 * The desktop-visible argument shapes. Secret bytes are deliberately absent: these rows let C identify the operation
 * and its immutable owner only, while B3 itself accepts the real value solely from the interactive terminal.
 */
export interface B3ControlRequestArgumentsV1 {
  readonly approvalView: { readonly approvalId: string; readonly digest: string };
  readonly ruleTest: {
    readonly document: CanonicalFullRuleDocument;
    readonly catalogue: { readonly type: string; readonly version: number; readonly exampleIndex: number };
    /** A workflow with a flow (0.36.0 §7.7): the outcome each named step answers with; every other its first. */
    readonly outcomes?: Readonly<Record<string, string>> | undefined;
  };
  readonly ruleTestRetained: { readonly eventId: string; readonly ruleId: string; readonly ruleVersion: number };
  readonly targetTest: { readonly targetId: string; readonly targetVersion: number };
  readonly targetResume: { readonly targetId: string; readonly targetVersion: number };
  readonly subscribersList: Record<string, never>;
  readonly addSubscriber: { readonly document: SubscriberDocument; readonly tenant?: string | undefined };
  readonly updateSubscriber: { readonly document: SubscriberDocument };
  readonly removeSubscriber: { readonly subscriberId: string };
  readonly judgesList: Record<string, never>;
  readonly addJudge: { readonly document: CanonicalJudgeDocument };
  readonly updateJudge: { readonly document: CanonicalJudgeDocument };
  readonly removeJudge: { readonly judgeId: string };
  readonly judgeTest: { readonly judgeId: string; readonly version: number };
  readonly budgetShow: Record<string, never>;
  readonly updateBudget: { readonly document: JudgeBudgetDocument };
  readonly judgeKindsList: Record<string, never>;
  readonly enableJudgeKind: { readonly kind: string };
  readonly disableJudgeKind: { readonly kind: string };
  readonly judgeModelStatus: Record<string, never>;
  readonly removeJudgeModel: Record<string, never>;
  readonly deliveriesList: Record<string, never>;
  readonly retryDelivery: { readonly deliveryId: string };
  readonly dropDelivery: { readonly deliveryId: string };
  readonly heldList: Record<string, never>;
  readonly decideHeld: { readonly decisionId: string; readonly decision: B3HeldDecision };
  readonly targetSecretCreate: { readonly targetId: string; readonly version: number };
  readonly targetSecretRotate: { readonly targetId: string; readonly version: number };
  readonly targetUrlSet: {
    readonly targetId: string;
    readonly predecessorVersion?: number | undefined;
    readonly inertDraft?: TargetDocument | undefined;
    readonly newVersion: number;
  };
  readonly subscriberTokenCreate: { readonly subscriberId: string; readonly version: number };
  readonly subscriberTokenRotate: { readonly subscriberId: string; readonly version: number };
  readonly subscriberSecretCreate: { readonly subscriberId: string; readonly version: number };
  readonly subscriberSecretRotate: { readonly subscriberId: string; readonly version: number };
  /** The new version to make; its URL is the person's hidden input, never an argument here. */
  readonly subscriberUrlSet: { readonly subscriberId: string; readonly version: number };
  readonly judgeKeySet: { readonly judgeId: string; readonly version: number };
  readonly judgeKeyRotate: { readonly judgeId: string; readonly version: number };
  readonly migrateSecrets: { readonly to: B3SecretBackend };
}

/** The non-B3-delta operations desktop also reaches through the owner control protocol. */
export interface B3DesktopControlRequestArgumentsV1 extends B3ControlRequestArgumentsV1 {
  readonly status: Record<string, never>;
  readonly stop: Record<string, never>;
  readonly pause: Record<string, never>;
  readonly resume: Record<string, never>;
  readonly 'disable-all': Record<string, never>;
  readonly 'enable-all': Record<string, never>;
  readonly doctor: Record<string, never>;
  readonly 'catalogue-list': Record<string, never>;
  readonly 'catalogue-show': { readonly type: string };
  readonly 'sources-list': Record<string, never>;
  readonly 'source-show': { readonly source: string };
  /** With `removed` (0.37.0), removed workflows too, every row saying whether its workflow was removed. */
  readonly 'rules-list': { readonly removed?: boolean | undefined };
  /** With `version` (0.36.0), that one version alone. */
  readonly 'rule-show': { readonly ruleId: string; readonly version?: number | undefined };
  readonly 'rule-create': { readonly document: CanonicalFullRuleDocument };
  readonly 'rule-update': { readonly document: CanonicalFullRuleDocument };
  readonly 'rule-enable': { readonly ruleId: string; readonly version: number };
  readonly 'rule-disable': { readonly ruleId: string };
  readonly 'rule-remove': { readonly ruleId: string };
  readonly 'targets-list': Record<string, never>;
  readonly 'target-add': { readonly document: TargetDocument; readonly tenant?: string | undefined };
  readonly 'target-update': { readonly document: TargetDocument };
  readonly 'target-remove': { readonly targetId: string };
  readonly approve: { readonly approvalId: string; readonly answer: string };
  readonly 'dryrun-list': Record<string, never>;
  readonly 'dryrun-show': { readonly deliveryId: string };
  /** One delivery's details (0.32.0, owner feedback §3.5): the person's, from the CLI and the app. */
  readonly 'delivery-show': { readonly deliveryId: string };
  /** Sending again a webhook delivery that gave up (screens rework §8): the person's, from their origin only. */
  readonly 'delivery-resend': { readonly deliveryId: string };
  readonly 'queue-list': B3QueueListArgumentsV1;
  readonly 'queue-show': { readonly itemId: string };
  readonly 'queue-items': Omit<B3QueueListArgumentsV1, 'since'>;
  readonly 'queue-counts': Record<string, never>;
  readonly 'queue-done': { readonly itemId: string };
  readonly 'queue-dismiss': { readonly itemId: string };
  readonly 'queue-reopen': { readonly itemId: string };
  readonly 'queue-clear': Record<string, never>;
  /** Routing's lanes (0.31.0): the person's three, at a terminal or in the app. */
  readonly 'lane-list': Record<string, never>;
  readonly 'lane-bind': { readonly lane: string; readonly window: string };
  readonly 'lane-unbind': { readonly lane: string };
  /** A story per message (0.32.0): the person's read, at a terminal or in the app. */
  readonly 'messages-list': B3MessagesListArgumentsV1;
  readonly 'message-show': { readonly eventId: string };
  /**
   * The person's own setup (owner decision 2026-10-26). A provider key travels on the wire beside these arguments,
   * from the person's hidden input, and is no part of the contract: no vector, result or audit line holds it.
   */
  readonly 'judge-setup': {
    readonly kind: SetupJudgeKind;
    readonly provider?: JevProvider | undefined;
    readonly url?: string | undefined;
    readonly model?: string | undefined;
  };
  /** Laya turned on by the person (screens rework §8): judge setup's path, which takes no other argument. */
  readonly 'laya-setup': { readonly kind: typeof JUDGE_KIND_LAYA };
  /**
   * A rule's activation, approved by the person in the app after its preview (0.33.0 design §3.1): the approval `rule
   * enable` prepared, and the digest the preview showed. No challenge is in it: the owner issues and answers its own.
   */
  readonly 'rule-approve': { readonly approvalId: string; readonly digest: string };
  /**
   * Switching the event service on, approved by the person in the app after its preview (0.34.0 design B4): the
   * approval `enable-all` prepared, and the digest the preview showed. No challenge is in it, as for `rule-approve`.
   */
  readonly 'enable-all-approve': { readonly approvalId: string; readonly digest: string };
  readonly 'ai-accounts-list': Record<string, never>;
  readonly 'ai-accounts-uses': { readonly account: string; readonly tenant?: string | undefined };
  readonly 'tenant-adopt-plan': Record<string, never>;
  /**
   * Linear connections (workspaces design §12). A key goes to the CLI on its stdin, as a provider's does, so none is here.
   */
  readonly 'linear-connections-list': { readonly teams?: true | undefined };
  readonly 'linear-connection-check': Record<string, never>;
  readonly 'linear-connection-add': {
    readonly tenant: string;
    readonly name: string;
    readonly teamIds: readonly string[];
    /** Approved in Linear (design 2026-11-26-linear-app-connect D3): the approval, and who "you" are; both or neither. */
    readonly flowId?: string | undefined;
    readonly meId?: string | undefined;
  };
  readonly 'linear-connection-approve': { readonly id: string; readonly flowId: string };
  readonly 'linear-connection-key': { readonly id: string };
  readonly 'linear-connection-teams': { readonly id: string; readonly teamIds: readonly string[] };
  readonly 'linear-connection-remove': { readonly id: string };
  readonly 'linear-connection-uses': { readonly id: string; readonly teamIds?: readonly string[] | undefined };
  readonly 'linear-people': {
    readonly connection: string;
    readonly since: string;
    readonly cursor?: string | undefined;
  };
  /**
   * The workspace's profile names the app (core's `linear-app`); `again` approves an app connection again. The app's
   * client secret, when the profile carries it, comes too — read by the person's own `linear connect` from their secret
   * store, as a key comes to `linear add` on its stdin — so, like a key, none is here.
   */
  readonly 'linear-connect-start': {
    readonly tenant: string;
    readonly clientId: string;
    readonly redirectPort: number;
    readonly again?: string | undefined;
  };
  readonly 'linear-connect-wait': { readonly flowId: string };
  readonly 'linear-connect-cancel': { readonly flowId: string };
  readonly 'provider-list': Record<string, never>;
  readonly 'provider-key-set': { readonly provider: EventSecretProvider };
  readonly 'provider-key-remove': { readonly provider: EventSecretProvider };
  /** Settings → Integrations (0.33.0 design §3.4): what the person's Linear key can see, and one team's labels. */
  readonly 'integration-show':
    | { readonly integration: 'linear'; readonly team?: string | undefined; readonly connection?: string | undefined }
    | { readonly integration: 'agent-sessions' };
  /**
   * Projects (0.36.0 workflows design §8.1): the person's alone, from the app or their terminal. A document is
   * `canonicalProject`'s; a scan's roots are at most 8 absolute folders.
   */
  readonly 'projects-list': Record<string, never>;
  readonly 'project-show': { readonly projectId: string };
  readonly 'project-add': {
    readonly document: Readonly<Record<string, JsonValue>>;
    readonly tenant?: string | undefined;
  };
  readonly 'project-update': { readonly document: Readonly<Record<string, JsonValue>> };
  readonly 'project-move': { readonly projectId: string; readonly tenant: string };
  readonly 'project-folder': { readonly path: string; readonly tenant?: string | undefined };
  readonly 'project-uses': { readonly projectId: string };
  readonly 'tenant-uses': { readonly tenant: string };
  readonly 'project-remove': { readonly projectId: string };
  readonly 'project-scan': { readonly roots?: readonly string[] | undefined };
  /**
   * Agent sessions through claude-stream (0.33.0 §3.5): where the person's relay is, theirs to see and to set from the
   * app or their terminal; and the busy queue, theirs to read and to drop from. No token is in any of them.
   */
  readonly 'integration-set': {
    readonly integration: 'agent-sessions';
    readonly relayHome?: string | undefined;
    readonly relayPort?: number | 'default' | undefined;
    readonly allowFolders?: readonly string[] | undefined;
    readonly removeFolders?: readonly string[] | undefined;
  };
  /** Claude Stream's add-working-folders link and a single-use ticket for it (discover projects design §7.3). */
  readonly 'integration-folders-ticket': { readonly integration: 'agent-sessions' };
  readonly 'session-queue-list': Record<string, never>;
  readonly 'session-queue-drop': { readonly deliveryId: string };
  /**
   * A workflow's test cases (0.37.0 round 3 §2.4): a workflow's by its id, one case by its id, and a case as it is added
   * or replaced — read again by the owner, which refuses anything but the person's origin.
   */
  readonly 'workflow-cases-list': { readonly ruleId: string };
  readonly 'workflow-case-show': { readonly caseId: string };
  readonly 'workflow-case-add': { readonly ruleId: string; readonly input: WorkflowCaseInputV1 };
  readonly 'workflow-case-update': { readonly caseId: string; readonly input: WorkflowCaseInputV1 };
  readonly 'workflow-case-remove': { readonly caseId: string };
  readonly 'workflow-cases-forget-real': { readonly ruleId: string };
  /** The cases to run and the document to run them on (null: the workflow's latest version), §2.3. */
  readonly 'workflow-cases-run': { readonly ruleId?: string | undefined; readonly request: CasesRunRequestV1 };
  /** Real examples (§3.5): the workflow whose trigger they are classified by, and the record or the app's hits. */
  readonly 'workflow-examples': { readonly request: ExamplesRequestV1 };
  /** A simpler version (§4.3): any document, its changes found; nothing is written. */
  readonly 'workflow-simplify': { readonly document: Readonly<Record<string, JsonValue>> };
  /**
   * People match (discover people design §6): the workspace in view, Run on when picked, the rows — an opaque id, names,
   * handles as a kind and words, counts — and the kept-apart pairs by row id. No message, subject or Slack or Linear id.
   */
  readonly 'people-match': PeopleMatchRequest;
  /**
   * Discover workflows (discover workflows design §5): the workspace in view, Run on when picked, one group — its kind,
   * key and name — and its authors, items and facts, each by an opaque id. No Slack or Gmail id and no ts: a key is
   * SHA-256 hex and a time ISO 8601. Not useful and its Undo: the workspace and the finding's fingerprint.
   */
  readonly 'workflow-discover': WorkflowDiscoverRequest;
  /**
   * The write-up of one finding (discover hand-over design §4): the workspace, Run on when picked, the finding's three
   * texts, and its group, authors, items (at most 50) and facts in Discover's shapes, each by an opaque id.
   */
  readonly 'workflow-discover-writeup': WorkflowWriteupRequest;
  /**
   * Kept findings (kept findings design §12): the workspace, and a kept finding's id; the write-up Run on when picked,
   * made the workflow made from it, and find the words, at most 500 characters.
   */
  readonly 'workflow-findings-list': KeptFindingsListRequest;
  readonly 'workflow-finding-show': KeptFindingRequest;
  readonly 'workflow-finding-writeup': KeptFindingWriteupRequest;
  readonly 'workflow-finding-remove': KeptFindingRequest;
  readonly 'workflow-finding-restore': KeptFindingRequest;
  readonly 'workflow-finding-made': KeptFindingMadeRequest;
  readonly 'workflow-find': WorkflowFindRequest;
  /** Active work's session reads (§10): the relay's sessions, and one session by its `sess_` id. */
  readonly 'relay-sessions-list': Record<string, never>;
  readonly 'relay-session-show': { readonly session: string };
  readonly 'relay-session-events': { readonly session: string };
  /**
   * The sessions Agent Comms started (native sessions design 2026-11-21 §10): one wire, its action — list, show, stop,
   * hand over, a held summary's answer, or the switch and the limits — and what that action names.
   */
  readonly 'native-session': NativeSessionRequest;
  /**
   * Analyse (0.33.0 design §3.3): the person's view of one rule, or a draft of it from the editor, and the provider its
   * model runs on when they pick one. It writes nothing.
   */
  /** One judge version's exact canonical document (0.33.0), the newest live one unless a version is named. */
  readonly 'judge-show': { readonly judgeId: string; readonly version?: number | undefined };
  /** A subscriber version's events, prepared for the person's approval (0.36.0, W29), as `rule-enable` prepares a rule. */
  readonly 'subscriber-enable': { readonly subscriberId: string; readonly version: number };
  /** That approval, from the app after its preview: the approval and the digest the preview showed. */
  readonly 'subscriber-approve': { readonly approvalId: string; readonly digest: string };
  /** The step event catalogue (W25), content-free. */
  readonly 'workflow-events-list': Record<string, never>;
  readonly 'workflow-events-show': { readonly schema: string };
  readonly 'rule-analyse': {
    readonly ruleId: string;
    readonly draft?: Readonly<Record<string, JsonValue>> | undefined;
    readonly provider?: AnalyseChoice | undefined;
    readonly tenant?: string | undefined;
  };
  /** A workflow's runs (0.36.0 §7.6): the person's to list, show and cancel, from the app or their terminal. */
  readonly 'runs-list': { readonly ruleId?: string | undefined; readonly state?: RunState | undefined };
  readonly 'run-show': { readonly runId: string };
  readonly 'run-cancel': { readonly runId: string; readonly interrupt?: boolean | undefined };
  /** `workflow check` (0.36.0 §7.7): any document, checked as the event service reads it; nothing is written. */
  readonly 'rule-check': { readonly document: Readonly<Record<string, JsonValue>> };
  /**
   * Describe it (0.36.0 §11.4): the person's words, a pasted example, their answers and the current draft; the provider
   * when they pick one; and, from the CLI that ran their own `claude`, its answer and model to be read and checked.
   */
  readonly 'workflow-describe': {
    readonly tenant?: string | undefined;
    readonly request: {
      readonly words: string;
      readonly example?: string | undefined;
      readonly answers?: readonly ({ readonly question: string; readonly answer: string } | string)[] | undefined;
      readonly draft?: string | Readonly<Record<string, JsonValue>> | undefined;
    };
    readonly provider?: DescribeProvider | undefined;
    readonly answer?: string | undefined;
    readonly model?: string | undefined;
  };
}

/** `messages list`'s closed argument shape (0.32.0 spec §3.6); every field is optional. */
export interface B3MessagesListArgumentsV1 {
  /** Whole milliseconds since 1970; 30 days back by default. */
  readonly since?: number | undefined;
  /** Whole milliseconds since 1970, or a page's `next` cursor (`<ms>:<eventId>`). */
  readonly before?: number | string | undefined;
  /** 1 to 500; 100 by default. */
  readonly limit?: number | undefined;
}

/** `queue list`'s closed filter shape (action queue design §8); every field is optional. */
export interface B3QueueListArgumentsV1 {
  readonly state?: QueueStateFilter | undefined;
  readonly rule?: string | undefined;
  readonly channel?: QueueChannel | undefined;
  /** An ISO time, or a span back from now such as `7d` or `12h`. */
  readonly since?: string | undefined;
  readonly limit?: number | undefined;
}

type AssertNever<Value extends never> = Value;
type _B3ControlRequestArgumentsCoverEveryOperation = AssertNever<
  Exclude<B3ControlOperation, keyof B3ControlRequestArgumentsV1>
>;
type _B3ControlRequestArgumentsContainNoUnknownOperation = AssertNever<
  Exclude<keyof B3ControlRequestArgumentsV1, B3ControlOperation>
>;
type _B3DesktopControlRequestArgumentsCoverEveryOperation = AssertNever<
  Exclude<B3DesktopControlOperation, keyof B3DesktopControlRequestArgumentsV1>
>;
type _B3DesktopControlRequestArgumentsContainNoUnknownOperation = AssertNever<
  Exclude<keyof B3DesktopControlRequestArgumentsV1, B3DesktopControlOperation>
>;

export type B3ControlRequestV1 = {
  [Operation in B3ControlOperation]: {
    readonly operation: Operation;
    readonly args: B3ControlRequestArgumentsV1[Operation];
    /** Origin is authenticated control metadata, never request data. */
    readonly origin?: string | undefined;
  };
}[B3ControlOperation];

export type B3DesktopControlRequestV1 = {
  [Operation in B3DesktopControlOperation]: {
    readonly operation: Operation;
    readonly args: B3DesktopControlRequestArgumentsV1[Operation];
    /** Origin is authenticated control metadata, never request data. */
    readonly origin?: string | undefined;
  };
}[B3DesktopControlOperation];

/** The one pending-target selector that C may use, only while rendering an approval screen. */
export interface B3PendingTargetApprovalRequestV1 {
  readonly surface: B3PendingTargetApprovalSurface;
  readonly operation: 'targetTest';
  readonly selector: B3PendingTargetSelectorV1;
}

type B3ControlRequestVectorV1 = {
  readonly name: string;
  readonly request: B3DesktopControlRequestV1;
  readonly result?: never | undefined;
  readonly error?: never | undefined;
};

type B3ControlResultVectorV1 = {
  [Operation in B3ControlResultOperationV1]: {
    readonly name: string;
    readonly request: Extract<B3DesktopControlRequestV1, { readonly operation: Operation }>;
    readonly result: B3ControlResultByOperationV1[Operation];
    readonly error?: never | undefined;
  };
}[B3ControlResultOperationV1];

type B3ControlErrorVectorV1 = {
  readonly name: string;
  readonly request: B3DesktopControlRequestV1;
  readonly error: B3ControlErrorV1;
  readonly result?: never | undefined;
};

export type B3ControlContractVectorV1 =
  | B3ControlRequestVectorV1
  | B3ControlResultVectorV1
  | B3ControlErrorVectorV1
  | { readonly name: string; readonly request: B3PendingTargetApprovalRequestV1 };

export const B3_CONTROL_V1_SCHEMA_VERSION = 'b3-control-v1' as const;

/** Kept beside the union so a TypeScript change cannot silently leave the language-neutral schema/vector set behind. */
export const B3_CONTROL_V1_OPERATION_SPECS: readonly {
  readonly operation: B3DesktopControlOperation;
  readonly desktopCallable: boolean;
  readonly secret: boolean;
}[] = Object.freeze(
  B3_DESKTOP_CONTROL_OPERATIONS.map((operation) => ({
    operation,
    desktopCallable: true,
    secret: B3_SECRET_OPERATIONS.has(operation as B3ControlOperation),
  })),
);

/** E owns this gate; B3 records the obligation without pretending a temporary fixture proves future build/shipping. */
export const B3_CONTROL_V1_SUCCESSOR_REQUIREMENT =
  'E imports its real code and this contract, lands the build/ship negative gate before any owner registration or callable judge, and requires B3 merged.';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const B3_DESKTOP_CONTROL_OPERATION_SET: ReadonlySet<B3DesktopControlOperation> = new Set(B3_DESKTOP_CONTROL_OPERATIONS);

function isB3DesktopControlOperation(value: string): value is B3DesktopControlOperation {
  return B3_DESKTOP_CONTROL_OPERATION_SET.has(value as B3DesktopControlOperation);
}

function assertClosedRecord(
  value: unknown,
  keys: readonly string[],
  name: string,
): asserts value is Record<string, unknown> {
  if (
    !isRecord(value) ||
    keys.some((key) => !Object.hasOwn(value, key)) ||
    Object.keys(value).some((key) => !keys.includes(key))
  )
    throw new TypeError(`${name} must be a closed object`);
}

const B3_ORDINARY_RESULT_ARRAY_OPERATIONS = new Set<string>([
  'catalogue-list',
  'sources-list',
  'rules-list',
  'rule-show',
  'targets-list',
  'subscribersList',
  'deliveriesList',
  'dryrun-list',
]);

const QUEUE_SUMMARY_FIELDS = ['id', 'state', 'stateAt', 'arrivedAt', 'expiresAt', 'rule', 'channel', 'account', 'lane'];

function assertIsoTime(value: unknown, name: string): void {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value)
    throw new TypeError(`${name} must be an ISO 8601 UTC time`);
}

function assertQueueItemSummary(value: unknown, name: string, extra: readonly string[] = []): void {
  if (!isRecord(value)) throw new TypeError(`${name} must be a closed object`);
  const optional = ['subject', 'text', 'link'].filter((key) => Object.hasOwn(value, key));
  assertClosedRecord(value, [...QUEUE_SUMMARY_FIELDS, ...extra, ...optional], name);
  if (!isQueueItemId(value.id)) throw new TypeError(`${name} has a malformed item id`);
  if (!QUEUE_STATES.includes(value.state as never)) throw new TypeError(`${name} has an unknown state`);
  for (const field of ['stateAt', 'arrivedAt', 'expiresAt']) assertIsoTime(value[field], `${name} ${field}`);
  assertClosedRecord(value.rule, ['id', 'version', 'name'], `${name} workflow`);
  assertText(value.rule.id, `${name} workflow id`);
  assertPositiveInteger(value.rule.version, `${name} workflow version`);
  assertText(value.rule.name, `${name} workflow name`);
  if (!QUEUE_CHANNELS.includes(value.channel as never)) throw new TypeError(`${name} has an unknown channel`);
  assertClosedRecord(value.account, ['id', 'alias'], `${name} account`);
  assertText(value.account.id, `${name} account id`);
  if (value.account.alias !== null) assertText(value.account.alias, `${name} account alias`);
  if (value.lane !== null && !isLaneName(value.lane)) throw new TypeError(`${name} has a malformed lane`);
}

/** A content item: its sender-written fields are envelope strings; its judge part is closed per state (Q3). */
function assertQueueItem(value: unknown, name: string): void {
  assertQueueItemSummary(value, name, ['from', 'judge']);
  const item = value as Record<string, unknown>;
  if (!isRecord(item.from) || Object.keys(item.from).some((key) => key !== 'name' && key !== 'address'))
    throw new TypeError(`${name} from must be a closed object`);
  for (const field of [item.from.name, item.from.address, item.subject, item.text])
    if (field !== undefined && (typeof field !== 'string' || !field.startsWith('<untrusted-content ')))
      throw new TypeError(`${name} sender-written fields must be enveloped`);
  if (item.link !== undefined) {
    assertClosedRecord(item.link, ['kind', 'url'], `${name} link`);
    if (!QUEUE_LINK_KINDS.includes(item.link.kind as never)) throw new TypeError(`${name} has an unknown link kind`);
    const host = item.link.kind === 'gmail' ? 'https://mail.google.com/' : 'https://app.slack.com/';
    if (typeof item.link.url !== 'string' || !item.link.url.startsWith(host))
      throw new TypeError(`${name} link leaves its provider's web host`);
  }
  if (!isRecord(item.judge) || !QUEUE_JUDGE_STATES.includes(item.judge.state as never))
    throw new TypeError(`${name} has an unknown judge state`);
  const judge = item.judge;
  const keys =
    judge.state === 'none'
      ? ['state']
      : judge.state === 'answered'
        ? ['state', 'id', 'kind', 'model', 'question', 'answer', 'confidence', 'uncalibrated']
        : ['state', 'id', 'kind', 'model', 'question'];
  assertClosedRecord(judge, keys, `${name} judge`);
  if (judge.state === 'answered') {
    if (!QUEUE_JUDGE_ANSWERS.includes(judge.answer as never)) throw new TypeError(`${name} has an unknown answer`);
    if (typeof judge.confidence !== 'number' || !Number.isFinite(judge.confidence))
      throw new TypeError(`${name} judge confidence must be a finite number`);
    if (typeof judge.uncalibrated !== 'boolean') throw new TypeError(`${name} judge uncalibrated must be a boolean`);
  }
}

function assertQueueStateChange(value: Readonly<Record<string, unknown>>, name: string): void {
  assertClosedRecord(value.item, ['id', 'state', 'stateAt'], `${name} item`);
  if (!isQueueItemId(value.item.id)) throw new TypeError(`${name} has a malformed item id`);
  if (!QUEUE_STATES.includes(value.item.state as never)) throw new TypeError(`${name} has an unknown state`);
  assertIsoTime(value.item.stateAt, `${name} stateAt`);
}

const DELIVERY_ROW_FIELDS = [
  'deliveryId',
  'accountId',
  'ruleId',
  'ruleVersion',
  'targetId',
  'targetVersion',
  'subscriberId',
  'subscriberVersion',
  'attempts',
  'nextAt',
  'expiresAt',
  'state',
  'switchGeneration',
  'deadLetterExpiresAt',
  'targetKind',
  'lastErrorCode',
  'lastStatus',
  'decisionId',
  'eventId',
  'deliveredAt',
  'deadLetteredAt',
];
const DELIVERY_TARGET_KINDS = ['dry-run', 'webhook', 'sse', 'queue', 'linear', 'session', 'linear-change'];

function assertNullable<T>(value: unknown, check: (value: unknown, name: string) => T, name: string): void {
  if (value !== null) check(value, name);
}

/** An event's source ids (`runtime/event-source.ts`): one closed shape per channel, ids only, as `messages list`'s. */
function assertEventSource(value: unknown, name: string): void {
  if (!isRecord(value)) throw new TypeError(`${name} must be a closed object`);
  const keys = typeof value.channel === 'string' ? MESSAGE_SOURCE_FIELDS[value.channel] : undefined;
  if (keys === undefined) throw new TypeError(`${name} has an unknown channel`);
  assertClosedRecord(value, keys, name);
  for (const key of keys) assertText(value[key], `${name} ${key}`);
}

/**
 * A Linear delivery's issue (0.33.0 design §3.4), or the one a workflow's Linear change changed (0.36): its identifier
 * and its linear.app address, and only on one of those.
 */
function assertDeliveryRowLinear(row: unknown): void {
  if (!isRecord(row) || !Object.hasOwn(row, 'linear')) return;
  if (row.targetKind !== 'linear' && row.targetKind !== 'linear-change')
    throw new TypeError('only a Linear delivery shows a Linear issue');
  assertClosedRecord(row.linear, ['identifier', 'url'], 'a delivery’s Linear issue');
  if (typeof row.linear.identifier !== 'string' || !/^[A-Za-z0-9_]{1,32}-[0-9]{1,10}$/u.test(row.linear.identifier))
    throw new TypeError('a Linear issue identifier is a team key and a number');
  if (typeof row.linear.url !== 'string' || !row.linear.url.startsWith('https://linear.app/'))
    throw new TypeError('a Linear issue address is on linear.app');
}

/** `delivery show` (0.32.0, owner feedback §3.5): content-free ids, times and the judge's yes or no. */
function assertDeliveryShow(value: Readonly<Record<string, unknown>>): void {
  const row = value.delivery;
  assertDeliveryRowLinear(row);
  assertClosedRecord(
    row,
    [...DELIVERY_ROW_FIELDS, ...(isRecord(row) && Object.hasOwn(row, 'linear') ? ['linear'] : [])],
    'a shown delivery row',
  );
  for (const field of ['deliveryId', 'accountId', 'ruleId', 'targetId', 'state', 'decisionId'])
    assertText(row[field], `a shown delivery ${field}`);
  for (const field of ['ruleVersion', 'targetVersion']) assertPositiveInteger(row[field], `a shown delivery ${field}`);
  for (const field of ['attempts', 'expiresAt', 'switchGeneration'])
    assertNonNegativeInteger(row[field], `a shown delivery ${field}`);
  for (const field of [
    'subscriberVersion',
    'nextAt',
    'deadLetterExpiresAt',
    'lastStatus',
    'deliveredAt',
    'deadLetteredAt',
  ])
    assertNullable(row[field], assertNonNegativeInteger, `a shown delivery ${field}`);
  for (const field of ['subscriberId', 'lastErrorCode', 'eventId'])
    assertNullable(row[field], assertText, `a shown delivery ${field}`);
  if (!DELIVERY_TARGET_KINDS.includes(row.targetKind as string))
    throw new TypeError('a shown delivery has an unknown target kind');
  if (value.decision !== null) {
    assertClosedRecord(value.decision, ['outcome', 'decidedAt', 'judge'], 'a shown decision');
    assertText(value.decision.outcome, 'a shown decision outcome');
    assertNullable(value.decision.decidedAt, assertNonNegativeInteger, 'a shown decision time');
    const judge = value.decision.judge;
    if (judge !== null) {
      assertClosedRecord(judge, ['kind', 'answer', 'confidence', 'calibrated'], 'a shown judge');
      assertText(judge.kind, 'a shown judge kind');
      if (judge.answer !== null && judge.answer !== 'yes' && judge.answer !== 'no')
        throw new TypeError('a shown judge answer is yes, no or null');
      if (judge.confidence !== null && (typeof judge.confidence !== 'number' || !Number.isFinite(judge.confidence)))
        throw new TypeError('a shown judge confidence is a finite number or null');
      if (judge.calibrated !== null && typeof judge.calibrated !== 'boolean')
        throw new TypeError('a shown judge says whether it is calibrated');
    }
  }
  if (value.event !== null) {
    assertClosedRecord(
      value.event,
      ['eventId', 'type', 'accountId', 'occurredAt', 'observedAt', 'source'],
      'a shown event',
    );
    for (const field of ['eventId', 'type', 'accountId']) assertText(value.event[field], `a shown event ${field}`);
    for (const field of ['occurredAt', 'observedAt'])
      assertNonNegativeInteger(value.event[field], `a shown event ${field}`);
    assertNullable(value.event.source, assertEventSource, 'a shown event source');
  }
  if (!isRecord(value.target)) throw new TypeError('a shown target must be a closed object');
  const target = value.target;
  assertClosedRecord(
    target,
    ['kind', 'id', 'version', ...['host', 'lane'].filter((key) => Object.hasOwn(target, key))],
    'a shown target',
  );
  if (!DELIVERY_TARGET_KINDS.includes(target.kind as string)) throw new TypeError('a shown target has an unknown kind');
  assertText(target.id, 'a shown target id');
  assertPositiveInteger(target.version, 'a shown target version');
  if (target.host !== undefined && (target.kind !== 'webhook' || typeof target.host !== 'string' || target.host === ''))
    throw new TypeError('only a webhook target shows its host');
  if (target.lane !== undefined && ((target.kind !== 'queue' && target.kind !== 'session') || !isLaneName(target.lane)))
    throw new TypeError('only a queue or session target shows its lane');
  if (value.dryRun !== null) {
    assertClosedRecord(value.dryRun, ['expiresAt'], 'a shown dry-run entry');
    if (target.kind !== 'dry-run') throw new TypeError('only a dry-run delivery shows a log entry');
    assertNullable(value.dryRun.expiresAt, assertNonNegativeInteger, 'a shown dry-run expiry');
  }
}

function assertLinearOrganization(value: unknown): void {
  assertClosedRecord(value, ['id', 'name', 'urlKey'], 'a Linear workspace');
  if (!isLinearId(value.id)) throw new TypeError("a Linear workspace's id is a Linear id");
  for (const field of ['name', 'urlKey']) assertText(value[field], `a Linear workspace's ${field}`);
}

/** A name Linear gave, as Discover people answers it: inside the untrusted-content envelope, or none. */
function assertEnvelopedOrNull(value: unknown, name: string): void {
  if (value !== null && (typeof value !== 'string' || !value.startsWith('<untrusted-content ')))
    throw new TypeError(`${name} is enveloped, or null`);
}

/** A batch of `linear people` (design 2026-11-20 §3): closed, every name enveloped, and nothing an issue says. */
function assertLinearPeople(value: Readonly<Record<string, unknown>>): void {
  assertText(value.connection, 'the Linear connection read');
  assertClosedRecord(value.organization, ['id', 'name'], "a Linear connection's workspace");
  if (!isLinearId(value.organization.id)) throw new TypeError("a Linear workspace's id is a Linear id");
  assertEnvelopedOrNull(value.organization.name, "a Linear workspace's name");
  if (value.organization.name === null) throw new TypeError("a Linear workspace's name is enveloped");
  assertNonNegativeInteger(value.issuesRead, 'the issues read');
  if (value.cursor !== null) assertText(value.cursor, 'where the next batch begins');
  if (!Array.isArray(value.people)) throw new TypeError('a batch of Linear people lists them');
  for (const person of value.people) {
    assertClosedRecord(
      person,
      ['userId', 'name', 'displayName', 'email', 'member', 'issues', 'lastAt'],
      'a person Linear names',
    );
    if (!isLinearId(person.userId)) throw new TypeError("a Linear person's id is a Linear id");
    assertEnvelopedOrNull(person.name, "a Linear person's name");
    assertEnvelopedOrNull(person.displayName, "a Linear person's display name");
    if (person.email !== null) assertText(person.email, "a Linear person's address");
    if (typeof person.member !== 'boolean') throw new TypeError('a Linear person says whether they are a member');
    assertNonNegativeInteger(person.issues, "a Linear person's issues");
    if (person.lastAt !== null) assertText(person.lastAt, 'when a Linear person was last on an issue');
  }
  assertClosedRecord(value.leftOut, ['apps', 'inactive', 'self'], 'who a batch of Linear people left out');
  for (const field of ['apps', 'inactive', 'self'])
    assertNonNegativeInteger(value.leftOut[field], `the Linear people left out as ${field}`);
}

function assertLinearTeams(value: unknown): void {
  if (!Array.isArray(value)) throw new TypeError('a Linear connection lists its teams');
  for (const team of value) {
    assertClosedRecord(team, ['id', 'key', 'name'], 'a Linear team');
    if (!isLinearId(team.id)) throw new TypeError('a Linear team id is a Linear id');
    for (const field of ['key', 'name']) assertText(team[field], `a Linear team ${field}`);
  }
}

/** Whose key a connection holds, as Linear says (design 2026-11-10-account-names §3): optional, and for the person only. */
/** A Linear approval's id, as `linear connect` prints it. */
function assertLinearFlowId(value: unknown): void {
  if (typeof value !== 'string' || !/^lfl_[2-7A-HJKMNP-TV-Z]{16}$/u.test(value))
    throw new TypeError('a Linear approval is named by its lfl_ id');
}

function assertLinearViewer(value: Readonly<Record<string, unknown>>): void {
  if (!Object.hasOwn(value, 'viewer')) return;
  assertClosedRecord(value.viewer, ['email', 'name'], 'whose Linear key it is');
  if (identityEmail(value.viewer.email) === null) throw new TypeError("a Linear key's person has an email");
  assertText(value.viewer.name, "a Linear key's person's name");
}

/**
 * How a Linear connection was made, whether its approval holds, and who "you" are in Linear on an app connection (design
 * 2026-11-26-linear-app-connect D9). With `optional`, as the person's list may leave them out; a connection's own result
 * always says the first two.
 */
function assertLinearAuth(value: Readonly<Record<string, unknown>>, optional = false): void {
  if (!(optional && !Object.hasOwn(value, 'auth')) && value.auth !== 'key' && value.auth !== 'app')
    throw new TypeError('a Linear connection is made with a key or approved in Linear');
  if (
    !(optional && !Object.hasOwn(value, 'authState')) &&
    value.authState !== 'ready' &&
    value.authState !== 'needs-approval'
  )
    throw new TypeError("a Linear connection's approval is ready or needs approving again");
  if (!Object.hasOwn(value, 'me')) return;
  if (value.auth !== 'app') throw new TypeError('only an app connection says who you are in Linear');
  assertClosedRecord(value.me, ['id', 'name'], 'who you are in Linear');
  if (!isLinearId(value.me.id)) throw new TypeError("who you are in Linear is a Linear user's id");
  assertText(value.me.name, 'your name in Linear');
}

/**
 * `integration show linear` (0.33.0 design §3.4): whether a Linear key is kept, the workspace and teams it sees, and one
 * team's labels when asked. Ids are Linear's; names are the workspace's own, one line each.
 */
function assertIntegrationShow(value: Readonly<Record<string, unknown>>): void {
  // A team's lists (design 2026-11-22-describe-linear §4.1) come with its labels, all four or none.
  const lists = ['labels', 'states', 'projects', 'members'].filter((key) => Object.hasOwn(value, key));
  assertClosedRecord(value, ['integration', 'connected', 'workspace', 'teams', ...lists], 'an integration show result');
  const grown = lists.length > 1 || (lists.length === 1 && lists[0] !== 'labels');
  if (grown && lists.length !== 4)
    throw new TypeError("an integration show result gives a team's labels, states, projects and members together");
  if (value.integration !== 'linear') throw new TypeError('an integration show result names Linear');
  if (typeof value.connected !== 'boolean')
    throw new TypeError('an integration show result says whether it is connected');
  if (value.connected) assertText(value.workspace, 'a Linear workspace');
  else if (value.workspace !== null) throw new TypeError('an unconnected integration has no workspace');
  if (!Array.isArray(value.teams)) throw new TypeError('an integration show result lists its teams');
  if (!value.connected && (value.teams.length > 0 || Object.hasOwn(value, 'labels')))
    throw new TypeError('an unconnected integration lists nothing');
  for (const team of value.teams) {
    assertClosedRecord(team, ['id', 'key', 'name'], 'a Linear team');
    if (!isLinearId(team.id)) throw new TypeError('a Linear team id is a Linear id');
    for (const field of ['key', 'name']) assertText(team[field], `a Linear team ${field}`);
  }
  if (!Object.hasOwn(value, 'labels')) return;
  if (!Array.isArray(value.labels)) throw new TypeError('an integration show result lists its labels');
  for (const label of value.labels) {
    assertClosedRecord(label, ['id', 'name'], 'a Linear label');
    if (!isLinearId(label.id)) throw new TypeError('a Linear label id is a Linear id');
    assertText(label.name, 'a Linear label name');
  }
  if (!grown) return;
  const listed = (list: unknown, keys: readonly string[], name: string, max: number) => {
    if (!Array.isArray(list) || list.length > max)
      throw new TypeError(`an integration show result lists at most ${max} ${name}s`);
    for (const entry of list) {
      assertClosedRecord(entry, keys, `a Linear ${name}`);
      if (!isLinearId(entry.id)) throw new TypeError(`a Linear ${name} id is a Linear id`);
      assertText(entry.name, `a Linear ${name} name`);
    }
    return list as readonly Record<string, unknown>[];
  };
  for (const state of listed(value.states, ['id', 'name', 'type', 'position'], 'state', 100)) {
    if (!isLinearStateType(state.type)) throw new TypeError("a Linear state's type is one of Linear's six");
    if (typeof state.position !== 'number' || !Number.isFinite(state.position))
      throw new TypeError("a Linear state's position is a number");
  }
  for (const project of listed(value.projects, ['id', 'name', 'state'], 'project', 100))
    if (typeof project.state !== 'string' || !/^[a-z][a-z_-]{0,31}$/u.test(project.state))
      throw new TypeError("a Linear project's state is its status's type");
  for (const member of listed(value.members, ['id', 'name', 'active'], 'member', 250))
    if (typeof member.active !== 'boolean') throw new TypeError('a Linear member says whether they are active');
}

/** `judge setup`'s result (owner decision 2026-10-26): what it set up and approved, and never a key. */
function assertJudgeSetupResult(value: Readonly<Record<string, unknown>>): void {
  if (!isHostedJudgeKind(value.kind) && value.kind !== JUDGE_KIND_LOCAL_ENDPOINT)
    throw new TypeError('a judge setup kind is unknown');
  if (value.enabled !== true || typeof value.enabledNow !== 'boolean')
    throw new TypeError('a judge setup result says the kind is on');
  assertClosedRecord(value.judge, ['judgeId', 'version', 'provider', 'model', 'endpoint', 'created'], 'a set-up judge');
  for (const field of ['judgeId', 'provider', 'model', 'endpoint']) assertText(value.judge[field], field);
  assertPositiveInteger(value.judge.version, 'a set-up judge version');
  if (typeof value.judge.created !== 'boolean') throw new TypeError('a set-up judge says whether it is new');
  assertClosedRecord(value.budget, ['version', 'approvedNow', 'global', 'provider'], 'a set-up budget');
  assertPositiveInteger(value.budget.version, 'a set-up budget version');
  if (typeof value.budget.approvedNow !== 'boolean') throw new TypeError('a set-up budget says whether it is new');
  assertClosedRecord(
    value.budget.global,
    ['callsPerRollingHour', 'inputTokensPerRolling30Days', 'concurrency'],
    'a set-up global budget',
  );
  assertClosedRecord(
    value.budget.provider,
    ['provider', 'callsPerRollingHour', 'inputTokensPerRolling30Days', 'concurrency'],
    'a set-up provider budget',
  );
  for (const limits of [value.budget.global, value.budget.provider])
    for (const field of ['callsPerRollingHour', 'inputTokensPerRolling30Days', 'concurrency'])
      assertPositiveInteger(limits[field], field);
  if (value.key !== 'stored' && value.key !== 'unchanged' && value.key !== 'none')
    throw new TypeError('a judge setup key state is unknown');
  assertText(value.destination, 'a judge setup destination');
  // Where the person was (0.32.0, the second look at the release): the release app, the test build, or a terminal. On
  // Windows and Linux nothing attests the app, so a setup there is made at a terminal (0.33.0, the second look).
  if (!(PERSON_CHANGE_APPROVERS as readonly unknown[]).includes(value.approvedBy))
    throw new TypeError('a judge setup is approved by the person, in the app or at a terminal');
}

/** The native part's fields (design 2026-11-21 §9.4): this release always says all four; an owner from before, none. */
const NATIVE_INTEGRATION_FIELDS: readonly string[] = Object.freeze([
  'programs',
  'startSessions',
  'limits',
  'turnsThisHour',
]);
const NATIVE_PROGRAM_VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,6}$/u;

/** Settings' programs: Claude Code's row, then Codex's, each content-free. */
function assertNativePrograms(value: unknown): void {
  if (!Array.isArray(value) || value.length !== 2) throw new TypeError("the programs are Claude Code's and Codex's");
  value.forEach((program: unknown, at) => {
    assertClosedRecord(program, ['id', 'version', 'signedIn', 'status', 'checked'], 'a program');
    if (program.id !== (at === 0 ? 'claude' : 'codex')) throw new TypeError('the programs are Claude Code, then Codex');
    unlessNull(program.version, (version) => {
      if (typeof version !== 'string' || !NATIVE_PROGRAM_VERSION.test(version))
        throw new TypeError("a program's version is its numbers");
    });
    unlessNull(program.signedIn, (signedIn) => {
      if (typeof signedIn !== 'boolean') throw new TypeError('a program is signed in, or not, or it could not say');
    });
    assertNativeWord(program.status, NATIVE_PROGRAM_STATUSES, "a program's status");
    if ((program.id === 'codex') !== (program.status === 'not-offered'))
      throw new TypeError('Codex, and only Codex, is not offered');
    if (
      !Array.isArray(program.checked) ||
      program.checked.length > 32 ||
      program.checked.some((version) => typeof version !== 'string' || !NATIVE_PROGRAM_VERSION.test(version)) ||
      (program.id === 'codex' && program.checked.length > 0)
    )
      throw new TypeError("a program's checked versions are its numbers, and Codex has none");
  });
}

/**
 * `integration show|set agent-sessions` (0.33.0 §3.5): the settings and what the relay said; never its token. From
 * native sessions (design 2026-11-21 §9.4), `integration show` adds the programs, the switch, the limits and this hour's
 * turns, all four or none.
 */
function assertAgentSessionsIntegration(value: Readonly<Record<string, unknown>>): void {
  const native = NATIVE_INTEGRATION_FIELDS.some((key) => Object.hasOwn(value, key));
  assertClosedRecord(
    value,
    ['integration', 'settings', 'relay', 'waiting', ...(native ? NATIVE_INTEGRATION_FIELDS : [])],
    'the agent sessions integration',
  );
  if (native) {
    assertNativePrograms(value.programs);
    assertNativeSettingsResult({ startSessions: value.startSessions, limits: value.limits });
    assertNonNegativeInteger(value.turnsThisHour, 'the turns started this hour');
  }
  if (value.integration !== 'agent-sessions') throw new TypeError('an integration result names agent-sessions');
  assertClosedRecord(value.settings, ['relayHome', 'relayPort', 'allowedFolders'], 'agent session settings');
  assertNullable(value.settings.relayHome, assertText, 'the relay home setting');
  assertNullable(value.settings.relayPort, assertPositiveInteger, 'the relay port setting');
  if (!Array.isArray(value.settings.allowedFolders) || value.settings.allowedFolders.some((f) => typeof f !== 'string'))
    throw new TypeError('the allowed folders are a list of folders');
  // `rootsIgnored` and `addFoldersLink` (discover projects design §7.3): this release always says them; an owner from before
  // it does not, and its result stays valid.
  const sinceDiscover = ['rootsIgnored', 'addFoldersLink'].filter(
    (key) => isRecord(value.relay) && Object.hasOwn(value.relay, key),
  );
  assertClosedRecord(
    value.relay,
    ['found', 'home', 'source', 'url', 'ready', 'version', 'allowedRoots', 'problem', ...sinceDiscover],
    'the relay as found',
  );
  const relay = value.relay;
  for (const field of ['found', 'ready'])
    if (typeof relay[field] !== 'boolean') throw new TypeError(`the relay's ${field} is true or false`);
  for (const field of ['home', 'url', 'version', 'problem'])
    assertNullable(relay[field], assertText, `the relay ${field}`);
  if (relay.source !== null && !['setting', 'default', 'pilot'].includes(relay.source as string))
    throw new TypeError("the relay's home is the setting's, the default or the Pilot app's");
  if (typeof relay.url === 'string' && !/^http:\/\/127\.0\.0\.1:[0-9]{1,5}$/u.test(relay.url))
    throw new TypeError('the relay is reached on loopback only');
  if (
    relay.allowedRoots !== null &&
    (!Array.isArray(relay.allowedRoots) || relay.allowedRoots.some((r) => typeof r !== 'string'))
  )
    throw new TypeError("the relay's allowed roots are a list of folders");
  if (relay.rootsIgnored !== undefined && relay.rootsIgnored !== null && relay.rootsIgnored !== 'too-wide')
    throw new TypeError("the relay's roots are ignored as too wide, or not at all");
  // Only one of Claude Stream's two apps' own links, exactly, or none (discover projects design §7.3).
  if (
    relay.addFoldersLink !== null &&
    !(ADD_WORKING_FOLDERS_LINKS as readonly unknown[]).includes(relay.addFoldersLink)
  )
    throw new TypeError("the link to add working folders is Claude Stream's own, or none");
  assertNonNegativeInteger(value.waiting, 'the items waiting for a busy session');
}

const PROJECT_FOLDER_STATE_FIELDS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'in-project': ['state', 'projectId'],
  moved: ['state', 'projectId', 'folder'],
  'not-placed': ['state', 'projectId'],
  'other-workspace': ['state', 'project', 'tenant'],
  checkout: ['state', 'repo'],
  'inside-checkout': ['state', 'checkout', 'repo'],
  plain: ['state'],
  'outside-roots': ['state', 'relayRoots'],
  'not-allowed': ['state', 'why'],
});

/** The states a folder keeps as its own answer while a project at the home folder holds it, beside `heldBy: 'home'`. */
const HELD_BY_HOME_STATES: readonly string[] = Object.freeze(['checkout', 'inside-checkout', 'plain', 'outside-roots']);

const PROJECT_RESULT_FIELDS: readonly string[] = Object.freeze([
  'projectId',
  'tenant',
  'name',
  'repo',
  'profile',
  'profileBy',
  'profileAt',
  'hints',
  'folders',
  'createdAt',
  'updatedAt',
]);

/** One project (0.36.0 §8.1), as `project show` gives it: closed, its folders absolute. */
/** An envelope a session read wrote: the untrusted-content envelope, and nothing outside it. */
function assertSessionEnvelope(value: unknown, name: string): void {
  if (
    typeof value !== 'string' ||
    !/^<untrusted-content boundary="[A-Za-z0-9_-]{1,64}" field="session-[a-z]{1,16}">\n[\s\S]*\n<\/untrusted-content boundary="[A-Za-z0-9_-]{1,64}">$/u.test(
      value,
    )
  )
    throw new TypeError(`${name} is enveloped`);
}

/** A relay session as Active work's reads show it (§10): ids, closed words and times; its title enveloped. */
function assertRelaySessionShown(value: unknown): void {
  assertClosedRecord(
    value,
    ['session', 'provider', 'nativeSession', 'state', 'folder', 'title', 'createdAt'],
    'a relay session',
  );
  if (!isRelaySessionId(value.session)) throw new TypeError('a relay session is named by its sess_ id');
  if (typeof value.provider !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/u.test(value.provider))
    throw new TypeError("a relay session's provider is a word");
  if (
    value.nativeSession !== null &&
    (typeof value.nativeSession !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(value.nativeSession))
  )
    throw new TypeError("a relay session's own id is a UUID");
  if (!['busy', 'idle', 'watched', 'elsewhere'].includes(value.state as string))
    throw new TypeError("a relay session's state is a closed word");
  if (value.folder !== null && (typeof value.folder !== 'string' || !value.folder.startsWith('/')))
    throw new TypeError("a relay session's folder is absolute");
  if (value.title !== null) assertSessionEnvelope(value.title, "a relay session's title");
  if (value.createdAt !== null) assertIsoTime(value.createdAt, "a relay session's start");
}

/** A session's turn, content-free. */
function assertRelayTurn(value: unknown): void {
  assertClosedRecord(value, ['run', 'status', 'startedAt', 'endedAt'], "a session's turn");
  if (typeof value.run !== 'string' || !/^run_[0-9a-f-]{36}$/u.test(value.run))
    throw new TypeError("a session's turn is named by its run_ id");
  if (!['running', 'completed', 'failed', 'cancelled', 'interrupted', 'other'].includes(value.status as string))
    throw new TypeError("a turn's status is a closed word");
  for (const field of ['startedAt', 'endedAt'] as const)
    if (value[field] !== null) assertIsoTime(value[field], `a turn's ${field}`);
}

/** One line of a session's area: closed words, our own key and time, and every text enveloped. */
function assertSessionLine(value: unknown): void {
  if (!isRecord(value)) throw new TypeError("a session's line is an object");
  const optional = ['verb', 'text', 'partial', 'failed', 'running', 'outcome'].filter((key) =>
    Object.hasOwn(value, key),
  );
  assertClosedRecord(value, ['key', 'at', 'kind', ...optional], "a session's line");
  if (typeof value.key !== 'string' || !/^[a-z]{1,8}-[0-9]{1,16}$/u.test(value.key))
    throw new TypeError("a session's line has a key of its reader's");
  if (value.at !== null) assertIsoTime(value.at, "a session's line time");
  if (!(SESSION_LINE_KINDS as readonly unknown[]).includes(value.kind))
    throw new TypeError("a session's line is of a closed kind");
  if (value.verb !== undefined && !(SESSION_TOOL_VERBS as readonly unknown[]).includes(value.verb))
    throw new TypeError("a tool's verb is a closed word");
  if (value.outcome !== undefined && !(SESSION_RUN_OUTCOMES as readonly unknown[]).includes(value.outcome))
    throw new TypeError("a turn's end is a closed word");
  if (value.text !== undefined) assertSessionEnvelope(value.text, "a session's line text");
  for (const flag of ['partial', 'failed', 'running'] as const)
    if (value[flag] !== undefined && value[flag] !== true) throw new TypeError(`a line's ${flag} is only ever true`);
}

function assertProject(value: unknown): void {
  const withSessions = isRecord(value) && (Object.hasOwn(value, 'sessions') || Object.hasOwn(value, 'sessionsReason'));
  const withProblems = isRecord(value) && Object.hasOwn(value, 'folderProblems');
  const unplaced = isRecord(value) && Object.hasOwn(value, 'unplaced');
  assertClosedRecord(
    value,
    [
      ...PROJECT_RESULT_FIELDS,
      ...(withSessions ? ['sessions', 'sessionsReason'] : []),
      ...(withProblems ? ['folderProblems'] : []),
      ...(unplaced ? ['unplaced'] : []),
    ],
    'a project',
  );
  if (unplaced && value.unplaced !== true) throw new TypeError('an unplaced project says so, or says nothing');
  if (withSessions) assertProjectSessions(value.sessions, value.sessionsReason);
  if (withProblems) assertProjectFolderProblems(value.folderProblems);
  for (const field of ['projectId', 'tenant', 'name']) assertText(value[field], `a project's ${field}`);
  assertNullable(value.repo, assertText, "a project's repo");
  if (typeof value.profile !== 'string') throw new TypeError("a project's profile is text");
  if (value.profileBy !== null && value.profileBy !== 'person')
    throw new TypeError("a project's profile is the person's");
  assertNullable(value.profileAt, assertNonNegativeInteger, "when a project's profile was written");
  assertClosedRecord(value.hints, ['senderDomains', 'slackConversations', 'people'], "a project's hints");
  for (const list of Object.values(value.hints))
    if (!Array.isArray(list) || list.some((entry) => typeof entry !== 'string'))
      throw new TypeError("a project's hints are lists of words");
  if (!Array.isArray(value.folders)) throw new TypeError("a project's folders are a list");
  for (const folder of value.folders) {
    assertClosedRecord(folder, ['folder', 'kind', 'defaultBranch', 'worktreeRoot'], "a project's folder");
    if (typeof folder.folder !== 'string' || !folder.folder.startsWith('/'))
      throw new TypeError("a project's folder is absolute");
    if (folder.kind !== 'checkout' && folder.kind !== 'worktree' && folder.kind !== 'folder')
      throw new TypeError("a project's folder is a checkout, a worktree or a plain folder");
    assertNullable(folder.defaultBranch, assertText, "a folder's default branch");
    assertNullable(folder.worktreeRoot, assertText, "a checkout's worktree root");
  }
  for (const field of ['createdAt', 'updatedAt']) assertNonNegativeInteger(value[field], `a project's ${field}`);
}

/** A project's folders that are no longer the folder: closed, each saying where it leads, if anywhere. */
function assertProjectFolderProblems(problems: unknown): void {
  if (!Array.isArray(problems) || problems.length === 0)
    throw new TypeError("a project's folder problems are a list, left out when there are none");
  for (const problem of problems) {
    assertClosedRecord(problem, ['folder', 'state', 'leadsTo'], "a project's folder problem");
    if (typeof problem.folder !== 'string' || !problem.folder.startsWith('/'))
      throw new TypeError("a project's folder is absolute");
    if (
      problem.state === 'moved'
        ? typeof problem.leadsTo !== 'string'
        : (problem.state !== 'gone' && problem.state !== 'two-workspaces') || problem.leadsTo !== null
    )
      throw new TypeError('a folder has moved, and says where to, or has gone, or is held by two workspaces');
  }
}

/** The relay sessions working in a project: closed, with no title; or null, with the relay's closed reason. */
function assertProjectSessions(sessions: unknown, reason: unknown): void {
  if (sessions === null) {
    if (typeof reason !== 'string' || !/^[A-Z][A-Z0-9_]{0,39}$/u.test(reason))
      throw new TypeError("a project's unread sessions say why, in a closed word");
    return;
  }
  if (reason !== null) throw new TypeError("a project's sessions, read, have no reason");
  if (!Array.isArray(sessions)) throw new TypeError("a project's sessions are a list");
  for (const session of sessions) {
    assertClosedRecord(session, ['session', 'provider', 'state', 'lastActiveAt', 'folder'], "a project's session");
    if (typeof session.session !== 'string' || !/^sess_[0-9a-f-]{36}$/u.test(session.session))
      throw new TypeError("a project's session is a relay session id");
    assertText(session.provider, "a project's session's provider");
    if (!['idle', 'busy', 'watched'].includes(session.state as string))
      throw new TypeError("a project's session is idle, busy or watched");
    assertNullable(session.lastActiveAt, assertNonNegativeInteger, "when a project's session was last active");
    if (typeof session.folder !== 'string' || !session.folder.startsWith('/'))
      throw new TypeError("a project's session's folder is absolute");
  }
}

/** `project scan`'s result: the roots, the repositories found by origin, and the folders passed over. */
function assertProjectScan(value: Readonly<Record<string, unknown>>): void {
  if (!Array.isArray(value.roots) || value.roots.some((root) => typeof root !== 'string'))
    throw new TypeError("a scan's roots are folders");
  if (!Array.isArray(value.repos)) throw new TypeError("a scan's repositories are a list");
  for (const repo of value.repos) {
    assertClosedRecord(repo, ['repo', 'known', 'folders'], 'a scanned repository');
    assertText(repo.repo, 'a scanned repository');
    assertNullable(repo.known, assertText, 'the project that names a scanned repository');
    if (!Array.isArray(repo.folders)) throw new TypeError("a scanned repository's folders are a list");
    for (const folder of repo.folders) {
      assertClosedRecord(folder, ['folder', 'kind', 'defaultBranch'], 'a scanned folder');
      assertText(folder.folder, 'a scanned folder');
      if (folder.kind !== 'checkout' && folder.kind !== 'worktree')
        throw new TypeError('a scanned folder is a checkout or a worktree');
      assertNullable(folder.defaultBranch, assertText, "a scanned checkout's branch");
    }
  }
  if (!Array.isArray(value.skipped)) throw new TypeError("a scan's passed-over folders are a list");
  for (const entry of value.skipped) {
    // A folder whose repository's own config names a program says the key and its scope (0.37.0), never the value.
    const unsafe = isRecord(entry) && entry.reason === 'unsafe-config';
    assertClosedRecord(
      entry,
      unsafe ? ['folder', 'reason', 'key', 'scope'] : ['folder', 'reason'],
      'a folder a scan passed over',
    );
    assertText(entry.folder, 'a folder a scan passed over');
    if (!(PROJECT_SCAN_SKIP_REASONS as readonly unknown[]).includes(entry.reason))
      throw new TypeError('a scan passes a folder over for a closed reason');
    if (unsafe) {
      assertText(entry.key, "the key a passed-over folder's config names");
      assertText(entry.scope, "the scope of the key a passed-over folder's config names");
    }
  }
}

const RUN_ENTRY_FIELDS: readonly string[] = Object.freeze([
  'runId',
  'ruleId',
  'ruleVersion',
  'state',
  'startedAt',
  'updatedAt',
  'endCode',
  'eventId',
  'parentRunId',
  'depth',
  'shadow',
  'waiting',
  'summary',
]);

/** A closed code: upper-case words, as a run's end code and a step's last error code are. */
function assertClosedCode(value: unknown, name: string): void {
  if (typeof value !== 'string' || !/^[A-Z][A-Z0-9_]{0,63}$/u.test(value))
    throw new TypeError(`${name} is a closed code`);
}

/** One run (0.36.0 §7.6), as `runs list` lists it: ids, its state, times and what it waits on — content-free. */
function assertRunEntry(value: Readonly<Record<string, unknown>>, name: string): void {
  if (typeof value.runId !== 'string' || !RUN_ID_PATTERN.test(value.runId))
    throw new TypeError(`${name}'s id is a run id`);
  assertText(value.ruleId, `${name}'s workflow`);
  assertPositiveInteger(value.ruleVersion, `${name}'s version`);
  if (!(RUN_STATES as readonly unknown[]).includes(value.state)) throw new TypeError(`${name} has an unknown state`);
  assertNonNegativeInteger(value.startedAt, `when ${name} started`);
  assertNonNegativeInteger(value.updatedAt, `when ${name} changed`);
  assertNullable(value.endCode, assertClosedCode, `${name}'s end code`);
  assertText(value.eventId, `${name}'s event`);
  assertNullable(value.parentRunId, assertText, `${name}'s parent run`);
  if (!Number.isSafeInteger(value.depth) || (value.depth as number) < 0 || (value.depth as number) > 3)
    throw new TypeError(`${name}'s depth is 0 to 3`);
  if (typeof value.shadow !== 'boolean') throw new TypeError(`${name} says whether it is a shadow`);
  assertClosedRecord(value.summary, ['project', 'issue', 'session', 'turn'], `${name}'s summary`);
  assertNullable(value.summary.project, assertText, `the project ${name} chose`);
  assertNullable(value.summary.issue, assertText, `the issue ${name} made`);
  if (value.summary.session !== null && !(RUN_SUMMARY_SESSIONS as readonly unknown[]).includes(value.summary.session))
    throw new TypeError(`${name}'s session was found or started`);
  assertNullable(value.summary.turn, assertText, `how ${name}'s turn ended`);
  if (value.waiting === null) return;
  assertClosedRecord(value.waiting, ['stepId', 'kind', 'since', 'ahead', 'needsYouInClaudeStream'], `${name}'s wait`);
  assertText(value.waiting.stepId, `the step ${name} waits on`);
  if (!(RUN_WAIT_KINDS as readonly unknown[]).includes(value.waiting.kind))
    throw new TypeError(`${name} waits on an unknown kind`);
  assertNonNegativeInteger(value.waiting.since, `since when ${name} waits`);
  assertNullable(value.waiting.ahead, assertNonNegativeInteger, `how many are ahead of ${name}`);
  if (typeof value.waiting.needsYouInClaudeStream !== 'boolean')
    throw new TypeError(`${name}'s wait says whether it needs the person`);
}

/** A flow's try (0.36.0 §7.7): the path, and for each step its outcome, its would, its prompt and issue, and its events. */
/**
 * The issue a try's Linear step would make (design 2026-11-22-describe-linear §9): its title and description, and every
 * part it would carry — the team's key; the project, state, assignee and due date, each text or null; the priority and
 * the index of the rule that set it, or null; and its labels' names.
 */
function assertTryIssue(value: unknown): void {
  assertClosedRecord(
    value,
    ['title', 'description', 'team', 'project', 'state', 'priority', 'labels', 'assignee', 'due'],
    "a try's issue",
  );
  assertText(value.title, "a try's issue title");
  assertText(value.description, "a try's issue description");
  assertText(value.team, "a try's issue team");
  for (const part of ['project', 'state', 'assignee'] as const)
    if (value[part] !== null) assertText(value[part], `a try's issue ${part}`);
  if (value.due !== null && !(typeof value.due === 'string' && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/u.test(value.due)))
    throw new TypeError("a try's issue is due on a day, YYYY-MM-DD, or null");
  if (value.priority !== null) {
    assertClosedRecord(value.priority, ['value', 'rule'], "a try's issue priority");
    if (!isLinearPriority(value.priority.value)) throw new TypeError("a try's issue priority is 0 to 4");
    if (value.priority.rule !== null) assertNonNegativeInteger(value.priority.rule, "a try's priority condition");
  }
  if (!Array.isArray(value.labels)) throw new TypeError("a try's issue lists its labels' names");
  for (const label of value.labels) assertText(label, "a try's issue label");
}

function assertFlowTestResult(value: Readonly<Record<string, unknown>>, operation: string): void {
  assertClosedRecord(value, ['ruleId', 'version', 'path', 'steps'], `a ${operation} result for a flow`);
  assertText(value.ruleId, "a try's workflow");
  assertPositiveInteger(value.version, "a try's version");
  if (!Array.isArray(value.path) || value.path.some((step) => typeof step !== 'string'))
    throw new TypeError("a try's path is its steps' ids");
  if (!Array.isArray(value.steps)) throw new TypeError("a try's steps are a list");
  for (const step of value.steps) {
    if (!isRecord(step)) throw new TypeError("a try's step is an object");
    const keys = ['stepId', 'kind', 'outcome', 'would', 'events'];
    const optional = ['prompt', 'issue'];
    if (
      keys.some((key) => !Object.hasOwn(step, key)) ||
      Object.keys(step).some((key) => ![...keys, ...optional].includes(key))
    )
      throw new TypeError("a try's step must be a closed object");
    assertText(step.stepId, "a try's step id");
    if (!(STEP_KINDS as readonly unknown[]).includes(step.kind))
      throw new TypeError("a try's step has an unknown kind");
    assertText(step.outcome, "a try's step outcome");
    if (!Array.isArray(step.would)) throw new TypeError("a try's would is its parts");
    for (const part of step.would) {
      assertClosedRecord(part, ['text', 'kind'], "a would's part");
      if (typeof part.text !== 'string' || !['plain', 'value', 'untrusted'].includes(part.kind as string))
        throw new TypeError("a would's part is plain, a value or untrusted text");
    }
    if (Object.hasOwn(step, 'prompt')) assertText(step.prompt, "a try's prompt");
    if (Object.hasOwn(step, 'issue')) assertTryIssue(step.issue);
    if (!Array.isArray(step.events)) throw new TypeError("a try's events are a list");
    for (const event of step.events) {
      assertClosedRecord(event, ['type', 'data'], 'an event a try would raise');
      assertText(event.type, "an event's type");
      if (!isRecord(event.data) || !isJsonValue(event.data)) throw new TypeError("an event's data is a JSON object");
    }
  }
}

/** A kept case's fields (0.37.0 round 3 §2.1): the input's, and its ids, times and last result. */
const WORKFLOW_CASE_FIELDS: readonly string[] = Object.freeze([
  'id',
  'ruleId',
  'name',
  'message',
  'answers',
  'realJudges',
  'expect',
  'source',
  'createdAt',
  'updatedAt',
  'last',
]);

/** A kept test case: its input as the owner's own reader takes one, its ids, times and last result. */
function assertWorkflowCase(value: unknown): void {
  assertClosedRecord(value, WORKFLOW_CASE_FIELDS, 'a test case');
  if (typeof value.id !== 'string' || !CASE_ID.test(value.id)) throw new TypeError("a case's id is c_ and 16 hex");
  assertText(value.ruleId, "a case's workflow");
  const { id: _id, ruleId: _ruleId, createdAt, updatedAt, last, ...input } = value;
  try {
    parseCaseInput(input);
  } catch (error) {
    throw new TypeError(`a test case is malformed: ${(error as Error).message}`);
  }
  assertText(createdAt, 'when a case was added');
  assertText(updatedAt, 'when a case was changed');
  if (last !== null) assertCaseResult(last);
}

/** One case's run (0.37.0 round 3 §2.3): where it ran, its path and steps as a try's, and whether it passed. */
function assertCaseResult(value: unknown): void {
  // `unmet`, the trigger's clauses a case that didn't start missed, is there only then (owner feedback 2026-11-04).
  const optional = isRecord(value) && Object.hasOwn(value, 'unmet') ? ['unmet'] : [];
  assertClosedRecord(
    value,
    [
      'caseId',
      'name',
      'ranOn',
      'started',
      'path',
      'steps',
      'passed',
      'wentWrongAt',
      'error',
      'realJudgeCalls',
      ...optional,
    ],
    "a case's result",
  );
  if (value.caseId !== null && (typeof value.caseId !== 'string' || !CASE_ID.test(value.caseId)))
    throw new TypeError("a case's result names its case, or none");
  assertText(value.name, "a case result's name");
  assertClosedRecord(value.ranOn, ['version', 'digest'], 'what a case ran on');
  assertNullable(value.ranOn.version, assertPositiveInteger, 'the version a case ran on');
  if (typeof value.ranOn.digest !== 'string' || !/^[0-9a-f]{64}$/u.test(value.ranOn.digest))
    throw new TypeError('the document a case ran on is named by its digest');
  for (const field of ['started', 'passed'])
    if (typeof value[field] !== 'boolean') throw new TypeError(`a case result says whether it ${field}`);
  assertFlowTestResult({ ruleId: 'case', version: 1, path: value.path, steps: value.steps } as never, 'case');
  assertNullable(value.wentWrongAt, assertText, 'where a case went wrong');
  assertNullable(value.error, assertText, "a case's error");
  assertNonNegativeInteger(value.realJudgeCalls, 'how many real judge calls a case made');
  if (Object.hasOwn(value, 'unmet')) {
    const unmet = value.unmet;
    if (!Array.isArray(unmet) || unmet.length === 0 || unmet.length > 10 || unmet.some((clause) => !isRecord(clause)))
      throw new TypeError("a case's missed clauses are one to ten of its trigger's");
    if (value.started !== false) throw new TypeError('only a case that did not start missed any of its trigger');
  }
}

/** `runs show`'s result: the run, its path, each step it reached of its own version, and the events it raised. */
function assertRunShow(value: Readonly<Record<string, unknown>>): void {
  assertRunEntry(value, 'a shown run');
  if (!Array.isArray(value.path) || value.path.some((step) => typeof step !== 'string'))
    throw new TypeError("a shown run's path is its steps' ids");
  assertNonNegativeInteger(value.notRaised, "a shown run's events not raised");
  if (!Array.isArray(value.steps)) throw new TypeError("a shown run's steps are a list");
  for (const step of value.steps) {
    assertClosedRecord(
      step,
      [
        'stepId',
        'kind',
        'state',
        'outcome',
        'attempts',
        'startedAt',
        'settledAt',
        'output',
        'lastErrorCode',
        'deliveryId',
        'wait',
      ],
      "a shown run's step",
    );
    assertText(step.stepId, "a step's id");
    if (!(STEP_KINDS as readonly unknown[]).includes(step.kind)) throw new TypeError('a step has an unknown kind');
    if (!(RUN_STEP_STATES as readonly unknown[]).includes(step.state))
      throw new TypeError('a step has an unknown state');
    assertNullable(step.outcome, assertText, "a step's outcome");
    assertNonNegativeInteger(step.attempts, "a step's attempts");
    assertNullable(step.startedAt, assertNonNegativeInteger, 'when a step started');
    assertNullable(step.settledAt, assertNonNegativeInteger, 'when a step settled');
    if (step.output !== null && (!isRecord(step.output) || !isJsonValue(step.output)))
      throw new TypeError("a step's output is a closed JSON object");
    assertNullable(step.lastErrorCode, assertClosedCode, "a step's last error code");
    assertNullable(step.deliveryId, assertText, "a step's delivery");
    if (step.wait !== null) {
      assertClosedRecord(step.wait, ['kind', 'since', 'wakeAt'], "a step's wait");
      if (!(RUN_WAIT_KINDS as readonly unknown[]).includes(step.wait.kind))
        throw new TypeError('a step waits on an unknown kind');
      assertNonNegativeInteger(step.wait.since, 'since when a step waits');
      assertNonNegativeInteger(step.wait.wakeAt, 'when a waiting step wakes');
    }
  }
  if (!Array.isArray(value.events)) throw new TypeError("a shown run's events are a list");
  for (const event of value.events) {
    assertClosedRecord(event, ['eventId', 'type', 'raisedAt', 'state', 'deliveries'], 'an event a run raised');
    assertText(event.eventId, "a raised event's id");
    assertText(event.type, "a raised event's type");
    assertNonNegativeInteger(event.raisedAt, 'when an event was raised');
    if (!(RUN_EVENT_STATES as readonly unknown[]).includes(event.state))
      throw new TypeError('a raised event has an unknown state');
    if (!Array.isArray(event.deliveries)) throw new TypeError("a raised event's deliveries are a list");
    for (const delivery of event.deliveries) {
      assertClosedRecord(delivery, ['subscriberId', 'subscriberVersion', 'state'], "a raised event's delivery");
      assertText(delivery.subscriberId, "a delivery's subscriber");
      assertPositiveInteger(delivery.subscriberVersion, "a delivery's subscriber version");
      assertText(delivery.state, "a delivery's state");
    }
  }
}

/** One `session-queue list` item: ids, a lane and times, content-free. */
function assertSessionQueueItem(value: unknown): void {
  assertClosedRecord(
    value,
    [
      'deliveryId',
      'relaySessionId',
      'ruleId',
      'ruleVersion',
      'targetId',
      'targetVersion',
      'lane',
      'queuedAt',
      'released',
      'expiresAt',
    ],
    'a waiting session item',
  );
  for (const field of ['deliveryId', 'ruleId', 'targetId']) assertText(value[field], `a waiting session item ${field}`);
  if (typeof value.relaySessionId !== 'string' || !/^sess_[0-9a-f-]{36}$/u.test(value.relaySessionId))
    throw new TypeError('a waiting session item names its relay session');
  for (const field of ['ruleVersion', 'targetVersion'])
    assertPositiveInteger(value[field], `a waiting session item ${field}`);
  if (value.lane !== null && !isLaneName(value.lane))
    throw new TypeError('a waiting session item has a malformed lane');
  assertIsoTime(value.queuedAt, 'a waiting session item queuedAt');
  assertIsoTime(value.expiresAt, 'a waiting session item expiresAt');
  if (typeof value.released !== 'boolean') throw new TypeError('a waiting session item says whether it was let go');
}

/** A lane's binding, as `lane list` and `lane bind` give it (routing design §6's JSON contract). */
function assertLaneBinding(value: unknown, name: string): void {
  assertClosedRecord(value, ['window', 'since'], name);
  assertClosedRecord(value.window, ['sessionId', 'activityKey', 'folder', 'folderShown', 'client'], `${name} window`);
  const window = value.window;
  if (window.sessionId !== null && !isClaudeCodeSessionId(window.sessionId))
    throw new TypeError(`${name} has a malformed session id`);
  if (window.activityKey !== null && !isActivityKey(window.activityKey))
    throw new TypeError(`${name} has a malformed activity key`);
  if (window.sessionId === null && window.activityKey === null) throw new TypeError(`${name} names no window`);
  if (window.folder !== null) assertText(window.folder, `${name} folder`);
  if (window.folderShown !== null) assertText(window.folderShown, `${name} folder as shown`);
  if ((window.folder === null) !== (window.folderShown === null))
    throw new TypeError(`${name} shows a folder only when it has one`);
  if (window.client !== null) {
    if (!isRecord(window.client)) throw new TypeError(`${name} client must be a closed object`);
    assertClosedRecord(window.client, Object.hasOwn(window.client, 'version') ? ['name', 'version'] : ['name'], name);
    assertText(window.client.name, `${name} client name`);
    if (window.client.version !== undefined) assertText(window.client.version, `${name} client version`);
  }
  assertIsoTime(value.since, `${name} since`);
}

const MESSAGE_SOURCE_FIELDS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  gmail: ['channel', 'messageId'],
  slack: ['channel', 'channelId', 'ts'],
  whatsapp: ['channel', 'chatId', 'messageId'],
  resend: ['channel', 'emailId'],
});
const MESSAGE_HISTORY_KINDS = ['woken', 'read', 'done', 'dismissed', 'reopened'];

/**
 * One message's story (0.32.0 spec §3.6): ids, times in milliseconds and closed words; `kept` is the only sender text,
 * and each of its strings is an untrusted-content envelope.
 */
const MESSAGE_ENTRY_FIELDS: readonly string[] = [
  'eventId',
  'type',
  'channel',
  'accountId',
  'occurredAt',
  'observedAt',
  'source',
  'decisions',
  'deliveries',
  'queueItem',
  'kept',
];

function assertMessageEntry(value: unknown, name: string): void {
  // A message's thread (0.37, sub-navigation design T1) is additive: an owner from before it answers without one.
  const threaded = isRecord(value) && Object.hasOwn(value, 'thread');
  assertClosedRecord(value, threaded ? [...MESSAGE_ENTRY_FIELDS, 'thread'] : MESSAGE_ENTRY_FIELDS, name);
  if (!isEventId(value.eventId)) throw new TypeError(`${name} has a malformed event id`);
  if (threaded && value.thread !== null && !isThreadKey(value.thread))
    throw new TypeError(`${name} has a malformed thread`);
  for (const field of ['type', 'channel', 'accountId']) assertText(value[field], `${name} ${field}`);
  for (const field of ['occurredAt', 'observedAt']) assertNonNegativeInteger(value[field], `${name} ${field}`);
  if (value.source !== null) {
    if (!isRecord(value.source) || typeof value.source.channel !== 'string')
      throw new TypeError(`${name} source must be a closed object`);
    const fields = MESSAGE_SOURCE_FIELDS[value.source.channel];
    if (fields === undefined) throw new TypeError(`${name} source has an unknown channel`);
    assertClosedRecord(value.source, fields, `${name} source`);
    for (const field of fields.slice(1)) assertText(value.source[field], `${name} source ${field}`);
  }
  if (!Array.isArray(value.decisions)) throw new TypeError(`${name} needs its decisions`);
  for (const decision of value.decisions) {
    assertClosedRecord(decision, ['ruleId', 'ruleVersion', 'outcome', 'judge'], `${name} decision`);
    assertText(decision.ruleId, `${name} decision workflow id`);
    assertPositiveInteger(decision.ruleVersion, `${name} decision workflow version`);
    if (
      !MESSAGE_DECISION_OUTCOMES.includes(decision.outcome as never) &&
      !HOLD_ENDED_DECISION_OUTCOMES.includes(decision.outcome as never) &&
      !CHAIN_DECISION_OUTCOMES.includes(decision.outcome as never) &&
      !WALL_DECISION_OUTCOMES.includes(decision.outcome as never)
    )
      throw new TypeError(`${name} decision has an unknown outcome`);
    if (decision.judge !== null) {
      assertClosedRecord(decision.judge, ['kind', 'answer', 'confidence', 'calibrated'], `${name} judge`);
      assertText(decision.judge.kind, `${name} judge kind`);
      if (!QUEUE_JUDGE_ANSWERS.includes(decision.judge.answer as never))
        throw new TypeError(`${name} judge has an unknown answer`);
      if (typeof decision.judge.confidence !== 'number' || !Number.isFinite(decision.judge.confidence))
        throw new TypeError(`${name} judge confidence must be a finite number`);
      if (typeof decision.judge.calibrated !== 'boolean') throw new TypeError(`${name} judge calibrated is a boolean`);
    }
  }
  if (!Array.isArray(value.deliveries)) throw new TypeError(`${name} needs its deliveries`);
  for (const delivery of value.deliveries) {
    assertClosedRecord(delivery, ['deliveryId', 'targetKind', 'targetId', 'lane', 'state'], `${name} delivery`);
    assertText(delivery.deliveryId, `${name} delivery id`);
    if (!MESSAGE_TARGET_KINDS.includes(delivery.targetKind as never))
      throw new TypeError(`${name} delivery has an unknown target kind`);
    assertText(delivery.targetId, `${name} delivery target id`);
    if (delivery.lane !== null && !isLaneName(delivery.lane)) throw new TypeError(`${name} delivery has a bad lane`);
    if (!MESSAGE_DELIVERY_STATES.includes(delivery.state as never))
      throw new TypeError(`${name} delivery has an unknown state`);
  }
  if (value.queueItem !== null) {
    const item = value.queueItem;
    assertClosedRecord(item, ['itemId', 'state', 'stateAt', 'lane', 'history'], `${name} queue item`);
    if (!isQueueItemId(item.itemId)) throw new TypeError(`${name} queue item has a malformed id`);
    if (!QUEUE_STATES.includes(item.state as never)) throw new TypeError(`${name} queue item has an unknown state`);
    assertNonNegativeInteger(item.stateAt, `${name} queue item stateAt`);
    if (item.lane !== null && !isLaneName(item.lane)) throw new TypeError(`${name} queue item has a bad lane`);
    if (!Array.isArray(item.history)) throw new TypeError(`${name} queue item needs its history`);
    for (const line of item.history) {
      assertClosedRecord(line, ['at', 'kind', 'actor', 'windowKey'], `${name} history line`);
      assertNonNegativeInteger(line.at, `${name} history time`);
      if (!MESSAGE_HISTORY_KINDS.includes(line.kind as string))
        throw new TypeError(`${name} history line has an unknown kind`);
      if (line.actor === 'window') {
        if (!isActivityKey(line.windowKey)) throw new TypeError(`${name} history line names no window`);
      } else if (line.actor !== 'person' || line.windowKey !== null)
        throw new TypeError(`${name} history line has an unknown actor`);
    }
  }
  if (value.kept !== null) {
    const kept = value.kept;
    if (!isRecord(kept)) throw new TypeError(`${name} kept must be a closed object`);
    assertClosedRecord(kept, Object.hasOwn(kept, 'subject') ? ['from', 'subject'] : ['from'], `${name} kept`);
    if (!isRecord(kept.from) || Object.keys(kept.from).some((key) => key !== 'name' && key !== 'address'))
      throw new TypeError(`${name} kept from must be a closed object`);
    for (const field of [kept.from.name, kept.from.address, kept.subject])
      if (field !== undefined && (typeof field !== 'string' || !field.startsWith('<untrusted-content ')))
        throw new TypeError(`${name} kept sender text must be enveloped`);
  }
}

function assertTighteningPreview(value: unknown): void {
  if (!isRecord(value)) throw new TypeError('a tightening preview must be a closed object');
  assertClosedRecord(
    value,
    ['editKind', 'appliesWhen', 'openQueueItemsRemoved', ...(Object.hasOwn(value, 'notice') ? ['notice'] : [])],
    'a tightening preview',
  );
  assertText(value.editKind, 'a tightening edit kind');
  if (value.appliesWhen !== 'rule enable') throw new TypeError('a tightening applies when its version is enabled');
  assertNonNegativeInteger(value.openQueueItemsRemoved, 'a tightening open queue item count');
  if (value.notice !== undefined) assertText(value.notice, 'a tightening notice');
}

const LINEAR_CONNECTION_RESULT_FIELDS = [
  'id',
  'tenant',
  'name',
  'organization',
  'teams',
  'auth',
  'authState',
  'createdAt',
  'updatedAt',
];
/** The person's Linear results that may say whose key it is: each is theirs alone. */
const LINEAR_VIEWER_RESULTS: ReadonlySet<string> = new Set([
  'linear-connection-check',
  'linear-connection-add',
  'linear-connection-key',
  'linear-connection-teams',
  'linear-connection-approve',
]);

const B3_ORDINARY_RESULT_FIELDS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  status: ['owner', 'enabled', 'paused', 'switchGeneration', 'activationIntents'],
  stop: ['stopping'],
  pause: ['enabled', 'paused', 'switchGeneration'],
  resume: ['enabled', 'paused', 'switchGeneration'],
  'disable-all': ['enabled', 'paused', 'switchGeneration'],
  'enable-all': ['intentId', 'approvalId', 'binding', 'kind', 'status', 'replacementOfVersion'],
  'catalogue-show': ['type', 'version', 'channel'],
  'source-show': ['source', 'accounts'],
  'rule-create': ['id', 'kind', 'objectId', 'version', 'document', 'digest', 'state'],
  'rule-update': ['id', 'kind', 'objectId', 'version', 'document', 'digest', 'state'],
  'rule-enable': ['intentId', 'approvalId', 'binding', 'kind', 'status', 'replacementOfVersion'],
  'rule-disable': ['ruleId', 'disabled'],
  'rule-remove': ['ruleId', 'disabled'],
  'target-add': ['id', 'kind', 'objectId', 'version', 'document', 'digest', 'state'],
  'target-update': ['id', 'kind', 'objectId', 'version', 'document', 'digest', 'state'],
  'target-remove': ['targetId', 'removed'],
  approve: ['intentId', 'status', 'usedAt'],
  ruleTest: ['agentic', 'outcome', 'rendered'],
  ruleTestRetained: ['agentic', 'outcome', 'rendered'],
  targetTest: ['attempts', 'targetId', 'targetVersion'],
  targetResume: ['id', 'resetEpoch'],
  addSubscriber: ['id', 'kind', 'objectId', 'version', 'document', 'digest', 'state'],
  updateSubscriber: ['id', 'kind', 'objectId', 'version', 'document', 'digest', 'state'],
  removeSubscriber: ['subscriberId', 'removed'],
  retryDelivery: ['kind', 'deliveryId', 'nextAt'],
  dropDelivery: ['kind', 'deliveryId'],
  'queue-list': ['items', 'more'],
  'queue-show': ['item'],
  'queue-items': ['items', 'more'],
  'queue-counts': ['open', 'done', 'dismissed', 'byRule'],
  'queue-done': ['item'],
  'queue-dismiss': ['item'],
  'queue-reopen': ['item'],
  'queue-clear': ['cleared'],
  'lane-list': ['lanes'],
  'lane-bind': ['lane', 'binding'],
  'lane-unbind': ['lane', 'unbound'],
  'delivery-show': ['delivery', 'decision', 'event', 'target', 'dryRun'],
  'delivery-resend': ['kind', 'deliveryId', 'nextAt'],
  'messages-list': ['messages', 'next'],
  'message-show': ['message'],
  'judge-setup': ['kind', 'enabled', 'enabledNow', 'judge', 'budget', 'key', 'destination', 'approvedBy'],
  'laya-setup': ['kind', 'enabled', 'enabledNow', 'destination', 'approvedBy'],
  'rule-approve': ['approvalId', 'ruleId', 'version', 'approved', 'approvedBy', 'completion'],
  'enable-all-approve': ['approvalId', 'approved', 'approvedBy', 'ruleVersions', 'completion'],
  'ai-accounts-list': ['accounts'],
  'ai-accounts-uses': ['account', 'workflows'],
  'tenant-adopt-plan': ['uses', 'keys'],
  'linear-connections-list': ['connections'],
  'linear-connection-check': ['organization', 'teams', 'connectedIn'],
  'linear-connection-add': LINEAR_CONNECTION_RESULT_FIELDS,
  'linear-connection-key': LINEAR_CONNECTION_RESULT_FIELDS,
  'linear-connection-teams': LINEAR_CONNECTION_RESULT_FIELDS,
  'linear-connection-approve': LINEAR_CONNECTION_RESULT_FIELDS,
  'linear-connection-remove': ['id', 'removed'],
  'linear-connection-uses': ['id', 'workflows'],
  'linear-people': ['connection', 'organization', 'issuesRead', 'cursor', 'people', 'leftOut'],
  'linear-connect-start': ['flowId', 'url', 'expiresAt'],
  'linear-connect-wait': ['flowId', 'organization', 'teams', 'connectedIn', 'people', 'suggestedMeId'],
  'linear-connect-cancel': ['flowId', 'cancelled'],
  'provider-list': ['providers'],
  'provider-key-set': ['provider', 'hasKey', 'judges'],
  'provider-key-remove': ['provider', 'hasKey', 'judges'],
  'integration-show': ['integration', 'connected', 'workspace', 'teams'],
  'projects-list': ['projects'],
  'project-show': PROJECT_RESULT_FIELDS,
  'project-add': PROJECT_RESULT_FIELDS,
  'project-update': PROJECT_RESULT_FIELDS,
  'project-move': PROJECT_RESULT_FIELDS,
  'project-folder': ['state'],
  'project-uses': ['projectId', 'tenant', 'workflows'],
  'tenant-uses': ['projects', 'targets', 'subscribers', 'linear', 'workflows', 'unreadableLinear'],
  'project-remove': ['projectId', 'removed'],
  'project-scan': ['roots', 'repos', 'skipped'],
  'integration-set': ['integration', 'settings', 'relay', 'waiting'],
  'integration-folders-ticket': ['link', 'ticket', 'expiresAt'],
  'session-queue-list': ['items'],
  'session-queue-drop': ['deliveryId', 'dropped'],
  'rule-analyse': ['ruleId', 'analysed', 'counts', 'suggestions', 'model'],
  'runs-list': ['runs'],
  'run-show': [...RUN_ENTRY_FIELDS, 'path', 'notRaised', 'steps', 'events'],
  'run-cancel': ['runId', 'state', 'cancelledDeliveries', 'cancelledEvents', 'interrupted'],
  'rule-check': ['ok', 'problems'],
  'workflow-describe': ['text', 'notes', 'unnoted', 'questions', 'parse', 'check', 'model'],
  'judge-show': ['judgeId', 'version', 'document', 'digest', 'state'],
  'subscriber-enable': ['intentId', 'approvalId', 'binding', 'kind', 'status', 'replacementOfVersion'],
  'subscriber-approve': ['approvalId', 'subscriberId', 'version', 'approved', 'approvedBy', 'completion'],
  'workflow-events-list': ['catalogueVersion', 'schemas'],
  'workflow-events-show': ['catalogueVersion', 'schema', 'standard', 'own', 'outputs'],
  'workflow-cases-list': ['ruleId', 'cases'],
  'workflow-case-show': WORKFLOW_CASE_FIELDS,
  'workflow-case-add': WORKFLOW_CASE_FIELDS,
  'workflow-case-update': WORKFLOW_CASE_FIELDS,
  'workflow-case-remove': ['caseId', 'removed'],
  'workflow-cases-forget-real': ['ruleId', 'forgotten'],
  'workflow-cases-run': ['results', 'passed', 'failed', 'realJudgeCalls'],
  'workflow-examples': ['candidates', 'looked'],
  'workflow-simplify': ['proposals', 'all'],
  'people-match': ['kind', 'provider', 'groups'],
  'workflow-discover': ['kind', 'provider', 'findings', 'notKept'],
  'workflow-discover-writeup': ['kind', 'provider', 'writeup'],
  'workflow-findings-list': ['kind', 'findings'],
  'workflow-finding-show': ['kind', 'finding'],
  'workflow-finding-writeup': ['kind', 'provider', 'writeup'],
  'workflow-finding-remove': ['kind', 'id', 'changed'],
  'workflow-finding-restore': ['kind', 'id', 'changed'],
  'workflow-finding-made': ['kind', 'id', 'changed'],
  'workflow-find': ['kind', 'mode', 'note', 'workflows', 'findings'],
  'relay-sessions-list': ['relay', 'sessions', 'more'],
  'relay-session-show': ['session', 'runs', 'waitingForYou'],
  'relay-session-events': ['session', 'turn', 'waitingForYou', 'lines', 'partial'],
  // One of six closed shapes, by the request's action (`assertNativeSessionResult`).
  'native-session': ['sessions', 'more'],
  'dryrun-show': [
    'deliveryId',
    'ruleId',
    'ruleVersion',
    'targetId',
    'targetVersion',
    'eventId',
    'accountId',
    'deliveredAt',
    'expiresAt',
    'record',
  ],
});

function assertNullableNumber(value: unknown, name: string): void {
  if (value !== null && (typeof value !== 'number' || !Number.isFinite(value)))
    throw new TypeError(`${name} must be a number or null`);
}

/**
 * Analyse's result (0.33.0 design §3.3): what was analysed, the counts — numbers, closed words and, for each listed
 * sending domain, the domain inside the untrusted-content envelope — the suggestions and what the model did.
 */
/** A Describe it draft (0.36.0 §11.4): the model's text, its notes and questions within their bounds, and its checks. */
function assertWorkflowDescribeResult(value: Readonly<Record<string, unknown>>): void {
  if (typeof value.text !== 'string' || Buffer.byteLength(value.text) > DESCRIBE_LIMITS.textBytes)
    throw new TypeError("a draft's text is at most 48 KiB");
  if (!Array.isArray(value.notes) || value.notes.length > DESCRIBE_LIMITS.notes)
    throw new TypeError("a draft's notes are a list");
  for (const note of value.notes) {
    assertClosedRecord(note, ['step', 'words'], "a draft's note");
    assertText(note.step, "a note's step");
    assertText(note.words, "a note's words");
  }
  if (!Array.isArray(value.unnoted) || value.unnoted.some((step) => typeof step !== 'string'))
    throw new TypeError("a draft's unnoted steps are a list of step ids");
  if (!Array.isArray(value.questions) || value.questions.length > DESCRIBE_LIMITS.questions)
    throw new TypeError(`a draft asks at most ${DESCRIBE_LIMITS.questions} questions`);
  for (const question of value.questions) {
    assertClosedRecord(question, ['step', 'question', 'choices'], "a draft's question");
    assertNullable(question.step, assertText, "a question's step");
    assertText(question.question, 'a question');
    if (
      !Array.isArray(question.choices) ||
      question.choices.length > DESCRIBE_LIMITS.choices ||
      question.choices.some((choice) => typeof choice !== 'string' || choice === '')
    )
      throw new TypeError(`a question has at most ${DESCRIBE_LIMITS.choices} choices`);
  }
  assertClosedRecord(value.parse, ['ok', 'errors'], "a draft's parse");
  if (typeof value.parse.ok !== 'boolean' || !Array.isArray(value.parse.errors))
    throw new TypeError("a draft's parse says whether it parsed, and its errors");
  if (value.parse.ok !== (value.parse.errors.length === 0))
    throw new TypeError("a draft's parse is ok exactly when it has no error");
  for (const error of value.parse.errors) {
    assertClosedRecord(error, ['line', 'column', 'message'], "a draft's parse error");
    assertPositiveInteger(error.line, "a parse error's line");
    assertPositiveInteger(error.column, "a parse error's column");
    assertText(error.message, "a parse error's message");
  }
  if (value.check !== null) {
    assertClosedRecord(value.check, ['ok', 'problems'], "a draft's check");
    if (typeof value.check.ok !== 'boolean' || !Array.isArray(value.check.problems))
      throw new TypeError("a draft's check says whether it is ok, and lists its problems");
    for (const problem of value.check.problems) {
      assertClosedRecord(problem, ['code', 'message', 'stepId', 'pointer'], "a draft check's problem");
      assertClosedCode(problem.code, "a problem's code");
      assertText(problem.message, "a problem's message");
      assertNullable(problem.stepId, assertText, "a problem's step");
      assertNullable(problem.pointer, assertText, "a problem's pointer");
    }
  } else if (value.parse.ok) throw new TypeError('a draft that parses is checked');
  assertClosedRecord(value.model, ['provider', 'model'], "a draft's model");
  if (!isDescribeProvider(value.model.provider)) throw new TypeError("a draft's provider is a known one");
  assertNullable(value.model.model, assertText, "a draft's model name");
}

function assertRuleAnalyseResult(value: Readonly<Record<string, unknown>>): void {
  assertText(value.ruleId, 'an analysed workflow id');
  if (!isRecord(value.analysed)) throw new TypeError('an analysis says what it analysed');
  if (value.analysed.source === 'stored') {
    assertClosedRecord(value.analysed, ['source', 'version'], 'an analysed stored version');
    assertPositiveInteger(value.analysed.version, 'an analysed version');
  } else assertClosedRecord(value.analysed, ['source'], 'an analysed draft');
  if (value.analysed.source !== 'stored' && value.analysed.source !== 'draft')
    throw new TypeError('an analysis analysed a stored version or a draft');
  const counts = value.counts;
  // A workflow with a flow adds `steps`, how each step it reads answered (design 2026-10-29-describe-test-bench §4.4).
  assertClosedRecord(
    counts,
    [
      'windowDays',
      'since',
      'decisions',
      'outcomes',
      'judge',
      'domainsKnown',
      'domains',
      'queue',
      ...(isRecord(counts) && Object.hasOwn(counts, 'steps') ? ['steps'] : []),
    ],
    'analysed counts',
  );
  if (counts.windowDays !== ANALYSE_WINDOW_DAYS) throw new TypeError('analysed counts cover 30 days');
  for (const field of ['since', 'decisions', 'domainsKnown']) assertNonNegativeInteger(counts[field], field);
  assertClosedRecord(counts.outcomes, MESSAGE_DECISION_OUTCOMES, 'analysed outcomes');
  for (const outcome of MESSAGE_DECISION_OUTCOMES) assertNonNegativeInteger(counts.outcomes[outcome], outcome);
  if (counts.judge !== null) {
    assertClosedRecord(
      counts.judge,
      ['answered', 'yes', 'no', 'held', 'spread', 'lowest', 'highest'],
      "analysed judge's answers",
    );
    for (const field of ['answered', 'yes', 'no', 'held']) assertNonNegativeInteger(counts.judge[field], field);
    if (!Array.isArray(counts.judge.spread) || counts.judge.spread.length !== 10)
      throw new TypeError("the judge's spread is ten bands");
    for (const band of counts.judge.spread) assertNonNegativeInteger(band, 'a spread band');
    assertNullableNumber(counts.judge.lowest, 'the lowest answer');
    assertNullableNumber(counts.judge.highest, 'the highest answer');
  }
  if (!Array.isArray(counts.domains)) throw new TypeError('analysed domains are a list');
  for (const entry of counts.domains) {
    assertClosedRecord(entry, ['domain', 'judged', 'yes', 'no'], 'an analysed domain');
    if (typeof entry.domain !== 'string' || !entry.domain.startsWith('<untrusted-content '))
      throw new TypeError('a sending domain is inside the untrusted-content envelope');
    for (const field of ['judged', 'yes', 'no']) assertNonNegativeInteger(entry[field], field);
  }
  assertClosedRecord(counts.queue, ['open', 'done', 'dismissed', 'lowestDone', 'highestDismissed'], 'analysed queue');
  for (const field of ['open', 'done', 'dismissed']) assertNonNegativeInteger(counts.queue[field], field);
  assertNullableNumber(counts.queue.lowestDone, 'the lowest kept score');
  assertNullableNumber(counts.queue.highestDismissed, 'the highest dismissed score');
  if (counts.steps !== undefined) {
    if (!Array.isArray(counts.steps)) throw new TypeError("analysed steps' counts are a list");
    for (const entry of counts.steps) {
      assertClosedRecord(entry, ['step', 'kind', 'runs', 'outcomes', 'lowest', 'highest'], "an analysed step's counts");
      assertAnalysedStepId(entry.step);
      if (!(ANALYSE_STEP_KINDS as readonly unknown[]).includes(entry.kind))
        throw new TypeError('an analysed step is a judge, a route or a condition');
      assertNonNegativeInteger(entry.runs, "a step's runs");
      const outcomes = STEP_OUTCOMES[entry.kind as (typeof ANALYSE_STEP_KINDS)[number]];
      assertClosedRecord(entry.outcomes, outcomes, "an analysed step's outcomes");
      for (const outcome of outcomes) assertNonNegativeInteger(entry.outcomes[outcome], outcome);
      assertNullableNumber(entry.lowest, "a step's lowest number");
      assertNullableNumber(entry.highest, "a step's highest number");
    }
  }
  if (!Array.isArray(value.suggestions)) throw new TypeError('suggestions are a list');
  for (const suggestion of value.suggestions) {
    // A suggestion about a part inside the flow names its step; one about the top has none, as before.
    assertClosedRecord(
      suggestion,
      [
        'part',
        ...(isRecord(suggestion) && Object.hasOwn(suggestion, 'step') ? ['step'] : []),
        'before',
        'after',
        'why',
        'evidence',
      ],
      'a suggestion',
    );
    if (suggestion.step !== undefined) assertAnalysedStepId(suggestion.step);
    if (!(RULE_ANALYSE_PARTS as readonly unknown[]).includes(suggestion.part))
      throw new TypeError('a suggestion names a part of the workflow');
    for (const field of ['before', 'after'])
      if (suggestion[field] !== null && typeof suggestion[field] !== 'string')
        throw new TypeError(`a suggestion's ${field} is text or null`);
    assertText(suggestion.why, "a suggestion's why");
    if (!isRecord(suggestion.evidence) || (suggestion.evidence.by !== 'counts' && suggestion.evidence.by !== 'model'))
      throw new TypeError('a suggestion says what it rests on');
  }
  const model = value.model;
  assertClosedRecord(
    model,
    [
      'provider',
      'name',
      'model',
      'ran',
      'reason',
      'noKey',
      'sent',
      ...(isRecord(model) && Object.hasOwn(model, 'partsLeftOut') ? ['partsLeftOut'] : []),
      'parts',
    ],
    'the model part',
  );
  if (model.partsLeftOut !== undefined) assertPositiveInteger(model.partsLeftOut, 'the parts left out');
  if (model.provider !== null && !(ANALYSE_CHOICES as readonly unknown[]).includes(model.provider))
    throw new TypeError("the model's provider is one of Analyse's");
  if (typeof model.ran !== 'boolean') throw new TypeError('the model part says whether it ran');
  if (
    model.reason !== null &&
    model.reason !== 'NO_KEY' &&
    model.reason !== 'NO_MODEL_PARTS' &&
    model.reason !== 'AI_ACCOUNT_NOT_ENABLED'
  )
    throw new TypeError('the model part says why it did not run in closed words');
  if (
    !Array.isArray(model.noKey) ||
    model.noKey.some((entry) => !(ANALYSE_PROVIDERS as readonly unknown[]).includes(entry))
  )
    throw new TypeError('the providers without a key are Analyse providers');
  assertText(model.sent, 'what the model was sent');
  if (!Array.isArray(model.parts)) throw new TypeError("the model's parts are a list");
  for (const part of model.parts) {
    assertClosedRecord(part, ['part', 'at', 'outcome'], "a model's part");
    assertText(part.outcome, "a model part's outcome");
  }
}

/** A flow step's id, as Analyse names one: `^[a-z][a-z0-9-]{0,31}$`. */
function assertAnalysedStepId(value: unknown): void {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/u.test(value))
    throw new TypeError("an analysed step is named by its step's id");
}

function assertText(value: unknown, name: string): asserts value is string {
  if (typeof value !== 'string' || value.length === 0) throw new TypeError(`${name} must be a non-empty string`);
}

function assertPositiveInteger(value: unknown, name: string): asserts value is number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) throw new TypeError(`${name} must be a positive integer`);
}

function assertNonNegativeInteger(value: unknown, name: string): asserts value is number {
  if (!Number.isSafeInteger(value) || (value as number) < 0)
    throw new TypeError(`${name} must be a non-negative integer`);
}

function assertPendingTargetSelector(value: unknown, name: string): asserts value is B3PendingTargetSelectorV1 {
  assertClosedRecord(
    value,
    ['kind', 'activationId', 'ruleId', 'ruleVersion', 'targetId', 'targetVersion', 'approvalId', 'digest', 'challenge'],
    name,
  );
  if (value.kind !== 'pending-activation') throw new TypeError(`${name} has an unknown selector kind`);
  for (const field of ['activationId', 'ruleId', 'targetId', 'approvalId', 'digest', 'challenge'])
    assertText(value[field], `${name} ${field}`);
  assertPositiveInteger(value.ruleVersion, `${name} workflow version`);
  assertPositiveInteger(value.targetVersion, `${name} target version`);
}

function assertB3ActivationBinding(value: unknown, intentId: string, kind: B3IntentKind): void {
  assertClosedRecord(value, ['digest', 'activationIntentId', 'activationKind', 'versions'], 'an activation binding');
  if (!Array.isArray(value.versions)) throw new TypeError('an activation binding needs version entries');
  for (const version of value.versions) {
    assertClosedRecord(version, ['kind', 'id', 'version'], 'an activation binding version');
    if (!B3_DISCLOSURE_VERSION_KINDS.includes(version.kind as B3DisclosureVersionKind))
      throw new TypeError('an activation binding has an unknown version kind');
    assertText(version.id, 'an activation binding version id');
    assertPositiveInteger(version.version, 'an activation binding version');
  }
  if (
    !B3_DISCLOSURE_ACTIVATION_KINDS.includes(value.activationKind as B3DisclosureActivationKind) ||
    value.activationIntentId !== intentId ||
    value.activationKind !== kind
  ) {
    throw new TypeError('an activation binding does not match its prepared intent');
  }
  try {
    canonicalDisclosureBinding(value as unknown as DisclosureBinding);
  } catch {
    throw new TypeError('an activation binding is not core-canonical');
  }
}

function assertB3PreparedActivation(
  value: Record<string, unknown>,
  operation: 'enable-all' | 'rule-enable' | 'subscriber-enable',
): void {
  const fields = B3_ORDINARY_RESULT_FIELDS[operation] ?? [];
  if (Object.keys(value).some((key) => !fields.includes(key)))
    throw new TypeError(`a ${operation} result must be a closed object`);
  for (const field of ['intentId', 'approvalId', 'binding', 'kind', 'status']) {
    if (!Object.hasOwn(value, field)) throw new TypeError(`a ${operation} result must be a closed object`);
  }
  assertText(value.intentId, 'an activation intent id');
  assertText(value.approvalId, 'an activation approval id');
  if (!B3_INTENT_KINDS.includes(value.kind as B3IntentKind))
    throw new TypeError(`a ${operation} result has an unknown activation kind`);
  if (value.status !== 'pending') throw new TypeError(`a ${operation} result is not pending`);
  if (Object.hasOwn(value, 'replacementOfVersion')) assertText(value.replacementOfVersion, 'a replacement version id');
  assertB3ActivationBinding(value.binding, value.intentId, value.kind as B3IntentKind);
}

function assertB3PendingVersion(value: Record<string, unknown>, kind: 'rule' | 'target' | 'subscriber'): void {
  if (value.kind !== kind) throw new TypeError(`a pending ${kind} version has the wrong kind`);
  assertText(value.id, `a pending ${kind} version id`);
  assertText(value.objectId, `a pending ${kind} object id`);
  assertPositiveInteger(value.version, `a pending ${kind} version`);
  if (value.id !== `${value.objectId}@${value.version}`)
    throw new TypeError(`a pending ${kind} version id does not name its object version`);
  assertText(value.digest, `a pending ${kind} digest`);
  switch (kind) {
    case 'rule':
      if (value.state !== null) throw new TypeError(`a pending ${kind} version must be inert`);
      canonicalFullRuleDocument(value.document);
      return;
    case 'target':
      if (value.state !== null) throw new TypeError(`a pending ${kind} version must be inert`);
      canonicalTarget(value.document);
      return;
    case 'subscriber': {
      // Inert by name exactly when it is given events (0.36.0, W29), as `subscribers list` says; otherwise no state.
      const inert = canonicalSubscriber(value.document).events !== undefined;
      if (value.state !== (inert ? 'inert' : null))
        throw new TypeError(
          inert
            ? 'a subscriber version given events is inert until its subscription is approved'
            : 'a subscriber version given no events has no state',
        );
      return;
    }
  }
}

/** One schema of the step event catalogue, exactly as `@agentcomms/events` holds it (Appendix W.3). */
function assertWorkflowEventSchemaEntry(value: unknown, name: string): void {
  assertClosedRecord(value, ['schema', 'standard', 'own', 'outputs'], name);
  const known = (WORKFLOW_EVENT_CATALOGUE_V1 as Readonly<Record<string, unknown>>)[value.schema as string];
  if (typeof value.schema !== 'string' || known === undefined) throw new TypeError(`${name} names a known schema`);
  if (
    canonicalJson({ ...(known as object) } as never) !==
    canonicalJson({ standard: value.standard, own: value.own, outputs: value.outputs } as never)
  )
    throw new TypeError(`${name} is Appendix W.3's, exactly`);
}

/**
 * People match's result (discover people design §6): groups, each 2 to 5 distinct row ids with a closed reason and a
 * confidence from 0.6 to 1, at most 50, most sure first, on an Analyse choice; or no account; or a closed failure.
 */
function assertPeopleMatchResult(value: unknown): void {
  if (!isRecord(value)) throw new TypeError('a people match result must be a closed object');
  if (value.kind === 'no-account') {
    assertClosedRecord(value, ['kind'], 'a people match result with no account');
    return;
  }
  if (value.kind === 'failed') {
    assertClosedRecord(value, ['kind', 'code'], 'a failed people match');
    if (!(PEOPLE_MATCH_FAILURES as readonly unknown[]).includes(value.code))
      throw new TypeError('a failed people match says why in a closed word');
    return;
  }
  assertClosedRecord(value, ['kind', 'provider', 'groups'], 'a people match result');
  if (value.kind !== 'groups') throw new TypeError('a people match result is groups, no account, or failed');
  if (!isAnalyseChoice(value.provider)) throw new TypeError('a people match ran on one of Analyse’s choices');
  if (!Array.isArray(value.groups) || value.groups.length > PEOPLE_MATCH_LIMITS.maxGroups)
    throw new TypeError(`a people match answers at most ${PEOPLE_MATCH_LIMITS.maxGroups} groups`);
  let before = Number.POSITIVE_INFINITY;
  for (const group of value.groups) {
    assertClosedRecord(group, ['rows', 'reason', 'confidence'], 'a people match group');
    if (
      !Array.isArray(group.rows) ||
      group.rows.length < PEOPLE_MATCH_LIMITS.minGroupRows ||
      group.rows.length > PEOPLE_MATCH_LIMITS.maxGroupRows ||
      group.rows.some((id) => typeof id !== 'string' || !PEOPLE_MATCH_ROW_ID.test(id)) ||
      new Set(group.rows).size !== group.rows.length
    )
      throw new TypeError('a people match group is 2 to 5 distinct row ids');
    if (!(PEOPLE_MATCH_REASONS as readonly unknown[]).includes(group.reason))
      throw new TypeError('a people match group gives a closed reason');
    if (
      typeof group.confidence !== 'number' ||
      !Number.isFinite(group.confidence) ||
      group.confidence < PEOPLE_MATCH_LIMITS.minConfidence ||
      group.confidence > 1 ||
      group.confidence > before
    )
      throw new TypeError('a people match group is 0.6 to 1 sure, most sure first');
    before = group.confidence;
  }
}

/** One of a finding's three texts, as it leaves the event service: the envelope, under its own field, and nothing outside. */
function assertDiscoverText(value: unknown, field: string, name: string): void {
  if (
    typeof value !== 'string' ||
    !new RegExp(
      `^<untrusted-content boundary="[A-Za-z0-9_-]{1,64}" field="${field}">\\n[\\s\\S]*\\n</untrusted-content boundary="[A-Za-z0-9_-]{1,64}">$`,
      'u',
    ).test(value)
  )
    throw new TypeError(`${name} is enveloped`);
}

/**
 * Discover workflows' result (discover workflows design §5; kept findings design 2026-11-23 §5): at most three findings,
 * each its fingerprint, its three texts enveloped, 3 to 50 distinct item or fact ids (none in two findings), up to 10
 * distinct author ids, 1 to 6 of the closed steps, whether it is timed, the workflow it covers or null, and where it is
 * kept — a kept finding's id and whether it was found again, or null — most items first, on an Analyse choice, with
 * `notKept` null or `NO_KEY`; or no account; or a closed failure.
 */
function assertWorkflowDiscoverResult(value: unknown): void {
  if (!isRecord(value)) throw new TypeError('a discover result must be a closed object');
  if (value.kind === 'no-account') {
    assertClosedRecord(value, ['kind'], 'a discover result with no account');
    return;
  }
  if (value.kind === 'failed') {
    assertClosedRecord(value, ['kind', 'code'], 'a failed discover');
    if (!(WORKFLOW_DISCOVER_FAILURES as readonly unknown[]).includes(value.code))
      throw new TypeError('a failed discover says why in a closed word');
    return;
  }
  assertClosedRecord(value, ['kind', 'provider', 'findings', 'notKept'], 'a discover result');
  if (value.kind !== 'findings') throw new TypeError('a discover result is findings, no account, or failed');
  if (!isAnalyseChoice(value.provider)) throw new TypeError('a discover ran on one of Analyse’s choices');
  if (value.notKept !== null && value.notKept !== 'NO_KEY')
    throw new TypeError('a discover says nothing was kept only with NO_KEY');
  if (!Array.isArray(value.findings) || value.findings.length > WORKFLOW_DISCOVER_FINDINGS_MAX)
    throw new TypeError(`a discover answers at most ${WORKFLOW_DISCOVER_FINDINGS_MAX} findings`);
  const evidence = new Set<string>();
  let before = Number.POSITIVE_INFINITY;
  for (const finding of value.findings) {
    assertClosedRecord(
      finding,
      ['fingerprint', 'title', 'you', 'words', 'items', 'from', 'steps', 'timed', 'covers', 'kept'],
      'a finding',
    );
    if (typeof finding.fingerprint !== 'string' || !WORKFLOW_DISCOVER_KEY.test(finding.fingerprint))
      throw new TypeError("a finding's fingerprint is SHA-256 hex");
    assertDiscoverText(finding.title, WORKFLOW_DISCOVER_TEXT_FIELDS.title, "a finding's title");
    assertDiscoverText(finding.you, WORKFLOW_DISCOVER_TEXT_FIELDS.you, 'what a finding says you did');
    assertDiscoverText(finding.words, WORKFLOW_DISCOVER_TEXT_FIELDS.words, "a finding's words");
    if (
      !Array.isArray(finding.items) ||
      finding.items.length < WORKFLOW_DISCOVER_LIMITS.minFindingItems ||
      finding.items.length > WORKFLOW_DISCOVER_LIMITS.maxFindingItems ||
      finding.items.some(
        (id) => typeof id !== 'string' || !(WORKFLOW_DISCOVER_ITEM_ID.test(id) || WORKFLOW_DISCOVER_FACT_ID.test(id)),
      ) ||
      new Set(finding.items).size !== finding.items.length
    )
      throw new TypeError('a finding is 3 to 50 distinct item or fact ids');
    for (const id of finding.items as string[]) {
      if (evidence.has(id)) throw new TypeError('an item or fact is in one finding only');
      evidence.add(id);
    }
    if (finding.items.length > before) throw new TypeError('findings come most items first');
    before = finding.items.length;
    if (
      !Array.isArray(finding.from) ||
      finding.from.length > WORKFLOW_DISCOVER_LIMITS.maxFindingFrom ||
      finding.from.some((id) => typeof id !== 'string' || !WORKFLOW_DISCOVER_AUTHOR_ID.test(id)) ||
      new Set(finding.from).size !== finding.from.length
    )
      throw new TypeError('a finding comes from at most 10 distinct author ids');
    if (
      !Array.isArray(finding.steps) ||
      finding.steps.length < WORKFLOW_DISCOVER_LIMITS.minSteps ||
      finding.steps.length > WORKFLOW_DISCOVER_LIMITS.maxSteps ||
      finding.steps.some((step) => !(WORKFLOW_DISCOVER_STEPS as readonly unknown[]).includes(step))
    )
      throw new TypeError("a finding's steps are 1 to 6 of the closed eight");
    if (typeof finding.timed !== 'boolean') throw new TypeError('a finding says whether it is timed');
    if (finding.covers !== null) assertText(finding.covers, 'the workflow a finding covers');
    if (finding.kept !== null) {
      assertClosedRecord(finding.kept, ['id', 'again'], 'where a finding is kept');
      if (typeof finding.kept.id !== 'string' || !KEPT_FINDING_ID.test(finding.kept.id))
        throw new TypeError('a kept finding is named by its fnd_ id');
      if (typeof finding.kept.again !== 'boolean')
        throw new TypeError('a kept finding says whether it was found again');
    }
  }
}

/** A write-up's count (discover hand-over design §4): made by the event service, `n` of `of` messages or sessions. */
function assertWriteupCount(value: unknown): void {
  if (value === null) return;
  assertClosedRecord(value, ['n', 'of', 'kind'], "a write-up line's count");
  assertNonNegativeInteger(value.n, "a count's n");
  assertNonNegativeInteger(value.of, "a count's of");
  if ((value.n as number) > (value.of as number)) throw new TypeError('a count is at most what was sent');
  if (value.kind !== 'messages' && value.kind !== 'sessions')
    throw new TypeError('a count is of messages or of sessions, never both');
}

/**
 * The write-up's result (discover hand-over design §4): seven parts, each its lines within the part's bounds — every
 * text enveloped as a `writeup-line`, every count null or the event service's, a `needs` line one of the six needs —
 * and at most 50 examples, each a distinct `i…` id, whether the person acted, and a `did` enveloped or null, at most
 * twelve of them; `newest` null or how many messages were asked the second time; on an Analyse choice. Or no account,
 * or a closed failure.
 */
function assertWorkflowWriteupResult(value: unknown): void {
  if (!isRecord(value)) throw new TypeError('a write-up result must be a closed object');
  if (value.kind === 'no-account') {
    assertClosedRecord(value, ['kind'], 'a write-up result with no account');
    return;
  }
  if (value.kind === 'failed') {
    assertClosedRecord(value, ['kind', 'code'], 'a failed write-up');
    if (!(WORKFLOW_DISCOVER_FAILURES as readonly unknown[]).includes(value.code))
      throw new TypeError('a failed write-up says why in a closed word');
    return;
  }
  assertClosedRecord(value, ['kind', 'provider', 'writeup'], 'a write-up result');
  if (value.kind !== 'writeup') throw new TypeError('a write-up result is a write-up, no account, or failed');
  if (!isAnalyseChoice(value.provider)) throw new TypeError('a write-up ran on one of Analyse’s choices');
  assertWriteup(value.writeup);
}

/** A write-up's seven parts, examples and `newest`, every text enveloped and every count the event service's own. */
function assertWriteup(writeup: unknown): void {
  assertClosedRecord(writeup, ['parts', 'examples', 'newest'], 'a write-up');
  assertClosedRecord(writeup.parts, [...WRITEUP_PARTS], "a write-up's parts");
  const parts = writeup.parts as Record<string, unknown>;
  for (const part of WRITEUP_PARTS) {
    const lines = parts[part];
    const { fewest, most } = WRITEUP_PART_LINES[part];
    if (!Array.isArray(lines) || lines.length < fewest || lines.length > most)
      throw new TypeError(`a write-up's ${part} is ${fewest} to ${most} lines`);
    for (const line of lines) {
      assertClosedRecord(line, part === 'needs' ? ['text', 'count', 'need'] : ['text', 'count'], 'a write-up line');
      assertDiscoverText(line.text, WRITEUP_TEXT_FIELDS.line, "a write-up line's text");
      assertWriteupCount(line.count);
      if (part === 'needs' && !(WRITEUP_NEED_KINDS as readonly unknown[]).includes(line.need))
        throw new TypeError('a needs line says what it would need in one of six words');
    }
  }
  if (!Array.isArray(writeup.examples) || writeup.examples.length > WRITEUP_ITEMS_MOST)
    throw new TypeError(`a write-up has at most ${WRITEUP_ITEMS_MOST} examples`);
  const seen = new Set<string>();
  let dids = 0;
  for (const example of writeup.examples) {
    assertClosedRecord(example, ['id', 'acted', 'did'], 'a write-up example');
    if (typeof example.id !== 'string' || !WORKFLOW_DISCOVER_ITEM_ID.test(example.id) || seen.has(example.id))
      throw new TypeError("an example is one of the request's items, once");
    seen.add(example.id);
    if (typeof example.acted !== 'boolean') throw new TypeError('an example says whether the person acted');
    if (example.did !== null) {
      assertDiscoverText(example.did, WRITEUP_TEXT_FIELDS.did, 'what the person did differently');
      dids += 1;
    }
  }
  if (dids > WRITEUP_DIDS_MOST) throw new TypeError(`at most ${WRITEUP_DIDS_MOST} examples say what was different`);
  if (writeup.newest !== null) {
    assertNonNegativeInteger(writeup.newest, 'how many messages the write-up used');
    if ((writeup.newest as number) > WRITEUP_ITEMS_MOST)
      throw new TypeError(`a write-up uses at most ${WRITEUP_ITEMS_MOST} messages`);
  }
}

const KEPT_ROW_FIELDS = [
  'id',
  'title',
  'source',
  'place',
  'count',
  'last',
  'firstFoundAt',
  'foundAt',
  'mark',
  'made',
] as const;

/** A kept finding's id: `fnd_` and 16 hex. */
function assertKeptFindingId(value: unknown, name: string): void {
  if (typeof value !== 'string' || !KEPT_FINDING_ID.test(value)) throw new TypeError(`${name} is a fnd_ id`);
}

/**
 * One kept finding's row (kept findings design §11): its id, its title and place enveloped, its source, how many
 * distinct messages and acts (at most 2,000), the newest one's time, when first and last found, its mark and the
 * workflow made from it.
 */
function assertKeptFindingRow(value: unknown, extra: readonly string[] = []): asserts value is Record<string, unknown> {
  assertClosedRecord(value, [...KEPT_ROW_FIELDS, ...extra], 'a kept finding');
  assertKeptFindingId(value.id, "a kept finding's id");
  assertDiscoverText(value.title, WORKFLOW_DISCOVER_TEXT_FIELDS.title, "a kept finding's title");
  if (!['slack', 'mail', 'sessions'].includes(value.source as string))
    throw new TypeError('a kept finding came from Slack, mail or sessions');
  assertDiscoverText(value.place, KEPT_TEXT_FIELDS.place, "a kept finding's place");
  assertNonNegativeInteger(value.count, 'how many messages a kept finding was seen in');
  if ((value.count as number) > KEPT_LIMITS.itemKeys)
    throw new TypeError(`a kept finding counts at most ${KEPT_LIMITS.itemKeys}`);
  assertNullable(value.last, assertIsoTime, "a kept finding's newest message");
  assertIsoTime(value.firstFoundAt, 'when a finding was first found');
  assertIsoTime(value.foundAt, 'when a finding was last found');
  if (value.mark !== null && value.mark !== 'new' && value.mark !== 'again')
    throw new TypeError("a kept finding's mark is new, again or none");
  assertNullable(value.made, assertText, 'the workflow made from a finding');
}

/** One example of a kept finding (design §8): its channel, account and ref, and every text enveloped. */
function assertKeptExample(value: unknown): void {
  assertClosedRecord(value, ['channel', 'account', 'ref', 'place', 'author', 'at', 'answered', 'did'], 'an example');
  if (value.channel !== 'slack' && value.channel !== 'mail') throw new TypeError('an example is from Slack or mail');
  assertText(value.account, "an example's account");
  assertClosedRecord(value.ref, ['sourceId', 'userId', 'files'], "an example's ref");
  const ref = value.ref;
  if (typeof ref.sourceId !== 'string' || ref.sourceId.length === 0 || [...ref.sourceId].length > 200)
    throw new TypeError("an example's message id is 1 to 200 characters");
  assertNullable(ref.userId, assertText, "an example's author id");
  if (!Array.isArray(ref.files) || ref.files.length > 10) throw new TypeError('an example names at most 10 files');
  for (const file of ref.files) assertDiscoverText(file, KEPT_TEXT_FIELDS.file, "an example's file");
  assertDiscoverText(value.place, KEPT_TEXT_FIELDS.place, "an example's place");
  if (value.author !== null) assertDiscoverText(value.author, KEPT_TEXT_FIELDS.author, "an example's author");
  assertIsoTime(value.at, "an example's time");
  if (value.answered !== null)
    assertDiscoverText(value.answered, KEPT_TEXT_FIELDS.answered, 'what an example answered');
  assertDiscoverText(value.did, KEPT_TEXT_FIELDS.did, 'what the person did');
}

/** `workflow findings list` (design §11): every kept finding not removed, by its row. */
function assertKeptFindingsList(value: unknown): void {
  assertClosedRecord(value, ['kind', 'findings'], 'a findings list');
  if (value.kind !== 'findings') throw new TypeError('a findings list is findings');
  if (!Array.isArray(value.findings)) throw new TypeError('a findings list is a list of kept findings');
  const seen = new Set<unknown>();
  for (const row of value.findings) {
    assertKeptFindingRow(row);
    if (seen.has(row.id)) throw new TypeError('a kept finding is listed once');
    seen.add(row.id);
  }
}

/** `workflow finding show` (design §8): the finding with its texts, steps, authors, provider, write-up and examples. */
function assertKeptFindingShow(value: unknown): void {
  if (isRecord(value) && value.kind === 'missing') {
    assertClosedRecord(value, ['kind'], 'a missing finding');
    return;
  }
  assertClosedRecord(value, ['kind', 'finding'], 'a finding shown');
  if (value.kind !== 'finding') throw new TypeError('a finding shown is a finding, or missing');
  const finding = value.finding;
  assertKeptFindingRow(finding, ['you', 'words', 'steps', 'from', 'provider', 'writeup', 'examples']);
  assertDiscoverText(finding.you, WORKFLOW_DISCOVER_TEXT_FIELDS.you, 'what a kept finding says you did');
  assertDiscoverText(finding.words, WORKFLOW_DISCOVER_TEXT_FIELDS.words, "a kept finding's words");
  if (
    !Array.isArray(finding.steps) ||
    finding.steps.length < WORKFLOW_DISCOVER_LIMITS.minSteps ||
    finding.steps.length > WORKFLOW_DISCOVER_LIMITS.maxSteps ||
    finding.steps.some((step) => !(WORKFLOW_DISCOVER_STEPS as readonly unknown[]).includes(step))
  )
    throw new TypeError("a kept finding's steps are 1 to 6 of the closed eight");
  if (!Array.isArray(finding.from) || finding.from.length > WORKFLOW_DISCOVER_LIMITS.maxFindingFrom)
    throw new TypeError('a kept finding comes from at most 10 people');
  for (const author of finding.from) {
    assertClosedRecord(author, ['name', 'bot'], 'who a kept finding came from');
    assertDiscoverText(author.name, KEPT_TEXT_FIELDS.from, 'a name a kept finding came from');
    if (typeof author.bot !== 'boolean') throw new TypeError('who a finding came from says whether a bot');
  }
  if (finding.provider !== null && !isAnalyseChoice(finding.provider))
    throw new TypeError('a kept finding was found on one of Analyse’s choices');
  if (finding.writeup !== null) assertWriteup(finding.writeup);
  if (!Array.isArray(finding.examples) || finding.examples.length > KEPT_LIMITS.itemsPerFinding)
    throw new TypeError(`a kept finding has at most ${KEPT_LIMITS.itemsPerFinding} examples`);
  for (const example of finding.examples) assertKeptExample(example);
}

/** Remove, restore and made (design §6, §9): done, with whether anything changed, or missing. */
function assertKeptFindingChange(value: unknown): void {
  if (isRecord(value) && value.kind === 'missing') {
    assertClosedRecord(value, ['kind'], 'a missing finding');
    return;
  }
  assertClosedRecord(value, ['kind', 'id', 'changed'], 'a finding changed');
  if (value.kind !== 'done') throw new TypeError('a finding changed is done, or missing');
  assertKeptFindingId(value.id, "a changed finding's id");
  if (typeof value.changed !== 'boolean') throw new TypeError('a finding changed says whether anything did');
}

/** `workflow find` (design §7): meaning or words, why words only, and each group's ids closest first, near or null. */
function assertWorkflowFind(value: unknown): void {
  assertClosedRecord(value, ['kind', 'mode', 'note', 'workflows', 'findings'], 'a find');
  if (value.kind !== 'found') throw new TypeError('a find is found');
  if (value.mode !== 'meaning' && value.mode !== 'words') throw new TypeError('a find is by meaning or words');
  if (value.note !== null && !['no-model', 'not-local', 'not-running'].includes(value.note as string))
    throw new TypeError('a find says why it matched words only in a closed word');
  if (value.mode === 'meaning' && value.note !== null) throw new TypeError('a find by meaning has no note');
  for (const group of ['workflows', 'findings'] as const) {
    const hits = value[group];
    if (!Array.isArray(hits)) throw new TypeError(`a find's ${group} are a list`);
    let before = Number.POSITIVE_INFINITY;
    for (const hit of hits) {
      assertClosedRecord(hit, ['id', 'near'], 'a find hit');
      if (group === 'findings') assertKeptFindingId(hit.id, 'a found finding');
      else assertText(hit.id, 'a found workflow');
      if (value.mode === 'words') {
        if (hit.near !== null) throw new TypeError('a find by words says no nearness');
      } else {
        if (typeof hit.near !== 'number' || !Number.isFinite(hit.near) || hit.near < -1 || hit.near > 1)
          throw new TypeError('a find by meaning says how near, as a cosine');
        if (hit.near > before) throw new TypeError('a find by meaning lists the nearest first');
        before = hit.near;
      }
    }
  }
}

const NATIVE_SESSION_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const NATIVE_RUN_ID = /^wfr_[0-9a-hjkmnp-tv-z]{26}$/u;
const NATIVE_STEP_ID = /^[a-z][a-z0-9-]{0,31}$/u;
/** A closed reason a session or turn ended or was refused with (§7.10): an upper-case word. */
const NATIVE_REASON = /^[A-Z][A-Z0-9_]{1,63}$/u;
const NATIVE_TOOL = /^[A-Za-z0-9_.:-]{1,128}$/u;
const NATIVE_WORKTREE_KINDS: readonly string[] = Object.freeze(['detached', 'branch']);
const NATIVE_MODES: readonly string[] = Object.freeze(['plan', 'manual', 'acceptEdits']);
const NATIVE_STATES: readonly string[] = Object.freeze(['recording', 'ready', 'handed-over', 'ended', 'refused']);
const NATIVE_TURN_STATES: readonly string[] = Object.freeze(['waiting', 'running', 'ended']);
const NATIVE_TURN_OUTCOMES: readonly string[] = Object.freeze(['completed', 'failed', 'stopped']);
const NATIVE_REPORTED: readonly string[] = Object.freeze(['done', 'needs-the-person', 'not-mine', 'blocked']);
const NATIVE_CHANGES: readonly string[] = Object.freeze(['made', 'changed', 'removed']);
const NATIVE_CHANGED_KINDS: readonly string[] = Object.freeze(['guarded', 'runs', 'ci', 'other']);

/** Checks a value a started session's answer may leave null. */
function unlessNull(value: unknown, check: (present: unknown) => void): void {
  if (value !== null) check(value);
}

function assertNativeWord(value: unknown, words: readonly string[], name: string): void {
  if (typeof value !== 'string' || !words.includes(value)) throw new TypeError(`${name} is a closed word`);
}

function assertNativeReason(value: unknown, name: string): void {
  if (typeof value !== 'string' || !NATIVE_REASON.test(value)) throw new TypeError(`${name} is a closed reason`);
}

/**
 * A started session's record as the person's commands show it (§10): ids, closed words, counts; never the sender. What
 * its last turn that ran reported and was refused, and whether a summary of it is held (§9.3), came later: the event
 * service always says them, and a record without them is still one.
 */
function assertNativeSessionShown(value: unknown): void {
  const later = ['lastReported', 'lastRefused', 'summaryHeld', 'heldRuns'].filter(
    (key) => isRecord(value) && Object.hasOwn(value, key),
  );
  assertClosedRecord(
    value,
    [
      'id',
      'workflow',
      'version',
      'run',
      'workspace',
      'project',
      'worktree',
      'worktreeKind',
      'mode',
      'state',
      'reason',
      'senderVerified',
      'turns',
      'running',
      'lastOutcome',
      'handedOver',
      // How many turns wait and when the running one began (§9.4): this release says both; one from before, neither.
      ...(isRecord(value) && (Object.hasOwn(value, 'waiting') || Object.hasOwn(value, 'turnStartedAt'))
        ? ['waiting', 'turnStartedAt']
        : []),
      ...later,
    ],
    'a started session',
  );
  if (Object.hasOwn(value, 'waiting')) {
    assertNonNegativeInteger(value.waiting, "a started session's waiting turns");
    unlessNull(value.turnStartedAt, (at) => assertIsoTime(at, "a started session's running turn's start"));
  }
  if (typeof value.id !== 'string' || !NATIVE_SESSION_UUID.test(value.id))
    throw new TypeError('a started session is named by its UUID');
  assertText(value.workflow, "a started session's workflow");
  assertPositiveInteger(value.version, "a started session's workflow version");
  // A session a rule's session target started outside a flow (native sessions design 2026-11-21 §5.1) has no run.
  if (value.run !== null && (typeof value.run !== 'string' || !NATIVE_RUN_ID.test(value.run)))
    throw new TypeError('a started session names its run by its wfr_ id, or null when no run started it');
  if (typeof value.workspace !== 'string' || value.workspace.length === 0 || value.workspace.length > 64)
    throw new TypeError("a started session's workspace is a word");
  assertText(value.project, "a started session's project");
  if (typeof value.worktree !== 'string' || !value.worktree.startsWith('/'))
    throw new TypeError("a started session's worktree is absolute");
  assertNativeWord(value.worktreeKind, NATIVE_WORKTREE_KINDS, "a started session's worktree kind");
  assertNativeWord(value.mode, NATIVE_MODES, "a started session's mode");
  assertNativeWord(value.state, NATIVE_STATES, "a started session's state");
  unlessNull(value.reason, (reason) => assertNativeReason(reason, "a started session's reason"));
  for (const flag of ['senderVerified', 'running', 'handedOver'] as const)
    if (typeof value[flag] !== 'boolean') throw new TypeError(`a started session's ${flag} is true or false`);
  assertNonNegativeInteger(value.turns, "a started session's turns");
  if (Object.hasOwn(value, 'lastReported'))
    unlessNull(value.lastReported, (reported) =>
      assertNativeWord(reported, NATIVE_REPORTED, "a started session's last reported word"),
    );
  if (Object.hasOwn(value, 'lastRefused'))
    assertNonNegativeInteger(value.lastRefused, "how many uses a started session's last turn was refused");
  if (Object.hasOwn(value, 'summaryHeld') && typeof value.summaryHeld !== 'boolean')
    throw new TypeError("a started session's summaryHeld is true or false");
  // The runs whose summary of it waits for the person (§5.3): wfr_ ids, each once, a few at most.
  if (Object.hasOwn(value, 'heldRuns')) {
    const runs = value.heldRuns;
    if (
      !Array.isArray(runs) ||
      runs.length > NATIVE_HELD_MAX ||
      new Set(runs).size !== runs.length ||
      runs.some((run) => typeof run !== 'string' || !NATIVE_RUN_ID.test(run))
    )
      throw new TypeError(`a started session names at most ${NATIVE_HELD_MAX} runs that hold a summary, each once`);
  }
  unlessNull(value.lastOutcome, (outcome) => {
    if (!NATIVE_TURN_OUTCOMES.includes(outcome as string))
      assertNativeReason(outcome, "a started session's last outcome");
  });
}

/** A turn as `session show` shows a started session's: content-free, its times ISO. */
function assertNativeTurnShown(value: unknown): void {
  assertClosedRecord(
    value,
    [
      'id',
      'run',
      'step',
      'state',
      'outcome',
      'reason',
      'reported',
      'changedCount',
      'refusedCount',
      'startedAt',
      'endedAt',
    ],
    "a started session's turn",
  );
  assertText(value.id, "a turn's delivery id");
  // A turn of a session a rule's session target started outside a flow has neither, and says null for both.
  if (value.run === null || value.step === null) {
    if (value.run !== null || value.step !== null) throw new TypeError('a turn has a run and a step, or neither');
  } else {
    if (typeof value.run !== 'string' || !NATIVE_RUN_ID.test(value.run))
      throw new TypeError('a turn names its run by its wfr_ id');
    if (typeof value.step !== 'string' || !NATIVE_STEP_ID.test(value.step))
      throw new TypeError('a turn names its step by its id');
  }
  assertNativeWord(value.state, NATIVE_TURN_STATES, "a turn's state");
  unlessNull(value.outcome, (outcome) => assertNativeWord(outcome, NATIVE_TURN_OUTCOMES, "a turn's outcome"));
  unlessNull(value.reason, (reason) => assertNativeReason(reason, "a turn's reason"));
  unlessNull(value.reported, (reported) => assertNativeWord(reported, NATIVE_REPORTED, "a turn's reported word"));
  assertNonNegativeInteger(value.changedCount, 'how many files a turn changed');
  assertNonNegativeInteger(value.refusedCount, 'how many uses a turn was refused');
  for (const field of ['startedAt', 'endedAt'] as const)
    unlessNull(value[field], (at) => assertIsoTime(at, `a turn's ${field}`));
}

/**
 * What `native-session` answers (§10), by its action: a list, one session's record, a stop, a hand-over, a held
 * summary's answer, or the switch and the limits. Every path a session chose is enveloped; nothing names the sender.
 */
function assertNativeSessionResult(value: unknown): void {
  if (!isRecord(value)) throw new TypeError('a native-session result must be a closed object');
  if (Object.hasOwn(value, 'sessions')) {
    assertClosedRecord(value, ['sessions', 'more'], 'a list of started sessions');
    if (!Array.isArray(value.sessions) || value.sessions.length > NATIVE_LIST_MAX)
      throw new TypeError(`a list of started sessions holds at most ${NATIVE_LIST_MAX}`);
    for (const session of value.sessions) assertNativeSessionShown(session);
    if (typeof value.more !== 'boolean') throw new TypeError('a list of started sessions says whether there are more');
    return;
  }
  if (Object.hasOwn(value, 'turns')) {
    // Its summary, its transcript's tail (§10) and its held summaries (§5.3) came later: the event service always says
    // them.
    const later = ['summary', 'transcript', 'held'].filter((key) => Object.hasOwn(value, key));
    assertClosedRecord(value, ['session', 'turns', 'changed', 'refused', ...later], "a started session's record");
    assertNativeSessionShown(value.session);
    if (!Array.isArray(value.turns) || value.turns.length > NATIVE_SHOW_TURNS_MAX)
      throw new TypeError(`a started session shows at most ${NATIVE_SHOW_TURNS_MAX} turns`);
    for (const turn of value.turns) assertNativeTurnShown(turn);
    if (!Array.isArray(value.changed) || value.changed.length > NATIVE_SHOW_CHANGED_MAX)
      throw new TypeError(`a turn shows at most ${NATIVE_SHOW_CHANGED_MAX} changed files`);
    for (const file of value.changed) {
      assertClosedRecord(file, ['path', 'change', 'kind'], 'a changed file');
      unlessNull(file.path, (path) => assertSessionEnvelope(path, "a changed file's path"));
      assertNativeWord(file.change, NATIVE_CHANGES, "a file's change");
      assertNativeWord(file.kind, NATIVE_CHANGED_KINDS, "a changed file's kind");
    }
    if (!Array.isArray(value.refused) || value.refused.length > NATIVE_SHOW_REFUSED_MAX)
      throw new TypeError(`a turn shows at most ${NATIVE_SHOW_REFUSED_MAX} refused uses`);
    for (const use of value.refused) {
      assertClosedRecord(use, ['tool', 'path'], 'a refused use');
      if (typeof use.tool !== 'string' || !NATIVE_TOOL.test(use.tool))
        throw new TypeError("a refused use's tool is a tool's name");
      unlessNull(use.path, (path) => assertSessionEnvelope(path, "a refused use's path"));
    }
    if (Object.hasOwn(value, 'summary'))
      unlessNull(value.summary, (summary) => assertSessionEnvelope(summary, "a started session's summary"));
    if (Object.hasOwn(value, 'held')) {
      // Each summary held for the person, by its run and step, with the text that step would send, enveloped.
      if (!Array.isArray(value.held) || value.held.length > NATIVE_SHOW_HELD_MAX)
        throw new TypeError(`a started session shows at most ${NATIVE_SHOW_HELD_MAX} held summaries`);
      for (const hold of value.held) {
        assertClosedRecord(hold, ['run', 'step', 'summary'], 'a held summary');
        if (typeof hold.run !== 'string' || !NATIVE_RUN_ID.test(hold.run))
          throw new TypeError('a held summary names its run by its wfr_ id');
        if (typeof hold.step !== 'string' || !NATIVE_STEP_ID.test(hold.step))
          throw new TypeError('a held summary names its step by its id');
        unlessNull(hold.summary, (summary) => assertSessionEnvelope(summary, "a held summary's text"));
      }
    }
    if (!Object.hasOwn(value, 'transcript')) return;
    // Its transcript's tail (§10), as `activity transcript` reads one: lines, or why there are none.
    const transcript = value.transcript;
    assertClosedRecord(transcript, ['found', 'reason', 'lines', 'partial', 'lastAt'], "a started session's transcript");
    if (typeof transcript.found !== 'boolean') throw new TypeError('a transcript says whether it was found');
    if (
      transcript.found
        ? transcript.reason !== null
        : !['NO_TRANSCRIPT', 'REFUSED'].includes(transcript.reason as string)
    )
      throw new TypeError('a transcript not read says why, in a closed word, and one read says nothing');
    if (!Array.isArray(transcript.lines) || transcript.lines.length > SESSION_LINES_MAX)
      throw new TypeError(`a transcript's tail holds at most ${SESSION_LINES_MAX} lines`);
    for (const line of transcript.lines) assertSessionLine(line);
    if (typeof transcript.partial !== 'boolean')
      throw new TypeError("a transcript's lines say whether they are partial");
    unlessNull(transcript.lastAt, (at) => assertIsoTime(at, "a transcript's newest record"));
    return;
  }
  const session = () => {
    if (typeof value.session !== 'string' || !NATIVE_SESSION_UUID.test(value.session))
      throw new TypeError('a started session is named by its UUID');
  };
  if (Object.hasOwn(value, 'stopped')) {
    assertClosedRecord(value, ['session', 'stopped'], 'a stop');
    session();
    if (typeof value.stopped !== 'boolean') throw new TypeError('a stop says whether a turn was stopped');
    return;
  }
  if (Object.hasOwn(value, 'handedOver') && value.handedOver === false) {
    // A hand-over checked (§6.1): what it would open, with nothing handed over, so always a program to open it with.
    assertClosedRecord(value, ['session', 'handedOver', 'worktree', 'program'], 'a hand-over checked');
    session();
    if (typeof value.worktree !== 'string' || !value.worktree.startsWith('/'))
      throw new TypeError("a hand-over's worktree is absolute");
    if (typeof value.program !== 'string' || !value.program.startsWith('/'))
      throw new TypeError("a hand-over checked names its program's absolute path");
    return;
  }
  if (Object.hasOwn(value, 'handedOver')) {
    assertClosedRecord(value, ['session', 'handedOver', 'worktree', 'program', 'waitingForYou'], 'a hand-over');
    session();
    if (value.handedOver !== true) throw new TypeError('a hand-over answers only once it is handed over');
    if (typeof value.worktree !== 'string' || !value.worktree.startsWith('/'))
      throw new TypeError("a hand-over's worktree is absolute");
    unlessNull(value.program, (program) => {
      if (typeof program !== 'string' || !program.startsWith('/'))
        throw new TypeError("a hand-over's program is an absolute path");
    });
    assertNonNegativeInteger(value.waitingForYou, 'how many items a hand-over left for the person');
    return;
  }
  if (Object.hasOwn(value, 'settled')) {
    assertClosedRecord(value, ['run', 'step', 'settled'], "a held summary's answer");
    if (typeof value.run !== 'string' || !NATIVE_RUN_ID.test(value.run))
      throw new TypeError('a held summary names its run by its wfr_ id');
    if (typeof value.step !== 'string' || !NATIVE_STEP_ID.test(value.step))
      throw new TypeError('a held summary names its step by its id');
    if (typeof value.settled !== 'boolean') throw new TypeError("a held summary's answer says whether it settled one");
    return;
  }
  assertNativeSettingsResult(value);
}

/** The switch and the limits, as `integration set agent-sessions` answers them and `integration show` says them. */
function assertNativeSettingsResult(value: unknown): void {
  assertClosedRecord(value, ['startSessions', 'limits'], "started sessions' settings");
  if (value.startSessions !== 'on' && value.startSessions !== 'off') throw new TypeError('Start sessions is on or off');
  assertClosedRecord(value.limits, Object.keys(NATIVE_LIMIT_RANGES), "started sessions' limits");
  for (const [name, [low, high]] of Object.entries(NATIVE_LIMIT_RANGES)) {
    const limit = value.limits[name];
    if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < low || limit > high)
      throw new TypeError(`${name} is a whole number from ${low} to ${high}`);
  }
}

function assertB3OrdinaryControlResultV1(operation: B3DesktopControlOperation, value: unknown): void {
  if (B3_ORDINARY_RESULT_ARRAY_OPERATIONS.has(operation)) {
    if (Array.isArray(value) && value.every(isJsonValue)) return;
    throw new TypeError(`a ${operation} result must be a JSON array`);
  }
  const fields = B3_ORDINARY_RESULT_FIELDS[operation];
  if (fields === undefined) throw new TypeError(`a ${operation} result has no ordinary result grammar`);
  if (operation === 'enable-all' || operation === 'rule-enable' || operation === 'subscriber-enable') {
    if (!isRecord(value)) throw new TypeError(`a ${operation} result must be a closed object`);
    assertB3PreparedActivation(value, operation);
    return;
  }
  // Removing Linear's key also counts the connections that keep one of their own (keys review, finding 7).
  if (operation === 'provider-key-remove' && isRecord(value) && 'connectionsWithKey' in value) {
    const { connectionsWithKey, ...receipt } = value;
    if (receipt.provider !== 'linear') throw new TypeError('only removing Linear’s key counts the connections');
    assertNonNegativeInteger(connectionsWithKey, 'a count of Linear connections that keep a key');
    assertB3OrdinaryControlResultV1(operation, receipt);
    return;
  }
  // Whose key a Linear connection holds is optional, and only ever the person's (design 2026-11-10-account-names §3).
  if (
    LINEAR_VIEWER_RESULTS.has(operation) &&
    isRecord(value) &&
    (Object.hasOwn(value, 'viewer') || Object.hasOwn(value, 'me'))
  ) {
    const { viewer, me, ...rest } = value;
    if (viewer !== undefined) assertLinearViewer({ viewer });
    if (me !== undefined) assertLinearAuth({ auth: rest.auth, authState: rest.authState, me });
    assertB3OrdinaryControlResultV1(operation, rest);
    return;
  }
  if ((operation === 'rule-create' || operation === 'rule-update') && isRecord(value) && 'tightening' in value) {
    const { tightening, ...version } = value;
    assertTighteningPreview(tightening);
    assertB3OrdinaryControlResultV1(operation, version);
    return;
  }
  // A project shown or listed carries the sessions working in it, which add and update do not: its own closed check.
  if (
    operation === 'project-show' ||
    operation === 'project-add' ||
    operation === 'project-update' ||
    operation === 'project-move'
  ) {
    assertProject(value);
    return;
  }
  if (operation === 'integration-show' && isRecord(value)) {
    if (value.integration === 'agent-sessions') assertAgentSessionsIntegration(value);
    else assertIntegrationShow(value);
    return;
  }
  // People match's answer is one of three closed shapes, by its kind.
  if (operation === 'people-match') {
    assertPeopleMatchResult(value);
    return;
  }
  // Discover workflows' answer is one of three closed shapes, by its kind.
  if (operation === 'workflow-discover') {
    assertWorkflowDiscoverResult(value);
    return;
  }
  // The write-up's answer is one of three closed shapes, by its kind.
  if (operation === 'workflow-discover-writeup') {
    assertWorkflowWriteupResult(value);
    return;
  }
  // Kept findings (kept findings design §6–§9): each wire's closed shapes.
  if (operation === 'workflow-findings-list') {
    assertKeptFindingsList(value);
    return;
  }
  if (operation === 'workflow-finding-show') {
    assertKeptFindingShow(value);
    return;
  }
  if (operation === 'workflow-finding-writeup') {
    if (isRecord(value) && value.kind === 'missing') assertClosedRecord(value, ['kind'], 'a missing finding');
    else assertWorkflowWriteupResult(value);
    return;
  }
  if (
    operation === 'workflow-finding-remove' ||
    operation === 'workflow-finding-restore' ||
    operation === 'workflow-finding-made'
  ) {
    assertKeptFindingChange(value);
    return;
  }
  if (operation === 'workflow-find') {
    assertWorkflowFind(value);
    return;
  }
  // A started session's command answers one of six closed shapes, by its action.
  if (operation === 'native-session') {
    assertNativeSessionResult(value);
    return;
  }
  // A folder's state is one of a closed few, each with its own fields.
  if (operation === 'project-folder') {
    const known = isRecord(value) ? PROJECT_FOLDER_STATE_FIELDS[value.state as string] : undefined;
    if (known === undefined) throw new TypeError('a project folder result says what the folder is');
    // `heldBy: 'home'` (review of 03543e7ba, 2): a project at the home folder groups it; only beside a folder's own state.
    const held =
      isRecord(value) && Object.hasOwn(value, 'heldBy') && HELD_BY_HOME_STATES.includes(value.state as string);
    assertClosedRecord(value, held ? [...known, 'heldBy'] : known, 'a project folder result');
    if (held && value.heldBy !== 'home')
      throw new TypeError('a project folder is held by the home project, or not said');
    return;
  }
  if ((operation === 'ruleTest' || operation === 'ruleTestRetained') && isRecord(value) && 'path' in value) {
    assertFlowTestResult(value, operation);
    return;
  }
  assertClosedRecord(value, fields, `a ${operation} result`);
  switch (operation) {
    case 'status': {
      if (!B3_OWNER_STATES.includes(value.owner as B3OwnerState))
        throw new TypeError('a status result has an unknown owner state');
      if (typeof value.enabled !== 'boolean' || typeof value.paused !== 'boolean')
        throw new TypeError('a status result needs lifecycle booleans');
      assertNonNegativeInteger(value.switchGeneration, 'a status switch generation');
      if (!Array.isArray(value.activationIntents)) throw new TypeError('a status result needs activation summaries');
      for (const intent of value.activationIntents) {
        assertClosedRecord(intent, ['status', 'failureCode', 'count'], 'an activation intent summary');
        if (!B3_ACTIVATION_STATUSES.includes(intent.status as B3ActivationStatus))
          throw new TypeError('an activation intent summary has an unknown status');
        if (
          intent.failureCode !== null &&
          !B3_ACTIVATION_FAILURE_CODES.includes(intent.failureCode as B3ActivationFailureCode)
        )
          throw new TypeError('an activation intent summary has an unknown failure code');
        assertNonNegativeInteger(intent.count, 'an activation intent summary count');
      }
      return;
    }
    case 'rule-create':
    case 'rule-update':
      assertB3PendingVersion(value, 'rule');
      return;
    case 'target-add':
    case 'target-update':
      assertB3PendingVersion(value, 'target');
      return;
    case 'addSubscriber':
    case 'updateSubscriber':
      assertB3PendingVersion(value, 'subscriber');
      return;
    case 'rule-remove':
    case 'rule-disable':
      assertText(value.ruleId, `a ${operation} workflow id`);
      if (value.disabled !== true) throw new TypeError(`a ${operation} result must disable the workflow`);
      return;
    case 'approve':
      assertText(value.intentId, 'an approval intent id');
      if (value.status !== 'completed') throw new TypeError('an approve result must be completed');
      assertText(value.usedAt, 'an approval completion timestamp');
      return;
    case 'ruleTest':
    case 'ruleTestRetained':
      if (value.agentic !== 'not-evaluated' || !B3_RULE_TEST_OUTCOMES.includes(value.outcome as B3RuleTestOutcome))
        throw new TypeError(`a ${operation} result has an unknown workflow-test outcome`);
      assertText(value.rendered, `a ${operation} rendered result`);
      return;
    case 'targetTest':
      assertPositiveInteger(value.attempts, 'a target-test attempt count');
      assertText(value.targetId, 'a target-test target id');
      assertPositiveInteger(value.targetVersion, 'a target-test target version');
      return;
    case 'targetResume':
      assertText(value.id, 'a target-resume reset id');
      assertPositiveInteger(value.resetEpoch, 'a target-resume reset epoch');
      return;
    case 'retryDelivery':
      if (value.kind !== 'delivery-retried') throw new TypeError('a retryDelivery result has an unknown result kind');
      assertText(value.deliveryId, 'a retry delivery id');
      assertNonNegativeInteger(value.nextAt, 'a retry delivery next time');
      return;
    case 'dropDelivery':
      if (value.kind !== 'delivery-dropped') throw new TypeError('a dropDelivery result has an unknown result kind');
      assertText(value.deliveryId, 'a dropped delivery id');
      return;
    case 'queue-list':
    case 'queue-items': {
      if (!Array.isArray(value.items) || typeof value.more !== 'boolean')
        throw new TypeError(`a ${operation} result needs items and more`);
      for (const item of value.items)
        if (operation === 'queue-list') assertQueueItem(item, 'a queue list item');
        else assertQueueItemSummary(item, 'a queue items entry');
      return;
    }
    case 'queue-show':
      assertQueueItem(value.item, 'a queue show item');
      return;
    case 'queue-counts': {
      for (const field of ['open', 'done', 'dismissed'])
        assertNonNegativeInteger(value[field], `a queue ${field} count`);
      if (!Array.isArray(value.byRule)) throw new TypeError('a queue counts result needs its per-workflow counts');
      for (const entry of value.byRule) {
        assertClosedRecord(entry, ['ruleId', 'name', 'open'], 'a per-workflow queue count');
        assertText(entry.ruleId, 'a per-workflow queue count workflow id');
        assertText(entry.name, 'a per-workflow queue count name');
        assertNonNegativeInteger(entry.open, 'a per-workflow open count');
      }
      return;
    }
    case 'queue-done':
    case 'queue-dismiss':
    case 'queue-reopen':
      assertQueueStateChange(value, `a ${operation} result`);
      return;
    case 'queue-clear':
      assertNonNegativeInteger(value.cleared, 'a queue clear count');
      return;
    case 'lane-list': {
      if (!Array.isArray(value.lanes)) throw new TypeError('a lane list result needs its lanes');
      for (const lane of value.lanes) {
        assertClosedRecord(lane, ['name', 'rules', 'channels', 'open', 'binding'], 'a listed lane');
        if (!isLaneName(lane.name)) throw new TypeError('a listed lane has a malformed name');
        if (!Array.isArray(lane.rules)) throw new TypeError('a listed lane needs its workflows');
        for (const rule of lane.rules) {
          assertClosedRecord(rule, ['id'], 'a listed lane workflow');
          assertText(rule.id, 'a listed lane workflow id');
        }
        if (!Array.isArray(lane.channels) || lane.channels.some((channel) => !QUEUE_CHANNELS.includes(channel)))
          throw new TypeError('a listed lane has an unknown channel');
        assertNonNegativeInteger(lane.open, 'a listed lane open count');
        if (lane.binding !== null) assertLaneBinding(lane.binding, 'a listed lane binding');
      }
      return;
    }
    case 'lane-bind':
      if (!isLaneName(value.lane)) throw new TypeError('a lane bind result has a malformed lane name');
      assertLaneBinding(value.binding, 'a lane bind binding');
      return;
    case 'lane-unbind':
      if (!isLaneName(value.lane)) throw new TypeError('a lane unbind result has a malformed lane name');
      if (value.unbound !== true) throw new TypeError('a lane unbind result says it unbound');
      return;
    case 'delivery-show':
      assertDeliveryShow(value);
      return;
    case 'delivery-resend':
      if (value.kind !== 'delivery-resent') throw new TypeError('a delivery resend result has an unknown result kind');
      assertText(value.deliveryId, 'a resent delivery id');
      assertNonNegativeInteger(value.nextAt, 'a resent delivery next try');
      return;
    case 'messages-list':
      if (!Array.isArray(value.messages)) throw new TypeError('a messages list result needs its messages');
      if (value.messages.length > MESSAGES_LIST_MAX_LIMIT) throw new TypeError('a messages list page is too long');
      for (const entry of value.messages) assertMessageEntry(entry, 'a listed message');
      if (value.next !== null && !isMessagesCursor(value.next))
        throw new TypeError('a messages list result has a malformed next cursor');
      return;
    case 'message-show':
      assertMessageEntry(value.message, 'a shown message');
      return;
    case 'judge-setup':
      assertJudgeSetupResult(value);
      return;
    case 'laya-setup':
      if (value.kind !== JUDGE_KIND_LAYA || value.enabled !== true || typeof value.enabledNow !== 'boolean')
        throw new TypeError('a Laya setup result says Laya is on');
      assertText(value.destination, 'a Laya setup destination');
      if (!(PERSON_CHANGE_APPROVERS as readonly unknown[]).includes(value.approvedBy))
        throw new TypeError('a Laya setup names where the person was');
      return;
    case 'rule-approve':
      assertText(value.approvalId, 'an approved approval id');
      assertText(value.ruleId, 'an approved workflow id');
      assertPositiveInteger(value.version, 'an approved workflow version');
      if (value.approved !== true) throw new TypeError('a workflow approval says it approved');
      if (
        typeof value.approvedBy !== 'string' ||
        value.approvedBy === 'terminal' ||
        !(PERSON_CHANGE_APPROVERS as readonly string[]).includes(value.approvedBy)
      )
        throw new TypeError('a workflow approval names the app it came from');
      assertClosedRecord(value.completion, ['intentId', 'status', 'usedAt'], "a workflow approval's completion");
      assertText(value.completion.intentId, 'a completed activation');
      if (value.completion.status !== 'completed') throw new TypeError('an approved activation is completed');
      assertText(value.completion.usedAt, 'when the approval was used');
      return;
    case 'subscriber-approve':
      assertText(value.approvalId, 'an approved approval id');
      assertText(value.subscriberId, 'an approved subscriber id');
      assertPositiveInteger(value.version, 'an approved subscriber version');
      if (value.approved !== true) throw new TypeError("a subscriber's approval says it approved");
      if (
        typeof value.approvedBy !== 'string' ||
        value.approvedBy === 'terminal' ||
        !(PERSON_CHANGE_APPROVERS as readonly string[]).includes(value.approvedBy)
      )
        throw new TypeError("a subscriber's approval names the app it came from");
      assertClosedRecord(value.completion, ['intentId', 'status', 'usedAt'], "a subscriber approval's completion");
      assertText(value.completion.intentId, 'a completed activation');
      if (value.completion.status !== 'completed') throw new TypeError('an approved activation is completed');
      assertText(value.completion.usedAt, 'when the approval was used');
      return;
    case 'workflow-events-list':
      if (value.catalogueVersion !== 1 || !Array.isArray(value.schemas))
        throw new TypeError('the step event catalogue is version 1, with its schemas');
      for (const entry of value.schemas) assertWorkflowEventSchemaEntry(entry, 'a catalogue schema');
      return;
    case 'workflow-events-show': {
      const { catalogueVersion, ...entry } = value;
      if (catalogueVersion !== 1) throw new TypeError('the step event catalogue is version 1');
      assertWorkflowEventSchemaEntry(entry, 'a shown catalogue schema');
      return;
    }
    case 'enable-all-approve':
      assertText(value.approvalId, 'an approved approval id');
      if (value.approved !== true) throw new TypeError('switching on says it approved');
      if (
        typeof value.approvedBy !== 'string' ||
        value.approvedBy === 'terminal' ||
        !(PERSON_CHANGE_APPROVERS as readonly string[]).includes(value.approvedBy)
      )
        throw new TypeError('switching on names the app it came from');
      if (!Array.isArray(value.ruleVersions)) throw new TypeError('switching on lists the workflow versions it covers');
      for (const entry of value.ruleVersions) {
        assertClosedRecord(entry, ['ruleId', 'ruleVersion'], 'a workflow version switching on covers');
        assertText(entry.ruleId, 'a covered workflow id');
        assertPositiveInteger(entry.ruleVersion, 'a covered workflow version');
      }
      assertClosedRecord(value.completion, ['intentId', 'status', 'usedAt'], "switching on's completion");
      assertText(value.completion.intentId, 'a completed activation');
      if (value.completion.status !== 'completed') throw new TypeError('an approved activation is completed');
      assertText(value.completion.usedAt, 'when the approval was used');
      return;
    case 'ai-accounts-list':
      if (!Array.isArray(value.accounts)) throw new TypeError('an AI accounts list needs its accounts');
      for (const entry of value.accounts) {
        assertClosedRecord(entry, ['id', 'kind', 'hasCredential', 'in'], 'a listed AI account');
        assertText(entry.id, 'a listed AI account id');
        if (entry.kind !== 'subscription' && entry.kind !== 'key' && entry.kind !== 'local')
          throw new TypeError('a listed AI account has a closed kind');
        if (entry.hasCredential !== null && typeof entry.hasCredential !== 'boolean')
          throw new TypeError('a listed AI account says whether it has a credential, or null');
        if (entry.in !== 'all' && !(Array.isArray(entry.in) && entry.in.every((word) => typeof word === 'string')))
          throw new TypeError('a listed AI account says all, or the workspaces it is enabled in');
      }
      return;
    case 'ai-accounts-uses':
      assertText(value.account, 'the AI account asked about');
      if (!Array.isArray(value.workflows)) throw new TypeError('an AI account’s uses list its workflows');
      for (const workflow of value.workflows) {
        assertClosedRecord(workflow, ['ruleId', 'version', 'tenant', 'uses'], 'a workflow using an AI account');
        assertText(workflow.ruleId, 'the workflow using an AI account');
        if (!Array.isArray(workflow.uses)) throw new TypeError('a workflow says how it uses an AI account');
      }
      return;
    case 'tenant-adopt-plan':
      if (!Array.isArray(value.uses) || !Array.isArray(value.keys))
        throw new TypeError('an adoption plan says what is used and what has a key');
      for (const use of value.uses) {
        assertClosedRecord(use, ['id', 'in'], 'an AI account the active workflows use');
        assertText(use.id, 'an AI account the active workflows use');
        if (!Array.isArray(use.in)) throw new TypeError('an adoption plan says which workspaces use it');
      }
      return;
    case 'linear-connections-list':
      if (!Array.isArray(value.connections)) throw new TypeError('a Linear connections list needs its connections');
      for (const entry of value.connections) {
        // The person's own list alone carries the teams, and whose key it is beside them: never anyone else's.
        const persons = Object.hasOwn(entry, 'teams');
        assertClosedRecord(
          entry,
          [
            'id',
            'name',
            'tenant',
            'organization',
            ...(persons ? ['teams', 'organizationId', 'organizationUrlKey'] : []),
            ...(persons && Object.hasOwn(entry, 'viewer') ? ['viewer'] : []),
            ...(persons ? ['auth', 'authState', 'me'].filter((field) => Object.hasOwn(entry, field)) : []),
          ],
          'a listed Linear connection',
        );
        for (const field of ['id', 'name', 'tenant', 'organization'])
          assertText(entry[field], `a connection's ${field}`);
        if (persons) assertLinearTeams(entry.teams);
        assertLinearViewer(entry);
        if (persons) assertLinearAuth(entry, true);
      }
      return;
    case 'linear-connection-check':
      assertLinearOrganization(value.organization);
      assertLinearTeams(value.teams);
      if (value.connectedIn !== null) assertText(value.connectedIn, 'the workspace it is connected in');
      return;
    case 'linear-connection-add':
    case 'linear-connection-key':
    case 'linear-connection-teams':
    case 'linear-connection-approve':
      for (const field of ['id', 'tenant', 'name']) assertText(value[field], `a connection's ${field}`);
      assertLinearOrganization(value.organization);
      assertLinearTeams(value.teams);
      assertLinearAuth(value);
      assertNonNegativeInteger(value.createdAt, 'when a connection was made');
      assertNonNegativeInteger(value.updatedAt, 'when a connection last changed');
      return;
    case 'linear-connection-remove':
      assertText(value.id, 'the connection removed');
      if (value.removed !== true) throw new TypeError('a removed connection says so');
      return;
    case 'linear-people':
      assertLinearPeople(value);
      return;
    case 'linear-connect-start':
      assertLinearFlowId(value.flowId);
      if (typeof value.url !== 'string' || !value.url.startsWith('https://linear.app/oauth/authorize?'))
        throw new TypeError('a Linear approval opens Linear’s own approval page');
      assertNonNegativeInteger(value.expiresAt, 'when a Linear approval ends');
      return;
    case 'linear-connect-wait':
      assertLinearFlowId(value.flowId);
      assertLinearOrganization(value.organization);
      assertLinearTeams(value.teams);
      if (value.connectedIn !== null) assertText(value.connectedIn, 'the workspace it is connected in');
      if (!Array.isArray(value.people)) throw new TypeError('a Linear approval lists the workspace’s people');
      for (const person of value.people) {
        assertClosedRecord(person, ['id', 'name', 'email'], 'a person in Linear');
        if (!isLinearId(person.id)) throw new TypeError('a person in Linear is named by a Linear id');
        assertText(person.name, 'a person’s name in Linear');
        if (identityEmail(person.email) === null) throw new TypeError('a person in Linear has an email');
      }
      if (value.suggestedMeId !== null && !isLinearId(value.suggestedMeId))
        throw new TypeError('who you are in Linear is suggested by a Linear id, or none');
      return;
    case 'linear-connect-cancel':
      assertLinearFlowId(value.flowId);
      if (value.cancelled !== true) throw new TypeError('a cancelled Linear approval says so');
      return;
    case 'linear-connection-uses':
      assertText(value.id, 'the connection asked about');
      if (!Array.isArray(value.workflows)) throw new TypeError('a connection’s uses list its workflows');
      for (const workflow of value.workflows) {
        assertClosedRecord(workflow, ['ruleId'], 'a workflow using a Linear connection');
        assertText(workflow.ruleId, 'the workflow using a Linear connection');
      }
      return;
    case 'provider-list':
      if (!Array.isArray(value.providers)) throw new TypeError('a provider list result needs its providers');
      for (const entry of value.providers) {
        assertClosedRecord(entry, ['id', 'name', 'hasKey'], 'a listed provider');
        if (!isEventSecretProvider(entry.id)) throw new TypeError('a listed provider is unknown');
        assertText(entry.name, 'a listed provider name');
        if (typeof entry.hasKey !== 'boolean') throw new TypeError('a listed provider says whether it has a key');
      }
      return;
    case 'rule-analyse':
      assertRuleAnalyseResult(value);
      return;
    case 'runs-list':
      if (!Array.isArray(value.runs) || value.runs.length > RUNS_LIST_MAX)
        throw new TypeError(`a run list holds at most ${RUNS_LIST_MAX} runs`);
      for (const run of value.runs) {
        assertClosedRecord(run, RUN_ENTRY_FIELDS, 'a listed run');
        assertRunEntry(run, 'a listed run');
      }
      return;
    case 'run-show':
      assertRunShow(value);
      return;
    case 'run-cancel':
      if (typeof value.runId !== 'string' || !RUN_ID_PATTERN.test(value.runId))
        throw new TypeError('a cancelled run names its run id');
      if (value.state !== 'cancelled') throw new TypeError('a cancelled run is cancelled');
      assertNonNegativeInteger(value.cancelledDeliveries, "a cancelled run's cancelled deliveries");
      assertNonNegativeInteger(value.cancelledEvents, "a cancelled run's cancelled events");
      if (typeof value.interrupted !== 'boolean')
        throw new TypeError('a cancelled run says whether it interrupted a turn');
      return;
    case 'rule-check':
      if (typeof value.ok !== 'boolean' || !Array.isArray(value.problems))
        throw new TypeError('a workflow check says whether the document is ok, and lists its problems');
      if (value.ok !== (value.problems.length === 0))
        throw new TypeError('a workflow check is ok exactly when it lists none');
      for (const problem of value.problems) {
        // A wall reason says its closed kind; the person's own check also what fixes it (workspaces design WS20).
        assertClosedRecord(
          problem,
          [
            'code',
            'message',
            'stepId',
            'pointer',
            ...('kind' in problem ? ['kind'] : []),
            ...('fix' in problem ? ['fix'] : []),
          ],
          "a workflow check's problem",
        );
        assertClosedCode(problem.code, "a problem's code");
        assertText(problem.message, "a problem's message");
        assertNullable(problem.stepId, assertText, "a problem's step");
        assertNullable(problem.pointer, assertText, "a problem's pointer");
      }
      return;
    case 'workflow-describe':
      assertWorkflowDescribeResult(value);
      return;
    case 'judge-show': {
      assertText(value.judgeId, 'a shown judge id');
      assertPositiveInteger(value.version, 'a shown judge version');
      if (value.state !== 'live' && value.state !== 'revoked') throw new TypeError('a shown judge is live or revoked');
      if (typeof value.digest !== 'string' || !/^[0-9a-f]{64}$/u.test(value.digest))
        throw new TypeError("a shown judge's digest is a SHA-256");
      // The document is exactly a canonical judge document: closed, with no field a key could ride in.
      const document = canonicalJudge(value.document);
      if (canonicalJson(document as never) !== canonicalJson(value.document as never))
        throw new TypeError('a shown judge document is canonical');
      if (document.judgeId !== value.judgeId || document.version !== value.version)
        throw new TypeError('a shown judge document is that judge version');
      return;
    }
    case 'provider-key-set':
    case 'provider-key-remove':
      if (!isEventSecretProvider(value.provider)) throw new TypeError('a provider key result names a known provider');
      if (value.hasKey !== (operation === 'provider-key-set'))
        throw new TypeError('a provider key result says whether the provider has a key now');
      assertNonNegativeInteger(value.judges, 'a provider key judge count');
      return;
    case 'projects-list':
      if (!Array.isArray(value.projects)) throw new TypeError('a project list needs its projects');
      for (const project of value.projects) assertProject(project);
      return;
    case 'project-remove':
      assertText(value.projectId, 'a removed project');
      if (value.removed !== true) throw new TypeError('a project removal says it removed the project');
      return;
    case 'project-scan':
      assertProjectScan(value);
      return;
    case 'integration-set':
      assertAgentSessionsIntegration(value);
      return;
    case 'integration-folders-ticket':
      assertClosedRecord(value, ['link', 'ticket', 'expiresAt'], 'a folders ticket');
      if (!(ADD_WORKING_FOLDERS_LINKS as readonly unknown[]).includes(value.link))
        throw new TypeError("a folders ticket's link is Claude Stream's own");
      if (typeof value.ticket !== 'string' || !FOLDERS_TICKET.test(value.ticket))
        throw new TypeError('a folders ticket is base64url, 22 to 64 characters');
      if (typeof value.expiresAt !== 'string' || !Number.isFinite(Date.parse(value.expiresAt)))
        throw new TypeError('a folders ticket says when it ends');
      return;
    case 'session-queue-list':
      if (!Array.isArray(value.items)) throw new TypeError('a session queue list needs its items');
      for (const item of value.items) assertSessionQueueItem(item);
      return;
    case 'session-queue-drop':
      assertText(value.deliveryId, 'a dropped session item id');
      if (value.dropped !== true) throw new TypeError('a session queue drop says it dropped the item');
      return;
    case 'workflow-cases-list':
      assertText(value.ruleId, "a listed case's workflow");
      if (!Array.isArray(value.cases) || value.cases.length > CASE_LIMITS.perWorkflow)
        throw new TypeError(`a workflow lists at most ${CASE_LIMITS.perWorkflow} test cases`);
      for (const entry of value.cases) assertWorkflowCase(entry);
      return;
    case 'workflow-case-show':
    case 'workflow-case-add':
    case 'workflow-case-update':
      assertWorkflowCase(value);
      return;
    case 'workflow-case-remove':
      if (typeof value.caseId !== 'string' || !CASE_ID.test(value.caseId))
        throw new TypeError('a removed case names its case id');
      if (value.removed !== true) throw new TypeError('a case removal says it removed the case');
      return;
    case 'workflow-cases-forget-real':
      assertText(value.ruleId, 'a workflow whose real cases were forgotten');
      assertNonNegativeInteger(value.forgotten, 'how many real cases were forgotten');
      return;
    case 'workflow-cases-run': {
      if (!Array.isArray(value.results) || value.results.length > CASE_LIMITS.perWorkflow)
        throw new TypeError(`a run of the cases holds at most ${CASE_LIMITS.perWorkflow} results`);
      for (const result of value.results) assertCaseResult(result);
      for (const field of ['passed', 'failed', 'realJudgeCalls']) assertNonNegativeInteger(value[field], field);
      if ((value.passed as number) + (value.failed as number) !== value.results.length)
        throw new TypeError('every case run either passed or failed');
      if ((value.realJudgeCalls as number) > REAL_JUDGE_CALLS_MAX)
        throw new TypeError(`a run of the cases makes at most ${REAL_JUDGE_CALLS_MAX} real judge calls`);
      return;
    }
    case 'workflow-examples':
      if (!Array.isArray(value.candidates) || value.candidates.length > EXAMPLES_LIMIT)
        throw new TypeError(`a search gives at most ${EXAMPLES_LIMIT} candidates`);
      for (const candidate of value.candidates) {
        assertClosedRecord(candidate, ['message', 'source', 'kind'], 'an example candidate');
        try {
          parseCaseMessage(candidate.message, "a candidate's message");
          parseRealSource(candidate.source, "a candidate's source");
        } catch (error) {
          throw new TypeError(`an example candidate is malformed: ${(error as Error).message}`);
        }
        if (candidate.kind !== 'might-start' && candidate.kind !== 'close')
          throw new TypeError('a candidate might start the workflow, or is close');
      }
      assertText(value.looked, 'what was looked through');
      return;
    case 'workflow-simplify':
      if (!Array.isArray(value.proposals) || value.proposals.length > 32)
        throw new TypeError('a simpler version proposes at most one change a step');
      for (const proposal of value.proposals) {
        assertClosedRecord(proposal, ['id', 'rule', 'steps', 'why', 'document'], 'a proposed change');
        if (typeof proposal.id !== 'string' || !/^p[1-9][0-9]?$/u.test(proposal.id))
          throw new TypeError("a proposed change's id is p and its number");
        if (!(SIMPLIFY_RULES as readonly unknown[]).includes(proposal.rule))
          throw new TypeError('a proposed change is one of the four kinds a simpler version may make');
        if (!Array.isArray(proposal.steps) || proposal.steps.some((step) => typeof step !== 'string'))
          throw new TypeError('a proposed change names the steps it removes');
        assertText(proposal.why, 'why a change is proposed');
        canonicalFullRuleDocument(proposal.document);
      }
      if (value.all !== null) canonicalFullRuleDocument(value.all);
      else if (value.proposals.length > 0) throw new TypeError('a simpler version with changes makes them all');
      return;
    case 'relay-sessions-list':
      assertClosedRecord(value.relay, ['ready', 'problem'], "a session list's relay");
      if (typeof value.relay.ready !== 'boolean') throw new TypeError('a session list says whether the relay is ready');
      // A relay's closed reason, or Claude Stream switched off (no Claude Stream for now, design 2026-11-19 §4).
      if (
        value.relay.problem !== null &&
        !/^(?:RELAY_[A-Z_]{2,40}|CLAUDE_STREAM_OFF)$/u.test(String(value.relay.problem))
      )
        throw new TypeError("a session list's relay problem is a closed reason");
      if (!Array.isArray(value.sessions) || value.sessions.length > 100)
        throw new TypeError('a session list holds at most 100 sessions');
      for (const session of value.sessions) assertRelaySessionShown(session);
      if (typeof value.more !== 'boolean') throw new TypeError('a session list says whether there are more');
      return;
    case 'relay-session-show':
      assertRelaySessionShown(value.session);
      if (!Array.isArray(value.runs) || value.runs.length > 10) throw new TypeError('a session shows at most 10 turns');
      for (const run of value.runs) assertRelayTurn(run);
      assertNonNegativeInteger(value.waitingForYou, 'how many requests wait for the person');
      return;
    case 'relay-session-events':
      assertRelaySessionShown(value.session);
      if (value.turn !== null) assertRelayTurn(value.turn);
      assertNonNegativeInteger(value.waitingForYou, 'how many requests wait for the person');
      if (!Array.isArray(value.lines) || value.lines.length > SESSION_LINES_MAX)
        throw new TypeError(`a session's area holds at most ${SESSION_LINES_MAX} lines`);
      for (const line of value.lines) assertSessionLine(line);
      if (typeof value.partial !== 'boolean') throw new TypeError("a session's lines say whether they are partial");
      return;
    case 'dryrun-show':
      for (const field of ['deliveryId', 'ruleId', 'targetId', 'eventId', 'accountId']) assertText(value[field], field);
      for (const field of ['ruleVersion', 'targetVersion']) assertPositiveInteger(value[field], field);
      for (const field of ['deliveredAt', 'expiresAt']) assertNonNegativeInteger(value[field], field);
      assertClosedRecord(value.record, ['cloudEventBytes', 'untrusted', 'representation'], 'a dry-run record');
      assertText(value.record.cloudEventBytes, 'a dry-run cloud event');
      if (!Array.isArray(value.record.untrusted) || value.record.untrusted.some((path) => typeof path !== 'string'))
        throw new TypeError('a dry-run record has malformed untrusted paths');
      if (!B3_DELIVERY_REPRESENTATIONS.includes(value.record.representation as B3DeliveryRepresentation))
        throw new TypeError('a dry-run record has an unknown representation');
      return;
    default:
      return;
  }
}

function assertB3ControlResultV1(value: unknown): asserts value is B3ControlResultV1 {
  if (isRecord(value) && value.schemaVersion === 'doctor-v1') {
    assertClosedRecord(
      value,
      [
        'schemaVersion',
        'owner',
        'switch',
        'lineages',
        'superseded',
        'points',
        'awaitingReapproval',
        'activationIntents',
        'sources',
        'recovery',
        'judgeBoundary',
        'whatsapp',
      ],
      'a doctor-v1 result',
    );
    return;
  }
  if (!isRecord(value)) throw new TypeError('a B3 control result needs a closed object');
  if (typeof value.kind !== 'string') throw new TypeError('a B3 control result has no known result kind');
  if (B3_APPROVAL_VIEW_VARIANTS.includes(value.kind as B3ApprovalViewVariant)) {
    if (value.kind === 'READY') {
      assertClosedRecord(
        value,
        ['kind', 'approvalId', 'digest', 'preview', 'pendingTargetSelectors', 'challenge'],
        'a ready approval result',
      );
      if (typeof value.approvalId !== 'string' || typeof value.digest !== 'string' || !isJsonValue(value.preview))
        throw new TypeError('a ready approval result needs identifiers');
      if (!Array.isArray(value.pendingTargetSelectors))
        throw new TypeError('a ready approval result needs pending target selectors');
      for (const selector of value.pendingTargetSelectors)
        assertPendingTargetSelector(selector, 'a ready approval pending target selector');
      assertClosedRecord(value.challenge, ['approvalId', 'digest', 'challenge', 'expiresAt'], 'an approval challenge');
      if (
        typeof value.challenge.approvalId !== 'string' ||
        typeof value.challenge.digest !== 'string' ||
        typeof value.challenge.challenge !== 'string' ||
        typeof value.challenge.expiresAt !== 'number'
      )
        throw new TypeError('an approval challenge is malformed');
      return;
    }
    assertClosedRecord(value, ['kind'], 'an approval result');
    return;
  }
  if (value.kind === 'held-list') {
    assertClosedRecord(value, ['kind', 'decisions'], 'a held-list result');
    if (!Array.isArray(value.decisions) || value.decisions.length !== 0)
      throw new TypeError('a pre-E held-list result must be empty');
    return;
  }
  if (value.kind !== 'unavailable') throw new TypeError('a B3 control result has an unknown kind');
  if (value.code === 'HOLDS_UNAVAILABLE' && value.phase === 'E') {
    assertClosedRecord(value, ['kind', 'code', 'phase'], 'a holds unavailable result');
    return;
  }
  if (value.code === 'APP_SECRET_CAPABILITY_UNAVAILABLE') {
    assertClosedRecord(value, ['kind', 'code'], 'a secret capability unavailable result');
    return;
  }
  if (B3_JUDGE_UNAVAILABLE_VARIANTS.some((variant) => variant.code === value.code && variant.phase === value.phase)) {
    assertClosedRecord(value, ['kind', 'code', 'phase'], 'a judge unavailable result');
    return;
  }
  throw new TypeError('an unavailable result has an unknown code or phase');
}

function assertB3ControlErrorV1(value: unknown): asserts value is B3ControlErrorV1 {
  assertClosedRecord(value, ['code'], 'a B3 control error');
  if (typeof value.code !== 'string' || !B3_CONTROL_ERROR_CODES.includes(value.code as B3ControlErrorCodeV1))
    throw new TypeError('a B3 control error has an unknown code');
}

function assertB3ControlResultForOperationV1(
  operation: B3DesktopControlOperation,
  value: unknown,
): asserts value is B3ControlResultV1 {
  if (operation in B3_ORDINARY_RESULT_FIELDS || B3_ORDINARY_RESULT_ARRAY_OPERATIONS.has(operation)) {
    assertB3OrdinaryControlResultV1(operation, value);
    return;
  }
  assertB3ControlResultV1(value);
  // Keep the operation association on the raw record so TypeScript does not erase variants whose `kind`
  // discriminator overlaps with another member.
  if (!isRecord(value)) throw new TypeError('a B3 control result must be an object');
  const result = value as Readonly<Record<string, unknown>>;
  switch (operation) {
    case 'approvalView':
      if (B3_APPROVAL_VIEW_VARIANTS.includes(result.kind as B3ApprovalViewVariant)) return;
      break;
    case 'doctor':
      if (result.schemaVersion === 'doctor-v1') return;
      break;
    case 'heldList':
      if (result.kind === 'held-list') return;
      break;
    case 'decideHeld':
      if (result.kind === 'unavailable' && result.code === 'HOLDS_UNAVAILABLE' && result.phase === 'E') return;
      break;
    case 'judgesList':
    case 'addJudge':
    case 'updateJudge':
    case 'removeJudge':
    case 'judgeTest':
    case 'budgetShow':
    case 'updateBudget':
    case 'judgeKindsList':
      if (result.kind === 'unavailable' && result.code === 'E_REQUIRED' && result.phase === 'E') return;
      break;
    case 'enableJudgeKind':
    case 'disableJudgeKind':
      if (
        result.kind === 'unavailable' &&
        B3_JUDGE_UNAVAILABLE_VARIANTS.some((variant) => variant.code === result.code && variant.phase === result.phase)
      )
        return;
      break;
    case 'judgeModelStatus':
    case 'removeJudgeModel':
      if (result.kind === 'unavailable' && result.code === 'E2_REQUIRED' && result.phase === 'E2') return;
      break;
    case 'targetSecretCreate':
    case 'targetSecretRotate':
    case 'targetUrlSet':
    case 'subscriberTokenCreate':
    case 'subscriberTokenRotate':
    case 'subscriberSecretCreate':
    case 'subscriberSecretRotate':
    case 'subscriberUrlSet':
    case 'judgeKeySet':
    case 'judgeKeyRotate':
    case 'migrateSecrets':
      if (result.kind === 'unavailable' && result.code === 'APP_SECRET_CAPABILITY_UNAVAILABLE') return;
      break;
    default:
      break;
  }
  throw new TypeError(`a ${operation} vector has a result from another operation`);
}

/** A successful vector cannot advertise a document the daemon itself would refuse at its owner boundary. */
function assertSuccessfulB3RequestDocument(
  operation: B3DesktopControlOperation,
  args: Readonly<Record<string, unknown>>,
): void {
  switch (operation) {
    case 'rule-create':
    case 'rule-update':
    case 'ruleTest':
      canonicalFullRuleDocument(args.document);
      return;
    case 'target-add':
    case 'target-update':
      canonicalTarget(args.document);
      return;
    case 'targetUrlSet':
      if (args.inertDraft !== undefined) canonicalTarget(args.inertDraft);
      return;
    case 'addSubscriber':
    case 'updateSubscriber':
      canonicalSubscriber(args.document);
      return;
    case 'addJudge':
    case 'updateJudge':
      canonicalJudge(args.document);
      return;
  }
}

/**
 * Runtime companion to the exported TypeScript vector union. It is intentionally narrow: vectors name no secret
 * value, and an ordinary target test cannot carry the pending-activation selector.
 */
export function assertB3ControlContractVectorV1(value: unknown): asserts value is B3ControlContractVectorV1 {
  if (!isRecord(value) || typeof value.name !== 'string' || !isRecord(value.request))
    throw new TypeError('a B3 control v1 vector needs a name and request');
  const request = value.request;
  if (request.surface === 'terminal-approval' || request.surface === 'app-approval-screen') {
    if (request.operation !== 'targetTest')
      throw new TypeError('a pending target vector is only valid in an approval flow');
    assertPendingTargetSelector(request.selector, 'a pending target vector selector');
    return;
  }
  if (
    typeof request.operation !== 'string' ||
    !isB3DesktopControlOperation(request.operation) ||
    !isRecord(request.args)
  )
    throw new TypeError('a B3 control v1 vector needs a desktop-callable operation and object arguments');
  const args = request.args;
  if (
    request.operation === 'targetTest' &&
    Object.keys(args).some((key) => key !== 'targetId' && key !== 'targetVersion')
  )
    throw new TypeError('an ordinary target test vector cannot carry a pending selector');
  if (
    isB3ControlOperation(request.operation) &&
    isB3SecretOperation(request.operation) &&
    ['hidden', 'secret', 'value', 'credential'].some((key) => key in args)
  )
    throw new TypeError('a B3 data contract vector cannot contain a secret value');
  const hasResult = Object.hasOwn(value, 'result');
  const hasError = Object.hasOwn(value, 'error');
  if (hasResult && hasError) throw new TypeError('a B3 control vector cannot carry both a result and an error');
  if (hasResult) {
    assertSuccessfulB3RequestDocument(request.operation, args);
    assertB3ControlResultForOperationV1(request.operation, value.result);
  }
  if (hasError) assertB3ControlErrorV1(value.error);
}

export interface B3ApprovalPreviewTerminalView {
  readonly kind: B3ApprovalViewVariant;
  readonly structured: Readonly<Record<string, unknown>>;
  readonly terminal: string;
}

/**
 * The terminal and desktop fixture boundary. This formats only daemon-authored identifiers and a canonical, neutralised
 * preview representation; it never consumes a secret operation or claims the approval. A B3 v3 rule preview naming a
 * Laya judge also carries D11's Laya limits, rendered after the preview.
 */
/**
 * What the terminal knows beside a view: each lane's binding, from the person's `lane list`. A preview of a rule that
 * sends to a bound lane names the window that will read it (review of 0.31.0). Never part of the v1 view itself, so no
 * MCP caller is told another window's folder through an approval view (routing B4).
 */
export interface B3ApprovalPreviewContext {
  readonly lanes?: readonly { readonly name: string; readonly binding: LaneBindingV1 | null }[] | undefined;
  /**
   * Whether a Linear key is kept now (second look of 0.33.0). False says the Linear targets' team and labels were not
   * checked against Linear when the rule was prepared; undefined says nothing.
   */
  readonly linearConnected?: boolean | undefined;
  /**
   * The local judges whose server could not be asked just now (keys review, finding 5): nothing checked where their model
   * runs. Asked for the person's view, in their own process; undefined says nothing.
   */
  readonly localNotChecked?: readonly { readonly address: string; readonly model: string }[] | undefined;
}

/** Every character a reader could take for a quote mark, other than the double quote JSON escapes itself. */
const QUOTE_LIKE =
  /['`\u00b4\u2018\u2019\u201a\u201b\u201c\u201d\u201e\u201f\u2032\u2033\u2035\u2036\u00ab\u00bb\u2039\u203a\u301d\u301e\u301f\uff02\uff07]/gu;

/**
 * A rule author's string as one JSON string literal in double quotes: JSON escapes every `"`, backslash and control
 * character in it, and every other quote-like character is written as its `\uXXXX` escape, so nothing the author wrote
 * can end the literal, or look as if it did (review of 0.32.0, finding 5).
 */
function authorLiteral(text: string): string {
  return JSON.stringify(neutralise(text).text).replace(
    QUOTE_LIKE,
    (char) => `\\u${(char.codePointAt(0) ?? 0).toString(16).padStart(4, '0')}`,
  );
}

const RULE_SUMMARY_PREFIX = 'In plain words (the workflow author\'s own text is in "double quotes"): ';

/**
 * A rule's preview in plain words (0.32.0, owner feedback §3.4), above the canonical JSON, which stays: the JSON is what
 * is approved. Each rule-author part is one literal it cannot close, in place of the single quotes the sentence gives
 * it, so an operand or the judge's question cannot read on as the app's own words or start a line of its own.
 */
/**
 * The sessions a version starts (native sessions design 2026-11-21 §8), daemon-authored and neutralised as every preview
 * line is: under "The session <step> starts:", each of §8's lines.
 */
function nativeSessionLines(sessions: unknown): readonly string[] {
  if (sessions === undefined) return [];
  if (!isRecord(sessions) || !Array.isArray(sessions.steps))
    throw new TypeError("a version's session lines are its steps' lines");
  return sessions.steps.flatMap((entry: unknown) => {
    if (!isRecord(entry) || typeof entry.step !== 'string' || !Array.isArray(entry.lines))
      throw new TypeError("a start step's session lines are words");
    return [
      neutralise(`The session ${entry.step} starts:`).text,
      ...entry.lines.map((line: unknown) => {
        if (typeof line !== 'string') throw new TypeError("a start step's session lines are words");
        return `  ${neutralise(line).text}`;
      }),
    ];
  });
}

/** A subscription's words (W29), daemon-authored from the stored version and neutralised as every preview line is. */
function subscriptionLine(document: ActivationDocumentV1, subscription: unknown): readonly string[] {
  if (document.kind !== 'subscription') return [];
  if (!isRecord(subscription) || typeof subscription.words !== 'string')
    throw new TypeError("a subscription's approval preview names what it receives");
  const subscriber = canonicalSubscriber(subscription.subscriber);
  if (
    subscriber.subscriberId !== document.subscription.subscriberId ||
    subscriber.version !== document.subscription.version
  )
    throw new TypeError("a subscription's preview names its own subscriber version");
  return [`Subscription ${neutralise(subscription.words).text}`];
}

function ruleSummaryLine(document: ActivationDocumentV1): readonly string[] {
  if (document.kind !== 'rule') return [];
  const parts = describeRule(document.rule).map((part) => ({ ...part }));
  for (const [index, part] of parts.entries()) {
    if (part.kind !== 'untrusted') continue;
    const before = parts[index - 1];
    const after = parts[index + 1];
    if (before?.kind === 'plain' && before.text.endsWith("'")) before.text = before.text.slice(0, -1);
    if (after?.kind === 'plain' && after.text.startsWith("'")) after.text = after.text.slice(1);
  }
  const text = parts.map((part) => (part.kind === 'untrusted' ? authorLiteral(part.text) : part.text)).join('');
  return [`${RULE_SUMMARY_PREFIX}${neutralise(text).text}`];
}

/**
 * A workflow's numbered effects (workflows design §10.2, plan B7): after its plain words, one line per step that does
 * something, as `describeFlow` says it. Each author's string is one literal it cannot close, as in the plain words.
 */
function flowSummaryLines(document: ActivationDocumentV1): readonly string[] {
  if (document.kind !== 'rule' || document.rule.flow === undefined) return [];
  return describeFlow(document.rule as Parameters<typeof describeFlow>[0]).map((line) => {
    const parts = line.parts.map((part) => ({ ...part }));
    for (const [index, part] of parts.entries()) {
      if (part.kind !== 'untrusted') continue;
      const before = parts[index - 1];
      const after = parts[index + 1];
      if (before?.kind === 'plain' && before.text.endsWith("'")) before.text = before.text.slice(0, -1);
      if (after?.kind === 'plain' && after.text.startsWith("'")) after.text = after.text.slice(1);
    }
    const text = parts.map((part) => (part.kind === 'untrusted' ? authorLiteral(part.text) : part.text)).join('');
    return `${line.number}. ${neutralise(text).text}`;
  });
}

/**
 * Where a workflow's hosted judges send the fields it names, and what each keeps (owner decision 2026-10-26, J9, J11):
 * every judge it uses, the gate's own `agentic` one and each judge or route step's in its flow. A local or Laya judge
 * sends nothing off this machine. One whose route this release does not know still says it leaves.
 */
export function hostedJudgeDestination(document: ActivationDocumentV1): readonly string[] {
  // Enabling the decision-model kind is D11's separate approval: it says where a rule could then send, and each rule's
  // own approval says which one it does (J3).
  if (document.kind === 'judge-kind' && document.enablement.kind === JUDGE_KIND_DECISION_MODEL)
    return [
      `Decision models: a workflow that uses one may send the fields it names to ${judgeRouteHosts(JUDGE_KIND_DECISION_MODEL).join(' or ')}. Each workflow's own approval says which, and to which company.`,
      // Only an enablement that names them covers the person's own subscriptions (security review of 2026-11-18, 3).
      ...('subscriptions' in document.enablement && document.enablement.subscriptions === true
        ? [
            `Your own plans: a workflow may also have ${JUDGE_SUBSCRIPTION_ROUTES.map((route) => route.routeName).join(' or ')} on this Mac judge the fields it names, which sends them to Anthropic or OpenAI on your Claude or ChatGPT plan. Each judgement counts against that plan.`,
          ]
        : []),
    ];
  if (document.kind !== 'rule') return [];
  const rule = document.rule as Parameters<typeof boundFlowJudges>[0];
  const judges = [...(rule.agentic === undefined ? [] : [rule.agentic.judge]), ...boundFlowJudges(rule)];
  return judges.flatMap((judge) => {
    if (judge.kind !== JUDGE_KIND_TYPESAFE && judge.kind !== JUDGE_KIND_DECISION_MODEL) return [];
    const named = `Judge ${judge.judgeId}@${judge.version}: the fields it is given are`;
    const route = judgeRouteFor(judge.provider, judge.model, judge.endpoint);
    // A subscription's route (owner decision 2026-11-18): the company its program sends to, and on whose plan.
    const subscription = judgeSubscriptionRouteFor(judge.provider, judge.model, judge.endpoint);
    if (subscription !== undefined) return [`${named} ${subscription.disclosure}`, subscription.keeps];
    if (route === undefined) return [`${named} sent to ${judge.provider}, on a route this release does not list.`];
    return [`${named} ${route.disclosure}`, ...judgeRouteKeeps(route)];
  });
}

const SESSION_PROVIDER_WORDS: Readonly<Record<string, string>> = { claude: 'Claude Code', codex: 'Codex' };
const SESSION_MODE_PREVIEW: Readonly<Record<string, string>> = {
  manual: 'the session asks before it acts',
  acceptEdits: 'the session may edit files without asking, and asks before anything else',
  plan: 'the session only plans, and changes nothing',
};

/** A context part as the preview names it, every rule-author string one literal it cannot close. */
function contextPartPreview(part: SessionTargetDocument['context'][number]): string {
  if ('text' in part) return `fixed text ${authorLiteral(part.text)}`;
  if ('fields' in part) return `the mapped fields ${part.fields.map(authorLiteral).join(', ')}`;
  if ('file' in part) return `the file ${authorLiteral(part.file)}, read when the match is passed on (at most 64 KB)`;
  if ('step' in part)
    return `what the workflow's step ${authorLiteral(part.step)} settled as its ${authorLiteral(part.field)}, from Agent Comms`;
  const route = ANALYSE_ROUTES[part.generate.provider];
  return `what ${authorLiteral(part.generate.model)} writes, asked ${authorLiteral(part.generate.instruction)} — it is sent the mapped fields ${part.generate.from
    .map(authorLiteral)
    .join(', ')} through ${route.name} (${route.host}), on your own key`;
}

/** What a session Agent Comms starts for a folder target may do (native sessions design 2026-11-21 §7.1). */
const NATIVE_MODE_PREVIEW: Readonly<Record<string, string>> = {
  plan: 'it only reads, and changes nothing',
  manual: 'it only reads: whatever it would ask you first is refused, and listed when its turn ends',
  acceptEdits: 'it may change files in that worktree',
};

/**
 * The agent-session disclosure (0.33.0 §3.5, native sessions design 2026-11-21): plainly, that matches' mapped fields and
 * the listed context go to a coding-agent session — for a target found by its folder that starts one, a Claude Code
 * session Agent Comms runs in a fresh worktree of the folder's project; the session bound to a lane; or the one the
 * workflow's steps found or started — what it may do, that Claude Code keeps what it is given in the session's own
 * conversation, outside Agent Comms' retention (§2), whether one is started, what happens while it is busy, every context
 * part, and its instruction. Every author value goes through `authorLiteral`, and every line through `neutralise`.
 */
function sessionDisclosure(document: ActivationDocumentV1): readonly string[] {
  if (document.kind !== 'rule') return [];
  return document.rule.targets.flatMap((target) => {
    if (target.kind !== 'session') return [];
    const named = `Session ${target.targetId}@${target.version}`;
    const provider = SESSION_PROVIDER_WORDS[target.provider] ?? target.provider;
    // A folder target that starts one is a native session's (§5.1): Agent Comms starts it, in a fresh worktree.
    const native = 'folder' in target.find && target.ifNone === 'start';
    const where =
      'folder' in target.find
        ? native
          ? `a ${provider} session in a fresh worktree of the project ${authorLiteral(target.find.folder)} is in, on this Mac`
          : `a ${provider} session working in ${authorLiteral(target.find.folder)}`
        : 'lane' in target.find
          ? `the ${provider} session behind the agent window bound to lane ${target.find.lane}`
          : `the ${provider} session this workflow's steps found or started`;
    const lines = [
      native
        ? `${named}: each match's mapped fields and the context below go to ${where}: ${NATIVE_MODE_PREVIEW[target.mode] ?? target.mode}.`
        : `${named}: each match's mapped fields and the context below go to ${where}, a coding agent there, which may act: ${SESSION_MODE_PREVIEW[target.mode] ?? target.mode}.`,
      // What the session's own conversation keeps is outside Agent Comms' retention, and the person is told so (§2).
      `${named}: ${provider} keeps what the session is given, the sender's words included, in the session's own conversation on this Mac, until you delete it or ${provider}'s own cleanup removes it; Agent Comms' retention does not reach it.`,
      native
        ? `${named}: a session it started takes a later match of the same thread from the same verified sender; any other match starts a new one.`
        : 'lane' in target.find
          ? `${named}: the match is a lane item in lane ${target.find.lane}, which the session bound to it reads.`
          : `${named}: if there is no such session, the match is left in the Queue.`,
      target.ifBusy === 'queue'
        ? `${named}: while the session is busy, the match waits for it, and goes when its ${native ? 'turn' : 'run'} ends.`
        : native
          ? `${named}: while the session is busy, the match waits for you.`
          : `${named}: while the session is busy, the match is left in the Queue.`,
      ...target.context.map((part, index) => `${named}: context part ${index + 1}, ${contextPartPreview(part)}.`),
      ...(target.instruction === undefined ? [] : [`${named}: it is told last ${authorLiteral(target.instruction)}.`]),
    ];
    return lines.map((line) => neutralise(line).text);
  });
}

/**
 * What each Linear target of a rule does (0.33.0 design §3.4): the team, its labels and who it is assigned to, and which
 * mapped fields fill the title and the description. Every value is the approved document's, through `neutralise`.
 */
function linearTargetLines(document: ActivationDocumentV1, linearConnected?: boolean): readonly string[] {
  if (document.kind !== 'rule') return [];
  const steps = document.rule.flow?.steps ?? {};
  // The find steps whose issue a change acts on (design 2026-11-22-describe-linear §6.2, §8.4), by its deliver steps.
  const issuesOf = (targetId: string, version: number) => {
    const found = new Set<string>();
    let created = false;
    for (const step of Object.values(steps))
      if (
        step.kind === 'deliver' &&
        step.target.targetId === targetId &&
        step.target.version === version &&
        step.to !== undefined &&
        'issue' in step.to
      ) {
        if (steps[step.to.issue]?.kind === 'find-issue') found.add(step.to.issue);
        else created = true;
      }
    return { found: [...found].sort(), created: created || found.size === 0 };
  };
  const lines = document.rule.targets.flatMap((target) => {
    if (target.kind === 'linear') return [neutralise(linearTargetDisclosure(target)).text];
    if (target.kind !== 'linear-change') return [];
    const { found, created } = issuesOf(target.targetId, target.version);
    return [neutralise(linearChangeTargetDisclosure(target, found, created)).text];
  });
  // With no Linear key, activation could not ask Linear whether each team key and label name match their ids.
  if (lines.length > 0 && linearConnected === false)
    lines.push(
      'Linear is not connected, so these teams and labels were not checked against Linear: check the ids yourself, or connect Linear and enable the workflow again.',
    );
  return lines;
}

/** "~/work/x (claude-code), since …": the bound window as a person recognises it. */
function boundWindowText(binding: LaneBindingV1): string {
  const folder = binding.window.folderShown ?? binding.window.folder ?? 'a window whose folder is not known';
  const client = binding.window.client === null ? '' : ` (${binding.window.client.name})`;
  return `${folder}${client}, since ${binding.since}`;
}

export function renderB3ApprovalPreviewV1(
  value: unknown,
  context: B3ApprovalPreviewContext = {},
): B3ApprovalPreviewTerminalView {
  if (
    !isRecord(value) ||
    typeof value.kind !== 'string' ||
    !B3_APPROVAL_VIEW_VARIANTS.includes(value.kind as B3ApprovalViewVariant)
  )
    throw new TypeError('an approval preview has an unknown B3 v1 variant');
  if (value.kind !== 'READY')
    return {
      kind: value.kind as Exclude<B3ApprovalViewVariant, 'READY'>,
      structured: {},
      terminal: `Approval view: ${value.kind}`,
    };
  if (
    typeof value.approvalId !== 'string' ||
    typeof value.digest !== 'string' ||
    !isRecord(value.challenge) ||
    typeof value.challenge.approvalId !== 'string' ||
    typeof value.challenge.digest !== 'string' ||
    typeof value.challenge.challenge !== 'string' ||
    typeof value.challenge.expiresAt !== 'number'
  )
    throw new TypeError('a ready approval preview is malformed');
  const document = normaliseActivationDocument(value.preview as ActivationDocumentV1);
  const laya = Object.hasOwn(value, 'layaJudge') ? renderLayaJudgePreviewV3(value.layaJudge) : [];
  // Routing B2: a lane's reading is part of the approved target, so the preview says who may read it.
  const lanes =
    document.kind === 'rule'
      ? [
          ...new Set(
            document.rule.targets.flatMap((target) => {
              const lane = targetLane(target);
              return lane === undefined ? [] : [lane];
            }),
          ),
        ].map((name) => {
          const binding = context.lanes?.find((lane) => lane.name === name)?.binding ?? null;
          return binding === null
            ? `Items in lane ${name} can be read by the agent window you bind to it.`
            : `Items in lane ${name} will be read by the window bound to it: ${boundWindowText(binding)}.`;
        })
      : [];
  const structured = {
    approvalId: value.approvalId,
    digest: value.digest,
    preview: value.preview,
    challenge: {
      approvalId: value.challenge.approvalId,
      digest: value.challenge.digest,
      challenge: value.challenge.challenge,
      expiresAt: value.challenge.expiresAt,
    },
    ...(Object.hasOwn(value, 'layaJudge') ? { layaJudge: value.layaJudge } : {}),
    ...(Object.hasOwn(value, 'subscription') ? { subscription: value.subscription } : {}),
    ...(Object.hasOwn(value, 'nativeSessions') ? { nativeSessions: value.nativeSessions } : {}),
  };
  return {
    kind: 'READY',
    structured,
    terminal: [
      `Approval ${value.approvalId}`,
      `Digest ${value.digest}`,
      ...ruleSummaryLine(document),
      ...flowSummaryLines(document),
      ...subscriptionLine(document, value.subscription),
      `Preview ${neutralise(canonicalJson(value.preview)).text}`,
      ...hostedJudgeDestination(document),
      ...(context.localNotChecked ?? []).map(
        ({ address, model }) =>
          neutralise(
            `The model server at ${address} did not answer in a way this can read, so nothing checked that it runs ${model} on this Mac. If it passes that model on, what this workflow asks it leaves this Mac.`,
          ).text,
      ),
      ...sessionDisclosure(document),
      ...nativeSessionLines(value.nativeSessions),
      ...linearTargetLines(document, context.linearConnected),
      ...lanes,
      ...laya,
      `Challenge ${value.challenge.challenge}`,
      `Expires ${new Date(value.challenge.expiresAt).toISOString()}`,
    ].join('\n'),
  };
}

export interface B3ControlContract {
  readonly version: 'b3-control-v1';
  readonly capabilities: readonly B3CapabilityContract[];
  readonly approvalView: readonly B3ApprovalViewVariant[];
  readonly judgeUnavailable: readonly B3JudgeUnavailable[];
}

export interface B3OwnerRequest {
  readonly operation: B3ControlOperation;
  readonly args: Readonly<Record<string, unknown>>;
  /** Captured from the authenticated control hello; request arguments cannot choose it. */
  readonly origin?: string | undefined;
}

export interface B3OwnerService {
  handle(request: B3OwnerRequest): Promise<unknown>;
  /**
   * Sends again a webhook delivery that gave up (screens rework §8): no B3 wire reaches it. The owner's own
   * `delivery-resend` wire calls it, only after the person's origin and its audit (`JudgeSetupService.resendDelivery`).
   */
  resendDelivery?(deliveryId: string): Promise<unknown>;
}

export interface B3CliRegistrar {
  readonly owner: B3OwnerService;
}

export interface B3McpRegistrar {
  readonly owner: B3OwnerService;
}

/** No desktop, secret value, network client or judge implementation crosses this boundary. */
export const B3_CONTROL_CONTRACT: B3ControlContract = Object.freeze({
  version: B3_CONTROL_V1_SCHEMA_VERSION,
  capabilities: B3_CAPABILITIES,
  approvalView: B3_APPROVAL_VIEW_VARIANTS,
  judgeUnavailable: B3_JUDGE_UNAVAILABLE_VARIANTS,
});
