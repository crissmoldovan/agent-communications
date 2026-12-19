/**
 * Deliveries (0.37 test round 3, spec §5.2): what was delivered, a list beside the delivery open (the owner, 2026-11-13:
 * a list and its detail, everywhere); a run's page, opened from a delivery, is a workspace over it, and Back comes back
 * to the list as it was left. Who gets events, its second tab until the screens rework (design 2026-11-16, §4), is the
 * workspace's Event subscribers now, behind the cog: a link to it lands there (`landing`). The column that stood beside
 * the list, Something reached your agent?, is in the page's help.
 *
 * It opens on one workflow's deliveries, or one delivery, where a link asks for them.
 */
import { useState } from 'react';
import type { PageHelpContent } from '../components/PageHelp.tsx';
import { BANNER_COPY } from '../components/ServiceBanner.tsx';
import type { Screen } from '../copy.ts';
import { NavigationProvider, useArrival } from '../navigation.tsx';
import {
  DELIVERIES_COPY,
  type DeliveriesFilter,
  DeliveriesShow,
  DeliveriesTab,
  ReachedYourAgent,
} from './events/DeliveriesTab.tsx';
import { useEventsLists, useEventsNav } from './events/lists.ts';
import { EventsAbsent, useEventsPresent } from './events/parts.tsx';
import { RULES_COPY, RunPage } from './events/RulesTab.tsx';
import { ScreenFrame } from './Screen.tsx';

/** The page's words: its title. */
export const DELIVERIES_SCREEN_COPY = {
  title: 'Deliveries',
  what: 'What was delivered',
} as const;

/**
 * The page's help (0.37 design §1): what it is for, how to use it, and the column that stood beside the list
 * (sub-navigation design), with its ways to the Queue, Settings and the dry-run log.
 */
export const DELIVERIES_HELP: PageHelpContent = {
  title: DELIVERIES_SCREEN_COPY.title,
  what: [
    DELIVERIES_COPY.intro,
    'Who gets events — the programs that receive the events your workflows raise — is in each workspace’s settings, behind the cog beside the switcher: Event subscribers.',
  ],
  steps: [
    'Show narrows the list to what waits, what will be tried again, what failed and what was delivered; the dry-run log is its own choice.',
    'Open a delivery to see the message, why it was passed on, and each try.',
  ],
  sections: [
    { heading: DELIVERIES_COPY.kept, lines: DELIVERIES_COPY.keptLines },
    {
      heading: 'A delivery’s page',
      lines: [
        'What it would have delivered: only the parts the workflow keeps. Text the sender wrote is shown as plain text, never as links or formatting.',
        'Tries: earlier tries are counted, not kept one by one; the last answer is kept.',
      ],
    },
  ],
};

export function Deliveries({ onScreen }: { onScreen: (screen: Screen) => void }) {
  const present = useEventsPresent();
  if (!present)
    return (
      <ScreenFrame title={DELIVERIES_SCREEN_COPY.title} help={DELIVERIES_HELP} width="full">
        <EventsAbsent />
      </ScreenFrame>
    );
  return (
    <NavigationProvider onScreen={onScreen}>
      <DeliveriesPage onScreen={onScreen} />
    </NavigationProvider>
  );
}

/** What was delivered, its list a column of its own beside the delivery open. */
function DeliveriesPage({ onScreen }: { onScreen: (screen: Screen) => void }) {
  const lists = useEventsLists();
  const nav = useEventsNav('deliveries');
  const [filter, setFilter] = useState<DeliveriesFilter>('all');
  // A link that asks for one workflow's deliveries, or one delivery, while the screen is open.
  useArrival(
    'deliveries',
    (destination) => {
      if (destination.rule !== undefined) nav.showDeliveriesOf(destination.rule);
      if (destination.delivery !== undefined) nav.openDelivery(destination.delivery);
    },
    (destination) => destination.tab === 'delivered',
  );
  const help: PageHelpContent = {
    ...DELIVERIES_HELP,
    notes: [
      {
        title: DELIVERIES_COPY.reach.title,
        body: (
          <ReachedYourAgent
            onScreen={onScreen}
            onOpenLog={() => {
              setFilter('dryRun');
              nav.openDelivery(null);
            }}
          />
        ),
      },
    ],
  };
  return (
    <ScreenFrame
      filtered
      title={DELIVERIES_SCREEN_COPY.title}
      help={help}
      width="full"
      service={BANNER_COPY.consequences.deliveries}
      // The list header's one row (L2): Show, and the workflow it is narrowed to, at the title's right.
      actions={<DeliveriesShow lists={lists} nav={nav} filter={filter} onFilter={setFilter} />}
    >
      <section aria-label={DELIVERIES_SCREEN_COPY.what} className="flex flex-col gap-(--cue-space-3)">
        <DeliveriesTab lists={lists} nav={nav} filter={filter} onScreen={onScreen} />
      </section>
      {nav.run === null ? null : (
        <RunPage runId={nav.run} backLabel={RULES_COPY.toDeliveries} onBack={() => nav.openRun(null)} />
      )}
    </ScreenFrame>
  );
}
