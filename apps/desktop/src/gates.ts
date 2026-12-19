/**
 * Which sections the installed CLI can fill (DA12). A section that needs a later CLI says "Update agent-communications
 * to use this" and calls nothing.
 */

/**
 * The first version of each feature. `layaJudge` is the events service's own version (its `--version`), the first that
 * ships phase E2's Laya status and disable (`allowlist.rs`, `LAYA_JUDGE_VERSION`); `judges` is too, the first with
 * judges at all (Phase E, 0.17.0), whose `judge kinds list` and `judges list` the Judges section reads
 * (`JUDGE_KINDS_VERSION`), `queue`, the first with the action queue (`QUEUE_VERSION`), and `lanes`, the first with
 * lanes (`LANES_VERSION`), and `judgeSetup`, the first with judge setup and AI provider keys (`JUDGE_SETUP_VERSION`). The
 * rest are core's: `activity` is the first with the activity log (`ACTIVITY_VERSION`). `messages` is both's
 * (`MESSAGES_VERSION`): core's `activity items`, and the events service's `messages list`. `ruleEditor` is the events
 * service's (`RULE_EDITOR_VERSION`, 0.33.0): editing a rule in the app, Analyse and Settings → Integrations.
 * `labelChanges` is core's (`LABEL_APP_APPROVAL_VERSION`, 0.34.0): Your agents changes the label's word, name and
 * exceptions, each loosening approved in the app; an older core shows the label read-only.
 * `severalServers` and `bringUpToDate` are core's (0.34.0, `connections.rs`): several servers added to an app in one
 * approval (`MCP_SEVERAL_VERSION`), and `update --check` read and `update` approved in the app
 * (`UPDATE_APP_APPROVAL_VERSION`). `collectionSwitch` is the events service's (`COLLECTION_SWITCH_VERSION`, 0.34.0):
 * Switch on… approved in the app, and Switch off. An events service with the rule editor but older than that still
 * prepares Switch on…, which is then approved in Terminal.
 * `accountAppApproval` is core's (`ACCOUNT_APP_APPROVAL_VERSION`, 0.34.0): an account page's loosenings — what agents
 * may do there, and a Slack workspace's style — approved in the app; before it, each is approved in Terminal.
 * `taking` is core's (`TAKING_VERSION`, 0.35.0): who has each message in Messages, the story's Take back, Give to… and
 * I'll handle it, the Queue's Not taken, and Settings → Taking messages, each loosening approved in the app (in Terminal
 * where nothing attests the app); an older core shows none of them.
 * `search` is core's (`SEARCH_VERSION`, 0.35.0): Search on this machine — People, Search, and Settings → Search on this
 * Mac, whose loosenings are approved in the app.
 * `connections` is core's (`CONNECTIONS_VERSION`, 0.35.0, `mcp_connections.rs`): MCP connections — each place an app
 * uses Agent Comms, added, changed and moved into one entry in the app; an older core keeps Connections' table of apps
 * by server.
 * `workflows` is the events service's (`WORKFLOWS_VERSION`, 0.36.0): workflows checked, tried and drawn, their runs,
 * projects, Describe it, the step event catalogue, and subscribers given events and approved in the app.
 * `tenants` is core's (`TENANTS_VERSION`, `tenants.rs`): workspaces, the switcher and their pages. npm already holds a
 * 0.37.0 without this, so the gate takes the release's number when the version is bumped.
 * `searchSeveralAccounts` is core's (`SEARCH_SEVERAL_ACCOUNTS_VERSION`, `search.rs`): Search on this Mac keeps several
 * accounts in one change, under one approval; an older core keeps one account per change. Like `tenants`, it takes the
 * release's number when the version is bumped.
 * `messageText` is core's (owner feedback 2026-11-11): Messages reads a message nothing kept the sender of, to show its
 * text on the person's screen. Only a core whose `activity items` names each command's `ancestors` lets the app leave its
 * own reads out of what agents did, so an older one shows no text. It takes the release's number as `tenants` does.
 * `searchFill` is core's (`SEARCH_FILL_VERSION`, `search.rs`): People's Fill from the past 30 days, `search fill`. An older
 * core has none, and People offers none. It takes the release's number as `tenants` does.
 * `sessionReads` is both's (`SESSION_READS_VERSION`, `allowlist.rs`): Active work's session area reads a session's own
 * activity — core's `activity transcript`, the event service's `sessions list` and `session events` (screens rework
 * §10). With an older one the area shows what core's activity says, as before.
 * `appApprovals` is core's and the channels' (`app_approvals.rs`, `APP_APPROVE_VERSION`, DA18): an approval an agent
 * prepared — a send, a download's question, a change, a standing approval — approved in the app on a Mac, once macOS
 * confirms the device's owner; before it, and off a Mac, Approve in Terminal. It takes the release's number as `tenants` does.
 * `channelInstall` is core's (`channel_install.rs`, `CHANNEL_INSTALL_VERSION`): Add an account offers, on a Mac, a channel
 * that is not on it, and installs it once approved in the app; before it, and off a Mac, it offers only those here.
 * `discoverProjects` is core's (`activity folders`, design 2026-11-18-discover-projects): Projects' Discover projects
 * reads the folders agent sessions worked in. An older core offers none. It takes the release's number as `tenants` does.
 * `discoverPeople` is core's (`search add`, `activity people`, design 2026-11-20-discover-people): People's Discover people
 * and the profile's Also known as and Kept apart. An older core offers none. It takes the release's number as `tenants`
 * does.
 * `backups` is core's (`backups.rs`, `BACKUP_VERSION`, design 2026-11-20-backups-before-updates): Settings › Updates'
 * Backups — the list, Back up now and Restore… — and Update without a backup. An older core takes no backups, and Updates
 * shows none.
 * `discoverWorkflows` is both's (`allowlist.rs`, `DISCOVER_WORKFLOWS_VERSION`, design 2026-11-22-discover-workflows): the
 * channels' `your-threads` and core's `activity writes`, which Workflows' Discover workflows reads, and the event
 * service's `workflow discover`, which asks. With an older one Workflows offers none.
 */
