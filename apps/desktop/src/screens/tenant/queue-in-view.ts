/**
 * How many of the queue's open items are in the workspace shown. `queue counts` holds them by workflow, and names no
 * account, so one workspace's count comes from `queue list`, read only while a workspace is chosen and only when the
 * shared count changes. Null in All, where the shared count is the answer; `loading` while it is read, so nothing says 0
 * of a workspace whose count isn't known yet; and the read's problem when the list can't be read, so nothing says 0 of it
 * then either.
 *
 * The list holds at most `OPEN_LIST`'s limit. `cut` says there were more than it read, so the count is at least this
 * many, and whatever shows it says so (`3+`) rather than under-counting in silence.
 */
import { useEffect, useMemo } from 'react';
import { useAppData } from '../../data.tsx';
import { useCall } from '../../hooks/use-call.ts';
import { readQueueList } from '../../queue.ts';
import { QUEUE_OPEN_LIST as OPEN_LIST } from '../../screen-reads.ts';
import { useTenantView } from './TenantProvider.tsx';

export interface QueueInView {
  open: number;
  cut: boolean;
}

/** The list could not be read: what went wrong, and the app's code for it (`APP_TIMEOUT` when it was only slow). */
export interface QueueInViewProblem {
  problem: string;
  code?: string | undefined;
}

/** Whether a workspace's count is a list that could not be read. */
export function isQueueProblem(read: QueueInView | QueueInViewProblem | 'loading' | null): read is QueueInViewProblem {
  return typeof read === 'object' && read !== null && 'problem' in read;
}

export function useQueueOpenInView(): QueueInView | QueueInViewProblem | 'loading' | null {
  const { view, showsAccount } = useTenantView();
  const { queueCounts } = useAppData();
  const shared = typeof queueCounts === 'string' || queueCounts.state !== 'ready' ? null : queueCounts.value.open;
  const asked = view.kind === 'one' && shared !== null && shared > 0;
  const { result, reload } = useCall<unknown>(asked ? OPEN_LIST : null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new count is what asks for the list again.
  useEffect(() => {
    if (asked) void reload();
  }, [asked, shared, reload]);
  return useMemo(() => {
    if (view.kind === 'all' || shared === null) return null;
    if (shared === 0) return { open: 0, cut: false };
    if (result.state === 'loading') return 'loading';
    if (result.state === 'error') return { problem: result.message, code: result.code };
    const list = readQueueList(result.value);
    return list === null
      ? { problem: '' }
      : { open: list.items.filter((item) => showsAccount(item.account.id)).length, cut: list.more };
  }, [view, shared, result, showsAccount]);
}

/**
 * What waits for the person, Active work's Waiting for you (the Queue, folded into it): one definition wherever it is
 * counted (screens rework W4). The queue's open items in view — the whole Mac's in All, the workspace's in one — and the
 * messages nobody took in time in view (0.35.0), each once: one whose queue item is open is among the open items. The
 * sidebar's badge, Overview's tile and Active work's menu all read it.
 */
export interface QueueWaiting {
  /** The open items in view; null while not known: not read yet, or a workspace's list not read or unreadable. */
  open: number | null;
  /** The messages nobody took in time, in view; 0 while they are not read, and where taking is off. */
  late: number;
  /** The open count came from a list that was cut: there are at least this many. */
  cut: boolean;
  /** The workspace's own read, for what says it is loading or could not be read. */
  inView: QueueInView | QueueInViewProblem | 'loading' | null;
}

export function useQueueWaiting(): QueueWaiting {
  const { queueCounts, notTaken } = useAppData();
  const { view, showsAccount } = useTenantView();
  const inView = useQueueOpenInView();
  const shared = typeof queueCounts === 'string' || queueCounts.state !== 'ready' ? null : queueCounts.value.open;
  const known = inView === 'loading' || isQueueProblem(inView) ? null : inView;
  // A message nobody took whose queue item is open is counted once, among the open items (Active work shows it once).
  const late =
    notTaken === 'off' || notTaken.state !== 'ready'
      ? 0
      : notTaken.value.filter(
          (message) => showsAccount(message.accountId) && message.event?.queueItem?.state !== 'open',
        ).length;
  return {
    open: view.kind === 'all' ? shared : (known?.open ?? null),
    late,
    cut: view.kind !== 'all' && known?.cut === true,
    inView,
  };
}
