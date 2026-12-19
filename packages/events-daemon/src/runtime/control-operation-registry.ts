/**
 * The owner control protocol's complete wire vocabulary. Capability rows deliberately name operation *functions*,
 * while authenticated control frames name these wires. The owner dispatcher, contract schema and vectors consume this
 * one registry instead of recreating either vocabulary at a protocol boundary.
 */
export const OWNER_CONTROL_WIRE_OPERATIONS = [
  { capabilityOperation: 'status', wireOperation: 'status', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'stop', wireOperation: 'stop', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'pause', wireOperation: 'pause', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'resume', wireOperation: 'resume', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'disableAll', wireOperation: 'disable-all', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'enableAll', wireOperation: 'enable-all', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'doctor', wireOperation: 'doctor', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'catalogueList', wireOperation: 'catalogue-list', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'catalogueShow', wireOperation: 'catalogue-show', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'sourcesList', wireOperation: 'sources-list', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'sourceShow', wireOperation: 'source-show', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'rulesList', wireOperation: 'rules-list', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'ruleShow', wireOperation: 'rule-show', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'createRule', wireOperation: 'rule-create', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'updateRule', wireOperation: 'rule-update', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'enableRule', wireOperation: 'rule-enable', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'disableRule', wireOperation: 'rule-disable', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'removeRule', wireOperation: 'rule-remove', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'targetsList', wireOperation: 'targets-list', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'addTarget', wireOperation: 'target-add', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'updateTarget', wireOperation: 'target-update', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'removeTarget', wireOperation: 'target-remove', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'approve', wireOperation: 'approve', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'approvalView', wireOperation: 'approvalView', desktopCallable: true, family: 'b3' },
  { capabilityOperation: 'ruleTest', wireOperation: 'ruleTest', desktopCallable: true, family: 'b3' },
  { capabilityOperation: 'ruleTestRetained', wireOperation: 'ruleTestRetained', desktopCallable: true, family: 'b3' },
  { capabilityOperation: 'targetTest', wireOperation: 'targetTest', desktopCallable: true, family: 'b3' },
  { capabilityOperation: 'targetResume', wireOperation: 'targetResume', desktopCallable: true, family: 'b3' },
  { capabilityOperation: 'subscribersList', wireOperation: 'subscribersList', desktopCallable: true, family: 'b3' },
  { capabilityOperation: 'addSubscriber', wireOperation: 'addSubscriber', desktopCallable: true, family: 'b3' },
  { capabilityOperation: 'updateSubscriber', wireOperation: 'updateSubscriber', desktopCallable: true, family: 'b3' },
  { capabilityOperation: 'removeSubscriber', wireOperation: 'removeSubscriber', desktopCallable: true, family: 'b3' },
  { capabilityOperation: 'judgesList', wireOperation: 'judgesList', desktopCallable: true, family: 'b3' },
  { capabilityOperation: 'addJudge', wireOperation: 'addJudge', desktopCallable: true, family: 'b3' },
  { capabilityOperation: 'updateJudge', wireOperation: 'updateJudge', desktopCallable: true, family: 'b3' },
  { capabilityOperation: 'removeJudge', wireOperation: 'removeJudge', desktopCallable: true, family: 'b3' },
  { capabilityOperation: 'judgeTest', wireOperation: 'judgeTest', desktopCallable: true, family: 'b3' },
  { capabilityOperation: 'budgetShow', wireOperation: 'budgetShow', desktopCallable: true, family: 'b3' },
  { capabilityOperation: 'updateBudget', wireOperation: 'updateBudget', desktopCallable: true, family: 'b3' },
  { capabilityOperation: 'judgeKindsList', wireOperation: 'judgeKindsList', desktopCallable: true, family: 'b3' },
  { capabilityOperation: 'enableJudgeKind', wireOperation: 'enableJudgeKind', desktopCallable: true, family: 'b3' },
  { capabilityOperation: 'disableJudgeKind', wireOperation: 'disableJudgeKind', desktopCallable: true, family: 'b3' },
  { capabilityOperation: 'judgeModelStatus', wireOperation: 'judgeModelStatus', desktopCallable: true, family: 'b3' },
  { capabilityOperation: 'removeJudgeModel', wireOperation: 'removeJudgeModel', desktopCallable: true, family: 'b3' },
  { capabilityOperation: 'deliveriesList', wireOperation: 'deliveriesList', desktopCallable: true, family: 'b3' },
  { capabilityOperation: 'retryDelivery', wireOperation: 'retryDelivery', desktopCallable: true, family: 'b3' },
  { capabilityOperation: 'dropDelivery', wireOperation: 'dropDelivery', desktopCallable: true, family: 'b3' },
  // Sending again a webhook delivery that gave up (screens rework §8): the person's, from the attested app or an
  // interactive terminal, through the owner's own wire; no tool reaches it, and `retryDelivery` still refuses a dead letter.
  { capabilityOperation: 'resendDelivery', wireOperation: 'delivery-resend', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'heldList', wireOperation: 'heldList', desktopCallable: true, family: 'b3' },
  { capabilityOperation: 'decideHeld', wireOperation: 'decideHeld', desktopCallable: true, family: 'b3' },
  {
    capabilityOperation: 'targetSecretCreate',
    wireOperation: 'targetSecretCreate',
    desktopCallable: true,
    family: 'b3',
  },
  {
    capabilityOperation: 'targetSecretRotate',
    wireOperation: 'targetSecretRotate',
    desktopCallable: true,
    family: 'b3',
  },
  { capabilityOperation: 'targetUrlSet', wireOperation: 'targetUrlSet', desktopCallable: true, family: 'b3' },
  {
    capabilityOperation: 'subscriberTokenCreate',
    wireOperation: 'subscriberTokenCreate',
    desktopCallable: true,
    family: 'b3',
  },
  {
    capabilityOperation: 'subscriberTokenRotate',
    wireOperation: 'subscriberTokenRotate',
    desktopCallable: true,
    family: 'b3',
  },
  // Workflow events (0.36.0, W29–W33): a webhook subscriber's signing secret and secret URL are the person's, made at
  // the terminal as a webhook target's are; a subscription is prepared by anyone and approved by the person only; the
  // step event catalogue is content-free, for the person and an agent alike.
  {
    capabilityOperation: 'subscriberSecretCreate',
    wireOperation: 'subscriberSecretCreate',
    desktopCallable: true,
    family: 'b3',
  },
  {
    capabilityOperation: 'subscriberSecretRotate',
    wireOperation: 'subscriberSecretRotate',
    desktopCallable: true,
    family: 'b3',
  },
  { capabilityOperation: 'subscriberUrlSet', wireOperation: 'subscriberUrlSet', desktopCallable: true, family: 'b3' },
  {
    capabilityOperation: 'enableSubscriber',
    wireOperation: 'subscriber-enable',
    desktopCallable: true,
    family: 'owner',
  },
  {
    capabilityOperation: 'approveSubscriberFromApp',
    wireOperation: 'subscriber-approve',
    desktopCallable: true,
    family: 'owner',
  },
  {
    capabilityOperation: 'workflowEventsList',
    wireOperation: 'workflow-events-list',
    desktopCallable: true,
    family: 'owner',
  },
  {
    capabilityOperation: 'workflowEventsShow',
    wireOperation: 'workflow-events-show',
    desktopCallable: true,
    family: 'owner',
  },
  { capabilityOperation: 'judgeKeySet', wireOperation: 'judgeKeySet', desktopCallable: true, family: 'b3' },
  { capabilityOperation: 'judgeKeyRotate', wireOperation: 'judgeKeyRotate', desktopCallable: true, family: 'b3' },
  { capabilityOperation: 'migrateSecrets', wireOperation: 'migrateSecrets', desktopCallable: true, family: 'b3' },
  { capabilityOperation: 'dryrunList', wireOperation: 'dryrun-list', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'dryrunShow', wireOperation: 'dryrun-show', desktopCallable: true, family: 'owner' },
  // One delivery's details (0.32.0, owner feedback §3.5): the person's, from the CLI and the app; no tool reaches it.
  { capabilityOperation: 'deliveryShow', wireOperation: 'delivery-show', desktopCallable: true, family: 'owner' },
  // The action queue (0.30.0). list and show carry item content and are CLI-only; the rest are content-free.
  { capabilityOperation: 'queueList', wireOperation: 'queue-list', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'queueShow', wireOperation: 'queue-show', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'queueItems', wireOperation: 'queue-items', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'queueCounts', wireOperation: 'queue-counts', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'queueDone', wireOperation: 'queue-done', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'queueDismiss', wireOperation: 'queue-dismiss', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'queueReopen', wireOperation: 'queue-reopen', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'queueClear', wireOperation: 'queue-clear', desktopCallable: true, family: 'owner' },
  // Routing's lanes (0.31.0). The person's three — list, bind and unbind — are the app's and the CLI's; the rest are an
  // agent window's own, reached only through the event service's MCP server, and so not desktop calls.
  { capabilityOperation: 'laneList', wireOperation: 'lane-list', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'laneBind', wireOperation: 'lane-bind', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'laneUnbind', wireOperation: 'lane-unbind', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'laneWhoami', wireOperation: 'lane-whoami', desktopCallable: false, family: 'owner' },
  { capabilityOperation: 'laneWatch', wireOperation: 'lane-watch', desktopCallable: false, family: 'owner' },
  { capabilityOperation: 'laneTaskGet', wireOperation: 'lane-task-get', desktopCallable: false, family: 'owner' },
  {
    capabilityOperation: 'laneTaskCancel',
    wireOperation: 'lane-task-cancel',
    desktopCallable: false,
    family: 'owner',
  },
  { capabilityOperation: 'laneWait', wireOperation: 'lane-wait', desktopCallable: false, family: 'owner' },
  { capabilityOperation: 'laneItem', wireOperation: 'lane-item', desktopCallable: false, family: 'owner' },
  // Native sessions (design 2026-11-21 §10): the person's commands over the sessions Agent Comms started — list, show,
  // stop, hand over, a held summary's answer, and the switch and limits. The person's alone, from the app or their
  // terminal, as Active work's relay reads are; no tool reaches it. A loosening — sessions on, a limit raised, a held
  // summary released — is refused from an origin nothing attests.
  { capabilityOperation: 'nativeSession', wireOperation: 'native-session', desktopCallable: true, family: 'owner' },
  // A story per message (0.32.0): the person's read of what happened to each observed event, CLI and app only.
  { capabilityOperation: 'messagesList', wireOperation: 'messages-list', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'messageShow', wireOperation: 'message-show', desktopCallable: true, family: 'owner' },
  // Analyse (0.33.0 design §3.3): the person's view of one rule and its last 30 days, CLI and app only; it writes nothing.
  { capabilityOperation: 'ruleAnalyse', wireOperation: 'rule-analyse', desktopCallable: true, family: 'owner' },
  // A workflow's runs (0.36.0 workflows design §7.6): the person's to list, show and cancel, CLI and app only.
  { capabilityOperation: 'runsList', wireOperation: 'runs-list', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'runShow', wireOperation: 'run-show', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'runCancel', wireOperation: 'run-cancel', desktopCallable: true, family: 'owner' },
  // `workflow check` (0.36.0 §7.7): a document checked as the event service reads it, writing nothing; CLI and MCP.
  { capabilityOperation: 'ruleCheck', wireOperation: 'rule-check', desktopCallable: true, family: 'owner' },
  // The person's own setup (owner decision 2026-10-26): Jev or a local model server set up and turned on in one step, and
  // the AI provider keys Jev uses. Setup and the two key operations are the app's and the CLI's, from the person's
  // origin only; the provider list says only whether each has a key.
  { capabilityOperation: 'judgeSetup', wireOperation: 'judge-setup', desktopCallable: true, family: 'owner' },
  // Laya turned on by the person (screens rework §8): the same path as judge setup, from their origin only.
  { capabilityOperation: 'layaSetup', wireOperation: 'laya-setup', desktopCallable: true, family: 'owner' },
  // A rule's activation, approved by the person in the app after its preview (0.33.0 design §3.1): from the app's
  // origins only, for exactly the digest the person saw, as judge setup approves its enablements.
  { capabilityOperation: 'approveRuleFromApp', wireOperation: 'rule-approve', desktopCallable: true, family: 'owner' },
  // Switching the event service on, approved by the person in the app after its preview (0.34.0 design B4): the
  // activation `enable-all` prepared, from the app's origins only, for exactly the digest the person saw.
  {
    capabilityOperation: 'approveEnableAllFromApp',
    wireOperation: 'enable-all-approve',
    desktopCallable: true,
    family: 'owner',
  },
  { capabilityOperation: 'providerList', wireOperation: 'provider-list', desktopCallable: true, family: 'owner' },
  // AI accounts (design 2026-11-06-workspaces §12): where each may be used, and what would stop. Enabling and taking one
  // out write the configuration in the CLI, so they have no wire.
  { capabilityOperation: 'aiAccountsList', wireOperation: 'ai-accounts-list', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'aiUses', wireOperation: 'ai-accounts-uses', desktopCallable: true, family: 'owner' },
  // Adoption's second half (workspaces design WS30): what the event service reads for it. The CLI writes the config.
  {
    capabilityOperation: 'eventsTenantAdopt',
    wireOperation: 'tenant-adopt-plan',
    desktopCallable: true,
    family: 'owner',
  },
  // Its Linear step, which writes only the event service's own table and key slot. The app runs `workspace adopt`, whose
  // operation is the row above, so this has no row of its own and is no desktop call.
  {
    capabilityOperation: 'tenantAdoptApply',
    wireOperation: 'tenant-adopt-apply',
    desktopCallable: false,
    family: 'owner',
  },
  // Linear connections (design 2026-11-06-workspaces WS25, §12): the list is for anyone, and the rest are the person's.
  {
    capabilityOperation: 'linearConnectionsList',
    wireOperation: 'linear-connections-list',
    desktopCallable: true,
    family: 'owner',
  },
  {
    capabilityOperation: 'linearCheck',
    wireOperation: 'linear-connection-check',
    desktopCallable: true,
    family: 'owner',
  },
  { capabilityOperation: 'linearAdd', wireOperation: 'linear-connection-add', desktopCallable: true, family: 'owner' },
  {
    capabilityOperation: 'linearKeySet',
    wireOperation: 'linear-connection-key',
    desktopCallable: true,
    family: 'owner',
  },
  {
    capabilityOperation: 'linearTeams',
    wireOperation: 'linear-connection-teams',
    desktopCallable: true,
    family: 'owner',
  },
  {
    capabilityOperation: 'linearRemove',
    wireOperation: 'linear-connection-remove',
    desktopCallable: true,
    family: 'owner',
  },
  {
    capabilityOperation: 'linearUses',
    wireOperation: 'linear-connection-uses',
    desktopCallable: true,
    family: 'owner',
  },
  // Discover people (design 2026-11-20 §3, §9): who a connection's Linear workspace holds, the person's read alone.
  { capabilityOperation: 'linearPeople', wireOperation: 'linear-people', desktopCallable: true, family: 'owner' },
  // Connect Linear with the organisation's Linear app (design 2026-11-26-linear-app-connect D2, D7): the person's alone,
  // from the app or their terminal; no tool starts, waits on or ends an approval.
  {
    capabilityOperation: 'linearConnectStart',
    wireOperation: 'linear-connect-start',
    desktopCallable: true,
    family: 'owner',
  },
  {
    capabilityOperation: 'linearConnectWait',
    wireOperation: 'linear-connect-wait',
    desktopCallable: true,
    family: 'owner',
  },
  {
    capabilityOperation: 'linearConnectCancel',
    wireOperation: 'linear-connect-cancel',
    desktopCallable: true,
    family: 'owner',
  },
  // An app connection approved again in Linear: its teams, name and workflows stay.
  {
    capabilityOperation: 'linearApprove',
    wireOperation: 'linear-connection-approve',
    desktopCallable: true,
    family: 'owner',
  },
  { capabilityOperation: 'providerKeySet', wireOperation: 'provider-key-set', desktopCallable: true, family: 'owner' },
  {
    capabilityOperation: 'providerKeyRemove',
    wireOperation: 'provider-key-remove',
    desktopCallable: true,
    family: 'owner',
  },
  // Settings → Integrations (0.33.0 design §3.4): what the person's Linear key can see. The person's read, CLI and app.
  { capabilityOperation: 'integrationShow', wireOperation: 'integration-show', desktopCallable: true, family: 'owner' },
  // Projects (0.36.0 workflows design §8.1): the GitHub repositories on this Mac, their folders, a profile and hints —
  // the person's alone, from the app or their terminal, and no tool reads or changes them.
  { capabilityOperation: 'projectsList', wireOperation: 'projects-list', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'projectShow', wireOperation: 'project-show', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'projectAdd', wireOperation: 'project-add', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'projectUpdate', wireOperation: 'project-update', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'projectMove', wireOperation: 'project-move', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'projectRemove', wireOperation: 'project-remove', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'projectFolder', wireOperation: 'project-folder', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'projectUses', wireOperation: 'project-uses', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'tenantUses', wireOperation: 'tenant-uses', desktopCallable: true, family: 'owner' },
  { capabilityOperation: 'projectScan', wireOperation: 'project-scan', desktopCallable: true, family: 'owner' },
  // Agent sessions through claude-stream (0.33.0 §3.5): where the person's relay is — theirs to set, from the app or
  // their terminal (its show is `integration-show` above) — and the busy queue, the person's to read and drop from; a
  // bound window sees its own lane's.
  { capabilityOperation: 'integrationSet', wireOperation: 'integration-set', desktopCallable: true, family: 'owner' },
  // Claude Stream's add-working-folders link (discover projects design §7.3): a single-use ticket its relay mints, the
  // person's alone, for the app to open the link with; never an agent's, and never logged.
  {
    capabilityOperation: 'integrationFoldersTicket',
    wireOperation: 'integration-folders-ticket',
    desktopCallable: true,
    family: 'owner',
  },
  {
    capabilityOperation: 'sessionQueueList',
    wireOperation: 'session-queue-list',
    desktopCallable: true,
    family: 'owner',
  },
  {
    capabilityOperation: 'sessionQueueDrop',
    wireOperation: 'session-queue-drop',
    desktopCallable: true,
    family: 'owner',
  },
  // Active work's session reads (screens rework design 2026-11-16 §10): the relay's sessions, one session's snapshot and
  // its latest turn's last activities, through the service's own relay client — the person's, from the app or their
  // terminal, read for the screen only and never stored; no tool reads another session's activity.
  {
    capabilityOperation: 'relaySessionsList',
    wireOperation: 'relay-sessions-list',
    desktopCallable: true,
    family: 'owner',
  },
  {
    capabilityOperation: 'relaySessionShow',
    wireOperation: 'relay-session-show',
    desktopCallable: true,
    family: 'owner',
  },
  {
    capabilityOperation: 'relaySessionEvents',
    wireOperation: 'relay-session-events',
    desktopCallable: true,
    family: 'owner',
  },
  // One judge version's exact canonical document (0.33.0), for the app's rule editor to embed; content-free, as
  // `judges list` is, so CLI and MCP alike.
  { capabilityOperation: 'judgeShow', wireOperation: 'judge-show', desktopCallable: true, family: 'owner' },
  // Describe it (0.36.0 workflows design §11.4): the person's words drafted into a workflow, written nowhere — the
  // person's, from the app or their terminal. Its brief is the CLI's own step before it runs the person's `claude` in
  // the CLI's process: no capability of its own, never the app's or a tool's.
  {
    capabilityOperation: 'workflowDescribe',
    wireOperation: 'workflow-describe',
    desktopCallable: true,
    family: 'owner',
  },
  {
    capabilityOperation: 'workflowDescribeBrief',
    wireOperation: 'workflow-describe-brief',
    desktopCallable: false,
    family: 'owner',
  },
  // A workflow's test cases (0.37.0 round 3, design 2026-10-29-describe-test-bench §2.4): the person's, from the app or
  // their terminal — a case can hold a real message — and no tool reaches them.
  {
    capabilityOperation: 'workflowCasesList',
    wireOperation: 'workflow-cases-list',
    desktopCallable: true,
    family: 'owner',
  },
  {
    capabilityOperation: 'workflowCaseShow',
    wireOperation: 'workflow-case-show',
    desktopCallable: true,
    family: 'owner',
  },
  {
    capabilityOperation: 'workflowCaseAdd',
    wireOperation: 'workflow-case-add',
    desktopCallable: true,
    family: 'owner',
  },
  {
    capabilityOperation: 'workflowCaseUpdate',
    wireOperation: 'workflow-case-update',
    desktopCallable: true,
    family: 'owner',
  },
  {
    capabilityOperation: 'workflowCaseRemove',
    wireOperation: 'workflow-case-remove',
    desktopCallable: true,
    family: 'owner',
  },
  {
    capabilityOperation: 'workflowCasesForgetReal',
    wireOperation: 'workflow-cases-forget-real',
    desktopCallable: true,
    family: 'owner',
  },
  {
    capabilityOperation: 'workflowCasesRun',
    wireOperation: 'workflow-cases-run',
    desktopCallable: true,
    family: 'owner',
  },
  // Real examples (0.37.0 round 3 §3.5): the person's own messages, classified against a workflow's trigger.
  {
    capabilityOperation: 'workflowExamples',
    wireOperation: 'workflow-examples',
    desktopCallable: true,
    family: 'owner',
  },
  // A simpler version (0.37.0 round 3 §4.3): content-free and writing nothing, CLI and MCP alike, as a check is.
  {
    capabilityOperation: 'workflowSimplify',
    wireOperation: 'workflow-simplify',
    desktopCallable: true,
    family: 'owner',
  },
  // People match (discover people design 2026-11-20 §6): which found rows are probably one person, asked of the
  // workspace's Analyse account with no tools — the person's, from the app or their terminal; no tool reaches it.
  { capabilityOperation: 'peopleMatch', wireOperation: 'people-match', desktopCallable: true, family: 'owner' },
  // Discover workflows (discover workflows design 2026-11-22 §5, §8; kept findings design 2026-11-23 §5): what repeats in
  // one group the app read, asked of the workspace's Analyse account with no tools, and kept — the person's, from the app
  // or their terminal; no tool reaches it.
  {
    capabilityOperation: 'workflowDiscover',
    wireOperation: 'workflow-discover',
    desktopCallable: true,
    family: 'owner',
  },
  // The write-up of one finding (discover hand-over design 2026-11-22 §4): what was seen, asked of the AI that found it
  // with no tools — the person's, from the app or their terminal, as Discover is; no tool reaches it.
  {
    capabilityOperation: 'workflowDiscoverWriteup',
    wireOperation: 'workflow-discover-writeup',
    desktopCallable: true,
    family: 'owner',
  },
  // Kept findings (kept findings design 2026-11-23 §6–§9, §12): what Discover found and kept, listed, opened, written up,
  // removed and restored, made into a workflow, and found beside the workflows — the person's, from the app or their
  // terminal, as Discover is; no tool reaches any of them.
  {
    capabilityOperation: 'workflowFindingsList',
    wireOperation: 'workflow-findings-list',
    desktopCallable: true,
    family: 'owner',
  },
  {
    capabilityOperation: 'workflowFindingShow',
    wireOperation: 'workflow-finding-show',
    desktopCallable: true,
    family: 'owner',
  },
  {
    capabilityOperation: 'workflowFindingWriteup',
    wireOperation: 'workflow-finding-writeup',
    desktopCallable: true,
    family: 'owner',
  },
  {
    capabilityOperation: 'workflowFindingRemove',
    wireOperation: 'workflow-finding-remove',
    desktopCallable: true,
    family: 'owner',
  },
  {
    capabilityOperation: 'workflowFindingRestore',
    wireOperation: 'workflow-finding-restore',
    desktopCallable: true,
    family: 'owner',
  },
  {
    capabilityOperation: 'workflowFindingMade',
    wireOperation: 'workflow-finding-made',
    desktopCallable: true,
    family: 'owner',
  },
  {
    capabilityOperation: 'workflowFind',
    wireOperation: 'workflow-find',
    desktopCallable: true,
    family: 'owner',
  },
  {
    capabilityOperation: 'approveChallenge',
    wireOperation: 'approve-challenge',
    desktopCallable: false,
    family: 'owner',
  },
] as const;

