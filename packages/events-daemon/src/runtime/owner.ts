import { randomBytes, randomUUID } from 'node:crypto';
import { chmod, lstat, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  type ApprovalStore,
  type AuditLog,
  accountHome,
  CommsError,
  type Config,
  type ConfigStore,
  eventMasterKeysKept,
  homeDirectory,
  homeForDiscovery,
  isCommsError,
  makeNotifier,
  type Notifier,
  openCore,
  readSearchSettings,
  readTenants,
  resolvePaths,
  sha256Hex,
} from '@agentcomms/core';
import { CATALOGUE } from '@agentcomms/events';
import { createGmailEventSource, type GmailEventSource } from '@agentcomms/gmail';
import { createResendEventReaderForPaths, type ResendEventReader } from '@agentcomms/resend';
import { openSlackEventSourceForPaths, type SlackEventSource } from '@agentcomms/slack';
import { openWhatsAppEventOperations, type WhatsAppEventOperations } from '@agentcomms/whatsapp';
import { probeControl } from '../control/client.ts';
import {
  assertControlSupported,
  assertSocketPathFits,
  controlEndpoint,
  verifyControlSocket,
  verifyPrivateSocketDirectory,
} from '../control/endpoint.ts';
import {
  type EventInstanceRecord,
  mayRecoverStaleInstance,
  newInstanceRecord,
  processIsLive,
  readInstance,
  removeInstance,
  writeInstance,
} from '../control/instance.ts';
import type { AuthenticatedControlRequest } from '../control/protocol.ts';
import { type ControlServerOptions, type RunningControlServer, startControlServer } from '../control/server.ts';
import {
  type ActivationDocumentV1,
  type CanonicalFullRuleDocument,
  canonicalFullRuleDocument,
  normaliseActivationDocument,
} from '../domain/activation-documents.ts';
import type { AiAccountsListedV1, AiAccountUsesResultV1 } from '../domain/ai-accounts.ts';
import { HumanSecret } from '../domain/human-secret.ts';
import { PERSON_SETUP_ORIGINS, personSetupApprover } from '../domain/judge-setup.ts';
import {
  type LayaPlatformProbe,
  type LayaReviewedAssetSource,
  layaEnablementInputsFor,
  layaJudgeTermsFor,
  registerLayaEnablementInputs,
} from '../domain/judges.ts';
import { type LaneWindowIdentity, parseLaneWindowIdentity } from '../domain/lanes.ts';
import { EventDomainError, JUDGE_KIND_LAYA } from '../domain/lifecycle.ts';
import { isLinearId } from '../domain/linear-target.ts';
import { normaliseSourceOptions, type SourceOptions } from '../domain/source-options.ts';
import { ImmutableVersions } from '../domain/versions.ts';
import type { AgentApprovalViewV1 } from '../operations/approval-view.ts';
import {
  B3_SECRET_TERMINAL_ORIGIN,
  type B3ApprovalViewResultV1,
  type B3OwnerRequest,
  type B3OwnerService,
  type B3PendingTargetSelectorV1,
  type B3SecretCapabilityUnavailableV1,
  isB3ControlOperation,
  isB3SecretOperation,
} from '../operations/b3-contract.ts';
import { type B3LayaRuleApprovalReadyV3, layaJudgePreviewFor } from '../operations/b3-control-v3.ts';
import { MailboxLock } from '../sources/mailbox-lock.ts';
import { type LocalEventSourceRegistry, phaseDSourceRegistry } from '../sources/registry.ts';
import { ResendReceivedStageExpiry } from '../sources/resend.ts';
import { advanceResendStatusHighWater, ResendStatusStageExpiry } from '../sources/resend-status.ts';
import { SourceScopeLock } from '../sources/scope-lock.ts';
import { SlackHistoryStageExpiry } from '../sources/slack.ts';
import { SlackReplyStageExpiry } from '../sources/slack-replies.ts';
import { GmailStageExpiry, type GmailStageRecord } from '../sources/source-worker.ts';
import { openEventDatabase } from '../store/database.ts';
import { DiscoverFindingStore, retireDiscoverDismissed } from '../store/discover-findings.ts';
import { openEventSecretStore } from '../store/event-secrets.ts';
import { EventRecordCipher } from '../store/records.ts';
import {
  assertAddCanPlace,
  assertUpdateKnowsItem,
  chooseTenant,
  placeItem,
  tenantOfItem,
} from '../store/tenant-items.ts';
import { removedWorkflowIds } from '../store/workflow-removals.ts';
import { assertLiveEventAccount, type ConnectedEventAccount, connectedEventAccounts } from './account-fence.ts';
import { ActivationRuntime } from './activations.ts';
import { AgentSessionService, type ClaudeStreamSwitch, realOfWhereItWouldBe } from './agent-sessions.ts';
import { aiAccountsRead, aiAccountUses } from './ai-accounts.ts';
import { AiKeys, assertJudgeAccount, judgeKeyReader, workspaceOf } from './ai-keys.ts';
import type { AnalyseTransport } from './analyse-transport.ts';
import { type B3ControlPorts, type B3DeliveryWriteFenceRequest, createB3ControlPorts } from './b3-control-ports.ts';
import { projectE2Doctor } from './b3-doctor-projection.ts';
import { B3OperatorControl } from './b3-operator-control.ts';
import { type PendingTargetOrigin, verifyPendingTargetContext } from './b3-pending-activation-context.ts';
import {
  isPendingRuleJudgeTestSelector,
  type PendingRuleJudgeTestOrigin,
  type PendingRuleJudgeTestSelector,
  verifyPendingRuleJudgeTestContext,
} from './b3-pending-rule-judge-test.ts';
import { createRetainedRuleTestControl, type RetainedRuleTestControl } from './b3-retained-control.ts';
import { consumeGeneratedTerminalReveal, type SecretReceipt } from './b3-secret-control.ts';
import {
  B3TargetTestControl,
  type FixedSyntheticTargetTransport,
  TargetResumeControl,
} from './b3-target-test-control.ts';
import { contextGenerator } from './context-generate.ts';
import { isOwnerControlWireOperation, OWNER_CONTROL_WIRES } from './control-operation-registry.ts';
import { DELIVERY_ACTIVITY_INTERVAL_MS, DeliveryActivity } from './delivery-activity.ts';
import { hasLiveDeliveryLineage } from './delivery-claim.ts';
import { DeliveryReader } from './delivery-show.ts';
import { assertDisclosable } from './disclosure-fence.ts';
import { DiscoverFindingsService } from './discover-findings.ts';
import { DeliveryDispatcher, DryRunDispatcher } from './dispatcher.ts';
import { workflowEventsListResult, workflowEventsShowResult } from './events/catalogue.ts';
import { assertAgentMayStopEventDelivery } from './events/event-deliveries.ts';
import { EventDispatcher, type EventDispatcherOptions } from './events/event-dispatcher.ts';
import { SubscriberListeners } from './events/listeners.ts';
import { subscriptionPreviewFor } from './events/subscriptions.ts';
import { EventExpiry, SourceStageExpiryGroup } from './expiry.ts';
import { createFindEngine } from './find/engine.ts';
import { localEmbedderState } from './find/ollama-embed.ts';
import type { FindEngine } from './find/types.ts';
import { createGitRunner, type GitRunner } from './git.ts';
import { HoldResolver } from './holds.ts';
import { JudgeKinds } from './judge-kinds.ts';
import { registerJudgeWorkPurgeListener } from './judge-purge.ts';
import { recoverJudgeWork } from './judge-recovery.ts';
import { JudgeSetupService } from './judge-setup.ts';
import { JudgeReader } from './judge-show.ts';
import { JudgeTestControl } from './judge-test.ts';
import type { JudgeTransport } from './judge-transport.ts';
import { LaneService, laneFolderRefusal } from './lanes.ts';
import { type LayaArtifactFailpoint, LayaArtifactManager, type LayaArtifactNetwork } from './laya/manager.ts';
import { type LayaWorkerStart, LayaWorkerSupervisor, registerLayaJudgeExecutor } from './laya/worker-supervisor.ts';
import { EventLifecycle, type EventLifecycleStatus } from './lifecycle.ts';
import { LinearClient, type LinearClientOptions } from './linear-client.ts';
import { LinearConnections, linearConnectionSummary, targetWithConnection } from './linear-connections.ts';
import { LinearDispatcher } from './linear-dispatcher.ts';
import { LinearIntegration } from './linear-integration.ts';
import {
  isLinearAppSecret,
  LinearConnectFlows,
  linearNoApp,
  pinnedLinearTokenTransport,
  workspaceIdentityEmails,
  workspaceLinearApp,
} from './linear-oauth.ts';
import { type LinearPeopleResult, readLinearPeople } from './linear-people.ts';
import { assertLocalJudgeDocumentStaysHere, assertLocalJudgesStayHere } from './local-model-status.ts';
import { acquireEventOwnerLock, type EventOwnerLock } from './locks.ts';
import { MessagesStore } from './messages.ts';
import { type NativeProgramV1, nativeSessionsIntegration } from './native-programs.ts';
import { handleNativeSession, nativeSessionLoosens } from './native-session-control.ts';
import type { NativeSessionService } from './native-session-service.ts';
import { type EventPaths, ensureEventPaths, ensureEventSocketDirectory, eventPaths } from './paths.ts';
import { PeopleMatchService } from './people-match.ts';
import { createB2RetainedContentParticipants } from './phase-d-b2-retention.ts';
import {
  createPhaseDWhatsAppOwnerComposition,
  requirePhaseDWhatsAppVisibilitySeam,
} from './phase-d-whatsapp-owner-composition.ts';
import { EventProjectionStore } from './projections.ts';
import { projectControl, readProject } from './projects.ts';
import { type QueueScope, QueueStore } from './queue.ts';
import { QueueDispatcher } from './queue-dispatcher.ts';
import { PERSON, type QueueActor } from './queue-history.ts';
import { tighteningPreviewFor } from './queue-tightening.ts';
import { recoverActivations } from './recovery.ts';
import { GmailReplacementDrains, replacementIntentSummary } from './replacements.ts';
import {
  actedOn,
  clearRestoredMarker,
  clearUntrustedSettings,
  insertVersionPlaceholders,
  mergeRevocations,
  mergeUsage,
  noteBound,
  plainSwitchOff,
  type RestoredSwitchOff,
  raiseCounters,
  recordActedOn,
  restoreNotes,
  switchOffRestoredDatabase,
  takeNote,
  writeBackKeptLive,
} from './restored-database.ts';
import { RETIRED_MASTER_SWEEP_INTERVAL_MS, RetiredMasterSweeper } from './retired-masters.ts';
import { disableRule, removeRule, removeTarget } from './revocations.ts';
import { RuleAnalyseService } from './rule-analyse.ts';
import { RuleReader } from './rule-show.ts';
import { stopLeftoverRunGroups } from './run-groups.ts';
import { EventScheduler } from './scheduler.ts';
import type { ContextGenerator } from './session-context.ts';
import { SessionDispatcher } from './session-dispatcher.ts';
import { SessionQueue, SessionQueueFollower } from './session-queue.ts';
import { isRelaySessionId, relaySessionEvents, relaySessionShow, relaySessionsList } from './session-reads.ts';
import { runSourceOwnerWork, stageWhatsAppBaselineSnapshot } from './source-owner-work.ts';
import { SseDispatcher } from './sse-dispatcher.ts';
import type { SseServer } from './sse-server.ts';
import { TAKE_SWEEP_INTERVAL_MS, TakeOffers, type TakeSweepReport } from './take-offers.ts';
import {
  adoptionLeft,
  type TenantAdoptApplyResultV1,
  type TenantAdoptPlanV1,
  tenantAdoptApply,
  tenantAdoptPlan,
  tenantUses,
} from './tenant-control.ts';
import { isTestProfileState } from './test-profile.ts';
import { recordEventTaint } from './untrusted.ts';
import { bindWallHome, type WallProblem, waitsForAdoption, wallContext, wallProblems } from './wall.ts';
import { WebhookDispatcher } from './webhook-dispatcher.ts';
import type { WebSocketTiming } from './websocket.ts';
import { type CaseControlDeps, caseControl } from './workflow/case-control.ts';
import { composeWorkflows } from './workflow/compose.ts';
import { composeOwnerWorkflowEvents } from './workflow/compose-events.ts';
import { composeNativeSessions, type NativeComposition } from './workflow/compose-native.ts';
import { composeProjects } from './workflow/compose-projects.ts';
import type { WorkflowComposition } from './workflow/contracts.ts';
import type { JudgedAttempt, WorkflowEngine, WorkflowFailpoint } from './workflow/engine.ts';
import { checkRuleDocument, runRuleTest } from './workflow/flow-test.ts';
import { flowJudge } from './workflow/judge-call.ts';
import { type NativeSessionsPreviewV1, nativeSessionsPreviewFor } from './workflow/native-session-approval.ts';
import { RelayWaits } from './workflow/relay-waits.ts';
import { relayTurnInterrupter, runControl } from './workflow/run-show.ts';
import { assertNeedsNoClaudeStream } from './workflow/session-activation.ts';
import { simplifyDocument } from './workflow/simplify.ts';
import { WorkflowDescribeService } from './workflow-describe.ts';
import { WorkflowDiscoverService, workspaceWorkflows } from './workflow-discover.ts';
import { workspaceOfAccount, workspaceOfAccountNow } from './workspace-of.ts';
import { WorktreeRecordSweep } from './worktree-records.ts';
import { WriterQuiescer, withEventWriterLease, withOwnEventWriterLease } from './writer-quiescer.ts';

export { OWNER_CONTROL_WIRE_OPERATIONS } from './control-operation-registry.ts';

export interface EventOwnerStatus extends EventLifecycleStatus {
  readonly owner: 'running';
  /**
   * Started held (§4): a restored database neither switch-off could switch off. The control socket answers, and nothing
   * else runs — no sweep, tick, source or listener — until the reason is fixed and the service started again.
   */
  readonly held?: { readonly reason: string; readonly fix: string } | undefined;
  readonly activationIntents: readonly {
    readonly status: string;
    readonly failureCode: string | null;
    readonly count: number;
  }[];
}

export interface EventOwner {
  status(): EventOwnerStatus;
  /**
   * Runs one serial owner tick, with the workflow engine's pass in its turn, and waits for that pass, any a wake
   * started, and the raised events' deliveries it started; intended for deterministic local embedding and tests. The
   * owner's own ticks never wait for those (W33, 0.37.0 §1).
   */
  tick(): Promise<void>;
  /**
   * Registers a live listener the owner started for one exact immutable subscriber version. The returned cleanup
   * runs when that listener stops, so a later revocation closes only streams held by the matching listener(s).
   */
  registerSseListener(
    input: Pick<SseServer, 'rotate'> & {
      readonly subscriberId: string;
      readonly subscriberVersion: number;
    },
  ): () => void;
  /**
   * Stops the owner cleanly. `for: 'restore'` is core's `backup restore` stopping it to put a backup back: its marker
   * says `restore`, and the desktop app keeps its switch on and starts the service again once the restore is done.
   */
  stop(options?: { readonly for?: 'restore' | undefined }): Promise<void>;
  /** What its stop was asked for, when a request said: `restore`, for core's `backup restore`. */
  readonly stoppedFor?: (() => 'restore' | undefined) | undefined;
  readonly stopped: Promise<void>;
  /**
   * Runs one "nobody took it" sweep now (taking messages §8), as the owner does once a minute; for deterministic local
   * embedding and tests, as `tick` is.
   */
  sweepTakes(): Promise<TakeSweepReport>;
}

interface StartedOwner extends EventOwner {
  readonly paths: EventPaths;
  readonly instance: EventInstanceRecord;
}

export interface EventOwnerOptions {
  readonly stateDir?: string | undefined;
  readonly configDir?: string | undefined;
  /**
   * The Gmail provider boundary for one connected account. Production leaves it unset: the installed Gmail package's
   * own event source, which talks only to Google. An embedding host or a test supplies one — a test must, since the
   * built Gmail package never honours a loopback endpoint override and would reach the real Google.
   */
  readonly gmailSourceFor?:
    | ((input: { readonly accountId: string; readonly alias: string }) => Promise<GmailEventSource>)
    | undefined;
  /** Every Phase-D provider boundary is injectable; tests supply sealed fakes and never reach a real provider. */
  readonly slackSourceFor?:
    | ((input: { readonly accountId: string; readonly alias: string }) => Promise<SlackEventSource>)
    | undefined;
  readonly resendReaderFor?:
    | ((input: { readonly accountId: string; readonly alias: string }) => Promise<ResendEventReader>)
    | undefined;
  readonly whatsappEventOperations?: WhatsAppEventOperations | undefined;
  /**
   * Linear's GraphQL client (0.33.0 design §3.4): its resolver and pinned connections. Production leaves it unset and
   * reaches only api.linear.app; a test gives a loopback fake, and never the real Linear.
   */
  readonly linearClient?: LinearClientOptions | undefined;
  /** Test seam only: replaces D's composition so the missing-seam refusal can be proven on the real start path. */
  readonly phaseDComposition?: typeof createPhaseDWhatsAppOwnerComposition | undefined;
  readonly tickMs?: number | undefined;
  readonly pollIntervalMs?: number | undefined;
  /** Test/embedding clock; every status P sample must use the same injected clock as the owner loop. */
  readonly now?: (() => number) | undefined;
  /** Test-only deterministic identifiers for contract-vector reproduction. */
  readonly newIntentId?: (() => string) | undefined;
  /**
   * Analyse's model transport (0.33.0 §3.3). Production leaves it unset: the pinned, global-only path to the provider's
   * fixed endpoint. A test supplies a loopback fake.
   */
  readonly analyseTransport?: Pick<AnalyseTransport, 'call'> | undefined;
  /**
   * Test-only control transport seam. It receives the production authenticated-request handler without opening a
   * Unix listener, which lets contract tests run in restricted sandboxes while exercising the real owner.
   */
  readonly startControlServer?: ((options: ControlServerOptions) => Promise<RunningControlServer>) | undefined;
  /**
   * A test's stand-ins for the two switch-offs a restored database gets (design 2026-11-20-backups-before-updates §4):
   * each part's own path, and the plain SQL one the start falls back to. Production leaves them unset.
   */
  readonly restoredSwitchOff?: typeof switchOffRestoredDatabase | undefined;
  readonly plainSwitchOff?: typeof plainSwitchOff | undefined;
  /** Task 1 seam: later B3 requests are owned here, not by a second CLI/MCP path. */
  readonly b3OwnerService?: B3OwnerService | undefined;
  /** Test seam only: the normal production owner opens its own SQLite authority. */
  readonly openDatabase?: typeof openEventDatabase | undefined;
  /**
   * The data directory whose `events/laya` holds Laya's verified runtime and model trees, and whose `backups/` the
   * last restore's record and the kept backups' master keys are read from. Production leaves it unset: core's data
   * directory (`agent-events run --data-dir` pins it). A test pins it beside its state directory.
   */
  readonly dataDir?: string | undefined;
  /**
   * Test seam only: where `runEventOwner` hears SIGINT and SIGTERM. Production leaves it unset: the process. A test
   * emits them here, so the test runner's own handlers on the process never run.
   */
  readonly signals?: Pick<NodeJS.EventEmitter, 'once' | 'off'> | undefined;
  /**
   * Test seam only: strict-parsed synthetic reviewed Laya bytes, the content-free sandbox probe spawn, the sealed
   * network the production fetcher dials, a free-space probe, artifact failpoints and the worker start (Task 7's
   * frame-compatible stand-in behind the real boundary proof, as E2 Task 8's supervisor tests start it). Production
   * uses the daemon's shipped assets, this process's platform, no failpoint, and launches only the shipped worker
   * under the macOS sandbox.
   */
  /**
   * The person's home folder, a test seam: a lane binding's folder is shown under it as `~`, and agent sessions find
   * the relay's default homes under it. A test pins a temp folder, so no real home is read; production finds the
   * person's own, and only when one of those first needs it.
   */
  readonly homeDirectory?: string | undefined;
  /**
   * Agent sessions (0.33.0 §3.5), test seams only: the home folder the relay's default homes are found under — a test
   * pins a temp folder, so no real relay home is read — a fake model for generate parts, how often the busy queue asks
   * the relay again, and Claude Stream's switch, which a test of the relay turns `on`. Production uses the person's
   * home, OpenRouter with the person's key and 30 seconds, and keeps Claude Stream `off` (design 2026-11-19 §1):
   * nothing in the app or the CLI turns it on.
   */
  readonly agentSessions?:
    | {
        readonly homeDirectory?: string | undefined;
        readonly generate?: ContextGenerator | undefined;
        readonly reconcileMs?: number | undefined;
        readonly claudeStream?: ClaudeStreamSwitch | undefined;
        /** Test seam: what Settings says of the programs (native sessions design §9.4), with no program asked. */
        readonly programs?: (() => Promise<readonly NativeProgramV1[]>) | undefined;
      }
    | undefined;
  /** Test seam only: a point inside one event delivery's attempt (0.36.0), after which its own gates decide. */
  readonly eventDispatchTestPoint?: EventDispatcherOptions['testPoint'];
  /** Test seam only: the live listeners' WebSocket ping interval and pong deadline (production: 30 and 60 seconds). */
  readonly eventsWebSocket?: WebSocketTiming | undefined;
  /**
   * Workflows (0.36), test seams only: more compositions than the owner's own — a stand-in executor for a kind another
   * track adds, which takes the place of the owner's own executor of that kind — the notifier a notify step raises its
   * notice through, and a crash at a point of a step's life. Production composes every track's part and raises notices
   * on the person's own screen.
   */
  readonly workflows?:
    | {
        readonly parts?: readonly WorkflowComposition[] | undefined;
        readonly notifier?: Notifier | undefined;
        readonly failpoint?: ((point: WorkflowFailpoint) => void) | undefined;
        /** The judge transport a workflow step's judge reaches its provider through: a loopback fake under test. */
        readonly judgeTransport?: JudgeTransport | undefined;
        /** How long a pass claims new steps (0.37.0 §1; production: 5 seconds), shortened under test. */
        readonly passBudgetMs?: number | undefined;
      }
    | undefined;
  readonly laya?:
    | {
        readonly assets?: LayaReviewedAssetSource | undefined;
        readonly platform?: LayaPlatformProbe | undefined;
        readonly network?: LayaArtifactNetwork | undefined;
        readonly freeBytes?: (() => Promise<number>) | undefined;
        readonly failpoint?: LayaArtifactFailpoint | undefined;
        readonly startWorker?: LayaWorkerStart | undefined;
      }
    | undefined;
  /**
   * Taking messages (design 2026-10-26, §8), test seams only: how a "nobody took it" notice is raised — `null` raises
   * none — and how often the sweep runs. Production uses core's notifier for this system, once a minute.
   */
  readonly takes?:
    | {
        readonly notify?: Notifier | null | undefined;
        readonly sweepMs?: number | undefined;
      }
    | undefined;
  /**
   * Test seam only: how often the owner looks for retired master keys no kept backup needs any more (design
   * 2026-11-20-backups-before-updates §2). Production looks once a minute.
   */
  readonly retiredMasterSweepMs?: number | undefined;
}

