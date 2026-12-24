/*
 * Which app may do what: every caller of the check that says which app started a command (core's `desktopAppOrigin`),
 * and, for each app, whether it may (0.39.0).
 *
 * Agent Comms' own app may do all of these: each is a thing the person does there. Session Board's app may do only what
 * says `yes` beside it: answer an approval the person was shown. The check refuses it unless a caller says
 * `acceptSessionBoard: true`, so a caller that says nothing is `no`.
 *
 * `desktop-origin-callers.test.mjs` finds every caller in the source and fails for one that is not here, for one that is
 * here and gone, and for one whose code says something else than its answer. Adding a caller means adding its line, and
 * answering for Session Board's app: `no`, unless all it does is answer an approval the person was shown.
 *
 * Each package's own test then runs `runs`: the command, as each app would start it.
 */

/** The functions that answer who started a command: core's check, and each that asks it for its own callers. */
export const ORIGIN_CHECKS = [
  'desktopAppOrigin',
  // core: an approval shown and answered in the app, and a secret typed there.
  'attestedApp',
  'showInApp',
  'answerInApp',
  'approveInAppCommand',
  'secretFromApp',
  // core: `--app-approval`, and the person's own acts.
  'appliedFromApp',
  'gatedChangeAtTerminal',
  'personOrigin',
  // the event service.
  'personSetupOrigin',
  'personSecretOrigin',
  'asPerson',
  'asPersonForRuns',
  'asPersonForCases',
  'asPersonForDiscover',
  'asPersonForFindings',
  'asSessionReader',
];

/**
 * The uses that ask it. `gatedChangeAtTerminal` asks only where it is handed `appApproval`, and never takes Session
 * Board's app (`appliedFromApp`); `asPerson` is also what some of the event service calls the person's options.
 */
