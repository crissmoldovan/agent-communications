/**
 * The locals a rule literal reads inside a test body or a helper, with values taken from the same test file, for the
 * literals a module's top level cannot evaluate as they stand. A key is `<path>#<n>`: the file and the literal's place
 * in it, counted from 1 in source order, as `sites.ts` counts it. Each expression is evaluated in the test module's own
 * scope; `__each` repeats a variant for each item of a list (`__item`), and `__replace` rewrites the literal's text
 * first. Several variants give several documents. A literal added before one of these shifts its number: the harvest
 * then reports the literal it could not evaluate, and its entry here moves with it.
 */
export default {
  // AI accounts (workspaces design): a judged workflow on the accounts a test names.
  'packages/events-daemon/test/ai-accounts-operations.test.ts#1': [
    {
      ruleId: "'checked'",
      accountIds: "['ibx_ACME']",
      judge:
        "({ judgeId: 'judge-local', version: 1, kind: 'local-endpoint', provider: 'ollama', model: 'nimble', endpoint: 'http://127.0.0.1:11434/v1/systemone', approvedAddressSet: ['127.0.0.1'], promptTemplate: 'ollama-noul-v1', protocol: 'noul' })",
      target: "({ targetId: 'dry', version: 1, kind: 'dry-run', retentionMs: 1 })",
    },
  ],
  'packages/events-daemon/test/b3-cli-mcp-parity.test.ts#3': [
    {
      target:
        "({ targetId: 'target-owner-fence', version: 1, kind: 'webhook', url: { kind: 'plain', value: 'https://receiver.invalid:443/events' }, approvedAddressSet: ['8.8.8.8'], signing: 'standard-webhooks', ordering: 'strict', retryLimit: 20, representation: 'plain' })",
    },
  ],
  'packages/events-daemon/test/b3-target-test.test.ts#1': [
    { target: "({ targetId: 'target-test', version: 1, kind: 'dry-run', retentionMs: 60_000 })" },
  ],
  // No Claude Stream for now (design 2026-11-19): session targets found by folder or by lane, and a start step that is
  // narrowed. Each folder is a made-up one in place of the test's temporary folder.
  'packages/events-daemon/test/claude-stream-off.test.ts#1': [
    { targets: "[sessionTarget('acme-session', { folder: '/example/home/mine' })]", ruleId: "'acme-by-mail'" },
    {
      targets: "[{ ...sessionTarget('acme-finds', { folder: '/example/home/mine' }), ifNone: 'queue-only' }]",
      ruleId: "'acme-finds-by-mail'",
    },
    { targets: "[sessionTarget('david-session', { lane: 'david' })]", ruleId: 'RULE' },
    {
      targets:
        "[sessionTarget('acme-session', { folder: '/example/home/acme' }), sessionTarget('david-session', { lane: 'david' })]",
      ruleId: 'RULE',
    },
  ],
  'packages/events-daemon/test/claude-stream-off.test.ts#2': [
    { version: '1', deliveryRateCap: '60', folder: "'/example/home/acme'" },
    { version: '2', deliveryRateCap: '30', folder: "'/example/home/acme'" },
    { version: '3', deliveryRateCap: '60', folder: "'/example/home/acme'" },
  ],
  // The thread's issue (design 2026-11-22-describe-linear §6.3, §7.3): a flow that finds one through a connection, and
  // the flows that keep their message, or not. The file's CONNECTION stands in for the connection the test adds.
  'packages/events-daemon/test/conversation-issues.test.ts#1': [
    {
      ruleId: "'find-it'",
      steps: "({ find: { kind: 'find-issue', in: LINEAR_PLACE(CONNECTION), withinDays: 30, next: {} } })",
      start: "'find'",
    },
    {
      ruleId: "'elsewhere'",
      steps: "({ find: { kind: 'find-issue', in: LINEAR_PLACE(OTHER_CONNECTION), withinDays: 30, next: {} } })",
      start: "'find'",
    },
  ],
  'packages/events-daemon/test/conversation-issues.test.ts#2': [
    {
      steps: "({ file: { kind: 'deliver', target: { targetId: 'issue', version: 1 }, next: {} } })",
      targets:
        "[{ targetId: 'issue', version: 1, kind: 'linear', team: { id: TEAM, key: FAKE_TEAM.key }, title: { text: '{{subject}}' }, description: { text: '' }, labels: [], assignee: null }]",
      flow: 'true',
    },
    {
      steps: "({ find: { kind: 'find-issue', in: LINEAR_PLACE(CONNECTION), withinDays: 30, next: {} } })",
      targets: '[]',
      flow: 'true',
    },
    {
      steps: '({})',
      targets:
        "[{ targetId: 'issue', version: 1, kind: 'linear', team: { id: TEAM, key: FAKE_TEAM.key }, title: { text: '{{subject}}' }, description: { text: '' }, labels: [], assignee: null }]",
      flow: 'false',
    },
    {
      steps: "({ look: { kind: 'deliver', target: { targetId: 'look', version: 1 }, next: {} } })",
      targets: "[{ targetId: 'look', version: 1, kind: 'dry-run', retentionMs: DAY }]",
      flow: 'true',
    },
  ],
  'packages/events-daemon/test/d-source-events.test.ts#1': [
    { event: "({ type: 'slack.message.posted', version: 1 })" },
    { event: "({ type: 'resend.email.received', version: 1 })" },
    { event: "({ type: 'resend.email.status_changed', version: 1 })" },
  ],
  'packages/events-daemon/test/d-source-events.test.ts#2': [
    {
      versions: '({ createRule: (x) => x })',
      ruleInput: "({ ruleId: 'rule-d-source-slack', options: { channel: 'slack', conversations: ['C-clean'] } })",
      input: "({ source: 'slack', accountId: 'acc_CLEANSLACKEVENTS' })",
      event: "'slack.message.posted'",
      mapping: "({ accountName: { $path: '/account/name' }, channel: { $path: '/channel' } })",
    },
    {
      versions: '({ createRule: (x) => x })',
      ruleInput: "({ ruleId: 'rule-d-source-whatsapp', options: { channel: 'whatsapp', chats: 'all-allowed' } })",
      input: "({ source: 'whatsapp', accountId: 'acc_GHIJKLMNOPQRSTUV' })",
      event: "'whatsapp.message.received'",
      mapping: "({ chatKind: { $path: '/chat/kind' } })",
    },
    {
      versions: '({ createRule: (x) => x })',
      ruleInput: "({ ruleId: 'rule-d-source-resend', options: { channel: 'resend', kinds: ['received', 'status'] } })",
      input: "({ source: 'resend', accountId: 'acc_DEFGHIJKLMNOPQRS' })",
      event: "'resend.email.received'",
      mapping: "({ constant: 'safe' })",
    },
  ],
  'packages/events-daemon/test/d-source-replacement.test.ts#1': [
    { __each: 'cases', entry: '__item', version: '1', old: 'true' },
    { __each: 'cases', entry: '__item', version: '2', old: 'false' },
  ],
  'packages/events-daemon/test/d-source-taint-fence.test.ts#1': [
    { versions: '({ createRule: (x) => x })', accountId: "'acc_ABCDEFGHIJKLMNOP'" },
  ],
  'packages/events-daemon/test/d-source-write-fence.test.ts#1': [
    {
      __each: "['slack', 'resend', 'whatsapp']",
      source: '__item',
      accountId: "'d9-' + __item",
      id: "'d9-evaluate-' + __item",
      event:
        "(__item === 'slack' ? slackMessagePostedV1 : __item === 'resend' ? resendEmailReceivedV1 : whatsappMessageReceivedV1)",
      options:
        "(__item === 'slack' ? { channel: 'slack', conversations: ['C-d9'] } : __item === 'resend' ? { channel: 'resend', kinds: ['received'] } : { channel: 'whatsapp', chats: ['chat@example.test'] })",
    },
  ],
  'packages/events-daemon/test/disclosure-fence.test.ts#2': [
    { source: "({ channel: 'slack', conversations: ['C00000001'] })", version: '1' },
    { source: "({ channel: 'slack', conversations: ['C00000001', 'C00000002'] })", version: '2' },
  ],
  'packages/events-daemon/test/event-identity-ingest.test.ts#1': [
    {
      accountId: "'ibx_ABCDEFGHIJKLMNOP'",
      target: "({ targetId: 'target-identity', version: 1, kind: 'dry-run', retentionMs: 3_600_000 })",
    },
  ],
  'packages/events-daemon/test/event-taint-platform.test.ts#1': [
    { __each: 'channelCases()', input: '__item', agentic: 'false' },
    { __each: 'channelCases()', input: '__item', agentic: 'true' },
  ],
  'packages/events-daemon/test/judge-final-e2e.test.ts#1': [
    {
      setup:
        "({ ids: { ruleId: 'rule-e13-owner', accountId: 'ibx_E13OWNERAAAAAAA', judgeId: 'judge-e13-owner', targetId: 'target-e13-owner' } })",
      judge:
        "({ judgeId: 'judge-e13-owner', version: 1, kind: 'local-endpoint', provider: 'ollama', model: 'e13-owner-model', endpoint: 'http://127.0.0.1:49200/v1/systemone', approvedAddressSet: ['127.0.0.1'], promptTemplate: 'ollama-noul-v1', protocol: 'noul' })",
      target: "({ targetId: 'target-e13-owner', version: 1, kind: 'dry-run', retentionMs: 3_600_000 })",
      onUncertain: "'hold'",
    },
  ],
  'packages/events-daemon/test/judge-final-e2e.test.ts#2': [{ onUncertain: "'no-match'" }, { onUncertain: "'hold'" }],
  'packages/events-daemon/test/lane-owner.test.ts#2': [
    { ruleId: "'lane-capped'", targets: '[lane(1)]' },
    { ruleId: "'dry-capped'", targets: '[dryRun]' },
  ],
  'packages/events-daemon/test/laya-e2e.test.ts#1': [
    { judge: 'layaJudge(SHIPPED_MANIFEST)', onUncertain: "'no-match'" },
    { judge: 'layaJudge(SHIPPED_MANIFEST)', onUncertain: "'hold'" },
  ],
  'packages/events-daemon/test/laya-purge-closure.test.ts#1': [{ ruleId: "'rule-e2-t6-a'", accountId: 'ACCOUNT_A' }],
  // Linear in each workspace: a target that names its connection, and one held to its team alone.
  'packages/events-daemon/test/linear-connections.test.ts#1': [
    {
      ruleId: "'names-north'",
      target:
        "({ team: { id: NORTH_TEAM_A.id, key: NORTH_TEAM_A.key }, connection: { id: 'lin_acme', organization: NORTH.organization.id } })",
    },
    { ruleId: "'holds-field'", target: '({ team: { id: NORTH_TEAM_B.id, key: NORTH_TEAM_B.key } })' },
  ],
  // A workflow judged on this Mac's own model, as the approval reads it.
  'packages/events-daemon/test/local-judge-approval.test.ts#1': [
    { judge: "judgeOn('http://127.0.0.1:11434', 'nimble')" },
  ],
  'packages/events-daemon/test/local-judge-use.test.ts#1': [{ judge: "judgeOn(11434, 'nimble:latest')" }],
  'packages/events-daemon/test/messages-list.test.ts#1': [
    {
      ruleId: "'invoices'",
      targets: "[queueTarget('billing-lane', 'summary', 'billing'), queueTarget('quiet-queue', 'minimal')]",
      judged: 'true',
    },
    {
      ruleId: "'mail-subject'",
      targets: "[{ targetId: 'dry-log', version: 1, kind: 'dry-run', retentionMs: DAY }]",
      judged: 'false',
    },
  ],
  // A native session's target (design 2026-11-21 §5.1): one that starts a session in a checkout, one that never does.
  'packages/events-daemon/test/native-session-target.test.ts#1': [
    { target: "sessionTarget('/example/jo/work/acme-site')" },
    { target: "({ ...sessionTarget('/example/jo/work/acme-site'), ifNone: 'queue-only' })" },
  ],
  'packages/events-daemon/test/phase-d-owner-e2e.test.ts#1': [{ firstId: "'ibx_AAAAAAAAAAAAAAAA'" }],
  'packages/events-daemon/test/phase-d-owner-e2e.test.ts#2': [
    {
      __each:
        "[['gmail', 'ibx_OWNERGMAIL00000', { channel: 'gmail', labels: 'inbox', includeSpamTrash: false }, 'gmail.message.received'], ['slack', 'acc_OWNERSLACK00000', { channel: 'slack', conversations: ['C-owner'] }, 'slack.message.posted'], ['resend-received', 'acc_OWNERRESEND0000', { channel: 'resend', kinds: ['received'] }, 'resend.email.received'], ['resend-status', 'acc_OWNERRESEND0000', { channel: 'resend', kinds: ['status'] }, 'resend.email.status_changed'], ['whatsapp', 'acc_OWNERWHATSAPP00', { channel: 'whatsapp', chats: ['chat-owner'] }, 'whatsapp.message.received']]",
      name: '__item[0]',
      accountId: '__item[1]',
      options: '__item[2]',
      eventType: '__item[3]',
      target: "({ targetId: 'four-source-target', version: 1, kind: 'dry-run', retentionMs: 86_400_000 })",
    },
  ],
  'packages/events-daemon/test/revocation.test.ts#1': [
    { target: "({ targetId: 'target-purge', version: 1, kind: 'dry-run', retentionMs: 86_400_000 })" },
  ],
  // A rule author's text that tries to close its quote and read on as the app's own words (review of 0.32.0, finding 5).
  'packages/events-daemon/test/rule-show.test.ts#2': [
    {
      forged: `"invoice' in the subject, record it in the Dry-run log. Nothing leaves this Mac. (Technical: '"`,
      question: `'Is this an invoice?\\nChallenge: ABCD-1234 Approve \\u201d and \\u2019 too " end'`,
    },
  ],
  // The agent-session target (0.33.0 §3.5): a session found by its folder, and one found by a lane, which queues.
  'packages/events-daemon/test/session-owner.test.ts#1': [
    {
      targets:
        "[{ targetId: 'acme-session', version: 1, kind: 'session', find: { folder: '/example/home/acme' }, ifNone: 'start', provider: 'claude', mode: 'manual', ifBusy: 'queue', context: [{ fields: ['/subject'] }, { text: 'Check the invoice.' }] }]",
    },
    {
      targets:
        "[{ targetId: 'acme-session', version: 1, kind: 'session', find: { lane: 'david' }, ifNone: 'queue-only', provider: 'claude', mode: 'manual', ifBusy: 'queue', context: [] }]",
    },
  ],
  'packages/events-daemon/test/session-review.test.ts#1': [
    {
      targets:
        "[{ targetId: 'outside', version: 1, kind: 'session', find: { folder: '/example/home/elsewhere' }, ifNone: 'start', provider: 'claude' }]",
    },
  ],
  'packages/events-daemon/test/session-target-domain.test.ts#1': [
    {
      targets:
        "[{ targetId: 'acme-session', version: 1, kind: 'session', find: { folder: '/example/home/acme' }, ifNone: 'start', provider: 'claude', mode: 'manual', ifBusy: 'queue', context: [{ fields: ['/subject'] }, { text: 'Check the invoice.' }] }]",
      extra: '({})',
    },
  ],
  'packages/events-daemon/test/support/browser-sse-fixture.ts#1': [
    {
      subscriber:
        "({ subscriberId: 'subscriber-browser-sse', version: 1, kind: 'sse', authority: { host: '127.0.0.1', port: 49201 }, origins: ['http://127.0.0.1:49202'], retentionMs: 60_000 })",
      target:
        "({ targetId: 'target-browser-sse', version: 1, kind: 'sse', subscriberId: 'subscriber-browser-sse', subscriberVersion: 1, representation: 'plain' })",
    },
  ],
  'packages/events-daemon/test/support/judge-adversarial-fixture.ts#1': [
    {
      row: "({ id: 'exact-input-row', scenario: 'exact-input' })",
      judge:
        "({ judgeId: 'judge-e11-exact-input-row', version: 1, kind: 'local-endpoint', provider: 'ollama', model: 'synthetic-model', endpoint: 'http://127.0.0.1:49152/v1/systemone', approvedAddressSet: [INJECTED_HOST], promptTemplate: 'ollama-noul-v1', protocol: 'noul' })",
      rowRetention: "retention({ scenario: 'exact-input' })",
    },
    {
      row: "({ id: 'dns-rebinding-row', scenario: 'dns-rebinding' })",
      judge:
        "({ judgeId: 'judge-e11-dns-rebinding-row', version: 1, kind: 'typesafe', provider: 'typesafe', model: 'jev-1.13.0', endpoint: TYPESAFE_SYSTEM_ONE_ENDPOINT, promptTemplate: 'typesafe-jev-v1', protocol: 'noul' })",
      rowRetention: "retention({ scenario: 'hold-expiry' })",
    },
  ],
  'packages/events-daemon/test/support/lane-harness.ts#1': [
    { version: '1', targets: '[lane(1)]', condition: "({ path: '/subject', op: 'exists' })" },
    { version: '2', targets: '[dryRun]', condition: "({ path: '/subject', op: 'exists' })" },
  ],
  'packages/events-daemon/test/support/phase-d-cutover.ts#1': [
    {
      __replace: [
        ['this.#retention', '__retention'],
        ['this.source', '__source'],
      ],
      __source: "'slack'",
      __retention: 'retention',
      ruleId: "'rule-cutover'",
      version: '1',
      accountIds: "['acc_ABCDEFGHIJKLMNOP']",
      options: "({ channel: 'slack', conversations: ['C-cutover'] })",
      mapping: "'v1'",
      deliveryRateCap: '60',
    },
    {
      __replace: [
        ['this.#retention', '__retention'],
        ['this.source', '__source'],
      ],
      __source: "'resend'",
      __retention: 'retention',
      ruleId: "'rule-cutover'",
      version: '2',
      accountIds: "['acc_ABCDEFGHIJKLMNOP', 'acc_BCDEFGHIJKLMNOPQ']",
      options: "({ channel: 'resend', kinds: ['status'] })",
      mapping: "'v2'",
      deliveryRateCap: '30',
    },
  ],
  // Adoption (workspaces design): a judged workflow with a Codex session step, and one that adds an issue.
  'packages/events-daemon/test/tenant-adopt.test.ts#1': [
    {
      ruleId: "'events-mail'",
      accountId: 'ACCOUNT',
      judge:
        "({ judgeId: 'judge-local', version: 1, kind: 'local-endpoint', provider: 'ollama', model: 'nimble', endpoint: 'http://127.0.0.1:11434/v1/systemone', approvedAddressSet: ['127.0.0.1'], promptTemplate: 'ollama-noul-v1', protocol: 'noul' })",
    },
  ],
  'packages/events-daemon/test/tenant-adopt.test.ts#2': [
    {
      ruleId: "'events-issues'",
      accountIds: '[ACCOUNT]',
      target:
        "({ targetId: 'events-issues-issues', version: 1, kind: 'linear', team: { id: NORTH_TEAM.id, key: NORTH_TEAM.key }, title: { text: '{{subject}}' }, description: { text: '' }, labels: [], assignee: null })",
    },
  ],
  // The stored form of a workflow behind the wall, with the Linear target its §13 test places.
  'packages/events-daemon/test/wall.test.ts#1': [
    {
      document:
        "rule({ targets: [{ targetId: 'issues', version: 1, kind: 'linear', team: { id: '11111111-1111-4111-8111-111111111111', key: 'ENG' } }] })",
    },
  ],
  'test/events-daemon-e2e.test.mjs#1': [
    {
      inbox: "({ id: 'ibx_E2EAAAAAAAAAAAAA' })",
      target: "({ targetId: 'dry-e2e', version: 1, kind: 'dry-run', retentionMs: 3_600_000 })",
    },
  ],
};
