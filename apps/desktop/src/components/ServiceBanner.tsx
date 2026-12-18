/**
 * One banner for a screen that needs the event service, while it isn't running (0.37 test round 3, spec §5.3): what is
 * true, and what follows for this page — "The event service is stopped, so new items won't appear." — with Start it and
 * Details, which opens Settings → Event service. It replaces each screen's own way of saying the service is down: a
 * list it couldn't give shows its empty state under the banner (`emptyWhenDown`).
 *
 * Nothing shows while the service runs, while its watching is paused (Settings says that), while where it stands isn't
 * known yet, or where its launcher isn't installed.
 */
import { Button, Spinner } from '@cueplusplus/ui';
import { useState } from 'react';
import { useAppData } from '../data.tsx';
import { useEventService } from '../hooks/use-event-service.ts';
import { useNavigate, useShellNavigate } from '../navigation.tsx';
import { UntrustedText } from './UntrustedText.tsx';

/** The banner's words, and each screen's consequence, said after "so". */
export const BANNER_COPY = {
  start: 'Start it',
  details: 'Details',
  consequences: {
    overview: "your accounts aren't being watched",
    'active-work': "new work won't appear",
    messages: "new messages aren't being watched",
    workflows: "workflows aren't running",
    judges: "workflows aren't asking their judges",
    deliveries: 'nothing is delivered',
    projects: "messages aren't routed to your projects",
    activity: "what your workflows do isn't recorded",
    aiAccounts: "the AI accounts can't be read or changed",
    linear: "the Linear connections can't be read or changed",
  },
} as const;

/** The screens that show the banner, each with what the service being stopped means for it. */
export type ServiceScreen = keyof typeof BANNER_COPY.consequences;

/** `The event service is stopped, so <consequence>.` */
export function stoppedLine(consequence: string): string {
  return `The event service is stopped, so ${consequence}.`;
}

/** `The event service is starting, so <consequence> yet.` */
export function startingLine(consequence: string): string {
  return `The event service is starting, so ${consequence} yet.`;
}

/** `The event service stopped, and Agent Comms stopped restarting it, so <consequence>.` */
export function failedLine(consequence: string): string {
  return `The event service stopped, and Agent Comms stopped restarting it, so ${consequence}.`;
}

export function ServiceBanner({ consequence }: { consequence: string }) {
  const { installation, eventServiceProblem } = useAppData();
  const { state, canStart, start } = useEventService();
  const own = useNavigate();
  const shell = useShellNavigate();
  const navigate = own ?? shell;
  const [busy, setBusy] = useState(false);
  const present = installation.state === 'ready' && installation.value.present.includes('events-daemon');
  if (!present || state === 'running' || state === 'paused') return null;
  const line =
    state === 'starting'
      ? startingLine(consequence)
      : state === 'failed'
        ? failedLine(consequence)
        : stoppedLine(consequence);
  return (
    <div
      role="status"
      data-slot="service-banner"
      data-state={state}
      className="flex flex-col gap-(--cue-space-2) rounded-control bg-(color:--cue-warn-soft) px-(--cue-space-3) py-(--cue-space-2)"
    >
      <div className="flex flex-wrap items-center gap-(--cue-space-3)">
        {state === 'starting' ? (
          <Spinner size="sm" label={line} />
        ) : (
          <span aria-hidden="true" className="size-(--cue-space-2) shrink-0 rounded-full bg-warn" />
        )}
        {/* While it starts, the spinner says the line to a screen reader; the words are for the eye, so it is said once. */}
        <p className="min-w-0 flex-1 text-fg" aria-hidden={state === 'starting' ? true : undefined}>
          {line}
        </p>
        {canStart ? (
          <Button
            size="sm"
            variant="primary"
            loading={busy}
            onClick={() => {
              setBusy(true);
              void start().finally(() => setBusy(false));
            }}
          >
            {BANNER_COPY.start}
          </Button>
        ) : null}
        {navigate === null ? null : (
          <Button size="sm" variant="ghost" onClick={() => navigate({ screen: 'settings', section: 'event-service' })}>
            {BANNER_COPY.details}
          </Button>
        )}
      </div>
      {eventServiceProblem === null ? null : (
        <p role="alert" className="text-danger">
          <UntrustedText text={eventServiceProblem} />
        </p>
      )}
    </div>
  );
}
