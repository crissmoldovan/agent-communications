import { watchForStop } from '@agentcomms/core';
import { aboutFlow, flowRecordFile, listenerStopFile } from '../auth/flows.ts';
import { startLoopback } from '../auth/loopback.ts';
import type { GmailContext } from '../context.ts';

/**
 * The detached half of a two-step sign-in: it holds the loopback port open while the person works through Google's
 * consent screens, and writes what comes back into the flow's outcome file for `--finish` to collect.
 *
 * It is started by `startSignIn` and is not meant to be run by hand, so its command is hidden from `--help`.
 *
 * It ends itself, and is never sent a signal (the owner's decision, 2026-11-28): once the browser has come back; at the
 * flow's end, ten minutes after it began; or when asked, through its flow's stop file, or by its flow being discarded.
 * A finish, a refusal and a discard ask, and the port is free within a look or two of that.
 */
export async function runOauthListener(context: GmailContext, flowId: string): Promise<void> {
  // Watching from the start: a stop asked for while this is still starting is not missed.
  const stop = watchForStop({
    stopFile: listenerStopFile(context.core.paths.stateDir, flowId),
    record: flowRecordFile(context.core.paths.stateDir, flowId),
  });
  try {
    const flow = await context.flows.get(flowId);
    const port = Number(context.env.AGENT_COMMS_LOOPBACK_PORT ?? '') || undefined;
    const listener = await startLoopback({
      state: flow.state,
      port,
      timeoutMs: Math.max(1000, Date.parse(flow.expiresAt) - context.now().getTime()),
      about: aboutFlow(flow),
    });
    try {
      if (stop.stopped()) return;
      await context.flows.patch(flowId, {
        redirectUri: listener.redirectUri,
        port: listener.port,
        listenerPid: process.pid,
      });

      // The parent is waiting for exactly this before it prints the link; afterwards the two share only files.
      process.send?.({ type: 'ready', port: listener.port });
      process.disconnect?.();

      const result = await Promise.race([listener.result, stop.asked.then(() => ({ stopped: true }) as const)]);
      await listener.close();
      if ('code' in result) {
        await context.flows.recordOutcome(flowId, { code: result.code });
      } else if ('error' in result) {
        await context.flows.recordOutcome(flowId, { error: result.error, description: result.description });
      }
      // On a timeout nothing is written: the flow expires on its own, and `--finish` says so. Asked to stop, nothing
      // either: whoever asked is finishing the flow, or has discarded it.
    } finally {
      // Closed whatever happened, so a failure after the port was taken never leaves it held until the flow ends.
      await listener.close();
    }
  } finally {
    stop.close();
  }
}