/**
 * The owner owns the live loopback listeners rather than copying their stream state into an operator control. A
 * removal closes only the exact immutable subscriber version, and a listener that unregisters while it is being
 * closed is harmless.
 */
export class OwnerSseStreamRegistry {
  readonly #listeners = new Map<string, Set<Pick<SseServer, 'rotate'>>>();

  register(
    input: Pick<SseServer, 'rotate'> & { readonly subscriberId: string; readonly subscriberVersion: number },
  ): () => void {
    const key = `${input.subscriberId}\u0000${input.subscriberVersion}`;
    const listeners = this.#listeners.get(key) ?? new Set<Pick<SseServer, 'rotate'>>();
    listeners.add(input);
    this.#listeners.set(key, listeners);
    return () => {
      listeners.delete(input);
      if (listeners.size === 0) this.#listeners.delete(key);
    };
  }

  closeSubscriberStreams(input: { readonly subscriberId: string; readonly subscriberVersion: number }): void {
    // Generation zero cannot be a stored bearer generation; it invalidates every admitted stream synchronously.
    this.rotate({ ...input, generation: 0 });
  }

  /** For a token rotation, pass the persisted new generation to every live exact-version SSE listener synchronously. */
  rotate(input: {
    readonly subscriberId: string;
    readonly subscriberVersion: number;
    readonly generation: number;
  }): void {
    const key = `${input.subscriberId}\u0000${input.subscriberVersion}`;
    const listeners = this.#listeners.get(key);
    if (listeners === undefined) return;
    for (const listener of [...listeners]) listener.rotate(input);
  }
}

interface OwnerDeliveryFenceOptions {
  readonly store: Awaited<ReturnType<typeof openEventDatabase>>;
  readonly approvals: Pick<ApprovalStore, 'get'>;
  readonly config: Pick<ConfigStore, 'load'>;
  readonly whatsappVisibilityFence: {
    withCurrentDryRunVisibility<T>(
      input: { readonly accountId: string; readonly whatsappMessageId: string },
      recheck: () => Promise<void>,
      commit: () => T,
    ): Promise<T | undefined>;
  };
}

/**
 * D2/D7/D9's one retry/drop fence. Configuration and approval stores are asynchronous, so their fresh reads happen
 * immediately before the one IMMEDIATE transaction; the transaction then repeats every SQLite authority predicate
 * before synchronously running the control work. WhatsApp adds its concrete list lock around that same transaction.
 */
export function createOwnerDeliveryWriteFence(
  options: OwnerDeliveryFenceOptions,
): <T>(request: B3DeliveryWriteFenceRequest, work: () => T) => Promise<T> {
  return async <T>(request: B3DeliveryWriteFenceRequest, work: () => T): Promise<T> => {
    const preflight = async (): Promise<void> => {
      await assertLiveEventAccount(options.config, { source: request.source, accountId: request.accountId });
      await assertDisclosable({
        database: options.store.database,
        approvals: options.approvals,
        config: options.config,
        accountId: request.accountId,
        boundary: 'dispatch',
        ruleId: request.ruleId,
        ruleVersion: request.ruleVersion,
        targetId: request.targetId,
        targetVersion: request.targetVersion,
        switchGeneration: request.switchGeneration,
      });
    };
    const commit = (): T =>
      options.store.immediate(() => {
        assertLiveDeliveryControlAuthority(options.store.database, request);
        return work();
      });
    if (request.source !== 'whatsapp' || request.whatsappMessageId === null) {
      await preflight();
      return commit();
    }
    const result = await options.whatsappVisibilityFence.withCurrentDryRunVisibility(
      { accountId: request.accountId, whatsappMessageId: request.whatsappMessageId },
      preflight,
      commit,
    );
    if (result === undefined)
      throw new CommsError('APPROVAL_VOID', 'the WhatsApp event is no longer visible to this subscriber control');
    return result;
  };
}

function assertLiveDeliveryControlAuthority(
  database: Awaited<ReturnType<typeof openEventDatabase>>['database'],
  request: B3DeliveryWriteFenceRequest,
): void {
  const row = database
    .prepare(
      `SELECT delivery.id, delivery.account_id, delivery.rule_id, delivery.rule_version, delivery.target_id,
              delivery.target_version, delivery.subscriber_id, delivery.subscriber_version, delivery.switch_generation,
              delivery.whatsapp_message_id, rule.document AS rule_document
         FROM deliveries AS delivery
         JOIN rule_versions AS rule ON rule.rule_id = delivery.rule_id AND rule.version = delivery.rule_version
        WHERE delivery.id = ?`,
    )
    .get(request.deliveryId) as
    | {
        id: string;
        account_id: string;
        rule_id: string;
        rule_version: number;
        target_id: string;
        target_version: number;
        subscriber_id: string | null;
        subscriber_version: number | null;
        switch_generation: number;
        whatsapp_message_id: string | null;
        rule_document: string;
      }
    | undefined;
  if (
    row === undefined ||
    row.account_id !== request.accountId ||
    row.rule_id !== request.ruleId ||
    row.rule_version !== request.ruleVersion ||
    row.target_id !== request.targetId ||
    row.target_version !== request.targetVersion ||
    row.subscriber_id !== request.subscriberId ||
    row.subscriber_version !== request.subscriberVersion ||
    row.switch_generation !== request.switchGeneration ||
    row.whatsapp_message_id !== request.whatsappMessageId ||
    sourceOfDeliveryRule(row.rule_document) !== request.source ||
    !hasLiveDeliveryLineage(database, row)
  )
    throw new CommsError('APPROVAL_VOID', 'the delivery authority changed before this control write');
  const settings = database
    .prepare('SELECT enabled, switch_generation FROM event_settings WHERE singleton = 1')
    .get() as { enabled: number; switch_generation: number } | undefined;
  if (settings?.enabled !== 1 || settings.switch_generation !== request.switchGeneration)
    throw new CommsError('APPROVAL_VOID', 'the event switch changed before this control write');
  if (request.subscriberId !== null) {
    const subscriber = database
      .prepare(
        'SELECT 1 AS present FROM subscriber_versions WHERE subscriber_id = ? AND version = ? AND revoked_at IS NULL',
      )
      .get(request.subscriberId, request.subscriberVersion);
    if (subscriber === undefined)
      throw new CommsError('APPROVAL_VOID', 'the exact subscriber version changed before this control write');
  }
}

function sourceOfDeliveryRule(document: string): SourceOptions['channel'] {
  try {
    return normaliseSourceOptions((JSON.parse(document) as { source?: { options?: unknown } }).source?.options).channel;
  } catch {
    throw new CommsError('APPROVAL_VOID', 'the workflow source of this delivery is no longer valid');
  }
}

interface OwnerB3ControlServiceOptions {
  readonly store: Awaited<ReturnType<typeof openEventDatabase>>;
  readonly ports: B3ControlPorts;
  /** The production owner gives target resume the same fresh core account registry as disclosure fencing. */
  readonly config: Pick<ConfigStore, 'load'>;
  readonly activations: Pick<ActivationRuntime, 'issueApprovalViewChallenge'> &
    Partial<
      Pick<
        ActivationRuntime,
        | 'prepareJudgeBudget'
        | 'prepareJudgeKind'
        | 'cancelForJudgeKindInTransaction'
        | 'cancelForRevocationInTransaction'
        | 'refuseUnshown'
      >
    >;
  readonly cipher: Pick<EventRecordCipher, 'encrypt'>;
  /** A B3 secret command writes only this content-free receipt-shaped audit record. */
  readonly audit?: Pick<AuditLog, 'append'> | undefined;
  /**
   * Whether this event service's own state folder is a test profile's (`isTestProfileState`): the only one the local test
   * build may make a subscriber's or target's secret in (screens rework §8). None is, unless the owner says so.
   */
  readonly testProfile?: (() => boolean) | undefined;
  readonly targetTestTransport?: FixedSyntheticTargetTransport | undefined;
  /** The production exact-projection reader is composed by the owner, never by a public adapter. */
  readonly retainedRuleTest?: Pick<RetainedRuleTestControl, 'test'> | undefined;
  /** Task 9's fixed synthetic judge tester is composed by the owner alongside the real secret reader. */
  readonly judgeTest?: (Pick<JudgeTestControl, 'test'> & Partial<Pick<JudgeTestControl, 'testPending'>>) | undefined;
  readonly holdResolver?: Pick<HoldResolver, 'resolve'> | undefined;
  /** E2's artifact manager; without it the Laya operations keep B3 v1's frozen typed `E2_REQUIRED` answers. */
  readonly laya?: LayaArtifactManager | undefined;
  /**
   * The §8 lines of the sessions a pending version starts (native sessions design 2026-11-21 §9.2; review M3), from its
   * document and what its activation read when it was prepared: the person's approval view only.
   */
  readonly nativeSessionsPreview?:
    | ((document: ActivationDocumentV1, effect: unknown) => NativeSessionsPreviewV1 | undefined)
    | undefined;
  readonly now?: (() => number) | undefined;
}

/** Composes every Task 3/4 control behind the authenticated owner; public adapters never reach a runtime class. */
export function createOwnerB3ControlService(options: OwnerB3ControlServiceOptions): B3OwnerService {
  const now = options.now ?? Date.now;
  const judgeActivations =
    typeof options.activations.prepareJudgeBudget === 'function' &&
    typeof options.activations.prepareJudgeKind === 'function' &&
    typeof options.activations.cancelForJudgeKindInTransaction === 'function' &&
    typeof options.activations.cancelForRevocationInTransaction === 'function'
      ? options.activations
      : undefined;
  const operator = new B3OperatorControl({
    store: options.store,
    ports: options.ports,
    now,
    ...(judgeActivations === undefined
      ? {}
      : {
          activations: judgeActivations as Pick<
            ActivationRuntime,
            | 'prepareJudgeBudget'
            | 'prepareJudgeKind'
            | 'cancelForJudgeKindInTransaction'
            | 'cancelForRevocationInTransaction'
          >,
        }),
    // Only `test` reaches the operator control, still bound to its control: an unbound method loses `this` and its
    // private store, and every CLI/MCP judge test then failed as a generic refusal.
    ...(options.judgeTest === undefined ? {} : { judgeTest: { test: options.judgeTest.test.bind(options.judgeTest) } }),
    ...(options.holdResolver === undefined ? {} : { holdResolver: options.holdResolver }),
    ...(options.laya === undefined ? {} : { laya: options.laya }),
    config: options.config,
  });
  const target = (pendingOrigin?: PendingTargetOrigin) =>
    new B3TargetTestControl({
      store: options.store,
      ports: options.ports,
      config: options.config,
      // The owner has no target-specific synthetic transport before the real transport owner is selected. Dry-run
      // tests are a sealed local success; a network target cannot be reached by this fallback.
      transport:
        options.targetTestTransport ??
        (async ({ target: selected }: { readonly target: { readonly kind: string } }) => {
          // A queue target is local too: its test reaches nothing and puts nothing in the person's list.
          if (selected.kind !== 'dry-run' && selected.kind !== 'queue')
            throw new CommsError('CONFIG', 'the selected target has no owner-composed synthetic test transport');
        }),
      ...(pendingOrigin === undefined
        ? {}
        : {
            pending: {
              verify: (selector) =>
                verifyPendingTargetContext({
                  database: options.store.database,
                  selector,
                  origin: pendingOrigin,
                  now,
                  approvalView: () => livePendingTargetChallenge(options.store, selector, pendingOrigin, now),
                }),
            },
          }),
      now,
    });
  const resume = new TargetResumeControl({
    store: options.store,
    ports: options.ports,
    config: options.config,
    // TargetResumeControl holds the shared lease before calling this seal and through its immediate commit.
    resetSealer: ({ id, plaintext }) =>
      options.cipher.encrypt(
        { table: 'system_reset_outbox', column: 'encryptedRecord', key: [{ type: 'text', value: id }] },
        plaintext,
      ),
    now,
  });
  return {
    // Sending again a delivery that gave up (screens rework §8): the person's, reached only through the owner's own
    // `delivery-resend` wire, after their origin is checked and audited there.
    resendDelivery: (deliveryId: string) => operator.resendDelivery(deliveryId),
    async handle(request: B3OwnerRequest): Promise<unknown> {
      if (isB3SecretOperation(request.operation)) {
        // C has not supplied its non-forgeable secret-window capability.  The control hello's client name is only a
        // caller assertion, so every value except the terminal origin is refused before parsing secret-shaped args or
        // touching the Task 2 secret control — and, from 0.37 (screens rework §8), the person's attested-app origin for
        // a subscriber's or target's token, signing secret or secret address, which the CLI sends only once core's
        // `desktopAppOrigin` found the Agent Comms app started it (a speed bump, as for judge setup, not a boundary).
        const fromApp = appSecretOrigin(request, options.testProfile ?? (() => false));
        const receipt = { ...secretAuditReceipt(request), ...(fromApp ? { surface: 'app' as const } : {}) };
        if (request.origin !== B3_SECRET_TERMINAL_ORIGIN && !fromApp) {
          await appendSecretAudit(options.audit, {
            ...receipt,
            outcome: 'refused',
            reason: 'APP_SECRET_CAPABILITY_UNAVAILABLE',
          });
          return {
            kind: 'unavailable',
            code: 'APP_SECRET_CAPABILITY_UNAVAILABLE',
          } satisfies B3SecretCapabilityUnavailableV1;
        }
        try {
          const result = await handleTerminalSecretOperation(options.ports.secrets, request);
          await appendSecretAudit(options.audit, { ...receipt, outcome: 'ok' });
          return result;
        } catch (error) {
          await appendSecretAudit(options.audit, { ...receipt, outcome: 'failed' });
          throw error;
        }
      }
      switch (request.operation) {
        case 'approvalView':
          return approvalViewFromOwner(
            options.store,
            options.activations,
            now,
            request.args,
            options.laya !== undefined,
            request.args.agentView === true,
            options.nativeSessionsPreview,
          );
        case 'ruleTest':
          // A workflow with a flow is walked over the example, each step answering as asked or with its first outcome
          // (0.36.0 §7.7): no I/O; one without a flow is tested as before.
          return runRuleTest({
            document: request.args.document,
            catalogue: request.args.catalogue as never,
            outcomes: request.args.outcomes,
            installationId: options.store.installationId,
            now,
            workspaceOf: workspaceOfAccount(options.config),
          });
        case 'ruleTestRetained':
          if (options.retainedRuleTest === undefined)
            throw new CommsError('CONFIG', 'the owner has no retained workflow-test reader');
          return options.retainedRuleTest.test(request.args);
        case 'targetTest': {
          const pendingOrigin = pendingTargetOrigin(request.origin);
          if (pendingOrigin !== undefined) return target(pendingOrigin).test(request.args);
          return target().test({
            kind: 'active',
            targetId: requiredText(request.args.targetId, 'target id'),
            targetVersion: requiredVersion(request.args.targetVersion, 'target version'),
          });
        }
        case 'targetResume':
          return resume.resume({
            targetId: requiredText(request.args.targetId, 'target id'),
            targetVersion: requiredVersion(request.args.targetVersion, 'target version'),
          });
        case 'judgeTest': {
          const selector = request.args;
          if (!isPendingRuleJudgeTestSelector(selector)) return operator.handle(request);
          if (options.judgeTest?.testPending === undefined)
            throw new CommsError('CONFIG', 'judge test is not composed for this operator control');
          const pendingOrigin = pendingRuleJudgeTestOrigin(request.origin);
          if (pendingOrigin === undefined)
            throw new CommsError(
              'APPROVAL_VOID',
              'a pending workflow judge test is available only from the terminal approval flow or app approval screen',
            );
          const authority = await verifyPendingRuleJudgeTestContext({
            database: options.store.database,
            selector,
            origin: pendingOrigin,
            now,
            approvalView: () => livePendingTargetChallenge(options.store, selector, pendingOrigin, now),
          });
          return options.judgeTest.testPending(authority);
        }
        case 'decideHeld':
          if (request.origin !== B3_SECRET_TERMINAL_ORIGIN && request.origin !== 'app-approval-screen')
            throw new CommsError('APPROVAL_REQUIRED', 'a held decision can be resolved only from a terminal or app');
          return operator.handle(request);
        case 'addJudge':
        case 'updateJudge':
          // A local judge's model is asked of its server before the version is stored, as at judge setup and approval,
          // and one it runs elsewhere is refused (keys review, finding 5). The CLI, MCP and the app all come this way.
          await assertLocalJudgeDocumentStaysHere(request.args.document);
          return operator.handle(request);
        default:
          return operator.handle(request);
      }
    },
  };
}

/**
 * The D2 secret operations the attested app may do for the person (screens rework §8): a subscriber's or target's
 * token, signing secret or secret address — never a hosted judge's key or the secret store's migration. Its origin is
 * the person's setup origin of the release app, or of the local test build in its own test profile only.
 */
const APP_SECRET_OPERATIONS: ReadonlySet<string> = new Set([
  'targetSecretCreate',
  'targetSecretRotate',
  'targetUrlSet',
  'subscriberTokenCreate',
  'subscriberTokenRotate',
  'subscriberSecretCreate',
  'subscriberSecretRotate',
  'subscriberUrlSet',
]);

function appSecretOrigin(request: B3OwnerRequest, testProfile: () => boolean): boolean {
  if (!APP_SECRET_OPERATIONS.has(request.operation)) return false;
  if (request.origin === PERSON_SETUP_ORIGINS.desktopApp) return true;
  return request.origin === PERSON_SETUP_ORIGINS.desktopAppTestBuild && testProfile();
}

/** The event audit contains only D2's operation, exact safe owner identity, closed outcome, and AuditLog's time. */
async function appendSecretAudit(
  audit: Pick<AuditLog, 'append'> | undefined,
  receipt: Readonly<{
    operation: B3OwnerRequest['operation'];
    outcome: 'ok' | 'failed' | 'refused';
    /** A closed refusal code; core's audit outcome stays its own shared vocabulary. */
    reason?: 'APP_SECRET_CAPABILITY_UNAVAILABLE' | undefined;
    ids?: Readonly<Record<string, string>> | undefined;
    /** Where the person was when it was the attested app (screens rework §8); a terminal's line names none, as before. */
    surface?: 'app' | undefined;
  }>,
): Promise<void> {
  if (audit === undefined) return;
  await audit.append({
    inboxId: '',
    operation: `events.${receipt.operation}`,
    outcome: receipt.outcome,
    ...(receipt.reason === undefined ? {} : { reason: receipt.reason }),
    ...(receipt.ids === undefined ? {} : { ids: receipt.ids }),
    ...(receipt.surface === undefined ? {} : { surface: receipt.surface, origin: receipt.surface }),
  });
}

/**
 * Extracts only identifiers that D2 permits in an audit row, before either the origin gate or secret control. A
 * refused origin therefore records its closed outcome without parsing hidden material, URL components, migration
 * destination, or any other caller argument.
 */
function secretAuditReceipt(request: B3OwnerRequest): Readonly<{
  operation: B3OwnerRequest['operation'];
  ids?: Readonly<Record<string, string>> | undefined;
}> {
  switch (request.operation) {
    case 'targetSecretCreate':
    case 'targetSecretRotate':
      return {
        operation: request.operation,
        ids: auditOwnerIdentity('targetId', request.args.targetId, request.args.version),
      };
    case 'targetUrlSet':
      return {
        operation: request.operation,
        ids: auditOwnerIdentity('targetId', request.args.targetId, request.args.newVersion),
      };
    case 'subscriberTokenCreate':
    case 'subscriberTokenRotate':
    case 'subscriberSecretCreate':
    case 'subscriberSecretRotate':
    case 'subscriberUrlSet':
      return {
        operation: request.operation,
        ids: auditOwnerIdentity('subscriberId', request.args.subscriberId, request.args.version),
      };
    case 'judgeKeySet':
    case 'judgeKeyRotate':
      return {
        operation: request.operation,
        ids: auditOwnerIdentity('judgeId', request.args.judgeId, request.args.version),
      };
    case 'migrateSecrets':
      return { operation: request.operation };
    default:
      throw new CommsError('USAGE', 'the local secret operation is not recognised');
  }
}

/** Audit a valid D2 subject id independently, then add its version only if the version is independently valid. */
function auditOwnerIdentity(
  idName: 'targetId' | 'subscriberId' | 'judgeId',
  id: unknown,
  version: unknown,
): Readonly<Record<string, string>> | undefined {
  if (typeof id !== 'string' || id.length === 0) return undefined;
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) return { [idName]: id };
  return { [idName]: id, version: String(version) };
}

function pendingTargetOrigin(origin: string | undefined): PendingTargetOrigin | undefined {
  if (origin === 'terminal-approval' || origin === 'app-approval-screen') return origin;
  return undefined;
}

function pendingRuleJudgeTestOrigin(origin: string | undefined): PendingRuleJudgeTestOrigin | undefined {
  if (origin === 'terminal-approval' || origin === 'app-approval-screen') return origin;
  return undefined;
}

/**
 * Re-reads the daemon's durable challenge row instead of trusting a caller label. The raw challenge is never read
 * from storage; its supplied value must hash to the active daemon value, then is passed only to Task 3's exact
 * selector verifier. A terminal prompt has no deadline, while an approval-screen view must retain its live deadline.
 */
async function livePendingTargetChallenge(
  store: Awaited<ReturnType<typeof openEventDatabase>>,
  selector: { readonly approvalId: string; readonly digest: string; readonly challenge: string },
  origin: PendingTargetOrigin,
  now: () => number,
): Promise<{
  readonly approvalId: string;
  readonly digest: string;
  readonly challenge: string;
  readonly expiresAt: number;
}> {
  const row = store.database
    .prepare(
      `SELECT state, origin, challenge_hash, expires_at
       FROM activation_view_challenges WHERE approval_id = ?`,
    )
    .get(selector.approvalId) as
    | {
        readonly state: string;
        readonly origin: string;
        readonly challenge_hash: string | null;
        readonly expires_at: number | null;
      }
    | undefined;
  const expectedChallengeOrigin = origin === 'terminal-approval' ? 'terminal' : 'view';
  const terminal = expectedChallengeOrigin === 'terminal';
  if (
    row === undefined ||
    row.state !== 'active' ||
    row.origin !== expectedChallengeOrigin ||
    typeof row.challenge_hash !== 'string' ||
    sha256Hex(selector.challenge) !== row.challenge_hash ||
    (terminal
      ? row.expires_at !== null
      : typeof row.expires_at !== 'number' || !Number.isSafeInteger(row.expires_at) || row.expires_at <= now())
  )
    throw new CommsError('APPROVAL_VOID', 'the approval challenge is stale or does not bind this pending activation');
  return {
    approvalId: selector.approvalId,
    digest: selector.digest,
    challenge: selector.challenge,
    expiresAt: terminal ? Number.MAX_SAFE_INTEGER : (row.expires_at as number),
  };
}