export type OwnerControlWireOperation = (typeof OWNER_CONTROL_WIRE_OPERATIONS)[number]['wireOperation'];
type OwnerControlCapabilityOperation = Exclude<
  (typeof OWNER_CONTROL_WIRE_OPERATIONS)[number]['capabilityOperation'],
  undefined
>;
export type DesktopControlWireOperation = Extract<
  (typeof OWNER_CONTROL_WIRE_OPERATIONS)[number],
  { readonly desktopCallable: true }
>['wireOperation'];
export type B3ControlWireOperation = Extract<
  (typeof OWNER_CONTROL_WIRE_OPERATIONS)[number],
  { readonly family: 'b3' }
>['wireOperation'];

/** The owner switch reads its case labels from the registry above; it introduces no second wire vocabulary. */
export const OWNER_CONTROL_WIRES: Readonly<Record<OwnerControlCapabilityOperation, OwnerControlWireOperation>> =
  Object.freeze(
    Object.fromEntries(
      OWNER_CONTROL_WIRE_OPERATIONS.flatMap(({ capabilityOperation, wireOperation }) =>
        capabilityOperation === undefined ? [] : [[capabilityOperation, wireOperation]],
      ),
    ) as Record<OwnerControlCapabilityOperation, OwnerControlWireOperation>,
  );

const OWNER_CONTROL_WIRE_OPERATION_SET: ReadonlySet<OwnerControlWireOperation> = new Set(
  OWNER_CONTROL_WIRE_OPERATIONS.map(({ wireOperation }) => wireOperation),
);
const B3_CONTROL_WIRE_OPERATION_SET: ReadonlySet<B3ControlWireOperation> = new Set(
  OWNER_CONTROL_WIRE_OPERATIONS.filter((entry) => entry.family === 'b3').map(
    ({ wireOperation }) => wireOperation as B3ControlWireOperation,
  ),
);

export function isOwnerControlWireOperation(value: string): value is OwnerControlWireOperation {
  return OWNER_CONTROL_WIRE_OPERATION_SET.has(value as OwnerControlWireOperation);
}

export function isB3ControlWireOperation(value: string): value is B3ControlWireOperation {
  return B3_CONTROL_WIRE_OPERATION_SET.has(value as B3ControlWireOperation);
}