export const GATES = {
  behaviour: '0.22.0',
  profiles: '0.22.0',
  standing: '0.23.0',
  updateStatus: '0.24.0',
  layaJudge: '0.25.0',
  judges: '0.17.0',
  activity: '0.29.0',
  queue: '0.30.0',
  lanes: '0.31.0',
  judgeSetup: '0.32.0',
  messages: '0.32.0',
  ruleEditor: '0.33.0',
  labelChanges: '0.34.0',
  severalServers: '0.34.0',
  bringUpToDate: '0.34.0',
  collectionSwitch: '0.34.0',
  accountAppApproval: '0.34.0',
  taking: '0.35.0',
  search: '0.35.0',
  connections: '0.35.0',
  workflows: '0.36.0',
  decisionModels: '0.37.0',
  tenants: '0.37.0',
  searchSeveralAccounts: '0.37.0',
  messageText: '0.37.0',
  searchFill: '0.37.0',
  sessionReads: '0.37.0',
  appApprovals: '0.37.0',
  channelInstall: '0.37.0',
  discoverProjects: '0.37.0',
  discoverPeople: '0.37.0',
  backups: '0.37.0',
  discoverWorkflows: '0.37.0',
} as const;

/** The first core that takes messages (`taking.rs`, `TAKING_VERSION`). */
export const TAKING_VERSION: string = GATES.taking;

/** The first core with MCP connections (`mcp_connections.rs`, `CONNECTIONS_VERSION`). */
export const CONNECTIONS_VERSION: string = GATES.connections;

export type Feature = keyof typeof GATES;

const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function triple(version: string): [number, number, number] | null {
  const match = VERSION.exec(version);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/**
 * True when `installed` is `needed` or later, as Rust's `version::at_least` reads it: a pre-release of a version
 * counts as that version (a pull request's build is `<version>-<branch>`), and a version that cannot be read has
 * nothing.
 */
export function atLeast(installed: string | null, needed: string): boolean {
  const have = installed === null ? null : triple(installed);
  const want = triple(needed);
  if (have === null || want === null) return false;
  for (let index = 0; index < 3; index += 1) {
    if (have[index] !== want[index]) return (have[index] ?? 0) > (want[index] ?? 0);
  }
  return true;
}

/** Whether the installed CLI has `feature`. */
export function supports(installed: string | null, feature: Feature): boolean {
  return atLeast(installed, GATES[feature]);
}