async function handleTerminalSecretOperation(
  secrets: B3ControlPorts['secrets'],
  request: B3OwnerRequest,
): Promise<unknown> {
  switch (request.operation) {
    case 'targetSecretCreate':
      return terminalSecretResult(
        await secrets.targetSecretCreate({
          targetId: requiredText(request.args.targetId, 'target id'),
          version: requiredVersion(request.args.version, 'target version'),
        }),
      );
    case 'targetSecretRotate':
      return terminalSecretResult(
        await secrets.targetSecretRotate({
          targetId: requiredText(request.args.targetId, 'target id'),
          version: requiredVersion(request.args.version, 'target version'),
        }),
      );
    case 'targetUrlSet':
      return secrets.targetUrlSet({
        targetId: requiredText(request.args.targetId, 'target id'),
        ...(request.args.predecessorVersion === undefined
          ? {}
          : { predecessorVersion: requiredVersion(request.args.predecessorVersion, 'predecessor version') }),
        ...(request.args.inertDraft === undefined
          ? {}
          : { inertDraft: requiredRecord(request.args.inertDraft, 'inert target draft') }),
        newVersion: requiredVersion(request.args.newVersion, 'new target version'),
        hiddenUrl: requiredText(request.args.hidden, 'hidden webhook URL'),
      });
    case 'subscriberTokenCreate':
      return terminalSecretResult(
        await secrets.subscriberTokenCreate({
          subscriberId: requiredText(request.args.subscriberId, 'subscriber id'),
          version: requiredVersion(request.args.version, 'subscriber version'),
        }),
      );
    case 'subscriberTokenRotate':
      return terminalSecretResult(
        await secrets.subscriberTokenRotate({
          subscriberId: requiredText(request.args.subscriberId, 'subscriber id'),
          version: requiredVersion(request.args.version, 'subscriber version'),
        }),
      );
    case 'subscriberSecretCreate':
      return terminalSecretResult(
        await secrets.subscriberSecretCreate({
          subscriberId: requiredText(request.args.subscriberId, 'subscriber id'),
          version: requiredVersion(request.args.version, 'subscriber version'),
        }),
      );
    case 'subscriberSecretRotate':
      return terminalSecretResult(
        await secrets.subscriberSecretRotate({
          subscriberId: requiredText(request.args.subscriberId, 'subscriber id'),
          version: requiredVersion(request.args.version, 'subscriber version'),
        }),
      );
    case 'subscriberUrlSet':
      return secrets.subscriberUrlSet({
        subscriberId: requiredText(request.args.subscriberId, 'subscriber id'),
        version: requiredVersion(request.args.version, 'new subscriber version'),
        hiddenUrl: requiredText(request.args.hidden, 'hidden webhook URL'),
      });
    case 'judgeKeySet':
      return secrets.judgeKeySet({
        judgeId: requiredText(request.args.judgeId, 'judge id'),
        version: requiredVersion(request.args.version, 'judge version'),
        hidden: HumanSecret.fromTrustedInput(requiredText(request.args.hidden, 'hidden judge key')),
      });
    case 'judgeKeyRotate':
      return secrets.judgeKeyRotate({
        judgeId: requiredText(request.args.judgeId, 'judge id'),
        version: requiredVersion(request.args.version, 'judge version'),
        hidden: HumanSecret.fromTrustedInput(requiredText(request.args.hidden, 'hidden judge key')),
      });
    case 'migrateSecrets': {
      const to = request.args.to;
      if (to !== 'file' && to !== 'keychain')
        throw new CommsError('USAGE', 'secret migration destination is file or keychain');
      return secrets.migrateTo(to);
    }
    default:
      throw new CommsError('USAGE', 'the local secret operation is not recognised');
  }
}

/** The only serialization point for generated material; every other secret operation returns a receipt. */
function terminalSecretResult(receipt: SecretReceipt): unknown {
  const reveal = consumeGeneratedTerminalReveal(receipt);
  return reveal === null ? receipt : { receipt, terminalReveal: reveal };
}

/**
 * The authoritative approval view. With E2's artifact manager composed the owner answers B3 control v3, whose view of
 * a rule naming a Laya judge also carries D11's Laya limits, from the same reviewed assets as the enablement.
 */
async function approvalViewFromOwner(
  store: Awaited<ReturnType<typeof openEventDatabase>>,
  activations: Pick<ActivationRuntime, 'issueApprovalViewChallenge'> &
    Partial<Pick<ActivationRuntime, 'refuseUnshown'>>,
  now: () => number,
  args: Readonly<Record<string, unknown>>,
  layaJudges = false,
  agentView = false,
  nativeSessionsPreview?: OwnerB3ControlServiceOptions['nativeSessionsPreview'],
): Promise<B3ApprovalViewResultV1 | B3LayaRuleApprovalReadyV3 | AgentApprovalViewV1> {
  const approvalId = requiredText(args.approvalId, 'approval id');
  const digest = requiredText(args.digest, 'approval digest');
  const row = store.database
    .prepare('SELECT id, document, digest, effect, status FROM activation_intents WHERE approval_id = ?')
    .get(approvalId) as { id: string; document: string; digest: string; effect: string; status: string } | undefined;
  if (row === undefined || row.status !== 'pending') return { kind: 'STALE_APPROVAL' };
  if (row.digest !== digest) return { kind: 'DIGEST_MISMATCH' };
  const preview = normaliseActivationDocument(JSON.parse(row.document));
  const subscription = subscriptionPreviewFor(store.database, preview);
  const layaJudge = layaJudges
    ? layaJudgePreviewFor(preview, layaJudgeTermsFor(layaEnablementInputsFor(store.database)))
    : undefined;
  // An agent's view — the event service's MCP server, or `approval view` from an agent's shell (0.34.0 design B7, review
  // finding 3): the preview alone. No challenge is issued for it, so nothing an agent holds can answer `approve`, and
  // one the person is answering at their terminal stays theirs. The caller's flag only narrows.
  if (agentView)
    return {
      kind: 'READY',
      approvalId,
      digest: row.digest,
      preview,
      ...(layaJudge === undefined ? {} : { layaJudge }),
      ...(subscription === undefined ? {} : { subscription }),
    };
  // The sessions it starts, in §8's words (review M3): the person's view alone, since they name its worktree roots.
  // Lines that cannot be built are never left out (review, low): the person is told so, no challenge is issued, and
  // that version's approval is refused (`SESSION_DETAILS_UNREADABLE`), so nothing approves it unseen.
  let sessions: NativeSessionsPreviewV1 | undefined;
  try {
    sessions = nativeSessionsPreview?.(preview, (JSON.parse(row.effect) as { attachment?: unknown }).attachment);
  } catch {
    await activations.refuseUnshown?.(approvalId).catch(() => undefined);
    throw new CommsError(
      'APPROVAL_VOID',
      'the session details could not be read, so this version cannot be approved: prepare it again',
      { details: { reason: 'SESSION_DETAILS_UNREADABLE' } },
    );
  }
  const nextExpiry = now() + 5 * 60 * 1_000;
  const challenge = await activations.issueApprovalViewChallenge(approvalId, nextExpiry);
  if (challenge === null) return { kind: 'CHALLENGE_EXPIRED' };
  return {
    kind: 'READY',
    approvalId,
    digest: row.digest,
    preview,
    ...(sessions === undefined ? {} : { nativeSessions: sessions }),
    pendingTargetSelectors: pendingTargetSelectorsForApproval({
      activationId: row.id,
      approvalId,
      digest: row.digest,
      challenge,
      preview,
    }),
    challenge: { approvalId, digest: row.digest, challenge, expiresAt: nextExpiry },
    ...(layaJudge === undefined ? {} : { layaJudge }),
    ...(subscription === undefined ? {} : { subscription }),
  };
}

export interface TerminalApprovalStart {
  readonly challenge: string;
  readonly pendingTargetSelectors: readonly B3PendingTargetSelectorV1[];
  /** Sidecar-only; never part of the pinned v1 approval-view result. */
  readonly pendingRuleJudgeTestSelectors: readonly PendingRuleJudgeTestSelector[];
}

/**
 * The interactive terminal receives a selector only after it owns a terminal challenge.  Ordinary raw callers retain
 * the historical string result; the label is not an authority boundary, only the repository's supplied surface.
 */
export async function issueTerminalApprovalChallenge(input: {
  readonly store: Awaited<ReturnType<typeof openEventDatabase>>;
  readonly activations: Pick<ActivationRuntime, 'issueChallenge'>;
  readonly approvalId: string;
  readonly origin: string | undefined;
}): Promise<string | TerminalApprovalStart> {
  const challenge = await input.activations.issueChallenge(input.approvalId);
  if (input.origin !== 'terminal-approval') return challenge;
  const row = input.store.database
    .prepare('SELECT id, document, digest, status FROM activation_intents WHERE approval_id = ?')
    .get(input.approvalId) as { id: string; document: string; digest: string; status: string } | undefined;
  if (row === undefined || row.status !== 'pending')
    throw new CommsError('APPROVAL_VOID', 'the approval is no longer pending');
  const preview = normaliseActivationDocument(JSON.parse(row.document));
  return {
    challenge,
    pendingTargetSelectors: pendingTargetSelectorsForApproval({
      activationId: row.id,
      approvalId: input.approvalId,
      digest: row.digest,
      challenge,
      preview,
    }),
    pendingRuleJudgeTestSelectors: pendingRuleJudgeTestSelectorsForApproval({
      activationId: row.id,
      approvalId: input.approvalId,
      digest: row.digest,
      challenge,
      preview,
    }),
  };
}

/** These bindings are produced from the owner row alone, never reconstructed from a desktop or terminal request. */
function pendingTargetSelectorsForApproval(input: {
  readonly activationId: string;
  readonly approvalId: string;
  readonly digest: string;
  readonly challenge: string;
  readonly preview: ReturnType<typeof normaliseActivationDocument>;
}): readonly B3PendingTargetSelectorV1[] {
  if (input.preview.kind !== 'rule' || !('rule' in input.preview)) return [];
  const rule = input.preview.rule;
  return rule.targets.map((target) => ({
    kind: 'pending-activation',
    activationId: input.activationId,
    ruleId: rule.ruleId,
    ruleVersion: rule.version,
    targetId: target.targetId,
    targetVersion: target.version,
    approvalId: input.approvalId,
    digest: input.digest,
    challenge: input.challenge,
  }));
}

/** This approval-flow-only sidecar derives the exact judge selector from the same owner-held pending preview. */
function pendingRuleJudgeTestSelectorsForApproval(input: {
  readonly activationId: string;
  readonly approvalId: string;
  readonly digest: string;
  readonly challenge: string;
  readonly preview: ReturnType<typeof normaliseActivationDocument>;
}): readonly PendingRuleJudgeTestSelector[] {
  if (input.preview.kind !== 'rule' || !('rule' in input.preview)) return [];
  const rule = input.preview.rule;
  const agentic = rule.agentic;
  if (agentic === undefined) return [];
  return [
    {
      kind: 'pending-rule-judge-test',
      activationId: input.activationId,
      ruleId: rule.ruleId,
      ruleVersion: rule.version,
      judgeId: agentic.judge.judgeId,
      judgeVersion: agentic.judge.version,
      approvalId: input.approvalId,
      digest: input.digest,
      challenge: input.challenge,
    },
  ];
}

export async function startEventOwner(options: EventOwnerOptions = {}): Promise<EventOwner> {
  assertControlSupported();
  const stateDir = options.stateDir ?? resolvePaths().stateDir;
  const paths = await ensureEventPaths(eventPaths(stateDir));
  await ensureEventSocketDirectory(paths);
  assertSocketPathFits(controlEndpoint(paths));
  await verifyPrivateSocketDirectory(paths);
  const lock = await acquireWithStaleRecovery(paths);
  const started = { owner: false };
  let opened: { close(): void } | undefined;
  try {
    // What a run of `claude` or `codex` left running when the service before this one was killed mid-run (LOW 6): its
    // group stopped now, while this one holds the lock and before it starts anything. Never throws.
    await stopLeftoverRunGroups(paths.root);
    return await startOwnerWithLock(options, stateDir, paths, lock, started, (database) => {
      opened = database;
    });
  } catch (error) {
    // A start refused before the owner existed — a database, secret-store, composition or seam failure — releases
    // what it took, so the next start is not blocked by this process; once the owner exists its stop() does that.
    if (!started.owner) {
      opened?.close();
      await lock.release();
    }
    throw error;
  }
}

