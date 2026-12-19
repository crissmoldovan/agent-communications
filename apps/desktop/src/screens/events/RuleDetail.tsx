/**
 * One workflow's page (screens rework design 2026-11-16, board `workflows.html`): its header — its name, Review and
 * switch on… while it was never switched on, Edit… and ⋯ — with one quiet line under it (L3): where it stands as a dot and
 * a word, what it watches, its version, and its workspace in All. Then three tabs, never more (L3):
 *
 * - **Overview:** one quiet strip — who decides, its limit, its last 7 days with its problems as a link to them in
 *   Deliveries — then the version that is on drawn at a readable zoom; pressing a box says its sentence.
 * - **Runs:** calm rows (L4), each opening the run's page in the editor's frame; Show at the tab row's end.
 * - **Versions:** each version, what changed in it and how it stands; one opens in the editor's frame (L7), to compare
 *   with the version that is on and restore as a draft.
 *
 * What were its fourth and fifth parts went elsewhere: its deliveries are the strip's link to Deliveries, and the ids an
 * audit needs are ⋯ → Technical details…, a sheet. Its ⋯ holds Duplicate…, Copy to another workspace…, Turn off… or Turn
 * on…, Technical details… and Remove…, each asked first (`WorkflowMenu.tsx`). Switching a workflow on is the person's
 * approval, never the app's: Review and switch on… and Turn on… open the review in the editor's frame.
 */
import { Button } from '@cueplusplus/ui';
import { lazy, Suspense, useState } from 'react';
import { DetailHeader, DetailTabs, type MarkTone, StatusMark } from '../../components/ListItems.tsx';
import { LoadingRows } from '../../components/Loading.tsx';
import type { PageHelpContent } from '../../components/PageHelp.tsx';
import { RowMenu, SEPARATOR } from '../../components/RowMenu.tsx';
import { useScreenPart } from '../../components/ScreenParts.tsx';
import { ReadProblem } from '../../components/ScreenState.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { usePageAtTop, Workspace } from '../../components/Workspace.tsx';
import type { Screen } from '../../copy.ts';
import { accountIdsOf, currentVersion, dryRunOnly, type RuleStatus } from '../../events-rules.ts';
import type { JsonObject } from '../../rule-editor/model.ts';
import { tenantOfAccountIds } from '../../tenants.ts';
import { useTenantView } from '../tenant/TenantProvider.tsx';
import { PAGE_WORDS, savedWhen } from '../workflows/page/facts.ts';
import { RunRows, RunsShow, type RunsShown, TechnicalSheet } from '../workflows/page/Parts.tsx';
import { OverviewStrip } from '../workflows/page/Strip.tsx';
import { useWorkflowRuns } from '../workflows/Runs.tsx';
import { useWorkflowMenu, WORKFLOW_MENU_COPY } from '../workflows/WorkflowMenu.tsx';
import type { EventsLists, EventsNav } from './lists.ts';
import { DRY_RUN, Problem, STATUS_WORDS, statusOf } from './parts.tsx';
import { watchedWords } from './RulesTab.tsx';

/**
 * What reads a workflow's flow loads with the designer's code, only when it is shown: the Overview's canvas, the
 * Versions tab (each version's changes by its steps' titles) and an older version's page.
 */
const OverviewCanvas = lazy(() =>
  import('../workflows/page/Overview.tsx').then((module) => ({ default: module.OverviewCanvas })),
);
const VersionRows = lazy(() =>
  import('../workflows/page/Versions.tsx').then((module) => ({ default: module.VersionRows })),
);
const OldVersion = lazy(() =>
  import('../workflows/page/OldVersion.tsx').then((module) => ({ default: module.OldVersion })),
);

/** Where a workflow stands, as its header's dot (L3). */
const STATE_TONE: Readonly<Record<RuleStatus, MarkTone>> = { on: 'ok', 'not-switched-on': 'warn', off: 'neutral' };

/** A workflow's own parts: three tabs (L3). */
type Tab = 'overview' | 'runs' | 'versions';

/** The page's words, in sentence case. */
export const RULE_COPY = {
  allRules: 'All workflows',
  versions: 'Versions',
  newVersion:
    'To change a workflow, ask an agent to write a new version. It waits for your approval, and this one keeps running until then.',
  editVersion: 'Edit… makes a new version. It waits for your approval, and this one keeps running until then.',
  edit: 'Edit…',
  /** The primary action of a workflow never switched on: the review an edit's approval opens. */
  switchOn: 'Review and switch on…',
  technical: 'Technical details',
  technicalItem: 'Technical details…',
  // Its tabs (L3).
  partsLabel: 'Parts of this workflow',
  overview: 'Overview',
  runs: 'Runs',
  runFailed: 'A run failed',
  inWorkspace: (where: string) => `In ${where}`,
  versionOn: (version: number) => `version ${version}`,
  // Its info sheet.
  helpTitle: 'A workflow',
  helpWhat: 'One workflow: what it does, how it ran, and each version you approved.',
  helpParts: {
    overview:
      'Overview: who decides, its limit and its last 7 days, then the workflow drawn. Press a step for what it does.',
    runs: 'Runs: the newest 20. A run starts when a message passes its trigger and its judge. Open one to see each step.',
    versions:
      'Versions: each version, newest first, and what changed in it. Open one to compare it with the version that is on, or restore it as a draft.',
    tech: 'Technical details, in its ⋯ menu: the ids an audit needs, one version at a time.',
  },
  techTitle: 'The technical details',
  techLines: [
    'Workflow id: the workflow’s name, as agents and the event service use it.',
    'State: where this version stands, in the event service’s own word.',
    'Fingerprint: identifies this exact version (its digest).',
    'Approval: the record of your yes to this exact version.',
    'Activation: ties that yes to this version, from when the event service started using it.',
  ],
  dryRunTitle: 'Dry run',
  dryRunWhat:
    'A dry run does everything except deliver: it writes what it would have done to a log on this Mac, so you can check it first. Nothing leaves this Mac.',
  changingTitle: 'Changing it',
} as const;