export function originUses(usesOf, root) {
  return usesOf(ORIGIN_CHECKS, root).filter((use) => {
    if (use.name === 'gatedChangeAtTerminal') return use.args.some((argument) => /\bappApproval\b/u.test(argument));
    if (use.name === 'asPerson') return /^['"]/u.test(use.args[0] ?? '');
    return true;
  });
}

const YES = 'yes';
const NO = 'no';
/** A step on the way: it answers as its own callers do, and they have their own lines. */
const AS_ITS_CALLER = 'as its caller says';

const lines = (file, rows) =>
  rows.map(([within, check, what, sessionBoard, runs = [], more = {}]) => ({
    file,
    within,
    check,
    what,
    agentComms: sessionBoard === AS_ITS_CALLER ? AS_ITS_CALLER : YES,
    sessionBoard,
    runs,
    ...more,
  }));

const APPROVAL = `ap_${'0'.repeat(26)}`;
const DIGEST = '0'.repeat(64);
const FLOW = 'lfl_AAAAAAAAAAAAAAAA';
const LANE = '00000000-0000-4000-8000-000000000000';
const approved = (...words) => [...words, '--app-approval', APPROVAL];

/** `uses`: how many times the source has this very line; one, unless said. `leavesOut`: it goes on without an answer. */
export const ORIGIN_CALLERS = [
  ...lines('packages/core/src/app-approve.ts', [
    ['attestedApp', 'desktopAppOrigin', '', AS_ITS_CALLER],
    ['showInApp', 'attestedApp', '', AS_ITS_CALLER],
    ['answerInApp', 'attestedApp', '', AS_ITS_CALLER],
    ['approveInAppCommand', 'showInApp', '', AS_ITS_CALLER],
    ['approveInAppCommand', 'answerInApp', '', AS_ITS_CALLER],
    ['secretFromApp', 'attestedApp', '', NO],
  ]),
  ...lines('packages/core/src/change-flow.ts', [
    ['gatedChangeAtTerminal', 'appliedFromApp', '', NO],
    ['appliedFromApp', 'desktopAppOrigin', '', NO],
  ]),
  ...lines('packages/core/src/cli-program.ts', [
    [
      'main',
      'approveInAppCommand',
      "case 'approve'",
      YES,
      [
        ['approve', APPROVAL, '--app-show'],
        ['approve', APPROVAL, '--app-answer', DIGEST],
      ],
    ],
    ['personOrigin', 'desktopAppOrigin', '', NO],
    ['main', 'personOrigin', "case 'backup'", NO, [['backup', 'restore', '2026-12-24T00-00-00Z-000000']]],
    ['main', 'personOrigin', 'update without a backup first', NO, [['update', '--no-backup']]],
    ['main', 'desktopAppOrigin', "case 'activity'", NO, [['activity', 'transcript', 'a-session']]],
    ['main', 'desktopAppOrigin', "case 'search'", NO, [['search', 'fill', '--confirm']]],
    ['main', 'attestedApp', "case 'approvals'", NO, [], { leavesOut: true }],
    ['main', 'desktopAppOrigin', "case 'approvals'", NO, [['approvals', 'list']], { leavesOut: true }],
    [
      'main',
      'desktopAppOrigin',
      "case 'workspace'",
      NO,
      [
        ['workspace', 'add', 'acme', '--label', 'Acme'],
        ['workspace', 'adopt'],
        ['workspace', 'jobs', 'acme', 'judging', 'none'],
      ],
    ],
    ['main', 'desktopAppOrigin', "case 'account'", NO, [['account', 'name', 'gmail', 'acme/gmail', 'Ana']]],
    ['main', 'gatedChangeAtTerminal', 'activitySettingsChange', NO, [approved('activity', 'retention', '30')]],
    ['main', 'gatedChangeAtTerminal', 'tenantMoveChange', NO, [approved('workspace', 'move', 'acme/gmail', 'acme')]],
    ['main', 'gatedChangeAtTerminal', 'orgAddChange', NO, [approved('org', 'add', '/example/profile.json')]],
    ['main', 'gatedChangeAtTerminal', 'orgUpdateChange', NO, [approved('org', 'update', 'acme')]],
    ['main', 'gatedChangeAtTerminal', 'orgRemoveChange', NO, [approved('org', 'remove', 'acme')]],
    ['main', 'gatedChangeAtTerminal', 'labelApply', NO, [approved('label', 'word', 'agent')]],
    ['main', 'gatedChangeAtTerminal', 'labelChange', NO, [approved('label', 'icon', 'acme/gmail', '--clear')]],
    ['main', 'gatedChangeAtTerminal', 'behaviourChange', NO, [approved('behaviour', 'allow', 'acme/gmail', 'send')]],
    ['main', 'gatedChangeAtTerminal', 'takingChange', NO, [approved('taking', 'acme/gmail', '--require', 'off')]],
    ['main', 'gatedChangeAtTerminal', 'channelInstallChange', NO, [approved('channel', 'install', 'slack')]],
    ['main', 'gatedChangeAtTerminal', 'serverInstallsChange', NO, [approved('mcp', 'install', '--client', 'cursor')]],
    ['main', 'gatedChangeAtTerminal', 'serverInstallChange', NO, [approved('mcp', 'install', '--client', 'cursor')]],
    ['main', 'gatedChangeAtTerminal', 'updateRollbackChange', NO, [approved('update', '--rollback')]],
    ['main', 'gatedChangeAtTerminal', 'updateJobChange', NO, [approved('update', '--background-job', 'on')]],
    ['main', 'gatedChangeAtTerminal', 'updateLevelChange', NO, [approved('update', '--level', 'auto')]],
    ['main', 'gatedChangeAtTerminal', 'updateChange', NO, [approved('update')]],
  ]),
  ...lines('packages/core/src/connection-command.ts', [
    [
      'connectionCommand',
      'gatedChangeAtTerminal',
      'connectionAddChange',
      NO,
      [approved('connection', 'add', '--app', 'cursor', '--name', 'Work')],
    ],
    [
      'connectionCommand',
      'gatedChangeAtTerminal',
      'connectionChangeChange',
      NO,
      [approved('connection', 'change', 'con_AAAAAAAAAAAAAAAA', '--parts', 'gmail')],
    ],
    [
      'connectionCommand',
      'gatedChangeAtTerminal',
      'connectionMigrateUndoChange',
      NO,
      [approved('connection', 'migrate', '--undo', 'con_AAAAAAAAAAAAAAAA')],
    ],
    ['connectionCommand', 'gatedChangeAtTerminal', 'connectionMigrateChange', NO, [approved('connection', 'migrate')]],
    [
      'connectionCommand',
      'gatedChangeAtTerminal',
      'connectionRemoveChange',
      NO,
      [approved('connection', 'remove', 'con_AAAAAAAAAAAAAAAA')],
    ],
  ]),
  ...lines('packages/core/src/search/command.ts', [
    ['change', 'gatedChangeAtTerminal', 'searchSettingsChange', NO, [approved('search', 'on')]],
  ]),
  ...lines('packages/gmail/src/cli/program.ts', [
    [
      'run',
      'approveInAppCommand',
      '',
      YES,
      [
        ['approve', APPROVAL, '--app-show'],
        ['approve', APPROVAL, '--app-answer', DIGEST],
      ],
    ],
    [
      'changed',
      'gatedChangeAtTerminal',
      'change',
      NO,
      [
        approved('inbox', 'policy', 'work', '--send', 'chat'),
        approved('inbox', 'remove', 'work'),
        approved('inbox', 'reauth', 'work', '--tier', 'organize', '--start'),
      ],
    ],
  ]),
  ...lines('packages/slack/src/cli/program.ts', [
    [
      'run',
      'approveInAppCommand',
      '',
      YES,
      [
        ['approve', APPROVAL, '--app-show'],
        ['approve', APPROVAL, '--app-answer', DIGEST],
      ],
    ],
    [
      'changeAt',
      'gatedChangeAtTerminal',
      'change',
      NO,
      [approved('workspace', 'policy', 'acme', '--send', 'chat'), approved('workspace', 'remove', 'acme')],
    ],
    [
      'clientSecretOf',
      'secretFromApp',
      '',
      NO,
      [
        [
          ...['workspace', 'add', 'fresh', '--client-id', '1234567890.1234567890', '--port', '43181'],
          ...['--with-client-secret', '--secret-stdin', '--start', '--no-browser'],
        ],
      ],
    ],
  ]),
  ...lines('packages/resend/src/cli/program.ts', [
    [
      'run',
      'approveInAppCommand',
      '',
      YES,
      [
        ['approve', APPROVAL, '--app-show'],
        ['approve', APPROVAL, '--app-answer', DIGEST],
      ],
    ],
    [
      'changeAt',
      'gatedChangeAtTerminal',
      'change',
      NO,
      [approved('account', 'policy', 'acme/resend', '--send', 'chat'), approved('account', 'remove', 'acme/resend')],
    ],
    ['keyFromApp', 'secretFromApp', '', NO, [['account', 'add', 'larkspur/resend', '--key-stdin']]],
  ]),
  ...lines('packages/events-daemon/src/cli/program.ts', [
    ['personSetupOrigin', 'desktopAppOrigin', '', AS_ITS_CALLER],
    ['personSecretOrigin', 'personSetupOrigin', '', NO],
    ['asPerson', 'personSetupOrigin', '', NO],
    ['asPersonForRuns', 'personSetupOrigin', '', NO],
    ['asPersonForCases', 'personSetupOrigin', '', NO],
    ['asPersonForDiscover', 'personSetupOrigin', '', NO],
    ['asPersonForFindings', 'personSetupOrigin', '', NO],
    ['asSessionReader', 'personSetupOrigin', '', NO],
    ['run', 'personSetupOrigin', 'approve a workflow', YES, [['workflow', 'approve', APPROVAL, '--digest', DIGEST]]],
    [
      'run',
      'personSetupOrigin',
      'switch the event service on',
      YES,
      [['collection', 'approve', APPROVAL, '--digest', DIGEST]],
    ],
    ['run', 'personSetupOrigin', 'check a workflow', NO, [['workflow', 'check', '-']], { leavesOut: true }],
    ['run', 'asPersonForRuns', "list your workflows' runs", NO, [['runs', 'list']]],
    ['run', 'asPersonForRuns', 'see a run', NO, [['runs', 'show', 'a-run']]],
    ['run', 'asPersonForRuns', 'cancel a run', NO, [['runs', 'cancel', 'a-run']]],
    ['run', 'asPersonForCases', "list a workflow's test cases", NO, [['workflow', 'cases', 'list', 'a-workflow']]],
    ['run', 'asPersonForCases', 'see a test case', NO, [['workflow', 'cases', 'show', 'a-case']]],
    ['run', 'asPersonForCases', 'add a test case', NO, [['workflow', 'cases', 'add', 'a-workflow', '-']]],
    ['run', 'asPersonForCases', 'change a test case', NO, [['workflow', 'cases', 'update', 'a-case', '-']]],
    ['run', 'asPersonForCases', 'remove a test case', NO, [['workflow', 'cases', 'remove', 'a-case']]],
    [
      'run',
      'asPersonForCases',
      'forget the real messages kept as test cases',
      NO,
      [['workflow', 'cases', 'forget-real', 'a-workflow']],
    ],
    ['run', 'asPersonForCases', 'run test cases', NO, [['workflow', 'cases', 'run', '-']]],
    ['run', 'asPersonForCases', 'look for real examples of a workflow', NO, [['workflow', 'examples', '-']]],
    ['run', 'asPersonForDiscover', 'discover workflows', NO, [['workflow', 'discover', '-']]],
    ['run', 'asPersonForDiscover', 'write up what was seen', NO, [['workflow', 'discover', 'writeup', '-']]],
    [
      'run',
      'asPersonForFindings',
      "list Discover's findings",
      NO,
      [['workflow', 'findings', 'list', '--workspace', 'acme']],
    ],
    [
      'run',
      'asPersonForFindings',
      'see a finding Discover kept',
      NO,
      [['workflow', 'finding', 'show', 'a-finding', '--workspace', 'acme']],
    ],
    [
      'run',
      'asPersonForFindings',
      'write up what was seen',
      NO,
      [['workflow', 'finding', 'writeup', 'a-finding', '--workspace', 'acme']],
    ],
    [
      'run',
      'asPersonForFindings',
      'remove a finding Discover kept',
      NO,
      [['workflow', 'finding', 'remove', 'a-finding', '--workspace', 'acme']],
    ],
    [
      'run',
      'asPersonForFindings',
      'bring back a finding Discover kept',
      NO,
      [['workflow', 'finding', 'restore', 'a-finding', '--workspace', 'acme']],
    ],
    [
      'run',
      'asPersonForFindings',
      'say a workflow was made from a finding',
      NO,
      [['workflow', 'finding', 'made', 'a-finding', '--workflow', 'a-workflow', '--workspace', 'acme']],
    ],
    ['run', 'asPersonForFindings', 'find workflows and findings', NO, [['workflow', 'find', '-']]],
    ['run', 'personSetupOrigin', 'analyse a workflow', NO, [['workflow', 'analyse', 'a-workflow']]],
    ['run', 'personSetupOrigin', 'describe a workflow', NO, [['workflow', 'describe']]],
    [
      'run',
      'personSecretOrigin',
      "make a webhook target's signing secret",
      NO,
      [
        ['target', 'secret', 'create', 'a-target', '--version', '1'],
        ['target', 'secret', 'rotate', 'a-target', '--version', '1'],
      ],
      { uses: 2 },
    ],
    [
      'run',
      'personSecretOrigin',
      "set a webhook target's secret address",
      NO,
      [['target', 'url', 'set', 'a-target', '--new-version', '1']],
    ],
    [
      'run',
      'personSecretOrigin',
      "make a live subscriber's token",
      NO,
      [
        ['subscriber', 'token', 'create', 'a-subscriber', '--version', '1'],
        ['subscriber', 'token', 'rotate', 'a-subscriber', '--version', '1'],
      ],
    ],
    [
      'run',
      'personSetupOrigin',
      "approve a subscriber's events",
      NO,
      [['subscriber', 'approve', APPROVAL, '--digest', DIGEST]],
    ],
    [
      'run',
      'personSecretOrigin',
      "make a webhook subscriber's signing secret",
      NO,
      [
        ['subscriber', 'secret', 'create', 'a-subscriber', '--version', '1'],
        ['subscriber', 'secret', 'rotate', 'a-subscriber', '--version', '1'],
      ],
    ],
    [
      'run',
      'personSecretOrigin',
      "set a webhook subscriber's secret address",
      NO,
      [['subscriber', 'url', 'set', 'a-subscriber', '--version', '1']],
    ],
    ['run', 'personSetupOrigin', 'turn Laya on', NO, [['judge', 'setup', 'laya']]],
    ['run', 'personSetupOrigin', 'set up a judge', NO, [['judge', 'setup', 'typesafe']]],
    ['run', 'personSetupOrigin', "set a provider's key", NO, [['provider', 'key', 'set', 'typesafe']]],
    ['run', 'personSetupOrigin', "remove a provider's key", NO, [['provider', 'key', 'remove', 'typesafe']]],
    [
      'run',
      'personSetupOrigin',
      'see who each AI subscription is signed in as',
      NO,
      // It asks each AI program on the machine whether it is signed in, so no test runs it.
      [],
      { leavesOut: true },
    ],
    ['run', 'personSetupOrigin', 'enable an AI account', NO, [['ai', 'enable', 'claude', '--all']]],
    ['run', 'personSetupOrigin', 'take an AI account out of a workspace', NO, [['ai', 'disable', 'claude', '--all']]],
    ['run', 'personSetupOrigin', 'see what uses an AI account', NO, [['ai', 'uses', 'claude']]],
    ['run', 'personSetupOrigin', 'see which teams a Linear connection may use', NO, [['linear', 'list', '--teams']]],
    [
      'run',
      'personSetupOrigin',
      'connect a Linear workspace',
      NO,
      [
        ['linear', 'add', '--workspace', 'acme', '--name', 'Work', '--teams', 'a-team'],
        ['linear', 'add', '--workspace', 'acme', '--name', 'Work', '--teams', 'a-team', '--flow', FLOW, '--me', 'me'],
      ],
      { uses: 2 },
    ],
    [
      'run',
      'personSetupOrigin',
      'approve the Linear app',
      NO,
      [
        ['linear', 'connect', '--workspace', 'acme'],
        ['linear', 'connect', '--wait', FLOW],
        ['linear', 'connect', '--cancel', FLOW],
      ],
      { uses: 2 },
    ],
    [
      'run',
      'personSetupOrigin',
      'approve a Linear connection again',
      NO,
      [['linear', 'approve', 'a-connection', '--flow', FLOW]],
    ],
    ['run', 'personSetupOrigin', 'replace a Linear connection’s key', NO, [['linear', 'key', 'a-connection']]],
    [
      'run',
      'personSetupOrigin',
      'change a Linear connection’s teams',
      NO,
      [['linear', 'teams', 'a-connection', '--teams', 'a-team']],
    ],
    ['run', 'personSetupOrigin', 'disconnect a Linear workspace', NO, [['linear', 'remove', 'a-connection']]],
    ['run', 'personSetupOrigin', 'see what uses a Linear connection', NO, [['linear', 'uses', 'a-connection']]],
    [
      'run',
      'personSetupOrigin',
      'see who a Linear connection’s workspace holds',
      NO,
      [['linear', 'people', 'a-connection']],
    ],
    ['run', 'personSetupOrigin', 'match people', NO, [['people', 'match', '-']]],
    ['run', 'personSetupOrigin', 'move this Mac over to workspaces', NO, [['workspace', 'adopt']]],
    [
      'run',
      'personSetupOrigin',
      'see what a Linear connection’s key sees',
      NO,
      [['integration', 'show', 'linear', '--connection', 'a-connection']],
    ],
    [
      'run',
      'personSetupOrigin',
      'turn agent sessions on or off, or change their limits',
      NO,
      [['integration', 'set', 'agent-sessions', '--start-sessions', 'on']],
    ],
    [
      'run',
      'personSetupOrigin',
      'change where Agent Comms finds your claude-stream relay',
      NO,
      [['integration', 'set', 'agent-sessions', '--relay-home', '/example/relay']],
    ],
    [
      'run',
      'personSetupOrigin',
      'ask Claude Stream to add working folders',
      NO,
      [['integration', 'folders-ticket', 'agent-sessions']],
    ],
    ['run', 'asPerson', 'list your projects', NO, [['projects', 'list']]],
    ['run', 'asPerson', 'see a project', NO, [['project', 'show', 'a-project']]],
    ['run', 'asPerson', 'add a project', NO, [['project', 'add', '-']]],
    ['run', 'asPerson', 'change a project', NO, [['project', 'update', '-']]],
    [
      'run',
      'asPerson',
      'move a project to another workspace',
      NO,
      [['project', 'update', 'a-project', '--workspace', 'acme']],
    ],
    ['run', 'asPerson', 'see what a folder is to a workspace', NO, [['project', 'folder', '-']]],
    ['run', 'asPerson', 'see what uses a project', NO, [['project', 'uses', 'a-project']]],
    ['run', 'asPerson', 'remove a project', NO, [['project', 'remove', 'a-project']]],
    ['run', 'asPerson', 'look for your projects', NO, [['project', 'scan']]],
    [
      'run',
      'asSessionReader',
      'see your agent sessions',
      NO,
      [
        ['sessions', 'list'],
        ['sessions', 'started'],
      ],
      { uses: 2 },
    ],
    ['run', 'asSessionReader', 'see an agent session', NO, [['session', 'show', 'a-session']]],
    ['run', 'asSessionReader', 'see what an agent session is doing', NO, [['session', 'events', 'a-session']]],
    ['run', 'asSessionReader', 'stop an agent session', NO, [['session', 'stop', 'a-session']]],
    ['run', 'asSessionReader', 'take over an agent session', NO, [['session', 'hand-over', 'a-session']]],
    ['run', 'personSetupOrigin', 'release a held summary', NO, [['session', 'summary', 'release', 'a-run', 'a-step']]],
    ['run', 'asSessionReader', 'drop a held summary', NO, [['session', 'summary', 'drop', 'a-run', 'a-step']]],
    ['run', 'personSetupOrigin', 'send a delivery again', NO, [['delivery', 'resend', 'a-delivery']]],
    ['run', 'personSetupOrigin', 'bind a lane', NO, [['lane', 'bind', 'a-lane', '--window', LANE]]],
  ]),
];

/** The lines for one package's source, by its folder's name. */
export const callersIn = (folder) => ORIGIN_CALLERS.filter((row) => row.file.startsWith(`packages/${folder}/`));

const keyOf = (file, within, check, what) => [file, within, check, what].join(' | ');

/** What is wrong between the source's uses and the table: nothing, when every caller has its line and does as it says. */
export function originProblems(uses, table = ORIGIN_CALLERS) {
  const problems = [];
  const rows = new Map(table.map((row) => [keyOf(row.file, row.within, row.check, row.what), row]));
  if (rows.size !== table.length) problems.push('a line is in the table twice');
  const seen = new Map();
  for (const use of uses) {
    const key = keyOf(use.file, use.within, use.name, use.for);
    const row = rows.get(key);
    seen.set(key, (seen.get(key) ?? 0) + 1);
    const at = `${use.file}:${use.line} (${use.within}, ${use.name}${use.for === '' ? '' : `, ${use.for}`})`;
    if (row === undefined) problems.push(`not in the table: ${at}`);
    else if (row.sessionBoard === 'no' && use.accepts)
      problems.push(`takes Session Board's app, and the table says no: ${at}`);
    else if (row.sessionBoard === 'yes' && !use.accepts)
      problems.push(`does not take Session Board's app, and the table says yes: ${at}`);
  }
  for (const [key, row] of rows) {
    const found = seen.get(key) ?? 0;
    if (found !== (row.uses ?? 1)) problems.push(`${row.uses ?? 1} in the table, ${found} in the source: ${key}`);
  }
  return problems;
}