async function startOwnerWithLock(
  options: EventOwnerOptions,
  stateDir: string,
  paths: EventPaths,
  lock: EventOwnerLock,
  started: { owner: boolean },
  onDatabase: (database: { close(): void }) => void,
): Promise<EventOwner> {
  const database = await (options.openDatabase ?? openEventDatabase)({ stateDir });
  onDatabase(database);
  const now = options.now ?? Date.now;
  const lifecycle = new EventLifecycle(database, now);
  // The only event service the local test build may change is a test profile's (security review of 0.34.0, finding 1):
  // read when a test build asks, from this owner's own state folder and the account's own home — a test's home seam,
  // otherwise `os.userInfo()`'s, never the environment's.
  const testProfile = () => isTestProfileState(stateDir, options.homeDirectory ?? accountHome());
  const core = openCore({
    pathOverrides: {
      stateDir,
      ...(options.configDir === undefined ? {} : { configDir: options.configDir }),
    },
    now: () => new Date(now()),
  });
  // A key rotation keeps the master key it retires while a backup kept in this data folder was taken under it (design
  // 2026-11-20-backups-before-updates §2), so that backup's sealed rows still open; the sweeper lets it go after.
  const backupsDataDir = options.dataDir ?? core.paths.dataDir;
  const eventSecrets = await openEventSecretStore({
    database: database.database,
    paths: database.paths,
    configDir: core.paths.configDir,
    backupsNeed: () => eventMasterKeysKept(backupsDataDir),
  });
  const writerQuiescer = new WriterQuiescer();
  const cipher = new EventRecordCipher(database.database, eventSecrets, writerQuiescer);
  // Kept findings (design 2026-11-23 §4): what Discover found, sealed with the same cipher as a real test case.
  const findings = new DiscoverFindingStore(database, { now, cipher });
  // Find (design 2026-11-23 §7): workflows and kept findings by words and, with the local model set for Search, by
  // meaning. The model is read at each find, so a change in Search's settings holds at once.
  const findEngine: FindEngine = createFindEngine({
    embedderState: async () => {
      const model = readSearchSettings(await core.config.load()).model;
      return localEmbedderState({ url: model?.address ?? null, model: model?.name ?? null });
    },
  });
  const retiredMasters = new RetiredMasterSweeper({
    secrets: eventSecrets,
    cipher,
    quiescer: writerQuiescer,
    log: (line) => process.stdout.write(`${new Date(now()).toISOString()} ${line}\n`),
  });
  // The only reader of an AI key: each asked with a workspace, and refused before it reads (workspaces design WS20.4).
  const aiKeys = new AiKeys({ secrets: eventSecrets, cipher, config: core.config, database: database.database });
  // Read at the request boundary and never kept, by all that ask a hosted judge: the gate's, a step's, a test's.
  const judgeKey = judgeKeyReader(aiKeys, core.config);
  // The same registry backs `registerSseListener` and the secret port. It must exist before the port is made so a
  // production subscriber-token rotation cannot silently omit closing old admitted streams.
  const sseStreams = new OwnerSseStreamRegistry();
  // The Linear target's one client (0.33.0 design §3.4): the integration's read and the Linear dispatcher share it.
  const linearClient = new LinearClient(options.linearClient);
  // Linear's token endpoint (design 2026-11-26-linear-app-connect D2, D5), through the pinned connection, with the client's
  // own seams: an approval's exchange and an app connection's renewals.
  const linearTokens = pinnedLinearTokenTransport(options.linearClient);
  // A workspace's Linear connections (workspaces design WS25): the integration's check, the dispatcher's key.
  const linearConnections = new LinearConnections({
    database: database.database,
    secrets: eventSecrets,
    cipher,
    client: linearClient,
    quiescer: writerQuiescer,
    config: core.config,
    now,
    tokens: linearTokens,
  });
  // Connect Linear with the organisation's Linear app (design 2026-11-26-linear-app-connect D2): the approvals in flight,
  // in memory only, their tokens exchanged and their workspace read through the pinned connection, as the client's are.
  const linearFlows = new LinearConnectFlows({
    transport: linearTokens,
    client: linearClient,
    connectedIn: (organizationId) =>
      (
        database.database
          .prepare('SELECT tenant FROM linear_connections WHERE organization_id = ?')
          .get(organizationId) as { tenant: string } | undefined
      )?.tenant ?? null,
    identityEmails: async (tenant) => workspaceIdentityEmails(await core.config.load(), tenant),
    now,
  });
  const b3Ports = createB3ControlPorts({
    database: database.database,
    paths: database.paths,
    eventSecrets,
    cipher,
    quiescer: writerQuiescer,
    subscriberStreams: sseStreams,
    linearConnections,
  });
  const sourceRegistry = phaseDSourceRegistry();
  // The concrete WhatsApp visibility fence is constructed in every production owner (D Task 7).
  const whatsappEventOperations =
    options.whatsappEventOperations ?? openWhatsAppEventOperations({ configDir: core.paths.configDir });
  const whatsappComposition = (options.phaseDComposition ?? createPhaseDWhatsAppOwnerComposition)({
    database,
    eventOperations: whatsappEventOperations,
    createRetainedContentParticipants: createB2RetainedContentParticipants,
    // The visibility-triggered judge purge shares the owner clock with every other immediate lifecycle closure.
    now,
  });
  // D7: with D's WhatsApp source registered, a missing concrete fence refuses start here — before any dispatcher,
  // scheduler or listener exists — and never falls back to B2's pre-D pass-through gate.
  requirePhaseDWhatsAppVisibilitySeam({
    hasWhatsAppSource: sourceRegistry.sources().includes('whatsapp'),
    visibilityFence: whatsappComposition.visibilityFence,
  });
  const mailboxLock = new MailboxLock(new SourceScopeLock());
  const replacementDrains = new GmailReplacementDrains({
    database: database.database,
    decryptPosition: async (input) =>
      JSON.parse(
        (
          await cipher.decrypt(
            input.table === 'activation_baselines'
              ? {
                  table: 'activation_baselines',
                  column: 'encryptedPosition',
                  key: [
                    { type: 'text', value: input.activationId },
                    { type: 'text', value: 'gmail' },
                    { type: 'text', value: input.accountId },
                    { type: 'text', value: input.positionScope },
                  ],
                }
              : {
                  table: 'rule_activation_points',
                  column: 'encryptedPosition',
                  key: [
                    { type: 'text', value: input.activationId },
                    { type: 'text', value: input.ruleId as string },
                    { type: 'integer', value: input.ruleVersion as number },
                    { type: 'text', value: input.accountId },
                    { type: 'text', value: input.positionScope },
                  ],
                },
            input.record,
          )
        ).toString('utf8'),
      ),
  });
  const decryptSourceStage = async (stored: Uint8Array, stageId: string): Promise<unknown> =>
    JSON.parse(
      (
        await cipher.decrypt(
          { table: 'source_scan_state', column: 'encryptedRecord', key: [{ type: 'text', value: stageId }] },
          stored,
        )
      ).toString('utf8'),
    );
  const encryptSourceStage = async (value: unknown, stageId: string): Promise<Uint8Array> =>
    cipher.encrypt(
      { table: 'source_scan_state', column: 'encryptedRecord', key: [{ type: 'text', value: stageId }] },
      Buffer.from(JSON.stringify(value)),
    );
  const sourceStageExpiry = new SourceStageExpiryGroup([
    new GmailStageExpiry({
      store: database,
      mailboxLock,
      decryptStage: async (stored, stageId): Promise<GmailStageRecord> =>
        (await decryptSourceStage(stored, stageId)) as GmailStageRecord,
      encryptStage: encryptSourceStage,
      replacementDrains,
      now,
    }),
    new SlackHistoryStageExpiry({
      store: database,
      lock: mailboxLock.sourceScopeLock,
      decrypt: decryptSourceStage,
      encrypt: encryptSourceStage,
      now,
    }),
    new SlackReplyStageExpiry({
      database: database.database,
      lock: mailboxLock.sourceScopeLock,
      decrypt: decryptSourceStage,
      encrypt: encryptSourceStage,
      now,
    }),
    new ResendReceivedStageExpiry({
      store: database,
      lock: mailboxLock.sourceScopeLock,
      decrypt: decryptSourceStage,
      encrypt: encryptSourceStage,
      now,
    }),
    new ResendStatusStageExpiry({
      store: database,
      lock: mailboxLock.sourceScopeLock,
      decrypt: decryptSourceStage,
      now,
    }),
  ]);
  // Every git the event service runs (worktrees, project scans, the worktree rows' sweep) runs as the person, with the
  // person's global git config. A stand-in home, under test, is the home git reads too: never the real ~/.gitconfig.
  const git =
    options.homeDirectory === undefined
      ? createGitRunner()
      : createGitRunner({
          env: {
            ...process.env,
            HOME: options.homeDirectory,
            XDG_CONFIG_HOME: join(options.homeDirectory, '.config'),
          },
        });
  // The worktree rows of purged runs (0.37.0 §2): looked at on disk and by git, apart from the history sweep's tick.
  const worktreeRecords = new WorktreeRecordSweep({ store: database, git, now });
  const expiry = new EventExpiry(database, now, sourceStageExpiry, worktreeRecords);
  const dryrun = new DryRunDispatcher({
    store: database,
    cipher,
    approvals: core.approvals,
    config: core.config,
    expiry,
    now,
    whatsappVisibilityFence: whatsappComposition.visibilityFence,
  });
  // Claude Stream's one switch (no Claude Stream for now, design 2026-11-19 §1): off, unless a test's seam turns it on.
  const claudeStream: ClaudeStreamSwitch = options.agentSessions?.claudeStream ?? 'off';
  // Taking messages (design 2026-10-26, T4 and §8): a delivery's offers, written into core's take store on this same
  // state folder after the delivery commits, and the once-a-minute "nobody took it" sweep. It only ever offers.
  const takeOffers = new TakeOffers({
    store: database,
    takes: core.takes,
    config: core.config,
    notify:
      options.takes?.notify === null
        ? undefined
        : (options.takes?.notify ?? makeNotifier({ platform: process.platform, env: process.env })),
    now,
    audit: core.audit,
    // A session a delivery started names itself only once its provider reports: the relay is what can be asked (WS36).
    // With Claude Stream off nothing is asked, and no look is made again for it (design 2026-11-19 §1).
    ...(claudeStream === 'off'
      ? {}
      : {
          relaySession: async (id: string) => {
            const ready = await agentSessions.relay();
            const snapshot = await ready.client.snapshot(id);
            return snapshot === null ? null : snapshot.session;
          },
        }),
  });
  // The action queue's local adapter and read model: dry-run's fences, with no network path (§2's anti-goals).
  let notifyLaneAppend: () => void = () => undefined;
  const queueDispatcher = new QueueDispatcher({
    store: database,
    cipher,
    approvals: core.approvals,
    config: core.config,
    expiry,
    now,
    whatsappVisibilityFence: whatsappComposition.visibilityFence,
    onAppended: () => notifyLaneAppend(),
    offers: takeOffers,
    // Asked at dispatch, once the lanes below are composed: a lane whose window works where no session is sent gets nothing.
    laneRefusal: (lane) => lanes.laneRefusal(lane),
  });
  const queue = new QueueStore({
    store: database,
    cipher,
    approvals: core.approvals,
    config: core.config,
    expiry,
    now,
    whatsappVisibilityFence: whatsappComposition.visibilityFence,
    onClosed: (itemId) => void takeOffers.itemClosed(itemId),
    onReopened: (itemId) => void takeOffers.itemReopened(itemId),
  });
  // Routing's lanes (routing design 2026-10-25): bindings, who the bound window is, and the wake's task store.
  const lanes = new LaneService({
    store: database,
    queue,
    now,
    ...(options.homeDirectory === undefined ? {} : { home: options.homeDirectory }),
    offers: takeOffers,
    workspaceOf: workspaceOfAccountNow(core.config.path),
    // The sessions' own check, asked at the call once they are composed below (review of f5fceb588).
    folderRefusal: async (folder) => laneFolderRefusal(await agentSessions.sessionFolderProblem(folder)),
  });
  // 0.32.0 (owner feedback §3.4, §3.5): one delivery as the person reads it, reached only from the CLI and the app;
  // and each rule version with its times, its plain-words summary and its last 7 days.
  // Native sessions (design 2026-11-21): composed below, once the relay waits are; the control's lane reads ask it.
  let nativeComposition: NativeComposition | undefined;
  // Discover workflows (discover workflows design §5; kept findings design 2026-11-23 §5): as people match, on the
  // workspace's Analyse account, with this workspace's workflows read here; what it finds is kept, sealed.
  const discover = new WorkflowDiscoverService({
    config: core.config,
    keyFor: ({ tenant, provider }) => aiKeys.provider({ tenant, account: provider }),
    root: database.paths.root,
    workflows: (config, workspace) => workspaceWorkflows(database.database, config, workspace),
    findings,
    ...(options.analyseTransport === undefined ? {} : { transport: options.analyseTransport }),
  });
  const readers: OwnerReaders = {
    nativeService: () => nativeComposition?.service,
    nativeComposition: () => nativeComposition,
    deliveries: new DeliveryReader({ store: database, cipher, now }),
    rules: new RuleReader({ store: database, now, accounts: () => connectedEventAccounts(core.config) }),
    // One judge version's exact document (0.33.0), for the rule editor: configuration only, never a key.
    judges: new JudgeReader({ store: database }),
    linear: new LinearIntegration({
      secrets: eventSecrets,
      cipher,
      client: linearClient,
      connections: linearConnections,
      config: core.config,
    }),
    linearConnections,
    linearFlows,
    // Discover people (design 2026-11-20 §3): a connection's Linear workspace's people, through the pinned client.
    linearPeople: (args) => readLinearPeople({ client: linearClient, connections: linearConnections, args }),
    config: core.config,
    // AI accounts (workspaces design §12): the configuration and the slots, read here and written only by the CLI.
    ai: {
      list: async () => aiAccountsRead(await core.config.load(), b3Ports.secrets.providerKeys()),
      uses: async (args) => aiAccountUses(database.database, await core.config.load(), args),
      adoptPlan: async () =>
        tenantAdoptPlan(database.database, await core.config.load(), b3Ports.secrets.providerKeys()),
      adoptApply: (request) =>
        tenantAdoptApply(
          {
            database: database.database,
            immediate: (work) => database.immediate(work),
            config: core.config,
            connections: linearConnections,
            slot: b3Ports.secrets,
          },
          request,
        ),
    },
    // Analyse (0.33.0 §3.3): the rule, its content-free counts, and a model on the person's own provider key, read at
    // the call and never kept.
    analyse: new RuleAnalyseService({
      store: database,
      cipher,
      config: core.config,
      keyPresence: () => b3Ports.secrets.providerKeys(),
      keyFor: ({ tenant, provider }) => aiKeys.provider({ tenant, account: provider }),
      ...(options.analyseTransport === undefined ? {} : { transport: options.analyseTransport }),
      now,
    }),
    // People match (discover people design §6): on Analyse's transport and the workspace's Analyse account — a key read
    // at the call and never kept, or the person's own signed-in Claude or Codex in its own folder; nothing is written.
    people: new PeopleMatchService({
      config: core.config,
      keyFor: ({ tenant, provider }) => aiKeys.provider({ tenant, account: provider }),
      root: database.paths.root,
      ...(options.analyseTransport === undefined ? {} : { transport: options.analyseTransport }),
    }),
    discover,
    // Kept findings (kept findings design 2026-11-23 §6–§9): the store, Discover's write-up ask, and find.
    findings: new DiscoverFindingsService({
      store: findings,
      config: core.config,
      discover,
      database: database.database,
      find: findEngine,
    }),
    // Describe it (0.36.0 §11.4): on Analyse's transport and the person's own provider key, read at the call and never
    // kept; nothing it does writes a row.
    describe: new WorkflowDescribeService({
      database: database.database,
      config: core.config,
      accounts: () => connectedEventAccounts(core.config),
      keyPresence: () => b3Ports.secrets.providerKeys(),
      keyFor: ({ tenant, provider }) => aiKeys.provider({ tenant, account: provider }),
      ...(options.analyseTransport === undefined ? {} : { transport: options.analyseTransport }),
      // Off: the grammar it drafts in leaves out what needs Claude Stream (design 2026-11-19 §4).
      claudeStream: () => claudeStream,
    }),
  };
  notifyLaneAppend = () => lanes.notifyAppended();
  // A story per message (0.32.0 §3.6): the person's read joining ingest, decisions, deliveries and queue items.
  const messages = new MessagesStore({ store: database, cipher, queue, expiry, now });
  const webhook = new WebhookDispatcher({
    store: database,
    cipher,
    approvals: core.approvals,
    config: core.config,
    whatsappVisibilityFence: whatsappComposition.visibilityFence,
    hasConcreteWhatsAppVisibilityFence: true,
    now,
    secretReader: async ({ targetId, targetVersion, targetDigest, purpose }) =>
      (
        await eventSecrets.readLiveGenerations({
          owner: { kind: 'target', id: targetId, version: targetVersion, digest: targetDigest },
          purpose,
          cipher,
        })
      ).map(({ generation, lifecycle, secretDigest, material }) => ({
        generation,
        lifecycle,
        secretDigest,
        material,
      })),
  });
  const sse = new SseDispatcher({
    store: database,
    cipher,
    approvals: core.approvals,
    config: core.config,
    visibilityGate: whatsappComposition.visibilityFence,
    hasConcreteWhatsAppVisibilityFence: true,
    retentionHooks: whatsappComposition.retainedContentHooks,
    now,
    // `listeners` is made just below; a delivery reaches this only on a tick, after both exist.
    live: (frame) =>
      listeners.pushRule(frame.subscriberId, frame.subscriberVersion, { streamLogId: frame.streamLogId }),
  });
  // Workflow events (0.36.0, W31–W33): the owner's live listeners — one per subscriber version something may deliver to
  // — and the dispatcher that delivers raised events to them and to webhook subscribers, both run every tick.
  const listeners = new SubscriberListeners({
    store: database,
    cipher,
    approvals: core.approvals,
    config: core.config,
    eventSecrets,
    registry: sseStreams,
    now,
    visibilityGate: whatsappComposition.visibilityFence,
    hasConcreteWhatsAppVisibilityFence: true,
    websocket: options.eventsWebSocket,
  });
  const eventDispatcher = new EventDispatcher({
    store: database,
    cipher,
    approvals: core.approvals,
    config: core.config,
    listeners,
    now,
    testPoint: options.eventDispatchTestPoint,
    secretReader: async ({ subscriberId, subscriberVersion, subscriberDigest, purpose }) =>
      (
        await eventSecrets.readLiveGenerations({
          owner: { kind: 'subscriber', id: subscriberId, version: subscriberVersion, digest: subscriberDigest },
          purpose,
          cipher,
        })
      ).map(({ generation, lifecycle, secretDigest, material }) => ({ generation, lifecycle, secretDigest, material })),
    // Each attempt runs apart from the tick that started it, under a writer lease of its own (W33).
    apart: (work) => withOwnEventWriterLease(writerQuiescer, work),
  });
  // Agent sessions through the person's claude-stream relay (0.33.0 §3.5): the relay's settings and client, the busy
  // queue and its follower of the relay's event stream, and the session target's delivery boundary.
  const agentSessions = new AgentSessionService({
    store: database,
    // Found only when the relay or a root is first looked at: an owner that never does never reads the environment's home.
    // Under test the account's real home is refused there (`homeForDiscovery`): a test gives the owner a temporary one.
    homeDirectory:
      options.agentSessions?.homeDirectory ??
      options.homeDirectory ??
      (() => homeForDiscovery(homeDirectory(), 'the claude-stream relay')),
    // Agent Comms' own folders: no session works in them, and no file part is read from them (review of 0.33.0, 4).
    deniedFolders: [
      ...new Set([
        core.paths.configDir,
        core.paths.stateDir,
        core.paths.secretsDir,
        core.paths.dataDir,
        // Where Agent Comms saves what it downloads (security review of discover projects §7, finding 1).
        core.paths.downloadsDir,
        stateDir,
        ...(options.dataDir === undefined ? [] : [options.dataDir]),
      ]),
    ],
    audit: core.audit,
    now,
    testProfile,
    // The Downloads folder the person set: core saves there, so no session works in it (review of discover §7).
    configuredDownloads: async () => (await core.config.load()).defaults.downloadsDir,
    // Off in production: nothing of Claude Stream's relay is read, and work reaches sessions only through their lanes.
    claudeStream,
  });
  // The wall's home folder, for every wall read over this database (discover projects design §7.4): where it really is,
  // and what a project there never holds, by where each really is. Found when a project could be the home one, not before.
  bindWallHome(database.database, async () => {
    const unheld = await agentSessions.unheldFolders();
    const reals = await Promise.all(
      unheld.map((folder) => realOfWhereItWouldBe(folder, (path) => realpath(path).catch(() => null))),
    );
    return { real: await agentSessions.homeReal(), unheld: [...new Set([...unheld, ...reals])] };
  });
  const sessionQueue = new SessionQueue({ store: database, now });
  let tickAfterRelease: () => void = () => undefined;
  // A workflow's waits on the relay (0.36 §6.5): ended by the follower's records and snapshots, each waking its run.
  let wakeWorkflow: (runId: string) => void = () => undefined;
  const relayWaits = new RelayWaits({ store: database, wake: (runId) => wakeWorkflow(runId) });
  // Native sessions (design 2026-11-21): Agent Comms runs the person's own Claude Code, headless, for a started session's
  // turns. A turn's end marks the run's waits over through the same relay waits.
  const native = composeNativeSessions({
    store: database,
    cipher,
    git,
    sessions: agentSessions,
    configPath: core.config.path,
    dataDir: options.dataDir ?? core.paths.dataDir,
    stateDir,
    home: homeDirectory(),
    over: (kind, key) => relayWaits.over(kind, key),
    // Core's take store: who took a thread, for a Find in this conversation; and a handed-over session's hand-off (WS36).
    takes: core.takes,
    handOff: (input) => takeOffers.handOffToStartedSession(input),
    programs: options.agentSessions?.programs,
    now,
  });
  nativeComposition = native;
  const sessionFollower = new SessionQueueFollower({
    queue: sessionQueue,
    sessions: agentSessions,
    relayWaits,
    onReleased: () => tickAfterRelease(),
    ...(options.agentSessions?.reconcileMs === undefined ? {} : { reconcileMs: options.agentSessions.reconcileMs }),
  });
  // A generate part's model runs on Analyse's transport and routes, under its own hosted purpose, with the person's key
  // for the part's provider, read at the call and never kept.
  const generate =
    options.agentSessions?.generate ??
    contextGenerator({
      key: async ({ accountId, provider }) =>
        aiKeys.provider({ tenant: await workspaceOf(core.config, { accountId }), account: provider }),
    });
  const sessionDispatcher = new SessionDispatcher({
    store: database,
    cipher,
    approvals: core.approvals,
    config: core.config,
    sessions: agentSessions,
    follower: sessionFollower,
    generate,
    expiry,
    now,
    whatsappVisibilityFence: whatsappComposition.visibilityFence,
    onAppended: () => notifyLaneAppend(),
    offers: takeOffers,
    // Native sessions serve a flow's started session while Claude Stream is off: always, outside a test's seam.
    ...(claudeStream === 'off' ? { native: native.dispatcher } : {}),
  });
  // The Linear target's delivery (0.33.0 design §3.4): the webhook's fences, through the one Linear client.
  const linear = new LinearDispatcher({
    store: database,
    cipher,
    approvals: core.approvals,
    config: core.config,
    secrets: eventSecrets,
    client: linearClient,
    tokens: linearTokens,
    whatsappVisibilityFence: whatsappComposition.visibilityFence,
    hasConcreteWhatsAppVisibilityFence: true,
    now,
  });
  const dispatcher = new DeliveryDispatcher({
    store: database,
    dryrun,
    webhook,
    sse,
    queue: queueDispatcher,
    session: sessionDispatcher,
    linear,
    assertObjectSecretReady: b3Ports.assertObjectSecretReady,
    // A workflow step waits on its delivery: once a try of it settles, its run looks again (0.36 §5).
    onDispatched: (deliveryId) => {
      const row = database.database.prepare('SELECT run_id FROM deliveries WHERE id = ?').get(deliveryId) as
        | { run_id: string | null }
        | undefined;
      if (row?.run_id !== null && row?.run_id !== undefined) wakeWorkflow(row.run_id);
    },
  });
  // Activity design S1: one content-free "told" line for what each delivery came to, read back once it is committed.
  const deliveryActivity = new DeliveryActivity({ store: database, core, config: core.config });
  const gmailSourceFor = async (accountId: string): Promise<GmailEventSource> => {
    const config = await core.config.load();
    const alias = Object.entries(config.inboxes).find(
      ([, inbox]) => inbox.id === accountId && inbox.provider === 'gmail',
    )?.[0];
    if (!alias)
      throw new CommsError('NOT_FOUND', 'the Gmail account bound to this activation is no longer connected', {
        details: { reason: 'ACCOUNT_REMOVED', accountId },
      });
    // Gmail opens its own context, and so its own core with Gmail's caller, for the same folders: the commands its
    // errors tell a person to run are located from Gmail's installation. Handing it the daemon's core instead fails
    // before the first provider call, since only a suite package may be a caller.
    const source = options.gmailSourceFor
      ? await options.gmailSourceFor({ accountId, alias })
      : await createGmailEventSource({
          alias,
          pathOverrides: {
            stateDir,
            ...(options.configDir === undefined ? {} : { configDir: options.configDir }),
          },
        });
    if (source.inboxId !== accountId)
      throw new CommsError('CONFIG', 'the Gmail event source resolved a different stable mailbox id', {
        details: { reason: 'ACCOUNT_CHANGED', accountId, source: 'gmail' },
      });
    return source;
  };
  const sourceAliasFor = async (source: 'slack' | 'resend' | 'whatsapp', accountId: string): Promise<string> => {
    const config = await core.config.load();
    const alias = Object.entries(config.accounts).find(
      ([, account]) => account.id === accountId && account.platform === source,
    )?.[0];
    if (!alias)
      throw new CommsError('NOT_FOUND', 'the event account bound to this source is no longer connected', {
        details: { reason: 'ACCOUNT_REMOVED', accountId, source },
      });
    return alias;
  };
  const slackSourceFor = async (accountId: string): Promise<SlackEventSource> => {
    const alias = await sourceAliasFor('slack', accountId);
    const source = options.slackSourceFor
      ? await options.slackSourceFor({ accountId, alias })
      : await openSlackEventSourceForPaths({
          alias,
          pathOverrides: { stateDir, ...(options.configDir === undefined ? {} : { configDir: options.configDir }) },
        });
    if (source.accountId !== accountId)
      throw new CommsError('CONFIG', 'the Slack event source resolved a different stable account id', {
        details: { reason: 'ACCOUNT_CHANGED', accountId, source: 'slack' },
      });
    return source;
  };
  const resendReaderFor = async (accountId: string): Promise<ResendEventReader> => {
    const alias = await sourceAliasFor('resend', accountId);
    if (options.resendReaderFor) return options.resendReaderFor({ accountId, alias });
    return createResendEventReaderForPaths({
      account: alias,
      accountId,
      pathOverrides: { stateDir, ...(options.configDir === undefined ? {} : { configDir: options.configDir }) },
    });
  };
  // E2's one Laya artifact owner. It touches no file until an approved enablement's claim, and E's purge participant
  // tells it which in-memory work a purge orphaned.
  const layaInputs = {
    ...(options.laya?.assets === undefined ? {} : { layaAssetSource: options.laya.assets }),
    ...(options.laya?.platform === undefined ? {} : { layaPlatformProbe: options.laya.platform }),
  };
  const layaArtifacts = new LayaArtifactManager({
    store: database,
    artifactRoot: join(options.dataDir ?? core.paths.dataDir, 'events', JUDGE_KIND_LAYA),
    inputs: layaInputs,
    network: options.laya?.network,
    freeBytes: options.laya?.freeBytes,
    failpoint: options.laya?.failpoint,
    audit: core.audit,
    now,
  });
  const unregisterLayaPurge = registerJudgeWorkPurgeListener(database.database, layaArtifacts);
  // Every reader of this database's Laya kind document — E's budget fence and settlement among them — validates with
  // the same inputs as its activation path. The one isolated worker supervisor is E's coordinator's only Laya
  // executor; it proves and launches only the shipped worker entry.
  const unregisterLayaInputs = registerLayaEnablementInputs(database.database, layaInputs);
  const layaWorker = new LayaWorkerSupervisor({ artifacts: layaArtifacts, startWorker: options.laya?.startWorker });
  const unregisterLayaWorker = registerLayaJudgeExecutor(database.database, layaWorker);
  onDatabase({
    close: () => {
      unregisterLayaWorker();
      unregisterLayaInputs();
      unregisterLayaPurge();
      void layaWorker.close();
      database.close();
    },
  });
  // Workflows (0.36): the one engine, its executors and every track's composition (plan B2), under this owner's lease.
  // A flow's judge step asks its judge on the workflow's budget: the engine's runs, and a test case's real judges.
  const flowJudgeFor = (attempt: JudgedAttempt) =>
    flowJudge({
      store: database,
      attempt,
      judgeAccount: (check) => assertJudgeAccount(core.config, check),
      hostedApiKeyFor: judgeKey,
      now,
      ...(options.workflows?.judgeTransport === undefined ? {} : { transport: options.workflows.judgeTransport }),
    });
  const workflows = composeWorkflows(
    {
      store: database,
      cipher,
      approvals: core.approvals,
      config: core.config,
      notifier: options.workflows?.notifier ?? makeNotifier({ platform: process.platform, env: process.env }),
      writerQuiescer,
      now,
      interrupt: relayTurnInterrupter({ store: database, relay: () => agentSessions.relay() }),
      // A pass runs apart from the tick (0.37.0 §1): what each step raised goes out as it settles, not at the next tick.
      afterStep: () => {
        eventDispatcher.pump();
      },
      failpoint: options.workflows?.failpoint,
      passBudgetMs: options.workflows?.passBudgetMs,
      // A test's stand-ins take their kinds' place; its parts' sinks and checks join the owner's own.
      standIns: (options.workflows?.parts ?? []).flatMap((part) => part.executors),
      relay: () => agentSessions.relay(),
      claudeStream: () => agentSessions.claudeStream,
      onRelayWait: () => sessionFollower.notify(),
      judgeFor: flowJudgeFor,
      ...(claudeStream === 'off' ? { nativeWait: native.wait } : {}),
    },
    [
      // Track C: route, find and start a session, a worktree, and the route candidates' activation check.
      // Core's take store, as the offers use it: who took a conversation, for a find in this conversation (W36).
      composeProjects({
        store: database,
        sessions: agentSessions,
        takes: core.takes,
        git,
        ...(claudeStream === 'off' ? { native } : {}),
      }),
      // Track D: the Raise step, the sink every transition's ticked events go through — a Raise step's declared
      // fields opened from the run's record — and the chains each raised event asks for (W34).
      composeOwnerWorkflowEvents({ store: database, cipher }),
      ...(options.workflows?.parts ?? []).map((part) => ({ ...part, executors: [] })),
    ],
  );
  wakeWorkflow = (runId) => workflows.wake(runId);
  // Turns recorded running when this service last stopped are stopped first (SERVICE_RESTARTED), then the pump starts.
  void native.begin();
  const activations = new ActivationRuntime({
    store: database,
    approvals: core.approvals,
    config: core.config,
    gmailSourceFor,
    assertSessionTargets: (rule) => agentSessions.assertActivation(rule),
    // Claude Stream off: what only it can do is refused when a version is approved or turned on (design 2026-11-19 §4).
    // Native sessions lift it for Start, Find, Wait, a flow's session target and, outside a flow, a session target that
    // starts its own sessions in its folder's project (design 2026-11-21 §5.1, §11).
    ...(claudeStream === 'off'
      ? {
          // Asked at approval and at turn-on, never of a derived tightening, which only narrows what was approved: the
          // native sessions' own refusals (§7.10) and their instruction files' record (§7.5) come with it.
          assertNoClaudeStream: async (rule: CanonicalFullRuleDocument) => {
            assertNeedsNoClaudeStream(rule, { native: true });
            await native.approvalCheck(rule, database.database);
          },
          // The instruction files a session would read: kept with the activation, recorded once approved (H2).
          ruleAttachment: native.instructions,
        }
      : {}),
    assertLinearTargets: (rule) => readers.linear?.assertActivation(rule) ?? Promise.resolve('none'),
    assertLocalJudges: (rule) => assertLocalJudgesStayHere(rule),
    flowActivationChecks: workflows.activationChecks,
    sourceStageExpiry,
    sourceBaselineFor: async ({ source, accountId, scopeId }) => {
      if (source === 'gmail') {
        const profile = await (await gmailSourceFor(accountId)).getProfile();
        return { historyId: profile.historyId };
      }
      if (source === 'slack') {
        const conversationId = scopeId.slice(`slack:${accountId}:`.length);
        const page = await (await slackSourceFor(accountId)).history({
          conversationId,
          oldest: '0.000000',
          latest: '9999999999.999999',
          limit: 1,
        });
        const timestamp = page.messages[0]?.ts ?? '0.000000';
        return { timestamp, replyDrain: { through: timestamp, topLevelCovered: false } };
      }
      if (source === 'resend') {
        const reader = await resendReaderFor(accountId);
        if (scopeId === 'received') return { anchorId: (await reader.listReceived()).emails[0]?.id ?? 'empty' };
        return advanceResendStatusHighWater(database, accountId, now());
      }
      return stageWhatsAppBaselineSnapshot(
        {
          store: database,
          cipher,
          sourceRegistry,
          whatsappEventOperations,
          whatsappVisibilityFence: whatsappComposition.visibilityFence,
        },
        accountId,
      );
    },
    encryptBaseline: async (intentId, accountId, position, scope) =>
      cipher.encrypt(
        {
          table: 'activation_baselines',
          column: 'encryptedPosition',
          key: [
            { type: 'text', value: intentId },
            { type: 'text', value: scope?.source ?? 'gmail' },
            { type: 'text', value: accountId },
            { type: 'text', value: scope?.scopeId ?? 'mailbox' },
          ],
        },
        Buffer.from(JSON.stringify(position)),
      ),
    decryptBaseline: async (intentId, accountId, stored, scope) =>
      JSON.parse(
        (
          await cipher.decrypt(
            {
              table: 'activation_baselines',
              column: 'encryptedPosition',
              key: [
                { type: 'text', value: intentId },
                { type: 'text', value: scope?.source ?? 'gmail' },
                { type: 'text', value: accountId },
                { type: 'text', value: scope?.scopeId ?? 'mailbox' },
              ],
            },
            stored,
          )
        ).toString('utf8'),
      ),
    encryptPoint: async ({ activationId, ruleId, ruleVersion, accountId, positionScope, position }) =>
      cipher.encrypt(
        {
          table: 'rule_activation_points',
          column: 'encryptedPosition',
          key: [
            { type: 'text', value: activationId },
            { type: 'text', value: ruleId },
            { type: 'integer', value: ruleVersion },
            { type: 'text', value: accountId },
            { type: 'text', value: positionScope },
          ],
        },
        Buffer.from(JSON.stringify(position)),
      ),
    decryptPoint: async ({ activationId, ruleId, ruleVersion, accountId, positionScope, stored }) =>
      JSON.parse(
        (
          await cipher.decrypt(
            {
              table: 'rule_activation_points',
              column: 'encryptedPosition',
              key: [
                { type: 'text', value: activationId },
                { type: 'text', value: ruleId },
                { type: 'integer', value: ruleVersion },
                { type: 'text', value: accountId },
                { type: 'text', value: positionScope },
              ],
            },
            stored,
          )
        ).toString('utf8'),
      ) as { readonly historyId: string },
    mailboxLock,
    sourceRegistry,
    retainedContentHooks: whatsappComposition.retainedContentHooks,
    now,
    ...(options.newIntentId === undefined ? {} : { newIntentId: options.newIntentId }),
    assertObjectSecretReady: b3Ports.assertObjectSecretReady,
    ...layaInputs,
    onJudgeKindEnabled: ({ kind }) => {
      // The claim committed the pointer; the manager rechecks it before any request, row or file.
      if (kind === JUDGE_KIND_LAYA) void layaArtifacts.ensureInstalled();
    },
  });
  const scheduler = new EventScheduler({
    store: database,
    lifecycle,
    activations,
    dispatcher,
    expiry,
    cipher,
    approvals: core.approvals,
    config: core.config,
    taint: core.taint,
    gmailSourceFor,
    hostedJudgeKeyFor: judgeKey,
    sourceWorkFor: async (scope) => {
      await runSourceOwnerWork(
        {
          store: database,
          cipher,
          approvals: core.approvals,
          config: core.config,
          taint: core.taint,
          lifecycle,
          sourceRegistry,
          slackSourceFor,
          resendReaderFor,
          whatsappEventOperations,
          whatsappVisibilityFence: whatsappComposition.visibilityFence,
          now,
          hostedJudgeKeyFor: judgeKey,
        },
        scope,
      );
      return undefined;
    },
    mailboxLock,
    sourceRegistry,
    whatsappVisibilityFence: whatsappComposition.visibilityFence,
    writerQuiescer,
    workflowWork: async () => {
      await listeners.reconcile();
      // A raised event's delivery never touches the run (W33), so never the tick that runs it either: a subscriber that
      // hangs would otherwise hold the engine, the sources and every other subscriber for its whole attempt.
      eventDispatcher.pump();
    },
    workflows,
    // Again after the engine's turn: the first event of a burst a step raised in it goes out in this tick, not the next.
    afterWorkflows: () => {
      eventDispatcher.pump();
    },
    now,
    ...(options.tickMs === undefined ? {} : { tickMs: options.tickMs }),
    ...(options.pollIntervalMs === undefined ? {} : { pollIntervalMs: options.pollIntervalMs }),
  });
  // Task 5 is the sole composition point for the operator ports deliberately left unbound in Task 4.  Public
  // adapters can only reach this service through the authenticated control server below.
  const ownerB3Ports: B3ControlPorts = {
    quiescer: b3Ports.quiescer,
    secrets: b3Ports.secrets,
    assertObjectSecretReady: b3Ports.assertObjectSecretReady,
    withDeliveryWriteFence: createOwnerDeliveryWriteFence({
      store: database,
      approvals: core.approvals,
      config: core.config,
      whatsappVisibilityFence: whatsappComposition.visibilityFence,
    }),
    closeSubscriberStreams: (input) => sseStreams.closeSubscriberStreams(input),
    subscriberListening: (subscriberId, subscriberVersion) => listeners.status(subscriberId, subscriberVersion),
  };
  const ownerB3Service =
    options.b3OwnerService ??
    createOwnerB3ControlService({
      store: database,
      ports: ownerB3Ports,
      config: core.config,
      activations,
      cipher,
      audit: core.audit,
      testProfile,
      // A version that starts native sessions shows §8's lines before Approve (review M3).
      ...(claudeStream === 'off'
        ? {
            nativeSessionsPreview: (document: ActivationDocumentV1, effect: unknown) =>
              nativeSessionsPreviewFor({
                document,
                kept: effect,
                limits: native.sessions.settings().limits,
                home: homeDirectory(),
                project: (projectId) => readProject(database.database, projectId),
              }),
          }
        : {}),
      retainedRuleTest: createRetainedRuleTestControl({
        store: database,
        projections: new EventProjectionStore({ store: database, cipher }),
        accountLive: ({ source, accountId }) => assertLiveEventAccount(core.config, { source, accountId }),
        whatsappVisibilityFence: whatsappComposition.visibilityFence,
        now,
        // A workflow with a flow is walked on the message (0.36.0 §7.7): judges, route and find for real; the rest would.
        flow: (input) => workflows.tryRetained(input),
      }),
      judgeTest: new JudgeTestControl({
        store: database,
        now,
        taint: {
          record: (input) => recordEventTaint(core.taint, { ownAddresses: [], internalDomains: [] }, input),
        },
        judgeAccount: (check) => assertJudgeAccount(core.config, check),
        hostedApiKeyFor: judgeKey,
      }),
      holdResolver: new HoldResolver({
        store: database,
        cipher,
        taint: {
          record: (input) => recordEventTaint(core.taint, { ownAddresses: [], internalDomains: [] }, input),
        },
        accountLive: ({ source, accountId }) => assertLiveEventAccount(core.config, { source, accountId }),
        authorise: ({ accountId, rule, switchGeneration }) =>
          assertDisclosable({
            database: database.database,
            approvals: core.approvals,
            config: core.config,
            accountId,
            boundary: 'dispatch',
            ruleId: rule.ruleId,
            ruleVersion: rule.version,
            switchGeneration,
          }),
        whatsappVisibilityFence: whatsappComposition.visibilityFence,
      }),
      laya: layaArtifacts,
      now,
    });
  // Task 7 is a read-only projection over the same Task 2 control ports used by the mutating B3 control service.
  // It deliberately has no writer capability and never reads a decrypted cursor or provider response.
  const doctorReport = async () => {
    return projectE2Doctor({
      database: database.database,
      installationId: database.installationId,
      lifecycle: lifecycle.status(),
      protocolVersions: [1],
      ports: ownerB3Ports,
      config: core.config,
      approvals: core.approvals,
      decryptSourceState: decryptSourceStage,
      laya: layaArtifacts,
      now,
    });
  };
  // The person's own setup (owner decision 2026-10-26): it prepares and approves through the same B3 service and
  // activation runtime as the terminal, and keeps provider keys through the one secret control.
  const judgeSetup = new JudgeSetupService({
    store: database,
    b3: ownerB3Service,
    activations,
    secrets: b3Ports.secrets,
    quiescer: writerQuiescer,
    audit: core.audit,
    now,
    testProfile,
  });
  const token = randomBytes(32).toString('hex');
  const instance = newInstanceRecord(controlEndpoint(paths), token);
  let control: RunningControlServer | undefined;
  let stopped = false;
  let stopFor: 'restore' | undefined;
  let settleStopped: () => void = () => undefined;
  const stoppedPromise = new Promise<void>((resolve) => {
    settleStopped = resolve;
  });

  let held: { readonly reason: string; readonly fix: string } | null = null;
  const owner: StartedOwner = {
    paths,
    instance,
    status: () => {
      if (held === null) {
        return {
          owner: 'running',
          ...lifecycle.status(),
          activationIntents: replacementIntentSummary(database.database),
        };
      }
      // Held over a database it could not switch off: read only what still reads, and say why.
      let switch_: EventLifecycleStatus = {
        enabled: false,
        paused: false,
        switchGeneration: 0,
      } as EventLifecycleStatus;
      try {
        switch_ = lifecycle.status();
      } catch {
        // The database itself is what failed: the reason says so.
      }
      return { owner: 'running', ...switch_, enabled: false, activationIntents: [], held };
    },
    stopped: stoppedPromise,
    tick: async () => {
      await withEventWriterLease(writerQuiescer, () => scheduler.tick({ awaitWorkflows: true }));
      // Outside the lease: a pass a wake started, and each delivery, holds one of its own, which a waiting rekey must be
      // able to come before.
      await workflows.idle();
      await eventDispatcher.idle();
    },
    registerSseListener: (input) => sseStreams.register(input),
    sweepTakes: () => takeOffers.sweep(),
    stoppedFor: () => stopFor,
    async stop(options): Promise<void> {
      if (stopped) return;
      stopped = true;
      stopFor = options?.for;
      // A lane's watches and long-polls end with the service (routing §3.4), and so does the busy queue's follow.
      lanes.close();
      nativeComposition?.close();
      // A Linear approval in flight ends with the service: its listener closes and its tokens go.
      await linearFlows.close();
      try {
        await sessionFollower.stop();
        await scheduler.stop();
        // A workflow pass a tick or a wake started finishes here, before the database closes, and so does a cancelled
        // run's cleanup; none starts after. What its steps raised is pumped while the dispatcher still goes.
        await workflows.stop();
        // An event delivery a tick or a pass started finishes here, while the database and the listeners are still
        // open; its queue's next event starts no more.
        await eventDispatcher.stop();
        await control?.close();
        await layaWorker.close();
        await layaArtifacts.stop();
        await listeners.close();
      } finally {
        unregisterLayaWorker();
        unregisterLayaInputs();
        unregisterLayaPurge();
        // A sweep in flight finishes while the database is still open; this never throws.
        await takeOffers.stop();
        // So does a look for retired master keys no backup needs, and none starts after.
        await retiredMasters.stop();
        // So does a look at the worktree rows of purged runs, and none starts after.
        await worktreeRecords.stop();
        // The last work's outcomes are recorded while the database is still open; this never throws.
        await deliveryActivity.stop();
        database.close();
        await removeInstance(paths, instance.instanceId);
        await rm(paths.controlToken, { force: true });
        if (process.platform !== 'win32') await rm(instance.endpoint, { force: true });
        await lock.release();
        settleStopped();
      }
    },
  };

  started.owner = true;
  try {
    // A restore put this database back (core's `backup restore`, design 2026-11-20-backups-before-updates §4): nothing
    // it held runs until the person approves it again, and the person's own settings in it keep their live values. So
    // the owner starts as `disable-all` leaves it, with every workflow, judge kind and subscriber off and those settings
    // written back, before any sweep, recovery or tick. One it could not switch off stops the start, and the note stays.
    const notes = await restoreNotes(paths.root, DISABLE_ON_START_FILE);
    if (notes.length > 0) {
      const log = (line: string) => process.stdout.write(`${new Date(now()).toISOString()} ${line}\n`);
      // Whatever is there by that name counts — fail closed. Taken to a handled name before anything is acted on, and
      // recorded in this database once acted on: a note that cannot be taken, or removed, is acted on once, not at
      // every start.
      const pending = notes.filter((note) => !actedOn(database, note));
      const at = new Map(notes.map((note) => [note, note.path] as const));
      for (const note of pending) {
        if (note.path !== join(paths.root, DISABLE_ON_START_FILE)) continue;
        const taken = await takeNote(note, paths.root);
        if (taken === null) {
          log(
            `Agent Comms could not take ${note.path} to a handled name; it is recorded as acted on in the event database, and acted on only once.`,
          );
        } else at.set(note, taken);
      }
      if (pending.length > 0) {
        const source = pending.find((note) => note.kept !== null) ?? pending[0];
        // Only a note its restore wrote is trusted for what it carries (§4): one that is not — forged, or left from
        // elsewhere — is still acted on to switch everything off, which can only make less run, and its contents are
        // ignored: the restored rows stay, and a new master key is started, its counts not known.
        const bound = source !== undefined && (await noteBound(source, options.dataDir ?? core.paths.dataDir));
        const kept = bound ? (source?.kept ?? null) : null;
        const say = async (
          operation: string,
          outcome: 'ok' | 'failed',
          reason: string,
          ids: Record<string, string>,
        ) => {
          log(reason);
          await core.audit
            .append({
              inboxId: '',
              operation,
              outcome,
              surface: 'daemon',
              origin: 'daemon',
              reason: reason.slice(0, 500),
              ids,
            })
            .catch(() => undefined);
        };
        if (!bound) {
          await say(
            'events.restore-note-unbound',
            'failed',
            `Agent Comms found a restore's note that no recorded restore wrote (${source?.path ?? 'unknown'}): it switches everything off all the same, and trusts nothing it carries.`,
            {},
          );
        }
        const { off, written, counted, usage, floors, cleared, revoked } = await withEventWriterLease(
          writerQuiescer,
          async () => {
            // First, before anything can seal a record or prepare an approval: the person's own settings back, every
            // counter and every usage at the higher of its live and restored value, and the version floors. None of it
            // may stop the start: each that fails is rolled back, said, and leaves the restored rows as they are.
            const back = writeBackKeptLive(database, kept);
            // No trusted live values: what lets something reach further comes back empty, never as the backup had it.
            let cleared: boolean | { failed: string } = false;
            if (back.outcome !== 'live') {
              try {
                clearUntrustedSettings(database);
                cleared = true;
              } catch (error) {
                cleared = { failed: errorText(error) };
              }
            }
            let raised: { raised: number; added: number } | { rotated: string; why?: string } | { failed: string };
            try {
              raised =
                kept?.counters === undefined
                  ? { rotated: (await eventSecrets.rotateMaster()).keyId }
                  : raiseCounters(database, kept.counters);
            } catch (error) {
              try {
                raised = { rotated: (await eventSecrets.rotateMaster()).keyId, why: errorText(error) };
              } catch (again) {
                raised = { failed: `${errorText(error)}; and no new master key: ${errorText(again)}` };
              }
            }
            let merged: { rows: number; parents: number; passed: number } | { failed: string } | null = null;
            try {
              merged = kept === null ? null : mergeUsage(database, kept, now());
            } catch (error) {
              merged = { failed: errorText(error) };
            }
            let set: number | { failed: string } | null = null;
            try {
              set = kept === null ? null : insertVersionPlaceholders(database, kept, now());
            } catch (error) {
              set = { failed: errorText(error) };
            }
            // No revocation or removal made since the backup is undone (§4, eighth round): each live one merged in,
            // before the switch-off and before anything runs.
            let revoked: number | { failed: string } | null = null;
            try {
              revoked = kept === null ? null : mergeRevocations(database, kept, now());
            } catch (error) {
              revoked = { failed: errorText(error) };
            }
            // The switch-off through each part's own path; failing that, in plain SQL; failing that too, the start goes on
            // held — the control socket answering, nothing else running — and the note is acted on at the next start.
            let switched: RestoredSwitchOff | { plain: string } | { held: string };
            try {
              switched = await (options.restoredSwitchOff ?? switchOffRestoredDatabase)({
                database,
                lifecycle,
                activations,
                now,
              });
            } catch (error) {
              try {
                (options.plainSwitchOff ?? plainSwitchOff)(database, now());
                switched = { plain: errorText(error) };
              } catch (again) {
                switched = { held: `${errorText(error)}; in plain SQL too: ${errorText(again)}` };
              }
            }
            if (!('held' in switched)) {
              try {
                recordActedOn(database, pending);
              } catch {
                // Not recorded: the next start acts on it again, which only switches off again.
              }
            }
            // An owner has started on this database: no undo of the restore that put it back is exact any more.
            clearRestoredMarker(database);
            return { off: switched, written: back, counted: raised, usage: merged, floors: set, cleared, revoked };
          },
        );
        if ('held' in off) {
          held = {
            reason: `a restored event database could not be switched off (${off.held})`,
            fix: 'Undo the restore with the command backup restore before-restore, or repair the event database, then start the event service again; until then nothing in it runs.',
          };
        }
        if ('held' in off) {
          await say(
            'events.restored-switched-off',
            'failed',
            `Agent Comms could not switch a restored event database off, through each part's own path or in plain SQL (${off.held}): the event service started held — its control socket answers, nothing else runs. ${held?.fix ?? ''}`,
            { held: 'yes' },
          );
        } else if ('plain' in off) {
          await say(
            'events.restored-switched-off',
            'failed',
            `Agent Comms could not switch a restored event database off through each part's own path (${off.plain}), so it did so in plain SQL: collection off, every workflow's and judge kind's pointer gone, every judge kind's disable generation raised, every subscriber inert, every lane binding ended, every run, queued delivery and waiting approval cancelled; each needs its approval to come on again.`,
            { plain: 'yes' },
          );
        } else {
          await say(
            'events.restored-switched-off',
            'ok',
            `Agent Comms switched the event service off after a restore: collection off, ${off.workflows} workflow(s), ${off.judgeKinds} judge kind(s) and ${off.subscribers} subscriber(s) switched off; each needs its approval to come on again.`,
            {
              workflows: String(off.workflows),
              judgeKinds: String(off.judgeKinds),
              subscribers: String(off.subscribers),
            },
          );
        }
        await say(
          'events.restored-kept-live',
          written.outcome === 'failed' ? 'failed' : 'ok',
          written.outcome === 'live'
            ? `Agent Comms wrote your own settings in the event database back as they were before the restore (${written.rows} row(s)): the relay and allowed folders, the judge budget, projects, Linear connections, keys, test cases and local models.`
            : `Agent Comms had no trusted live values for your own settings in the event database after a restore — ${written.outcome === 'backup' ? (bound ? (source?.keptWhy ?? 'none were known') : 'the note was not its restore’s') : `they could not be written back (${written.reason ?? 'unknown'})`}: ${cleared === true ? 'the relay and the folders a session may work in are empty and there is no judge budget' : `the relay, the folders and the judge budget could not be cleared (${typeof cleared === 'object' ? cleared.failed : 'unknown'})`}; keys, projects, test cases and local models are the backup's; everything is switched off. Set each again as you want it.`,
          {
            rows: String(written.rows),
            outcome: written.outcome,
            ...(written.outcome === 'live' ? {} : { cleared: cleared === true ? 'yes' : 'no' }),
          },
        );
        await say(
          'events.restored-counters-kept',
          'failed' in counted ? 'failed' : 'ok',
          'rotated' in counted
            ? `Agent Comms started a new event master key after a restore: ${'why' in counted && counted.why !== undefined ? `the live use counts could not be raised (${counted.why})` : 'the live use counts were not known'}, so nothing is sealed again under a key whose count may have gone back.`
            : 'failed' in counted
              ? `Agent Comms could neither raise the event database's use counts after a restore nor start a new master key: ${counted.failed}.`
              : `Agent Comms kept every use count and generation in the event database at its live value or higher after a restore: ${counted.raised} raised, ${counted.added} written back.`,
          'rotated' in counted
            ? { rotated: 'yes' }
            : 'failed' in counted
              ? {}
              : { raised: String(counted.raised), added: String(counted.added) },
        );
        await say(
          'events.restored-versions-kept',
          (usage !== null && 'failed' in usage) || (floors !== null && typeof floors === 'object') ? 'failed' : 'ok',
          usage === null
            ? 'Agent Comms kept the restored usage and version numbers as they are after a restore: no live ones were known.'
            : `Agent Comms kept usage and version numbers from going backwards after a restore: ${'failed' in usage ? `usage could not be merged (${usage.failed}), so the restored usage stays` : `${usage.rows} live usage row(s) merged, ${usage.parents} version(s) they name kept as history${usage.passed > 0 ? `, ${usage.passed} passed over because what they name is not in the restored database` : ''}`}; ${floors === null ? 'no placeholder version' : typeof floors === 'object' ? `the placeholder versions could not be made (${floors.failed})` : `${floors} placeholder version(s) made, so each next version is above the live highest`}.`,
          usage === null || 'failed' in usage
            ? {}
            : {
                rows: String(usage.rows),
                parents: String(usage.parents),
                passed: String(usage.passed),
                placeholders: typeof floors === 'number' ? String(floors) : '0',
              },
        );
        await say(
          'events.restored-revocations-kept',
          revoked !== null && typeof revoked === 'object' ? 'failed' : 'ok',
          revoked === null
            ? 'Agent Comms merged no revocation after a restore: no live ones were known.'
            : typeof revoked === 'object'
              ? `Agent Comms could not merge the live revocations and removals after a restore (${revoked.failed}): everything is still switched off.`
              : `Agent Comms kept every revocation and removal made before the restore: ${revoked} merged into the restored database, so nothing removed or revoked comes back.`,
          revoked === null || typeof revoked === 'object' ? {} : { merged: String(revoked) },
        );
      }
      // Each removed as itself — a folder with what is in it, a link as a link, never what it points to. A removal that
      // fails is said, and never stops the start: acted on, the note does nothing more. Held, it stays for the next.
      for (const note of held === null ? notes : []) {
        const path = at.get(note) ?? note.path;
        try {
          await rm(path, { recursive: note.kind === 'folder', force: true });
        } catch (error) {
          log(
            `Agent Comms could not remove ${path} (${error instanceof Error ? error.message : String(error)}); it was acted on once, and is not acted on again.`,
          );
        }
        if (note.kind !== 'file') log(`${note.path} was not a file; it was taken for the restore's note and removed.`);
      }
    }
    // Any owner that starts clears a restore's mark, note or none (§4, seventh round): from here on, an undo of that
    // restore is a restore like any other, never the exact one.
    clearRestoredMarker(database);
    // Kept findings (design 2026-11-23 §4, §6): a finding the person said Not useful to more than 30 seconds ago goes
    // for good, and the Not useful list from before kept findings is deleted, best effort; nothing reads it any more.
    if (held === null) {
      findings.purge();
      await retireDiscoverDismissed(database.paths.root);
    }
    // Held, nothing runs but the control socket: no sweep, recovery, tick, source or listener.
    if (held === null) await withEventWriterLease(writerQuiescer, () => expiry.sweepAll());
    // A retired master key kept for a backup that has gone since — pruned, or removed by Delete everything — goes now,
    // before any tick; never stopping the start.
    if (held === null) await retiredMasters.sweep();
    // Task 7 is the first production ledger caller, after the E-owned B3 gate.  A fresh all-disabled installation
    // stays inert: there can be no legitimate outstanding judge work before any kind becomes active.
    const hasActiveJudgeKind =
      held === null &&
      (
        database.database.prepare("SELECT COUNT(*) AS count FROM active_versions WHERE kind = 'judge-kind'").get() as {
          count: number;
        }
      ).count > 0;
    if (hasActiveJudgeKind) database.immediate(() => recoverJudgeWork({ database: database.database, now: now() }));
    // D11's update rule runs before any Laya work: an enabled entry this release no longer ships is disabled through
    // E's own kind-disable tightening, with its closed audit reason, and waits for a new approval.
    if (held === null) {
      await withEventWriterLease(writerQuiescer, () =>
        layaArtifacts.reconcileRelease(() =>
          new JudgeKinds({ store: database, now, activations }).disable(JUDGE_KIND_LAYA),
        ),
      );
      // Expired delivery leases are recovered by the scheduler's ticks, which claim nothing while paused or disabled.
      await withEventWriterLease(writerQuiescer, () => recoverActivations(activations));
      // An approved install a restart interrupted resumes; it never waits for the control server.
      void layaArtifacts.resume().catch(() => undefined);
      // The offers a restart left waiting for their window's wake are known again before anything can wake one (T4).
      await takeOffers.reconcile().catch(() => 0);
    }
    await writeToken(paths, token);
    // A workflow's test cases (0.37.0 round 3 §2): the store they are kept in, on the owner's clock, and a case's real
    // judges: the flow's own judge call, one attempt each, on the switch generation of the moment it asks.
    const caseDeps: CaseControlDeps = {
      store: database,
      now,
      // A case copied from a real message is kept sealed, as every other kept sender content is (§2.2).
      cipher,
      workspaceOf: workspaceOfAccount(core.config),
      // Real examples (§3.1): the record's projections, opened for the person only while their account is connected.
      projections: new EventProjectionStore({ store: database, cipher }),
      accountLive: ({ source, accountId }) => assertLiveEventAccount(core.config, { source, accountId }),
      accountName: async (accountId) =>
        (await connectedEventAccounts(core.config)).find((entry) => entry.accountId === accountId)?.account ?? null,
      judge: ({ run, stepId, source }) =>
        flowJudgeFor({
          run,
          stepId,
          attemptId: `workflow-case-${randomUUID()}`,
          switchGeneration:
            (
              database.database.prepare('SELECT switch_generation FROM event_settings WHERE singleton = 1').get() as
                | { switch_generation: number }
                | undefined
            )?.switch_generation ?? 0,
          source,
        }),
    };
    control = await (options.startControlServer ?? startControlServer)({
      endpoint: instance.endpoint,
      token,
      handle: async (request) => {
        // Held: the socket answers its status and a stop, and refuses the rest, saying why and what to do.
        if (
          held !== null &&
          request.operation !== OWNER_CONTROL_WIRES.status &&
          request.operation !== OWNER_CONTROL_WIRES.stop
        ) {
          throw new CommsError('CONFIG', `the event service is held: ${held.reason}`, {
            hint: held.fix,
            details: { reason: 'SERVICE_HELD' },
          });
        }
        return handleControl(
          owner,
          lifecycle,
          database,
          activations,
          dryrun,
          sourceRegistry,
          writerQuiescer,
          request,
          queue,
          lanes,
          messages,
          ownerB3Service,
          doctorReport,
          () => connectedEventAccounts(core.config),
          judgeSetup,
          readers,
          { service: agentSessions, queue: sessionQueue },
          workflows,
          git,
          caseDeps,
          now,
        );
      },
      verifyEndpoint: () => verifyPrivateSocketDirectory(paths),
    });
    if (options.startControlServer === undefined) {
      await chmod(instance.endpoint, 0o600);
      await verifyControlSocket(instance.endpoint);
    }
    await writeInstance(paths, instance);
    if (held !== null) return owner;
    // The live listeners start before the first tick, so an approved subscriber can connect at once.
    await listeners.start();
    scheduler.start();
    deliveryActivity.start(options.tickMs ?? DELIVERY_ACTIVITY_INTERVAL_MS);
    takeOffers.start(options.takes?.sweepMs ?? TAKE_SWEEP_INTERVAL_MS);
    retiredMasters.start(options.retiredMasterSweepMs ?? RETIRED_MASTER_SWEEP_INTERVAL_MS);
    // An item let go from the busy queue is passed on at once, not at the next tick; items a restart left waiting are
    // followed again. A tick of the owner's own: it waits for no workflow pass (0.37.0 §1).
    tickAfterRelease = () => {
      if (!stopped) void scheduler.tick().catch(() => undefined);
    };
    sessionFollower.notify();
    return owner;
  } catch (error) {
    await owner.stop();
    throw error;
  }
}

