/**
 * Workflows (workflows design §11.2, the approved prototype's sidebar; 0.37 test round 3, spec §5.2): the one list of
 * every workflow, straight line or graph, as a screen of its own, no longer Events' tab. A workflow is found, opened,
 * edited and approved here whichever way the person came: from the sidebar, from a delivery's page, or at one run's
 * page from a message's story.
 */
import { useState } from 'react';
import type { PageHelpContent } from '../../components/PageHelp.tsx';
import { BANNER_COPY } from '../../components/ServiceBanner.tsx';
import type { Screen } from '../../copy.ts';
import { useAppData } from '../../data.tsx';
import { supports } from '../../gates.ts';
import { NavigationProvider } from '../../navigation.tsx';
import { PeopleNamesProvider } from '../../people-names.tsx';
import { useEventsLists, useEventsNav } from '../events/lists.ts';
import { EventsAbsent, useEventsPresent } from '../events/parts.tsx';
import { workflowHelp } from '../events/RuleDetail.tsx';
import { RULES_COPY, RulesTab, WorkflowsActions } from '../events/RulesTab.tsx';
import { ScreenFrame } from '../Screen.tsx';
import { useKeptFindings } from './found/use-kept-findings.ts';

export const WORKFLOWS_TITLE = 'Workflows';

/**
 * The page's help (0.37 design §1): two, as the list's intro had, one where workflows are made and edited here, one for
 * an events service from before that, where an agent writes them.
 */
export const WORKFLOWS_HELP: Readonly<Record<'editable' | 'readOnly', PageHelpContent>> = {
  editable: {
    title: WORKFLOWS_TITLE,
    what: [RULES_COPY.what, RULES_COPY.approveFirst],
    steps: [
      'Make one with New workflow…, or ask an agent to write one.',
      'Under the title: find one by what it does, Show narrows the list by where each stands, and sort orders it.',
      'Found by Discover keeps what Discover found, under your workflows, until you make one a workflow or press Not useful.',
      'Open a workflow to see everything about it: its steps, its versions and its runs.',
      'Its ⋯ menu edits, duplicates, turns off or removes it.',
      'A new workflow, or a change to one, starts only once you approve it.',
    ],
  },
  readOnly: {
    title: WORKFLOWS_TITLE,
    what: [RULES_COPY.what, RULES_COPY.approveFirst],
    steps: [
      'Ask an agent to write one. Its approval waits in Approvals.',
      'Under the title: find one by name, Show narrows the list by where each stands, and sort orders it.',
      'Open a workflow to see everything about it.',
    ],
  },
};

export function Workflows({ onScreen }: { onScreen: (screen: Screen) => void }) {
  const present = useEventsPresent();
  if (!present)
    return (
      <ScreenFrame title={WORKFLOWS_TITLE} help={WORKFLOWS_HELP.editable} width="full">
        <EventsAbsent />
      </ScreenFrame>
    );
  return (
    <NavigationProvider onScreen={onScreen}>
      <WorkflowsPage onScreen={onScreen} />
    </NavigationProvider>
  );
}

/** The list, or one workflow's page, the designer or a run's page over it; its help says where workflows are made. */
function WorkflowsPage({ onScreen }: { onScreen: (screen: Screen) => void }) {
  const lists = useEventsLists();
  const nav = useEventsNav('workflows');
  // What Discover kept (kept findings design 2026-11-23 §11): read once here, for the list and for the title's row.
  const kept = useKeptFindings();
  // Discover workflows (design 2026-11-22): its pane beside the list, from the list head's icon or the empty page.
  const [discovering, setDiscovering] = useState(false);
  const discover = {
    on: discovering,
    onOpen: () => setDiscovering(true),
    onToggle: () => setDiscovering((now) => !now),
    onClose: () => setDiscovering(false),
  };
  const { eventsVersion } = useAppData();
  const editable =
    eventsVersion !== 'absent' &&
    eventsVersion.state === 'ready' &&
    (supports(eventsVersion.value, 'workflows') || supports(eventsVersion.value, 'ruleEditor'));
  // One workflow's page has its own help, listing its parts (board `Workflow`); the list, the designer and a run's page
  // keep the screen's.
  const onPage = nav.rule !== null && nav.editing === null && nav.run === null;
  return (
    <ScreenFrame
      filtered
      title={WORKFLOWS_TITLE}
      help={
        onPage
          ? workflowHelp({ editable, runs: lists.runs !== 'off' })
          : editable
            ? WORKFLOWS_HELP.editable
            : WORKFLOWS_HELP.readOnly
      }
      actions={<WorkflowsActions lists={lists} nav={nav} discover={discover} kept={kept} />}
      width="full"
      service={BANNER_COPY.consequences.workflows}
    >
      {/* Slack ids by name in the workflows' sentences, its steps and Describe it's cases (owner feedback 2026-10-30). */}
      <PeopleNamesProvider>
        <RulesTab lists={lists} nav={nav} onScreen={onScreen} discover={discover} kept={kept} />
      </PeopleNamesProvider>
    </ScreenFrame>
  );
}
