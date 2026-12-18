/**
 * Where the event service stands, in one word, for the banner each screen that needs it shows (0.37 test round 3, spec
 * §5.3). The read failures that mean only that it isn't running are `service-down.ts`'s.
 */
import { useCallback } from 'react';
import { useBridge } from '../bridge-context.tsx';
import { type Loadable, useAppData } from '../data.tsx';
import { type EventServiceState, errorMessage } from '../ipc.ts';

/** Running; on its way up; not running; given up restarting; or running with watching paused. */
export type EventServiceWord = 'running' | 'starting' | 'stopped' | 'failed' | 'paused';

export interface EventService {
  state: EventServiceWord;
  /** Whether Start it can do anything: not where the service doesn't run (Windows), nor while it starts. */
  canStart: boolean;
  /** Starts it, as the switch in Settings → Event service does; one the app gave up on is tried again. */
  start(): Promise<void>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** `EventsDaemonStatus`, in a word: whether its owner runs, and whether it watches; null when it is no status. */
function statusWord(value: unknown): 'running' | 'paused' | 'stopped' | null {
  if (!isRecord(value) || typeof value.owner !== 'string') return null;
  if (value.owner !== 'running') return 'stopped';
  return value.paused === true ? 'paused' : 'running';
}

/**
 * The word, from the supervisor's state, which it sends on each change, and the status read beside it for whether
 * watching is paused. Where the supervisor's state isn't known yet, the status read says it; where neither is, nothing
 * is claimed (`running`), so no banner flashes as the app opens. Without the launcher nothing runs: `stopped`, and the
 * banner, which shows only where the launcher is, says nothing.
 */
export function eventServiceWord(
  eventService: Loadable<EventServiceState> | 'absent',
  events: Loadable<unknown> | 'absent',
): EventServiceWord {
  const status = events !== 'absent' && events.state === 'ready' ? statusWord(events.value) : null;
  if (eventService === 'absent') return 'stopped';
  if (eventService.state !== 'ready') return status ?? 'running';
  const state = eventService.value;
  if (!state.available) return 'stopped';
  switch (state.status) {
    case 'running':
      return status === 'paused' ? 'paused' : 'running';
    case 'starting':
      return 'starting';
    case 'gaveUp':
      return 'failed';
    case 'stopped':
    case 'stopping':
    case 'unavailable':
      return 'stopped';
  }
}

/** The event service in a word, and Start it, from the app's shared reads (`useAppData`). */
export function useEventService(): EventService {
  const bridge = useBridge();
  const { eventService, events, showEventService, showEventServiceProblem } = useAppData();
  const state = eventServiceWord(eventService, events);
  const available = eventService !== 'absent' && eventService.state === 'ready' && eventService.value.available;
  const start = useCallback(async () => {
    showEventServiceProblem(null);
    try {
      showEventService(await (state === 'failed' ? bridge.eventServiceRetry() : bridge.setEventService(true)));
    } catch (error) {
      // Said where the switch is, Settings → Event service, and in the banner while the service stays stopped.
      showEventServiceProblem(errorMessage(error));
    }
  }, [bridge, state, showEventService, showEventServiceProblem]);
  return { state, canStart: available && (state === 'stopped' || state === 'failed'), start };
}