/** Runs the owner until a local stop request or a terminal signal closes it cleanly. */
export async function runEventOwner(options: EventOwnerOptions = {}): Promise<void> {
  const stateDir = options.stateDir ?? resolvePaths().stateDir;
  const signals = options.signals ?? process;
  const owner = await startEventOwner({ ...options, stateDir });
  // A stop by request — the control socket's `stop`, as `agent-events stop`, the events_stop tool and the desktop app's
  // switch send it — unless a signal stopped it: a logout, a shutdown or a kill is not the person's decision.
  let bySignal = false;
  const stop = () => {
    bySignal = true;
    void owner.stop();
  };
  signals.once('SIGINT', stop);
  signals.once('SIGTERM', stop);
  try {
    await owner.stopped;
  } finally {
    signals.off('SIGINT', stop);
    signals.off('SIGTERM', stop);
    await owner.stop();
  }
  // Reached only after a clean stop: a start that throws never gets here, and neither does a stop that does. A stop
  // by request that said it was for a restore says so.
  const reason: LastStopReason = bySignal ? 'signal' : (owner.stoppedFor?.() ?? 'request');
  await writeLastStop(eventPaths(stateDir), reason);
}

const LAST_STOP_FILE = 'last-stop.json';

/**
 * `<state>/events/disable-on-start.json`, written by core's `backup restore` before it puts this database back, carrying
 * the person's own settings as they were live (`EVENTS_KEPT_LIVE`): the owner, as it starts, takes it to a handled name,
 * switches collection, every workflow, judge kind and subscriber off, writes those settings back, records the note as
 * acted on in the database, and removes it — so one it cannot remove is acted on once.
 */