/**
 * The page's help (its info sheet): what it is for, its parts, what a dry run is, and how it changes. Runs is a part only
 * where the event service has workflows; a new version is the person's, or an agent's to write.
 */
export function workflowHelp({ editable, runs }: { editable: boolean; runs: boolean }): PageHelpContent {
  return {
    title: RULE_COPY.helpTitle,
    what: [RULE_COPY.helpWhat],
    parts: [
      RULE_COPY.helpParts.overview,
      ...(runs ? [RULE_COPY.helpParts.runs] : []),
      RULE_COPY.helpParts.versions,
      RULE_COPY.helpParts.tech,
    ],
    steps: [],
    notes: [
      { title: RULE_COPY.dryRunTitle, body: RULE_COPY.dryRunWhat },
      { title: RULE_COPY.changingTitle, body: editable ? RULE_COPY.editVersion : RULE_COPY.newVersion },
    ],
    sections: [{ heading: RULE_COPY.techTitle, lines: RULE_COPY.techLines }],
  };
}

/** The tab a link asked for: a part that went elsewhere opens the Overview. */
function tabAsked(part: string | null): Tab {
  return part === 'runs' || part === 'versions' ? part : 'overview';
}

export function RuleDetail({
  id,
  lists,
  nav,
  onEdit,
  canDuplicate = false,
}: {
  id: string;
  lists: EventsLists;
  nav: EventsNav;
  onScreen?: ((screen: Screen) => void) | undefined;
  /** Edit…, where the event service has the rule editor (0.33.0); absent otherwise. A step asked opens selected. */
  onEdit?: ((options?: { step?: string; restore?: number }) => void) | undefined;
  /** Duplicate… in its menu, where the event service has the designer (0.36.0). */
  canDuplicate?: boolean;
}) {
  usePageAtTop(`workflow:${id}`);
  const read = lists.versions.get(id) ?? { state: 'loading' as const };
  const row = lists.rules.state === 'ready' ? lists.rules.value.find((each) => each.id === id) : undefined;
  const versions = read.state === 'ready' ? read.value : null;
  const status = statusOf(row?.status ?? null, versions);
  const current = versions === null ? null : currentVersion(versions);
  const document = (current?.document ?? null) as JsonObject | null;
  const { tenants, view } = useTenantView();
  const tenant = tenantOfAccountIds(accountIdsOf(document), tenants);
  // Which workspace it is in, on its quiet line, only in All among two or more: in one, the switcher says it (N14 4).
  const where =
    view.kind === 'all' && tenants.length > 1 ? (tenants.find((each) => each.word === tenant)?.label ?? null) : null;
  const runsOn = lists.runs !== 'off';
  const runs = useWorkflowRuns(runsOn ? id : null);
  // The tab a link asked for, else the one the person left a workflow on (`useScreenPart`); a part that went elsewhere
  // (Deliveries, Technical details) opens the Overview.
  const tabIds = runsOn ? ['overview', 'runs', 'versions'] : ['overview', 'versions'];
  const { part, pick } = useScreenPart({
    key: 'workflow',
    parts: tabIds,
    fallback: 'overview',
    screen: 'workflows',
    match: (destination) => destination.rule === id,
    initial: nav.partAsked === null ? undefined : tabAsked(nav.partAsked),
  });
  const tab = part as Tab;
  const [shown, setShown] = useState<RunsShown>('all');
  const [technical, setTechnical] = useState(false);
  const [opened, setOpened] = useState<number | null>(null);
  const menu = useWorkflowMenu({
    ruleId: id,
    status,
    versions,
    lists,
    nav,
    withEdit: false,
    canDuplicate,
    onRemoved: () => nav.openRule(null),
  });
  // Technical details… sits before Remove…, behind its line (board `workflows.html`).
  const last = menu.items.lastIndexOf(SEPARATOR);
  const technicalItem = { label: RULE_COPY.technicalItem, onSelect: () => setTechnical(true) };
  const items =
    versions === null
      ? menu.items
      : last < 0
        ? [...menu.items, technicalItem]
        : [...menu.items.slice(0, last), technicalItem, ...menu.items.slice(last)];
  const counted = status !== 'not-switched-on';
  const failed = runs.state === 'ready' && runs.runs.some((run) => run.state === 'failed');
  // On, the version that runs; never switched on, its newest, and when it was saved where the event service kept that
  // (board `workflows.html`: "version 1, saved Mon").
  const latest =
    versions === null || versions.length === 0
      ? null
      : versions.reduce((best, each) => (each.version > best.version ? each : best));
  const versionLine =
    current !== null && status !== 'not-switched-on'
      ? RULE_COPY.versionOn(current.version)
      : latest === null
        ? null
        : latest.savedAt === null
          ? RULE_COPY.versionOn(latest.version)
          : PAGE_WORDS.versionSaved(latest.version, savedWhen(latest.savedAt));
  const dryRun = status === 'on' && document !== null && dryRunOnly(document);
  const tabs = [
    { id: 'overview', name: RULE_COPY.overview },
    ...(runsOn ? [{ id: 'runs', name: RULE_COPY.runs, ...(failed ? { dot: 'warn' as const } : {}) }] : []),
    { id: 'versions', name: RULE_COPY.versions },
  ] as const;
  return (
    <section aria-label={`Workflow ${id}`} className="flex flex-col gap-(--cue-space-3)">
      {/* The item's header beside its list (L3): its name, where it stands; Review and switch on…, Edit… and ⋯. */}
      <div data-slot="workflow-header">
        <DetailHeader
          title={<UntrustedText text={id} />}
          meta={
            status === null ? null : (
              <span data-slot="workflow-state" data-status={status}>
                <StatusMark tone={dryRun ? 'accent' : STATE_TONE[status]}>
                  {dryRun ? DRY_RUN : STATUS_WORDS[status]}
                </StatusMark>
              </span>
            )
          }
          facts={[
            document === null && latest?.document == null ? null : (
              <UntrustedText
                key="watches"
                text={watchedWords((document ?? latest?.document ?? null) as JsonObject | null, lists)}
              />
            ),
            versionLine,
            where === null ? null : <UntrustedText key="where" text={RULE_COPY.inWorkspace(where)} />,
          ]}
          actions={
            <>
              {/* Not switched on, it is switched on from here (screen audit 2026-11-16: only Approvals could). */}
              {menu.switchOn === null ? null : (
                <Button size="sm" variant="primary" loading={menu.busy} onClick={menu.switchOn}>
                  {RULE_COPY.switchOn}
                </Button>
              )}
              {onEdit !== undefined && (document !== null || latest?.document != null) ? (
                <Button size="sm" onClick={() => onEdit()}>
                  {RULE_COPY.edit}
                </Button>
              ) : null}
              <RowMenu always label={WORKFLOW_MENU_COPY.more(id)} items={items} />
            </>
          }
        />
      </div>
      {menu.dialogs}
      {menu.problem === null ? null : <Problem message={menu.problem} />}
      {read.state === 'loading' ? <LoadingRows rows={4} /> : null}
      {read.state === 'error' ? <ReadProblem value={read} /> : null}
      {versions === null ? null : (
        <>
          <DetailTabs
            label={RULE_COPY.partsLabel}
            tabs={tabs as unknown as Parameters<typeof DetailTabs>[0]['tabs']}
            current={tab}
            onPick={pick}
            end={tab === 'runs' ? <RunsShow runs={runs} shown={shown} onShown={setShown} /> : null}
          />
          {tab === 'overview' ? (
            <section
              aria-label={RULE_COPY.overview}
              data-slot="workflow-overview"
              className="flex flex-col gap-(--cue-space-3)"
            >
              <OverviewStrip
                document={(document ?? latest?.document ?? null) as JsonObject | null}
                versions={versions}
                counted={counted}
                onProblems={() => nav.showDeliveriesOf(id)}
              />
              {(document ?? latest?.document) == null ? null : (
                <Suspense fallback={<LoadingRows rows={4} />}>
                  <OverviewCanvas
                    document={(document ?? latest?.document) as JsonObject}
                    names={lists.names}
                    onEditStep={onEdit === undefined ? undefined : (step) => onEdit({ step })}
                  />
                </Suspense>
              )}
            </section>
          ) : null}
          {tab === 'runs' ? <RunRows runs={runs} shown={shown} onOpen={(runId) => nav.openRun(runId)} /> : null}
          {tab === 'versions' ? (
            <Suspense fallback={<LoadingRows rows={3} />}>
              <VersionRows versions={versions} onOpen={setOpened} />
            </Suspense>
          ) : null}
          <TechnicalSheet open={technical} onOpenChange={setTechnical} ruleId={id} versions={versions} />
          {opened === null ? null : (
            // An older version opens in the editor's frame (L7), over the screen, the sidebar folded to icons.
            <Workspace kind="fill" rail>
              <Suspense fallback={<LoadingRows rows={4} />}>
                <OldVersion
                  ruleId={id}
                  versions={versions}
                  version={opened}
                  names={lists.names}
                  onBack={() => setOpened(null)}
                  onRestore={onEdit === undefined ? undefined : (restore) => onEdit({ restore })}
                />
              </Suspense>
            </Workspace>
          )}
        </>
      )}
    </section>
  );
}
