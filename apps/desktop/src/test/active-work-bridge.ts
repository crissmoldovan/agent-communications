import type { Call } from '../ipc.ts';
import {
  createFakeBridge,
  EXAMPLE_INSTALLATION,
  type FakeBridge,
  type Fixture,
  queueChangeAnswer,
} from './fake-bridge.ts';
import {
  activeWorkScenario,
  NOTHING_TO_ADOPT,
  SCENARIO_ACCOUNT_LISTS,
  SCENARIO_TENANTS,
} from './fixtures/active-work-scenario.ts';
import eventsRules from './fixtures/events-rules.json';
import { NO_RELAY, noTranscript } from './fixtures/session-reads.ts';

/*
 * A bridge for Active work's and Overview's tests: core and the event service at 0.37.0, answering from the made-up
 * work (`fixtures/active-work-scenario.ts`) made at `now`. Nothing runs, and nothing reaches a CLI, Gmail or Slack.
 */

/** A bridge at 0.37.0 answering from the scenario, made at `now`, over `fixtures`. */
export function scenarioBridge(fixtures: Partial<Record<Call['kind'], Fixture>> = {}, now = Date.now()): FakeBridge {
  const scenario = activeWorkScenario(now);
  return createFakeBridge(
    { installation: async () => ({ ...EXAMPLE_INSTALLATION, version: '0.37.0' }) },
    {
      version: '0.37.0',
      tenantsList: SCENARIO_TENANTS,
      tenantAdopt: NOTHING_TO_ADOPT,
      approvalsPending: [],
      eventsMessagesList: scenario.eventsMessagesList,
      activityItems: scenario.activityItems,
      takesList: scenario.takesList,
      taking: scenario.taking,
      eventsRunsList: scenario.eventsRunsList,
      eventsRules,
      queueList: (call: Call) =>
        (call as Extract<Call, { kind: 'queueList' }>).state === 'open'
          ? scenario.queueOpen
          : { items: [], more: false },
      queueCounts: scenario.queueCounts,
      queueDone: queueChangeAnswer,
      queueDismiss: queueChangeAnswer,
      queueReopen: queueChangeAnswer,
      takesKeep: { kept: true },
      activityShow: (call: Call) => scenario.sessionLogs[(call as Extract<Call, { kind: 'activityShow' }>).session],
      accounts: (call: Call) =>
        SCENARIO_ACCOUNT_LISTS[(call as Extract<Call, { kind: 'accounts' }>).product as 'gmail'],
      // A session's own record (screens rework §10): none recorded, and no relay, unless a test gives them.
      activityTranscript: noTranscript,
      eventsSessionsList: NO_RELAY,
      ...fixtures,
    },
  );
}