export const DISABLE_ON_START_FILE = 'disable-on-start.json';

/** An error's message, for a log line. */
function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Why the owner stopped: a stop request through its control socket, a signal, or a stop request core's `backup restore`
 * made (design 2026-11-20-backups-before-updates §4): the desktop app keeps its switch on for that one, and starts the
 * service again once the restore is done.
 */
export type LastStopReason = 'request' | 'signal' | 'restore';

/**
 * The clean-stop marker (desktop 0.27.0, P2): `{"version":1,"pid":…,"at":"<ISO 8601>","reason":"request"|"signal"|"restore"}`
 * beside the database. A supervisor that no longer has this process as its child reads it to tell a stop from a crash:
 * a marker for the service's PID, newer than its start, with reason `request`, means the person stopped it; reason
 * `signal` — a logout, a shutdown, a kill — is not their decision, and the desktop app restarts it as after a crash.
 * Owner-only like the instance record, and written atomically, so a reader sees the previous marker or this one, never
 * a part of either.
 */
async function writeLastStop(paths: EventPaths, reason: LastStopReason): Promise<void> {
  const target = join(paths.root, LAST_STOP_FILE);
  const temporary = join(paths.root, `${LAST_STOP_FILE}.${randomBytes(8).toString('hex')}.tmp`);
  const marker = { version: 1, pid: process.pid, at: new Date().toISOString(), reason };
  try {
    await writeFile(temporary, `${JSON.stringify(marker)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    await chmod(temporary, 0o600);
    await rename(temporary, target);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/** The person's reads that need the owner's clock or cipher (0.32.0), and Analyse (0.33.0). */
interface OwnerReaders {
  /** A started session's own lane and its turns (design 2026-11-21 §4), once composed. */
  readonly nativeService?: (() => NativeSessionService | undefined) | undefined;
  readonly nativeComposition?: (() => NativeComposition | undefined) | undefined;
  /** The configuration, read for the workspaces there are: this service never writes it. */
  readonly config: Pick<ConfigStore, 'load'>;
  readonly deliveries: DeliveryReader;
  readonly rules: RuleReader;
  readonly judges: JudgeReader;
  readonly analyse: RuleAnalyseService;
  /** People match (discover people design §6): which found rows are probably one person, on the Analyse account. */
  readonly people: PeopleMatchService;
  /** Discover workflows (discover workflows design §5; kept findings design §5): what repeats in one group, kept. */
  readonly discover: WorkflowDiscoverService;
  /** Kept findings (design 2026-11-23 §6–§9): listed, opened, written up, removed, restored, made, and found. */
  readonly findings: DiscoverFindingsService;
  /** Describe it (0.36.0 §11.4): the names a draft may use, a key's draft, and every draft read and checked. */
  readonly describe: WorkflowDescribeService;
  /** AI accounts (workspaces design §12): where each may be used, and what would stop. */
  readonly ai: {
    list(): Promise<AiAccountsListedV1>;
    uses(args: Readonly<Record<string, unknown>>): Promise<AiAccountUsesResultV1>;
    adoptPlan(): Promise<TenantAdoptPlanV1>;
    adoptApply(request: {
      readonly dryRun: boolean;
      readonly tenant?: string | undefined;
      readonly enabling?: readonly { readonly id: string; readonly in: readonly string[] }[] | undefined;
    }): Promise<TenantAdoptApplyResultV1>;
  };
  /** Settings → Integrations → Linear (0.33.0): the workspace, teams and labels the person's Linear key can see. */
  readonly linear?: LinearIntegration | undefined;
  /** A workspace's Linear connections (workspaces design WS25, §12). */
  readonly linearConnections: LinearConnections;
  /** The Linear app's approvals in flight (design 2026-11-26-linear-app-connect D2): memory only. */
  readonly linearFlows?: LinearConnectFlows | undefined;
  /** Discover people (design 2026-11-20 §3): one batch of a connection's Linear people, asked with its own key. */
  readonly linearPeople: (args: Readonly<Record<string, unknown>>) => Promise<LinearPeopleResult>;
}

/** The started sessions' lane, or a refusal when this owner has none (design 2026-11-21 §4). */
function nativeLane(readers: OwnerReaders | undefined): NativeSessionService {
  const service = readers?.nativeService?.();
  if (service === undefined)
    throw new CommsError('APPROVAL_VOID', 'this event service runs no started sessions', {
      details: { reason: 'SESSION_TOKEN_REFUSED' },
    });
  return service;
}

async function handleControl(
  owner: EventOwner,
  lifecycle: EventLifecycle,
  database: Awaited<ReturnType<typeof openEventDatabase>>,
  activations: ActivationRuntime,
  dispatcher: DryRunDispatcher,
  sourceRegistry: LocalEventSourceRegistry,
  writerQuiescer: WriterQuiescer,
  request: AuthenticatedControlRequest,
  queue: QueueStore,
  lanes: LaneService,
  messages: MessagesStore,
  b3OwnerService: B3OwnerService | undefined,
  doctorReport: () => Promise<unknown>,
  connectedAccounts: () => Promise<readonly ConnectedEventAccount[]> = async () => [],
  judgeSetup?: JudgeSetupService | undefined,
  readers?: OwnerReaders,
  sessions?: { readonly service: AgentSessionService; readonly queue: SessionQueue },
  workflows?: Pick<WorkflowEngine, 'cancel'>,
  git?: GitRunner,
  /** A workflow's test cases (0.37.0 round 3 §2): their store, and what a run and the real examples read. */
  cases: CaseControlDeps = { store: database },
  /** The owner's clock: when `rule create` and `rule update` save a version (migration 44). */
  now: () => number = Date.now,
): Promise<unknown> {
  // `rule create` and `rule update` store a version saved on the owner's clock (migration 44).
  const createRule = (store: typeof database, document: unknown): unknown => createRuleSavedAt(store, document, now);
  if (!isOwnerControlWireOperation(request.operation))
    throw new CommsError('USAGE', 'the local event control operation is not recognised');
  if (isB3ControlOperation(request.operation)) {
    if (!b3OwnerService) throw new CommsError('USAGE', 'the local B3 control operation is not available');
    // Routing B4 (review of 0.31.0): an agent window's delivery list leaves out every lane it is not bound to; and from
    // 0.32.0, when `delivery drop` can stop a delivery, such a window cannot drop one either: it is not there for it.
    const windowScoped =
      request.operation === OWNER_CONTROL_WIRES.deliveriesList ||
      request.operation === OWNER_CONTROL_WIRES.dropDelivery;
    const split = windowScoped ? splitCaller(request.args) : { caller: undefined, args: request.args };
    const { caller } = split;
    // Review of 0.32.0, finding 4: the CLI says when it runs inside an MCP server's process; the flag only narrows.
    const { insideMcpServer, ...args } = split.args;
    if (caller !== undefined && request.operation === OWNER_CONTROL_WIRES.dropDelivery)
      assertDeliveryVisibleTo(database, lanes, args.deliveryId, caller);
    if (request.operation === OWNER_CONTROL_WIRES.dropDelivery && (caller !== undefined || insideMcpServer === true))
      lanes.assertAgentMayStop(args.deliveryId, caller);
    if (request.operation === OWNER_CONTROL_WIRES.dropDelivery && (caller !== undefined || insideMcpServer === true))
      assertAgentMayStopEventDelivery(database.database, args.deliveryId);
    try {
      const result = await b3OwnerService.handle({ operation: request.operation, args, origin: request.origin });
      return caller === undefined ? result : lanes.visibleDeliveries(result, caller);
    } catch (error) {
      // A document the domain refuses is the caller's input: its fixed reason goes back, as every other operation's does.
      if (error instanceof EventDomainError)
        throw new CommsError('BAD_DATA', error.message, { details: { reason: error.code } });
      throw error;
    }
  }
  switch (request.operation) {
    case OWNER_CONTROL_WIRES.status:
      return owner.status();
    case OWNER_CONTROL_WIRES.stop: {
      // `for: 'restore'`: core's `backup restore` stopping it, so its marker says so (design 2026-11-20 §4).
      const why = request.args.for;
      if (why !== undefined && why !== 'restore') {
        throw new CommsError('USAGE', 'a stop is asked for a restore, or for nothing given', {
          details: { reason: 'STOP_FOR_UNKNOWN' },
        });
      }
      setTimeout(() => {
        void owner.stop(why === 'restore' ? { for: 'restore' } : undefined);
      }, 0);
      return { stopping: true };
    }
    case OWNER_CONTROL_WIRES.pause:
      return lifecycle.pause();
    case OWNER_CONTROL_WIRES.resume:
      return lifecycle.resume();
    case OWNER_CONTROL_WIRES.disableAll: {
      const status = await lifecycle.disableAll();
      // Native sessions' running turns stop at once (review H1): the transaction spent their tokens and asked it.
      readers?.nativeService?.()?.stopAll();
      return status;
    }
    case OWNER_CONTROL_WIRES.enableAll:
      return activations.prepareEnableAll();
    case OWNER_CONTROL_WIRES.doctor:
      return doctorReport();
    case OWNER_CONTROL_WIRES.dryrunList:
      return dispatcher.list();
    case OWNER_CONTROL_WIRES.dryrunShow:
      return dispatcher.read(requiredText(request.args.deliveryId, 'local delivery id'));
    // Settings → Integrations: Linear's key and what it sees (0.33.0 §3.4), or where the person's claude-stream relay is
    // (§3.5). Each is the person's read, at a terminal or in the app.
    case OWNER_CONTROL_WIRES.integrationShow: {
      const args = personOnly(request.args, 'integration show');
      if (args.integration === 'agent-sessions') {
        const { integration: _integration, ...rest } = args;
        if (Object.keys(rest).length > 0)
          throw new CommsError('USAGE', 'integration show agent-sessions takes no options');
        const shown = await requireSessions(sessions).service.show();
        // Native sessions (design 2026-11-21 §9.4, §10): the programs, Start sessions, the limits and this hour's turns.
        // The relay's part stays until native sessions have been tried (§11): the app still reads its switch from it.
        const composed = readers?.nativeComposition?.();
        return composed === undefined ? shown : { ...shown, ...(await nativeSessionsIntegration(composed, now())) };
      }
      if (readers?.linear === undefined) throw new CommsError('USAGE', 'integration show is not available');
      // One connection's read uses that connection's key: only from the person's origin, as `linear uses` is.
      if (Object.hasOwn(args, 'connection')) personRead(request, 'integration show linear --connection');
      return readers.linear.show(args);
    }
    case OWNER_CONTROL_WIRES.deliveryShow:
      if (readers === undefined) throw new CommsError('USAGE', 'delivery show is not available');
      return readers.deliveries.show(requiredText(personOnly(request.args, 'delivery show').deliveryId, 'delivery id'));
    // The action queue. Content reads are reached only from the CLI (Q1); every state change is the person's own.
    case OWNER_CONTROL_WIRES.queueList:
      return queue.list(request.args);
    case OWNER_CONTROL_WIRES.queueShow:
      return queue.show(request.args.itemId);
    // An agent window's call carries the window it comes from (`caller`), and sees no lane item but its own lane's
    // since it was bound (routing B3, B4); the person's — the CLI and the app — carries none, and sees everything.
    case OWNER_CONTROL_WIRES.queueItems: {
      const { caller, args } = splitCaller(request.args);
      return queue.items(args, await callerScope(lanes, caller));
    }
    case OWNER_CONTROL_WIRES.queueCounts:
      return queue.counts(await callerScope(lanes, splitCaller(request.args).caller));
    // Who marked it goes into the item's history: the window a call names, or the person, who names none (§3.6).
    case OWNER_CONTROL_WIRES.queueDone: {
      const { caller } = splitCaller(request.args);
      return queue.done(request.args.itemId, await callerScope(lanes, caller), actorOf(caller));
    }
    case OWNER_CONTROL_WIRES.queueDismiss: {
      const { caller } = splitCaller(request.args);
      return queue.dismiss(request.args.itemId, await callerScope(lanes, caller), actorOf(caller));
    }
    case OWNER_CONTROL_WIRES.queueReopen: {
      const { caller } = splitCaller(request.args);
      return queue.reopen(request.args.itemId, await callerScope(lanes, caller), actorOf(caller));
    }
    case OWNER_CONTROL_WIRES.queueClear:
      return queue.clear();
    // Routing's lanes. `lane bind` is the person's (B1) and carries the window to bind, never a caller; `lane list`
    // and `lane unbind` are the person's without a caller, and a window's own with one; the rest are a window's.
    case OWNER_CONTROL_WIRES.laneList: {
      const { caller } = splitCaller(request.args);
      return caller === undefined ? lanes.list() : lanes.listFor(caller);
    }
    case OWNER_CONTROL_WIRES.laneBind: {
      if (Object.hasOwn(request.args, 'caller'))
        throw new CommsError('APPROVAL_REQUIRED', 'binding a lane is for a person at a terminal, not an agent window');
      // A workflow never sends to a session working in the home folder itself, or in a folder kept from sessions, so
      // such a window is not bound (review of 03543e7ba, 3; the owner's word). Asked of the folder the window reported.
      const folder = lanes.windowFolder(request.args.window);
      const problem = folder === null ? null : await requireSessions(sessions).service.sessionFolderProblem(folder);
      if (problem !== null)
        throw new CommsError(
          'BAD_DATA',
          problem === 'home'
            ? 'that window works in your home folder itself, and a workflow never sends to a session there: open it in a project folder and bind that one'
            : "that window works in a folder no session is sent to: Agent Comms' own, your Downloads, Claude's or Codex's, or the relay's home",
          { details: { reason: problem === 'home' ? 'SESSION_FOLDER_HOME' : 'AGENT_COMMS_FOLDER' } },
        );
      return lanes.bind(request.args.lane, request.args.window);
    }
    case OWNER_CONTROL_WIRES.laneUnbind:
      return lanes.unbind(request.args.lane, splitCaller(request.args).caller);
    case OWNER_CONTROL_WIRES.laneWhoami:
      // A started session's turn presents its token, never a window's identity (design 2026-11-21 §4).
      if (Object.hasOwn(request.args, 'sessionToken')) return nativeLane(readers).whoami(request.args.sessionToken);
      return lanes.whoami(requiredCaller(request.args));
    case OWNER_CONTROL_WIRES.laneWatch:
      return lanes.watch(request.args.lane, requiredCaller(request.args));
    case OWNER_CONTROL_WIRES.laneTaskGet:
      return lanes.taskGet(request.args.taskId, requiredCaller(request.args));
    case OWNER_CONTROL_WIRES.laneTaskCancel:
      return lanes.taskCancel(request.args.taskId, requiredCaller(request.args));
    case OWNER_CONTROL_WIRES.laneWait:
      if (Object.hasOwn(request.args, 'sessionToken')) return nativeLane(readers).wait(request.args.sessionToken);
      return lanes.wait(request.args.lane, request.args.seconds, requiredCaller(request.args), request.signal);
    case OWNER_CONTROL_WIRES.laneItem:
      if (Object.hasOwn(request.args, 'sessionToken'))
        return nativeLane(readers).item(request.args.sessionToken, request.args.itemId);
      return lanes.item(request.args.itemId, requiredCaller(request.args));
    // What happened to each message (0.32.0 §3.6): the person's, from the CLI and the app; a caller is refused.
    case OWNER_CONTROL_WIRES.messagesList:
      return messages.list(personOnly(request.args, 'messages list'));
    case OWNER_CONTROL_WIRES.messageShow:
      return messages.show(personOnly(request.args, 'message show').eventId);
    // Analyse (0.33.0 §3.3): the person's, from the CLI and the app; a caller is refused. It writes nothing.
    // Describe it (0.36.0 §11.4): the person's alone, from their origin; it writes nothing. Its brief is for the CLI that
    // runs the person's own `claude`; the draft is read and checked here, in-process.
    case OWNER_CONTROL_WIRES.workflowDescribe:
    case OWNER_CONTROL_WIRES.workflowDescribeBrief: {
      if (readers === undefined) throw new CommsError('USAGE', 'workflow describe is not available');
      const args = personOnly(request.args, 'workflow describe');
      if (personSetupApprover(request.origin) === null)
        throw new CommsError('APPROVAL_REQUIRED', 'Describe it is yours, from the app or your terminal', {
          details: { reason: 'PERSON_SETUP_ONLY' },
        });
      return request.operation === OWNER_CONTROL_WIRES.workflowDescribe
        ? readers.describe.describe(args, request.signal)
        : readers.describe.brief(args);
    }
    // One judge version's document (0.33.0): content-free, for the person and an agent alike, as judges list is.
    case OWNER_CONTROL_WIRES.judgeShow:
      if (readers === undefined) throw new CommsError('USAGE', 'judge show is not available');
      return readers.judges.show(request.args);
    // Analyse spends the person's key or their own signed-in Claude or Codex: from their origin only, as Describe it
    // (security review of 43e51afb, LOW 3).
    case OWNER_CONTROL_WIRES.ruleAnalyse: {
      if (readers === undefined) throw new CommsError('USAGE', 'workflow analyse is not available');
      const args = personOnly(request.args, 'workflow analyse');
      if (personSetupApprover(request.origin) === null)
        throw new CommsError('APPROVAL_REQUIRED', 'Analyse is yours, from the app or your terminal', {
          details: { reason: 'PERSON_SETUP_ONLY' },
        });
      return readers.analyse.analyse(args, request.signal);
    }
    // People match spends the person's key or their own signed-in Claude or Codex, and reads who a workspace talks with:
    // from their origin only, as Analyse is; an agent window's call is refused, since no agent may decide who is who.
    case OWNER_CONTROL_WIRES.peopleMatch: {
      if (readers === undefined) throw new CommsError('USAGE', 'people match is not available');
      const args = personOnly(request.args, 'people match');
      if (personSetupApprover(request.origin) === null)
        throw new CommsError('APPROVAL_REQUIRED', 'people match is yours, from the app or your terminal', {
          details: { reason: 'PERSON_SETUP_ONLY' },
        });
      return readers.people.match(args, request.signal);
    }
    // Discover workflows sends the person's own messages to their key or their own signed-in Claude or Codex, and keeps
    // what it finds: from their origin only, as people match is; an agent window's call is refused.
    case OWNER_CONTROL_WIRES.workflowDiscover:
    case OWNER_CONTROL_WIRES.workflowDiscoverWriteup: {
      if (readers === undefined) throw new CommsError('USAGE', 'workflow discover is not available');
      const args = personOnly(request.args, 'workflow discover');
      if (personSetupApprover(request.origin) === null)
        throw new CommsError('APPROVAL_REQUIRED', 'Discover workflows is yours, from the app or your terminal', {
          details: { reason: 'PERSON_SETUP_ONLY' },
        });
      // The write-up of one finding (discover hand-over design §4): the same account, the same person-only gate.
      if (request.operation === OWNER_CONTROL_WIRES.workflowDiscoverWriteup)
        return readers.discover.writeup(args, request.signal);
      return readers.discover.discover(args, request.signal);
    }
    // Kept findings hold the person's own messages and what an AI made of them: from their origin only, as Discover is;
    // an agent window's call is refused.
    case OWNER_CONTROL_WIRES.workflowFindingsList:
    case OWNER_CONTROL_WIRES.workflowFindingShow:
    case OWNER_CONTROL_WIRES.workflowFindingWriteup:
    case OWNER_CONTROL_WIRES.workflowFindingRemove:
    case OWNER_CONTROL_WIRES.workflowFindingRestore:
    case OWNER_CONTROL_WIRES.workflowFindingMade:
    case OWNER_CONTROL_WIRES.workflowFind: {
      if (readers === undefined) throw new CommsError('USAGE', 'kept findings are not available');
      const args = personOnly(request.args, 'a kept finding');
      if (personSetupApprover(request.origin) === null)
        throw new CommsError('APPROVAL_REQUIRED', "Discover's findings are yours, from the app or your terminal", {
          details: { reason: 'PERSON_SETUP_ONLY' },
        });
      switch (request.operation) {
        case OWNER_CONTROL_WIRES.workflowFindingsList:
          return readers.findings.list(args);
        case OWNER_CONTROL_WIRES.workflowFindingShow:
          return readers.findings.show(args);
        case OWNER_CONTROL_WIRES.workflowFindingWriteup:
          return readers.findings.writeup(args, request.signal);
        case OWNER_CONTROL_WIRES.workflowFindingRemove:
          return readers.findings.remove(args);
        case OWNER_CONTROL_WIRES.workflowFindingRestore:
          return readers.findings.restore(args);
        case OWNER_CONTROL_WIRES.workflowFindingMade:
          return readers.findings.made(args);
        default:
          return readers.findings.find(args);
      }
    }
    // The person's own setup (owner decision 2026-10-26): its service accepts only the person's setup origin.
    case OWNER_CONTROL_WIRES.judgeSetup:
      return requireJudgeSetup(judgeSetup).setup(request.args, request.origin);
    // Laya turned on by the person (screens rework §8): judge setup's path, from their origin only.
    case OWNER_CONTROL_WIRES.layaSetup:
      return requireJudgeSetup(judgeSetup).setupLaya(request.args, request.origin);
    // Sending again a webhook delivery that gave up (screens rework §8): the person's own act, from their origin only.
    case OWNER_CONTROL_WIRES.resendDelivery:
      return requireJudgeSetup(judgeSetup).resendDelivery(request.args, request.origin);

    case OWNER_CONTROL_WIRES.approveRuleFromApp:
      return requireJudgeSetup(judgeSetup).approveRule(personOnly(request.args, 'workflow approve'), request.origin);
    // Switching the event service on from the app, after its preview (0.34.0 design B4): the person's, as a rule's is.
    case OWNER_CONTROL_WIRES.approveEnableAllFromApp:
      return requireJudgeSetup(judgeSetup).approveEnableAll(
        personOnly(request.args, 'switching the event service on'),
        request.origin,
      );
    // AI accounts (workspaces design §12): content-free, and it runs no program, for the person and an agent alike.
    case OWNER_CONTROL_WIRES.aiAccountsList:
      if (readers === undefined) throw new CommsError('USAGE', 'ai list is not available');
      return readers.ai.list();
    // What would stop names workflows, for the person's confirmation: an agent never reads it.
    case OWNER_CONTROL_WIRES.aiUses: {
      const args = personOnly(request.args, 'ai uses');
      if (personSetupApprover(request.origin) === null)
        throw new CommsError('APPROVAL_REQUIRED', 'what uses an AI account is for you, from the app or your terminal', {
          details: { reason: 'PERSON_SETUP_ONLY' },
        });
      if (readers === undefined) throw new CommsError('USAGE', 'ai uses is not available');
      return readers.ai.uses(args);
    }
    // Adoption's second half (workspaces design WS30): what its active workflows use, for the person's preview.
    case OWNER_CONTROL_WIRES.eventsTenantAdopt: {
      personOnly(request.args, 'workspace adopt');
      if (personSetupApprover(request.origin) === null)
        throw new CommsError('APPROVAL_REQUIRED', 'moving this Mac over is yours, from the app or your terminal', {
          details: { reason: 'PERSON_SETUP_ONLY' },
        });
      if (readers === undefined) throw new CommsError('USAGE', 'workspace adopt is not available');
      return readers.ai.adoptPlan();
    }
    // Counts, and no names: core asks them through its launcher, from an MCP server's process too (workspaces design §12).
    case OWNER_CONTROL_WIRES.tenantUses: {
      if (readers === undefined) throw new CommsError('USAGE', 'workspace uses is not available');
      return tenantUses(database.database, await readers.config.load(), requiredText(request.args.tenant, 'workspace'));
    }
    // Adoption's Linear step (workspaces design WS30 step 6): the person's, even for its preview, which asks Linear.
    case OWNER_CONTROL_WIRES.tenantAdoptApply: {
      const args = personOnly(request.args, 'workspace adopt');
      if (readers === undefined) throw new CommsError('USAGE', 'workspace adopt is not available');
      const { ai } = readers;
      const linear = (args.linear ?? {}) as { readonly tenant?: unknown };
      if (linear.tenant !== undefined && typeof linear.tenant !== 'string')
        throw new CommsError('USAGE', 'a workspace is named by its word');
      const tenant = linear.tenant;
      if (args.dryRun === true) {
        personRead(request, 'workspace adopt');
        return ai.adoptApply({ dryRun: true, tenant, enabling: enablingArgument(args.enabling) });
      }
      return requireJudgeSetup(judgeSetup).linearChange(
        'tenantAdopt',
        request.origin,
        {},
        () => ai.adoptApply({ dryRun: false, tenant }),
        adoptionLeft,
      );
    }
    // Linear connections (workspaces design §12). The list is for anyone, with no team and no key: only the person's own
    // adds the teams. Each change is the person's, held to the origins and the audit a provider's key has.
    case OWNER_CONTROL_WIRES.linearConnectionsList: {
      if (readers === undefined) throw new CommsError('USAGE', 'linear list is not available');
      const teams = request.args.teams === true;
      if (teams) {
        personRead(request, 'linear list --teams');
        // Whose key a connection made before it was kept holds (account names design A5): asked of Linear for the
        // person's own list alone, at most once a day each, and never for anyone else's.
        await readers.linearConnections.fillMissingViewers();
      }
      return { connections: readers.linearConnections.list().map((each) => linearConnectionSummary(each, { teams })) };
    }
    case OWNER_CONTROL_WIRES.linearCheck: {
      const args = personRead(request, 'linear add --check');
      if (readers === undefined) throw new CommsError('USAGE', 'linear add is not available');
      return readers.linearConnections.check(linearKeyArgument(args));
    }
    case OWNER_CONTROL_WIRES.linearAdd: {
      const args = personOnly(request.args, 'linear add');
      const tenant = requiredText(args.tenant, 'workspace');
      // Approved in Linear (design 2026-11-26-linear-app-connect D3): a flow and who "you" are, in place of a key. One
      // request carries a flow or a key, never both.
      if (args.flowId !== undefined || args.meId !== undefined) {
        if (args.hidden !== undefined)
          throw new CommsError('USAGE', 'linear add takes a Linear approval or a key, never both');
        const flowId = requiredText(args.flowId, 'approval id');
        const meId = requiredText(args.meId, 'who you are in Linear');
        return requireJudgeSetup(judgeSetup).linearChange('linearAdd', request.origin, { tenant }, async () => {
          const flows = readers?.linearFlows;
          if (readers === undefined || flows === undefined)
            throw new CommsError('USAGE', 'linear add is not available');
          const added = await readers.linearConnections.addApproved({
            tenant,
            name: requiredText(args.name, 'connection name'),
            teamIds: linearTeamIds(args.teamIds),
            meId,
            flow: flows.approved(flowId, tenant),
            person: true,
          });
          flows.drop(flowId);
          return added;
        });
      }
      return requireJudgeSetup(judgeSetup).linearChange('linearAdd', request.origin, { tenant }, async () => {
        if (readers === undefined) throw new CommsError('USAGE', 'linear add is not available');
        return readers.linearConnections.add({
          tenant,
          name: requiredText(args.name, 'connection name'),
          key: linearKeyArgument(args),
          teamIds: linearTeamIds(args.teamIds),
          person: true,
        });
      });
    }
    // An app connection approved again (D3): the person's, held and audited as a key replaced is.
    case OWNER_CONTROL_WIRES.linearApprove: {
      const args = onlyArgs(personOnly(request.args, 'linear approve'), ['id', 'flowId'], 'linear approve');
      const connection = requiredText(args.id, 'connection id');
      const flowId = requiredText(args.flowId, 'approval id');
      return requireJudgeSetup(judgeSetup).linearChange('linearApprove', request.origin, { connection }, async () => {
        const flows = readers?.linearFlows;
        if (readers === undefined || flows === undefined)
          throw new CommsError('USAGE', 'linear approve is not available');
        const existing = readers.linearConnections.get(connection);
        if (existing === null) throw new CommsError('NOT_FOUND', 'there is no such Linear connection');
        const approved = await readers.linearConnections.approve(connection, flows.approved(flowId, existing.tenant));
        flows.drop(flowId);
        return approved;
      });
    }
    case OWNER_CONTROL_WIRES.linearKeySet: {
      const args = personOnly(request.args, 'linear key');
      const connection = requiredText(args.id, 'connection id');
      return requireJudgeSetup(judgeSetup).linearChange('linearKey', request.origin, { connection }, async () => {
        if (readers === undefined) throw new CommsError('USAGE', 'linear key is not available');
        return readers.linearConnections.replaceKey(connection, linearKeyArgument(args));
      });
    }
    case OWNER_CONTROL_WIRES.linearTeams: {
      const args = personOnly(request.args, 'linear teams');
      const connection = requiredText(args.id, 'connection id');
      return requireJudgeSetup(judgeSetup).linearChange('linearTeams', request.origin, { connection }, async () => {
        if (readers === undefined) throw new CommsError('USAGE', 'linear teams is not available');
        return readers.linearConnections.setTeams(connection, linearTeamIds(args.teamIds));
      });
    }
    case OWNER_CONTROL_WIRES.linearRemove: {
      const args = personOnly(request.args, 'linear remove');
      const connection = requiredText(args.id, 'connection id');
      return requireJudgeSetup(judgeSetup).linearChange('linearRemove', request.origin, { connection }, async () => {
        if (readers === undefined) throw new CommsError('USAGE', 'linear remove is not available');
        await readers.linearConnections.remove(connection);
        return { id: connection, removed: true };
      });
    }
    case OWNER_CONTROL_WIRES.linearUses: {
      const args = personRead(request, 'linear uses');
      if (readers === undefined) throw new CommsError('USAGE', 'linear uses is not available');
      const connection = requiredText(args.id, 'connection id');
      const teamIds = args.teamIds === undefined ? undefined : linearTeamIds(args.teamIds);
      return { id: connection, workflows: readers.linearConnections.uses(connection, teamIds) };
    }
    // Connect Linear with the organisation's Linear app (design 2026-11-26-linear-app-connect D2): the person's alone, from
    // the app or their terminal, and never an agent window's. Start listens on the port the workspace's organisation
    // profile names, for the app it names: the request says them, and the profile is read again here to be sure. The
    // app's client secret, when the profile carries it, comes with the request, read from the person's secret store by
    // their `linear connect`: kept in the flow's memory only, held to its shape and never said back.
    case OWNER_CONTROL_WIRES.linearConnectStart: {
      const args = onlyArgs(
        personRead(request, 'linear connect'),
        ['tenant', 'clientId', 'redirectPort', 'again', 'clientSecret'],
        'linear connect',
      );
      const clientSecret = args.clientSecret;
      if (clientSecret !== undefined && !isLinearAppSecret(clientSecret))
        throw new CommsError('USAGE', 'that is not a Linear app’s client secret', {
          details: { reason: 'LINEAR_NO_APP' },
        });
      const flows = readers?.linearFlows;
      if (readers === undefined || flows === undefined)
        throw new CommsError('USAGE', 'linear connect is not available');
      const tenant = requiredText(args.tenant, 'workspace');
      const config = await readers.config.load();
      if (!readTenants(config).has(tenant)) throw new CommsError('NOT_FOUND', `no workspace called "${tenant}"`);
      const app = workspaceLinearApp(config, tenant);
      if (app === null) throw linearNoApp(tenant);
      if (args.clientId !== app.clientId || args.redirectPort !== app.redirectPort) throw linearNoApp(tenant, true);
      const again = args.again === undefined ? undefined : requiredText(args.again, 'connection id');
      if (again !== undefined) {
        const connection = readers.linearConnections.get(again);
        if (connection === null || connection.tenant !== tenant)
          throw new CommsError('NOT_FOUND', 'there is no such Linear connection');
        if (connection.auth !== 'app')
          throw new CommsError('USAGE', 'that Linear connection was made with a key: replace its key instead', {
            details: { reason: 'LINEAR_KEY_CONNECTION' },
          });
      }
      return flows.start({
        tenant,
        clientId: app.clientId,
        redirectPort: app.redirectPort,
        again,
        ...(clientSecret === undefined ? {} : { clientSecret }),
      });
    }
    case OWNER_CONTROL_WIRES.linearConnectWait: {
      const args = onlyArgs(personRead(request, 'linear connect --wait'), ['flowId'], 'linear connect --wait');
      const flows = readers?.linearFlows;
      if (flows === undefined) throw new CommsError('USAGE', 'linear connect is not available');
      return flows.wait(requiredText(args.flowId, 'approval id'), request.signal);
    }
    case OWNER_CONTROL_WIRES.linearConnectCancel: {
      const args = onlyArgs(personRead(request, 'linear connect --cancel'), ['flowId'], 'linear connect --cancel');
      const flows = readers?.linearFlows;
      if (flows === undefined) throw new CommsError('USAGE', 'linear connect is not available');
      return flows.cancel(requiredText(args.flowId, 'approval id'));
    }
    // Discover people (design 2026-11-20 §3, §9): who a connection's Linear workspace holds. It reads with that
    // connection's key, and names people, so it is the person's alone: never an agent window's call, only their origin.
    case OWNER_CONTROL_WIRES.linearPeople: {
      const args = onlyArgs(personRead(request, 'linear people'), ['connection', 'since', 'cursor'], 'linear people');
      if (readers === undefined) throw new CommsError('USAGE', 'linear people is not available');
      return readers.linearPeople(args);
    }
    case OWNER_CONTROL_WIRES.providerList:
      return requireJudgeSetup(judgeSetup).providerList();
    case OWNER_CONTROL_WIRES.providerKeySet:
      return requireJudgeSetup(judgeSetup).providerKeySet(request.args, request.origin);
    case OWNER_CONTROL_WIRES.providerKeyRemove:
      return requireJudgeSetup(judgeSetup).providerKeyRemove(request.args, request.origin);
    // The person's commands over the sessions Agent Comms started (design 2026-11-21 §10): from their origin only. A
    // loosening — Start sessions on, a limit raised, a held summary released — is refused from an origin nothing
    // attests, as integration set's changes are.
    case OWNER_CONTROL_WIRES.nativeSession: {
      const args = personRead(request, 'session');
      const composed = readers?.nativeComposition?.();
      if (composed === undefined) throw new CommsError('USAGE', 'this event service runs no started sessions');
      if (
        personSetupApprover(request.origin) === 'desktop-app (unattested)' &&
        nativeSessionLoosens(args, composed.sessions.settings())
      )
        throw new CommsError(
          'APPROVAL_REQUIRED',
          args.action === 'summary'
            ? 'releasing a held summary is yours at your terminal'
            : 'turning sessions on, or raising a limit, is yours at your terminal',
          {
            details: { reason: 'ORIGIN_UNATTESTED' },
            hint:
              args.action === 'summary'
                ? 'Run the event service’s session summary release yourself, with the same run and step'
                : 'Run the event service’s integration set for agent-sessions yourself, with the same options',
          },
        );
      return handleNativeSession(args, {
        sessions: composed.sessions,
        service: composed.service,
        program: composed.program,
        programCheck: composed.programCheck,
        handOver: composed.handOver,
        transcript: composed.transcript,
        heldSummary: composed.heldSummary,
        now,
      });
    }
    // Agent sessions (0.33.0 §3.5). Where the relay is is the person's to see and set; the busy queue is theirs to see
    // and drop from, and a bound window's call sees only its own lane's items (routing B4), as the queue's does.
    case OWNER_CONTROL_WIRES.integrationSet: {
      const { integration, ...settings } = personOnly(request.args, 'integration set');
      integrationName({ integration });
      return requireSessions(sessions).service.set(settings, request.origin);
    }
    // A ticket for Claude Stream's add-working-folders link (discover projects design §7.3): the person's, from their
    // origin, never a window's; the ticket goes back in the result alone.
    case OWNER_CONTROL_WIRES.integrationFoldersTicket: {
      const args = onlyArgs(
        personRead(request, 'integration folders-ticket'),
        ['integration'],
        'integration folders-ticket',
      );
      if (args.integration !== 'agent-sessions')
        throw new CommsError('USAGE', 'integration folders-ticket takes agent-sessions');
      return requireSessions(sessions).service.foldersTicket();
    }
    case OWNER_CONTROL_WIRES.sessionQueueList: {
      const { caller } = splitCaller(request.args);
      if (caller === undefined) return requireSessions(sessions).queue.list();
      return requireSessions(sessions).queue.list({ lane: (await callerScope(lanes, caller))?.lane ?? null });
    }
    case OWNER_CONTROL_WIRES.sessionQueueDrop:
      return requireSessions(sessions).queue.drop(personOnly(request.args, 'session-queue drop').deliveryId);
    // Active work's session reads (screens rework design 2026-11-16 §10): the person's, from their origin — no agent
    // window, and no tool calls them — read through the service's own relay client for the screen only, never stored.
    case OWNER_CONTROL_WIRES.relaySessionsList: {
      onlyArgs(personRead(request, 'sessions list'), [], 'sessions list');
      const service = requireSessions(sessions).service;
      return relaySessionsList(() => service.relay());
    }
    case OWNER_CONTROL_WIRES.relaySessionShow:
    case OWNER_CONTROL_WIRES.relaySessionEvents: {
      const name = request.operation === OWNER_CONTROL_WIRES.relaySessionShow ? 'session show' : 'session events';
      const args = onlyArgs(personRead(request, name), ['session'], name);
      if (!isRelaySessionId(args.session))
        throw new CommsError('USAGE', `${name} takes a relay session's sess_<uuid> id`);
      const service = requireSessions(sessions).service;
      return request.operation === OWNER_CONTROL_WIRES.relaySessionShow
        ? relaySessionShow(() => service.relay(), args.session)
        : relaySessionEvents(() => service.relay(), args.session);
    }
    // Projects (0.36.0 §8.1): the person's alone, from their origin; their folders are checked inside the same allowed
    // roots and outside the same denied folders as a session's.
    case OWNER_CONTROL_WIRES.projectsList:
    case OWNER_CONTROL_WIRES.projectShow:
    case OWNER_CONTROL_WIRES.projectAdd:
    case OWNER_CONTROL_WIRES.projectUpdate:
    case OWNER_CONTROL_WIRES.projectMove:
    case OWNER_CONTROL_WIRES.projectFolder:
    case OWNER_CONTROL_WIRES.projectUses:
    case OWNER_CONTROL_WIRES.projectRemove:
    case OWNER_CONTROL_WIRES.projectScan:
      if (readers === undefined) throw new CommsError('USAGE', 'projects are not available');
      return projectControl(
        { store: database, config: readers.config, sessions: requireSessions(sessions).service, git },
        request,
      );
    case OWNER_CONTROL_WIRES.catalogueList:
      return CATALOGUE.map((definition) => ({ type: definition.type, version: definition.version }));
    case OWNER_CONTROL_WIRES.catalogueShow: {
      const type = requiredText(request.args.type, 'catalogue type');
      const definition = CATALOGUE.find((candidate) => candidate.type === type);
      if (!definition) throw new CommsError('NOT_FOUND', 'the requested event type is not in the local catalogue');
      return { type: definition.type, version: definition.version, channel: definition.type.split('.')[0] };
    }
    // Workflow events (0.36.0): a subscription is prepared by anyone and approved by the person, from the app's origins
    // here or with `approve` at a terminal; the step event catalogue is content-free.
    case OWNER_CONTROL_WIRES.enableSubscriber:
      return domainAwaited(() =>
        activations.prepareSubscription({
          subscriberId: requiredText(request.args.subscriberId, 'subscriber id'),
          version: requiredVersion(request.args.version, 'subscriber version'),
        }),
      );
    case OWNER_CONTROL_WIRES.approveSubscriberFromApp:
      return requireJudgeSetup(judgeSetup).approveSubscription(
        personOnly(request.args, 'subscriber approve'),
        request.origin,
      );
    case OWNER_CONTROL_WIRES.workflowEventsList:
      return workflowEventsListResult();
    case OWNER_CONTROL_WIRES.workflowEventsShow:
      return workflowEventsShowResult(request.args.schema);
    case OWNER_CONTROL_WIRES.sourcesList:
      return sourceRows(database, sourceRegistry, await connectedAccounts());
    case OWNER_CONTROL_WIRES.sourceShow:
      return sourceShow(
        database,
        sourceRegistry,
        requiredText(request.args.source, 'source'),
        await connectedAccounts(),
      );
    // A workflow's runs (0.36.0 §7.6): the person's alone, from their origin; a cancel is the engine's, at once.
    case OWNER_CONTROL_WIRES.runsList:
    case OWNER_CONTROL_WIRES.runShow:
    case OWNER_CONTROL_WIRES.runCancel:
      return runControl(
        { store: database, cancel: (runId, input) => requireWorkflows(workflows).cancel(runId, input) },
        request,
      );
    // A workflow's test cases (0.37.0 round 3 §2.4): the person's alone, from their origin; no tool reaches them.
    case OWNER_CONTROL_WIRES.workflowCasesList:
    case OWNER_CONTROL_WIRES.workflowCaseShow:
    case OWNER_CONTROL_WIRES.workflowCaseAdd:
    case OWNER_CONTROL_WIRES.workflowCaseUpdate:
    case OWNER_CONTROL_WIRES.workflowCaseRemove:
    case OWNER_CONTROL_WIRES.workflowCasesForgetReal:
    case OWNER_CONTROL_WIRES.workflowCasesRun:
    case OWNER_CONTROL_WIRES.workflowExamples:
      return caseControl(cases, request);
    // A simpler version (0.37.0 round 3 §4.3): the changes that can't change what a document does; it writes nothing.
    case OWNER_CONTROL_WIRES.workflowSimplify:
      return simplifyDocument(database.database, request.args.document);
    // `workflow check` (0.36.0 §7.7): what is wrong with a document, every problem named; it writes nothing.
    case OWNER_CONTROL_WIRES.ruleCheck:
      return checkRuleDocument(
        database.database,
        request.args.document,
        readers === undefined
          ? undefined
          : { config: await readers.config.load(), person: personSetupApprover(request.origin) !== null },
      );
    case OWNER_CONTROL_WIRES.rulesList:
      if (request.args.removed !== undefined && typeof request.args.removed !== 'boolean')
        throw new CommsError('USAGE', 'removed is true or false');
      return withWallStops(
        database,
        ruleRows(database, request.args.removed === true),
        readers === undefined ? undefined : await readers.config.load(),
      );
    case OWNER_CONTROL_WIRES.ruleShow: {
      if (readers === undefined) throw new CommsError('USAGE', 'workflow show is not available');
      // An agent window's call names the window: it gets no counts of a lane it is not bound to (review 0.32.0, 8).
      const { caller, args } = splitCaller(request.args);
      const { ruleId, version } = args;
      if (version !== undefined && (!Number.isSafeInteger(version) || (version as number) < 1))
        throw new CommsError('USAGE', 'a workflow version is a positive integer');
      const entries = await readers.rules.show(requiredText(ruleId, 'workflow id'), version as number | undefined);
      return caller === undefined ? entries : lanes.ruleVersionsForWindow(entries, caller);
    }
    case OWNER_CONTROL_WIRES.createRule:
    case OWNER_CONTROL_WIRES.updateRule:
      return createRule(database, request.args.document);
    case OWNER_CONTROL_WIRES.enableRule:
      // A rule the domain refuses to activate — its judge's kind disabled, or its Laya judge not offered here — is
      // refused with that fixed reason, as rule create's documents are.
      return domainAwaited(() =>
        activations.prepareRule({
          ruleId: requiredText(request.args.ruleId, 'workflow id'),
          version: requiredVersion(request.args.version, 'workflow version'),
        }),
      );
    case OWNER_CONTROL_WIRES.disableRule:
      return disableRule(database, activations, requiredText(request.args.ruleId, 'workflow id'));
    // Removing a workflow switches it off, removes its test cases (0.37.0 round 3 §2.2) and records its removal, in one
    // transaction (0.37.0, migration 36): it leaves `workflows list`, and its versions stay.
    case OWNER_CONTROL_WIRES.removeRule:
      return removeRule(database, activations, requiredText(request.args.ruleId, 'workflow id'));
    case OWNER_CONTROL_WIRES.targetsList:
      return targetRows(database);
    case OWNER_CONTROL_WIRES.addTarget: {
      if (readers === undefined) throw new CommsError('USAGE', 'target add is not available');
      return addPlacedTarget(
        database,
        targetWithConnection(database.database, request.args.document, request.args.tenant),
        request.args.tenant,
        await readers.config.load(),
      );
    }
    case OWNER_CONTROL_WIRES.updateTarget:
      return updateTarget(database, request.args.document);
    case OWNER_CONTROL_WIRES.removeTarget:
      return removeTarget(database, activations, requiredText(request.args.targetId, 'target id'));
    case OWNER_CONTROL_WIRES.approveChallenge:
      return issueTerminalApprovalChallenge({
        store: database,
        activations,
        approvalId: requiredText(request.args.approvalId, 'approval id'),
        origin: request.origin,
      });
    case OWNER_CONTROL_WIRES.approve:
      return withEventWriterLease(writerQuiescer, () =>
        activations.approve({
          approvalId: requiredText(request.args.approvalId, 'approval id'),
          answer: requiredText(request.args.answer, 'approval answer'),
          via: disclosureApprovalChannel(request.origin),
        }),
      );
    default:
      throw new CommsError('USAGE', 'the local event control operation is not recognised');
  }
}

