import { Chip, useSidebar } from '@cueplusplus/ui';
import { useQueueWaiting } from '../screens/tenant/queue-in-view.ts';

/**
 * What waits for the person, beside Active work in the sidebar (screens rework design 2026-11-16, W4: the Queue folded
 * into Active work as Waiting for you): the queue's open items and, since 0.35.0, the messages nobody took in time, said
 * in full to a screen reader. Nothing while neither is read, when the events service has no queue, or when nothing
 * waits.
 *
 * In the icon rail (the workflow editor's sidebar, 0.37 round 3) the chip would cover the icon or widen the rail: there
 * the count is a small round badge, laid over the corner of the section's square (`styles.css`), said in full as here.
 */
export function QueueBadge() {
  const { collapsed } = useSidebar();
  // One workspace shows its own count, once the list says it; none until then, nor when it can't be read, rather than
  // the whole Mac's. From a list that was cut, it is at least this many: said so, not shown as if it were all.
  const { open, late, cut } = useQueueWaiting();
  const waiting = (open ?? 0) + late;
  if (waiting === 0 && !cut) return null;
  const shown = cut ? `${waiting}+` : `${waiting}`;
  const said = cut ? ` ${waiting} or more waiting` : ` ${waiting} waiting`;
  if (collapsed)
    return (
      <span
        data-slot="queue-badge"
        className="flex h-(--cue-space-5) min-w-(--cue-space-5) items-center justify-center rounded-full bg-accent px-(--cue-space-1) font-semibold text-(length:--cue-text-micro) text-accent-fg tabular-nums leading-none"
      >
        <span aria-hidden="true">{shown}</span>
        <span className="sr-only">{said}</span>
      </span>
    );
  return (
    <Chip tone="accent" variant="tinted" data-slot="queue-badge">
      <span aria-hidden="true">{shown}</span>
      {/* A space first: the sidebar's row draws none between its name and its badge. */}
      <span className="sr-only">{said}</span>
    </Chip>
  );
}