function requireWorkflows<T>(workflows: T | undefined): T {
  if (workflows === undefined) throw new CommsError('CONFIG', 'workflows are not composed for this owner');
  return workflows;
}

function requireSessions<T>(sessions: T | undefined): T {
  if (sessions === undefined) throw new CommsError('CONFIG', 'agent sessions are not composed for this owner');
  return sessions;
}

/** The integration `integration set` changes (0.33.0 §3.5): agent-sessions; Linear's is its key, a provider key. */
function integrationName(args: Readonly<Record<string, unknown>>): 'agent-sessions' {
  if (args.integration !== 'agent-sessions')
    throw new CommsError('USAGE', 'the integration is agent-sessions', { details: { reason: 'UNKNOWN_INTEGRATION' } });
  return 'agent-sessions';
}

function requireJudgeSetup(service: JudgeSetupService | undefined): JudgeSetupService {
  if (service === undefined) throw new CommsError('CONFIG', 'judge setup is not composed for this owner');
  return service;
}

/** A control request's calling window, when it is an agent window's, and its other arguments. */
/** A lane target's delivery is not there for a window not bound to the lane (routing B4): the same answer as none. */
function assertDeliveryVisibleTo(
  database: Awaited<ReturnType<typeof openEventDatabase>>,
  lanes: LaneService,
  deliveryId: unknown,
  caller: LaneWindowIdentity,
): void {
  if (typeof deliveryId !== 'string') return;
  const row = database.database
    .prepare('SELECT target_id AS targetId, target_version AS targetVersion FROM deliveries WHERE id = ?')
    .get(deliveryId);
  if (row === undefined) return;
  const visible = lanes.visibleDeliveries([{ ...row }], caller) as readonly unknown[];
  if (visible.length === 0) throw new CommsError('NOT_FOUND', 'the delivery does not exist');
}

function splitCaller(args: Readonly<Record<string, unknown>>): {
  readonly caller: LaneWindowIdentity | undefined;
  readonly args: Record<string, unknown>;
} {
  const { caller, ...rest } = args;
  if (caller === undefined) return { caller: undefined, args: rest };
  const parsed = parseLaneWindowIdentity(caller);
  if (parsed === null) throw new CommsError('USAGE', 'the calling window is not one the event service can read');
  return { caller: parsed, args: rest };
}

function requiredCaller(args: Readonly<Record<string, unknown>>): LaneWindowIdentity {
  const { caller } = splitCaller(args);
  if (caller === undefined) throw new CommsError('USAGE', 'this lane operation is an agent window’s, and names it');
  return caller;
}

/** What a caller may see of the queue: everything for the person, and an agent window's lane scope for a window. */
async function callerScope(
  lanes: LaneService,
  caller: LaneWindowIdentity | undefined,
): Promise<QueueScope | undefined> {
  if (caller === undefined) return undefined;
  try {
    lanes.seen(caller);
  } catch (error) {
    // A report the lanes refuse (it names other ids for a recorded window) is not recorded; the scope still holds.
    if (!isCommsError(error)) throw error;
  }
  return lanes.scopeFor(caller);
}

/**
 * The person's reads take no calling window: the CLI and the app send none, and the event service's MCP server, which
 * sends one with every call it makes, has no tool that asks for these. A request that names one is refused.
 */
function personOnly(args: Readonly<Record<string, unknown>>, name: string): Readonly<Record<string, unknown>> {
  if (Object.hasOwn(args, 'caller'))
    throw new CommsError(
      'APPROVAL_REQUIRED',
      `${name} is for a person, at a terminal or in the app, not an agent window`,
    );
  return args;
}

/** The arguments a wire takes, and no other: anything else is refused, naming it. */
function onlyArgs(
  args: Readonly<Record<string, unknown>>,
  names: readonly string[],
  wire: string,
): Readonly<Record<string, unknown>> {
  for (const key of Object.keys(args))
    if (!names.includes(key)) throw new CommsError('USAGE', `${wire} takes no ${key}`);
  return args;
}

/** A person's read of what names workflows or teams: no agent window, and only from the person's origin. */
function personRead(request: AuthenticatedControlRequest, name: string): Readonly<Record<string, unknown>> {
  const args = personOnly(request.args, name);
  if (personSetupApprover(request.origin) === null)
    throw new CommsError('APPROVAL_REQUIRED', `${name} is for you, from the app or your terminal`, {
      details: { reason: 'PERSON_SETUP_ONLY' },
    });
  return args;
}

/** A key in a request, as a provider's is: one line, at most 4096 characters. Never said back. */
function linearKeyArgument(args: Readonly<Record<string, unknown>>): string {
  const { hidden } = args;
  if (typeof hidden !== 'string' || hidden.length === 0) throw new CommsError('USAGE', 'the Linear key is required');
  if (/[\r\n]/u.test(hidden) || hidden.length > 4096)
    throw new CommsError('USAGE', 'a Linear key is one line of at most 4096 characters');
  return hidden;
}

function linearTeamIds(value: unknown): readonly string[] {
  if (!Array.isArray(value) || !value.every(isLinearId))
    throw new CommsError('USAGE', 'teams are named by their Linear ids');
  return value;
}

/** A queue change's actor: the agent window a call names, by its activity session key, or else the person. */
function actorOf(caller: LaneWindowIdentity | undefined): QueueActor {
  return caller === undefined ? PERSON : { actor: 'window', windowKey: caller.activityKey };
}

/** The client name chooses only the receipt channel; same-user token holders remain inside B3's trust boundary. */
export function disclosureApprovalChannel(origin: string | undefined): 'terminal' | 'app' {
  return origin === 'app-approval-screen' ? 'app' : 'terminal';
}

function requiredText(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new CommsError('USAGE', `${name} is required`);
  return value;
}

function requiredRecord(value: unknown, name: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new CommsError('USAGE', `${name} is required`);
  return value as Record<string, unknown>;
}

function requiredVersion(value: unknown, name: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1)
    throw new CommsError('USAGE', `${name} is a positive integer`);
  return value as number;
}

function domain<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    if (error instanceof EventDomainError)
      throw new CommsError('BAD_DATA', error.message, { details: domainRefusalDetails(error) });
    throw error;
  }
}

/** A refusal's fixed reason, and the closed detail some carry beside it (a workflow's `FLOW_INVALID` problems). */
function domainRefusalDetails(error: EventDomainError): Record<string, unknown> {
  return { ...error.details, reason: error.code };
}

/** `domain` for an operation that awaits: a refusal is the caller's input, with the same fixed reason. */
async function domainAwaited<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof EventDomainError)
      throw new CommsError('BAD_DATA', error.message, { details: domainRefusalDetails(error) });
    throw error;
  }
}

/** A stored version's trigger accounts. One that cannot be read names none, and so belongs to no workspace. */
function triggerAccounts(document: string): readonly string[] {
  try {
    const ids = (JSON.parse(document) as { source?: { accountIds?: unknown } }).source?.accountIds;
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * Every workflow's versions. A removed workflow (0.37.0) is left out; with `includeRemoved` it is listed too, and every
 * row says whether its workflow was removed. Without it, the rows are as they always were.
 */
function ruleRows(database: Awaited<ReturnType<typeof openEventDatabase>>, includeRemoved = false): unknown[] {
  const stored = database.database
    .prepare(
      'SELECT rule_id, version, digest, state, approval_id, authorization_activation_id, document FROM rule_versions ORDER BY rule_id, version',
    )
    .all() as Array<{ readonly rule_id: string; readonly document: string }>;
  // Each row says its trigger accounts, so a list can be held to one workspace (workspaces design WS13, WS18).
  const rows = stored.map(({ document, ...row }) => ({ ...row, accountIds: triggerAccounts(document) }));
  const removed = removedWorkflowIds(database.database);
  return includeRemoved
    ? rows.map((row) => ({ ...row, removed: removed.has(row.rule_id) }))
    : rows.filter((row) => !removed.has(row.rule_id));
}

/**
 * Each active row says what stops it, by kind and step and no more, worked out here and never stored (WS22): the moment the
 * gap is fixed it is no longer stopped, with nothing to renew. With no configuration to read there is nothing to say.
 */
async function withWallStops(
  database: Awaited<ReturnType<typeof openEventDatabase>>,
  rows: readonly unknown[],
  config: Config | undefined,
): Promise<unknown[]> {
  const context = config === undefined ? null : wallContext(database.database, config);
  return Promise.all(
    rows.map(async (row) => {
      const {
        rule_id: ruleId,
        version,
        state,
      } = row as {
        readonly rule_id: string;
        readonly version: number;
        readonly state: string;
      };
      if (context === null || state !== 'active') return { ...(row as object), stopped: null };
      const stored = database.database
        .prepare('SELECT document FROM rule_versions WHERE rule_id = ? AND version = ?')
        .get(ruleId, version) as { readonly document: string };
      let problems: readonly WallProblem[] = [];
      try {
        problems = await wallProblems(canonicalFullRuleDocument(JSON.parse(stored.document)), context);
      } catch {
        // A document this release cannot read cannot run, and has its own refusal at the fence.
        problems = [];
      }
      const [problem] = problems;
      if (problem === undefined) return { ...(row as object), stopped: null };
      // Waiting for the first adoption, nothing has ended: the person is told, in the same place, that it comes back by itself.
      const waiting = waitsForAdoption(database.database, problems);
      return {
        ...(row as object),
        stopped: { kind: problem.kind, step: problem.step, ...(waiting ? { waitsForAdoption: true } : {}) },
      };
    }),
  );
}

/**
 * The owner composes E2's artifact manager, so the rules it keeps carry B3 control v3's judge documents. A version that
 * narrows the active one carries its tightening's preview: what enabling it removes at once (action queue Q6).
 */
function createRuleSavedAt(
  database: Awaited<ReturnType<typeof openEventDatabase>>,
  document: unknown,
  now: () => number,
): unknown {
  return domain(() => {
    // Saved now, on the owner's clock (migration 44): what `rule show` says as the version's `savedAt`.
    const created = ImmutableVersions.forJudgeContract(database.database, 'b3-control-v3').createRule(document, now());
    const tightening = tighteningPreviewFor(database.database, created.document);
    return tightening === undefined ? created : { ...created, tightening };
  });
}

/** What the CLI would enable in a real run, so adoption's preview doesn't list what adoption itself would fix. */
function enablingArgument(value: unknown): readonly { readonly id: string; readonly in: readonly string[] }[] {
  if (value === undefined) return [];
  const good =
    Array.isArray(value) &&
    value.every((each: { readonly id?: unknown; readonly in?: unknown } | null) => {
      const words = each?.in;
      return typeof each?.id === 'string' && Array.isArray(words) && words.every((word) => typeof word === 'string');
    });
  if (!good) throw new CommsError('USAGE', 'enabling lists accounts and the workspaces they would be enabled in');
  return value as readonly { readonly id: string; readonly in: readonly string[] }[];
}

/** Each target version, and the workspace it is in: a row with none is outside every one (WS19). */
function targetRows(database: Awaited<ReturnType<typeof openEventDatabase>>): unknown[] {
  const rows = database.database
    .prepare('SELECT target_id, version, digest, revoked_at FROM target_versions ORDER BY target_id, version')
    .all() as unknown as readonly { readonly target_id: string }[];
  return rows.map((row) => ({ ...row, tenant: tenantOfItem(database.database, 'target', row.target_id) }));
}

/** A next version of a target that is there: it says nothing of where the target belongs, so it can't start one. */
function updateTarget(database: Awaited<ReturnType<typeof openEventDatabase>>, document: unknown): unknown {
  const { targetId, kind } = (typeof document === 'object' && document !== null ? document : {}) as {
    readonly targetId?: unknown;
    readonly kind?: unknown;
  };
  return domain(() =>
    database.immediate(() => {
      // One with no id at all is `createTarget`'s to refuse, in its own words.
      if (typeof targetId === 'string')
        assertUpdateKnowsItem(database.database, 'target', targetId, kind !== 'dry-run');
      return new ImmutableVersions(database.database).createTarget(document as never);
    }),
  );
}

/**
 * A new target and the row that says which workspace it is in (WS19), in one transaction. A dry-run target touches nothing
 * outside, so it needs no workspace: the app's new workflow makes one before it knows where it will go.
 */
function addPlacedTarget(
  database: Awaited<ReturnType<typeof openEventDatabase>>,
  document: unknown,
  given: unknown,
  config: Config,
): unknown {
  const needsNone =
    given === undefined &&
    typeof document === 'object' &&
    document !== null &&
    (document as { readonly kind?: unknown }).kind === 'dry-run';
  const tenant = needsNone ? null : chooseTenant(config, given);
  return domain(() =>
    database.immediate(() => {
      // Before its own version is stored, which is the one thing about it that is not from before.
      const { targetId } = (typeof document === 'object' && document !== null ? document : {}) as {
        readonly targetId?: unknown;
      };
      if (tenant !== null && typeof targetId === 'string') assertAddCanPlace(database.database, 'target', targetId);
      const created = new ImmutableVersions(database.database).createTarget(document as never);
      if (tenant !== null) placeItem(database.database, 'target', created.objectId, tenant, Date.now());
      return created;
    }),
  );
}

/**
 * Each source's accounts: the scopes active rules read, and every connected account a rule may name, which has no
 * cursor scope until a rule reads it. Each carries the name it was connected under, so a person, or an agent writing
 * a first rule, can tell `ibx_…` from `ibx_…` (CUE-474).
 */
function sourceRows(
  database: Awaited<ReturnType<typeof openEventDatabase>>,
  sourceRegistry: LocalEventSourceRegistry,
  connected: readonly ConnectedEventAccount[] = [],
): unknown[] {
  const rows = database.database
    .prepare("SELECT document FROM rule_versions WHERE state IN ('active', 'superseded')")
    .all() as Array<{ document: string }>;
  const scopes = new Map<string, { source: string; accountId: string; cursorScope: string }>();
  for (const row of rows) {
    const document = JSON.parse(row.document) as {
      source?: { channel?: string; accountIds?: unknown; options?: unknown };
    };
    if (!Array.isArray(document.source?.accountIds) || document.source.options === undefined) continue;
    for (const accountId of document.source.accountIds) {
      if (typeof accountId !== 'string') continue;
      try {
        const source = sourceRegistry.require(
          document.source.channel as Parameters<LocalEventSourceRegistry['require']>[0],
        );
        const options = source.canonicalise(document.source.options);
        for (const scope of source.scopesFor({ accountId, options })) {
          scopes.set(`${scope.source}\u0000${scope.accountId}\u0000${scope.scopeId}`, {
            source: scope.source,
            accountId: scope.accountId,
            cursorScope: scope.scopeId,
          });
        }
      } catch {
        // Immutable-version validation rejects invalid documents. This only keeps a manually damaged local database
        // from inventing a source row.
      }
    }
  }
  const nameOf = new Map(connected.map((entry) => [`${entry.source}\u0000${entry.accountId}`, entry.account]));
  const accounts: { source: string; accountId: string; account: string | null; cursorScope: string | null }[] = [
    ...scopes.values(),
  ].map((scope) => ({ ...scope, account: nameOf.get(`${scope.source}\u0000${scope.accountId}`) ?? null }));
  for (const entry of connected)
    if (!accounts.some((row) => row.source === entry.source && row.accountId === entry.accountId))
      accounts.push({ source: entry.source, accountId: entry.accountId, account: entry.account, cursorScope: null });
  const ordered = accounts.sort((left, right) =>
    `${left.source}\u0000${left.accountId}\u0000${left.cursorScope ?? ''}`.localeCompare(
      `${right.source}\u0000${right.accountId}\u0000${right.cursorScope ?? ''}`,
    ),
  );
  return sourceRegistry.sources().map((source) => ({
    source,
    accounts: ordered.filter((scope) => scope.source === source),
  }));
}

function sourceShow(
  database: Awaited<ReturnType<typeof openEventDatabase>>,
  sourceRegistry: LocalEventSourceRegistry,
  source: string,
  connected: readonly ConnectedEventAccount[] = [],
): unknown {
  if (!sourceRegistry.sources().includes(source as Parameters<LocalEventSourceRegistry['require']>[0]))
    throw new CommsError('NOT_FOUND', 'the requested source is not configured');
  return {
    source,
    accounts: (
      sourceRows(database, sourceRegistry, connected).find((row) => (row as { source: string }).source === source) as {
        accounts: unknown[];
      }
    ).accounts,
  };
}

async function acquireWithStaleRecovery(paths: EventPaths): Promise<EventOwnerLock> {
  const first = await acquireEventOwnerLock(paths.lock);
  if (first) return first;
  const record = await readInstance(paths);
  if (!record) throw ownerExists();
  const recoverable = await mayRecoverStaleInstance({
    record,
    isProcessLive: processIsLive,
    ownershipMatches: async () => stateIsOwnedByCurrentUser(paths.instance),
    authenticatedProbe: async (instance) => probeStale(paths, instance),
  });
  if (!recoverable) throw ownerExists();
  await removeStaleFiles(paths, record);
  const recovered = await acquireEventOwnerLock(paths.lock);
  if (!recovered) throw ownerExists();
  return recovered;
}

async function stateIsOwnedByCurrentUser(path: string): Promise<boolean> {
  if (typeof process.getuid !== 'function') return false;
  try {
    const info = await lstat(path);
    return info.isFile() && !info.isSymbolicLink() && info.uid === process.getuid();
  } catch {
    return false;
  }
}

async function probeStale(paths: EventPaths, record: EventInstanceRecord): Promise<boolean> {
  try {
    const value = (await readFile(paths.controlToken, 'utf8')).trim();
    return probeControl(paths, record, value);
  } catch {
    return false;
  }
}

async function removeStaleFiles(paths: EventPaths, record: EventInstanceRecord): Promise<void> {
  const current = await readInstance(paths);
  if (current?.instanceId !== record.instanceId) throw ownerExists();
  if (process.platform !== 'win32') await rm(record.endpoint, { force: true });
  await rm(paths.controlToken, { force: true });
  await rm(paths.instance, { force: true });
  await rm(paths.lock, { force: true });
}

async function writeToken(paths: EventPaths, token: string): Promise<void> {
  await writeFile(paths.controlToken, `${token}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  await chmod(paths.controlToken, 0o600);
}

function ownerExists(): CommsError {
  return new CommsError('CONFIG', 'another local event service owner is already running', {
    hint: 'Stop the existing local event service before starting another owner.',
  });
}
