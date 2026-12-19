/**
 * Workflows' list (owner feedback 0.32.0, §3.4; workflows design §11.2, W22; a screen of its own since 0.37 test round
 * 3, spec §5.2; the screens rework, design 2026-11-16, board `workflows.html`): one calm row per workflow, not per
 * version — its name and when it last did something; its channel and account; where it stands, as a dot and a word.
 * Under the title, one row as People's (the owner, 2026-11-23): find, Show — On, Not switched on or Off, each with its
 * count, and Found by Discover — and sort; the title's row holds Discover's icon and New alone. What Discover kept is a
 * group of its own under the workflows (kept findings design 2026-11-23 §11): find searches both, by meaning where the
 * local model answers, and Sort orders inside each group. No workflow and nothing kept is the page's one empty state,
 * with the ways to make one; a list that could not be read its one error state (L6). Every rule there is is a workflow here, a straight line, unchanged. A card opens the workflow's
 * page (`RuleDetail`) beside the list (the owner, 2026-11-13: a list and its detail, everywhere), and its Edit… the
 * designer once the event service has workflows (0.36.0), or the rule editor on an older one. From 0.36.0 a card also
 * says its runs this week and when its last run started, and a run's page opens here (`RunView`). Everything shown is
 * read: nothing here changes a workflow.
 */
import {
  Button,
  Dialog,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  Input,
  Toast,
  useToast,
} from '@cueplusplus/ui';
import { ArrowUpDown, Plus, Workflow } from 'lucide-react';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { productLabel } from '../../components/ApprovalCard.tsx';
import { ListDetail } from '../../components/ListDetail.tsx';
import { DISCOVER_ICON, ListControls, ListIconButton, ListSearch } from '../../components/ListHeader.tsx';
import { ListItem, ListItems, type MarkTone, NothingOpen, RowLines, StatusMark } from '../../components/ListItems.tsx';
import { LoadingLine, LoadingRows, LoadingSections } from '../../components/Loading.tsx';
import { MenuButton, type MenuGroup } from '../../components/MenuButton.tsx';
import { PageEmpty, PageError, RowsSkeleton } from '../../components/PageStates.tsx';
import { RowMenu } from '../../components/RowMenu.tsx';
import { isSlow, ReadProblem, SLOW_TO_ANSWER } from '../../components/ScreenState.tsx';
import { WithTip } from '../../components/TipChip.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { DetailRails, Workspace } from '../../components/Workspace.tsx';
import { COPY, type Screen } from '../../copy.ts';
import { useEventsVersion } from '../../data.tsx';
import { madeAt } from '../../events-deliveries.ts';
import {
  accountIdsOf,
  channelOf,
  currentVersion,
  deliveryRetentionOf,
  dryRunOnly,
  type RuleRow,
  type RuleStatus,
  type RuleVersionView,
  weekCounts,
  workflowInView,
} from '../../events-rules.ts';
import { supports } from '../../gates.ts';
import { isRuleId } from '../../grammar.ts';
import { useNavigate } from '../../navigation.tsx';
import { EDITOR_COPY } from '../../rule-editor/copy.ts';
import type { JsonObject } from '../../rule-editor/model.ts';
import { tenantOfAccountIds } from '../../tenants.ts';
import { runFacts } from '../../workflows/runs.ts';
import { useTenantView } from '../tenant/TenantProvider.tsx';
import { variationId } from '../workflows/conversation/already.ts';
import { ALREADY_COPY } from '../workflows/conversation/copy.ts';
import {
  DISCOVER_WORKFLOWS_COPY,
  DiscoverWorkflows,
  UNDO_MS,
  useCanDiscoverWorkflows,
} from '../workflows/discover/DiscoverWorkflows.tsx';
import { plainOf } from '../workflows/discover/discover-workflows-model.ts';
import { FOUND_COPY } from '../workflows/found/copy.ts';
import { FoundPage } from '../workflows/found/FoundPage.tsx';
import { FoundRows } from '../workflows/found/FoundRows.tsx';
import { type FindAnswer, type FindState, useFind } from '../workflows/found/use-find.ts';
import type { KeptFindings, KeptRef, KeptRow } from '../workflows/found/use-kept-findings.ts';
import { NEW_WORKFLOW_COPY, NewWorkflowButton, newWorkflowId } from '../workflows/NewWorkflow.tsx';
import { STOPPED_COPY, StoppedLine } from '../workflows/Stopped.tsx';
import { useWorkflowMenu, WORKFLOW_MENU_COPY } from '../workflows/WorkflowMenu.tsx';
import { type EventsLists, type EventsNav, readVersions } from './lists.ts';
import { DRY_RUN, NOT_SWITCHED_ON_TIP, Problem, Short, STATUS_WORDS, statusOf } from './parts.tsx';
import { RuleDetail } from './RuleDetail.tsx';
import { RuleEditor } from './RuleEditor.tsx';

/**
 * The designer (0.36.0), loaded only when a workflow is opened in it: React Flow and its stylesheets come with this
 * chunk, never with the app's first.
 */
const WorkflowEditor = lazy(() =>
  import('../workflows/WorkflowEditor.tsx').then((module) => ({ default: module.WorkflowEditor })),
);

/** A run's page (0.36.0), loaded only when one is opened: it draws the run on React Flow, as the designer does. */
const RunView = lazy(() => import('../workflows/RunView.tsx').then((module) => ({ default: module.RunView })));

/**
 * A run's page, in the editor's frame over the screen it was opened from (0.37 §2, §3; the screens rework, L7): over
 * Workflows from a workflow's runs, over Deliveries from a delivery. Back closes it, and the page under it is as it was.
 */
export function RunPage({ runId, backLabel, onBack }: { runId: string; backLabel: string; onBack: () => void }) {
  return (
    // In the editor's frame (L7): the window's height below the app bar, the sidebar folded to icons.
    <Workspace kind="fill" rail>
      <Suspense fallback={<LoadingRows />}>
        <RunView key={runId} runId={runId} backLabel={backLabel} onBack={onBack} />
      </Suspense>
    </Workspace>
  );
}

type Editor = 'none' | 'rules' | 'workflows';

/** New's name on the title's row, where it reads only New. */
const NEW_WORKFLOW_NAME = NEW_WORKFLOW_COPY.newWorkflow;

/** Which editor this machine's event service has: none, the rule editor (0.33.0), or the designer (0.36.0). */
function useEditor(): Editor {
  const { result } = useEventsVersion();
  if (result.state !== 'ready') return 'none';
  if (supports(result.value, 'workflows')) return 'workflows';
  return supports(result.value, 'ruleEditor') ? 'rules' : 'none';
}

/** New rule…: its name first, which the rule keeps for good; then the editor. */
function NewRule({ taken, onStart }: { taken: ReadonlySet<string>; onStart: (ruleId: string) => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const id = name.trim();
  const wrong = id !== '' && !isRuleId(id);
  const used = taken.has(id);
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setName('');
      }}
    >
      <Dialog.Trigger
        render={
          <Button size="sm" icon={Plus}>
            {EDITOR_COPY.newRule}
          </Button>
        }
      />
      <Dialog.Content width="sm" showCloseButton={false}>
        <Dialog.Title>{EDITOR_COPY.newRuleTitle}</Dialog.Title>
        <Field name="rule-name" invalid={wrong || used}>
          <FieldLabel>{EDITOR_COPY.ruleName}</FieldLabel>
          <Input value={name} spellCheck={false} autoComplete="off" onValueChange={(value: string) => setName(value)} />
          <FieldDescription>{EDITOR_COPY.ruleNameHint}</FieldDescription>
          <FieldError
            issues={
              wrong ? [{ message: EDITOR_COPY.ruleNameWrong }] : used ? [{ message: EDITOR_COPY.ruleNameTaken }] : []
            }
          />
        </Field>
        <Dialog.Footer>
          <Dialog.Close render={<Button variant="ghost">{COPY.cancel}</Button>} />
          <Button
            variant="primary"
            disabled={id === '' || wrong || used}
            onClick={() => {
              setOpen(false);
              onStart(id);
            }}
          >
            {EDITOR_COPY.start}
          </Button>
        </Dialog.Footer>
      </Dialog.Content>
    </Dialog.Root>
  );
}

/** The tab's words (the approved prototype, row 2), in sentence case. */
export const RULES_COPY = {
  // What a workflow is, the list's intro until 0.37: in the page's help now (`WORKFLOWS_HELP` in `Workflows.tsx`).
  what: 'A workflow watches one account, picks out the messages it cares about, and does something with them: a straight line, or steps that branch, wait and find the right session.',
  approveFirst: 'You approve each one before it starts.',
  show: 'Show',
  all: 'All',
  status: STATUS_WORDS,
  dryRun: DRY_RUN,
  empty: 'No workflows yet',
  emptyIn: (workspace: string) => `No workflows in ${workspace} yet`,
  /** The empty page's first way (board `workflows-discover.html#empty`): Discover workflows. */
  discoverFrom: 'Discover from your messages…',
  describe: 'Describe it…',
  scratch: 'Start from scratch',
  unreadable: 'Workflows couldn’t be read',
  eventService: 'Event service settings',
  /** Show's name for a screen reader: what it shows now. */
  showLabel: (chosen: string) => `Show: ${chosen}`,
  /** The row under the title, as People's (the owner, 2026-11-23): find, and its hint, short enough for the column. */
  find: 'Find a workflow',
  findHint: 'Find',
  sort: 'Sort',
  sorts: { latest: 'Latest first', name: 'Name, A to Z' },
  noneMatch: (words: string) => `No workflows match “${words}”.`,
  noneHere: 'No workflows here.',
  turnedOff: 'Turned off',
  problems: (count: number) => (count === 1 ? '1 problem' : `${count} problems`),
  lastRun: 'last run',
  allWorkflows: 'All workflows',
  // A run's page opened from a delivery goes back to Deliveries.
  toDeliveries: 'Deliveries',
  // The list's name, and what stands beside it while no workflow is open (2026-11-13: a list and its detail).
  list: 'Workflows',
  nothingOpen: 'Choose a workflow',
} as const;

/** Discover workflows' pane (design 2026-11-22): open beside the list, from the list head's icon or the empty page. */
export interface DiscoverOpen {
  readonly on: boolean;
  readonly onOpen: () => void;
  readonly onToggle: () => void;
  readonly onClose: () => void;
}

/**
 * What Show narrows the list to: All, where each stands, Stopped while one is, or what Discover kept (kept findings design
 * §11). Kept by the screen.
 */
export type WorkflowsFilter = 'all' | RuleStatus | 'stopped' | 'found';
type Filter = WorkflowsFilter;
const FILTERS: readonly Filter[] = ['all', 'on', 'not-switched-on', 'off'];

/**
 * How each group is ordered (kept findings design §11): Latest first — workflows by when they last did something, what
 * Discover kept by when it was last found, then its newest message — or by name. Found by Discover stays under the
 * workflows either way.
 */
export type WorkflowsSort = 'latest' | 'name';
const SORTS: readonly WorkflowsSort[] = ['latest', 'name'];

/** The newest time one of a rule's deliveries was made, from the deliveries list. */
function lastPassedOn(lists: EventsLists, ruleId: string, versions: readonly RuleVersionView[] | null): number | null {
  if (lists.deliveries.state !== 'ready') return null;
  const retention = (version: number | null) =>
    deliveryRetentionOf(versions?.find((each) => each.version === version)?.document ?? null);
  const times = lists.deliveries.value
    .filter((row) => row.ruleId === ruleId)
    .flatMap((row) => {
      const at = madeAt(row, retention(row.ruleVersion));
      return at === null ? [] : [at];
    });
  return times.length === 0 ? null : Math.max(...times);
}

/** When a workflow last did something: its newest run, else its newest delivery; null when neither is known. */
function lastActive(lists: EventsLists, ruleId: string, versions: readonly RuleVersionView[] | null): number | null {
  const lastRun =
    lists.runs === 'off' || lists.runs.state !== 'ready' ? null : runFacts(lists.runs.value, ruleId, Date.now()).last;
  return lastRun ?? lastPassedOn(lists, ruleId, versions);
}

/** A workflow's state, as a row's mark draws it. */
const STATUS_MARK: Readonly<Record<RuleStatus, MarkTone>> = { on: 'ok', 'not-switched-on': 'warn', off: 'neutral' };

/**
 * A row's second line (the owner, 2026-11-14: rows "difficult to read"; board `workflows.html`): its channel and the
 * accounts it watches, by the names the person gave them. An account no list names is left out, never said by its id
 * (W1). Its sentence, its counts and the rest are its page's.
 */
export function watchedWords(document: Readonly<Record<string, unknown>> | null, lists: EventsLists): string {
  const channel = channelOf(document);
  const names = accountIdsOf(document)
    .map((id) => lists.names.get(id)?.alias ?? null)
    .filter((name): name is string => name !== null);
  return [channel === null ? null : productLabel(channel), names.length === 0 ? null : names.join(', ')]
    .filter((part): part is string => part !== null)
    .join(' · ');
}

/** How many of the last 7 days' matches had a problem; null where the event service doesn't count them. */
function problemsOf(versions: readonly RuleVersionView[] | null): number | null {
  const counts = versions === null ? null : weekCounts(versions);
  return counts === null ? null : counts.failed;
}

/**
 * One rule's card: the whole card opens its page beside the list, when its id is one the allow-list takes, marked while
 * it is open; its More menu, beside the card, holds what can be done to it (owner feedback 2026-10-30), and a stopped
 * workflow's fix stands under it.
 */
function RuleCard({
  rule,
  lists,
  nav,
  editor,
  current,
  onOpen,
}: {
  rule: RuleRow;
  lists: EventsLists;
  nav: EventsNav;
  editor: Editor;
  current: boolean;
  onOpen: () => void;
}) {
  const read = lists.versions.get(rule.id);
  const versions = readVersions(lists, rule.id);
  const latest = versions === null ? null : currentVersion(versions);
  const status = statusOf(rule.status, versions) ?? rule.status;
  // Stopped at the wall (WS22): what stopped it, and once its fix is made and it reads clear again, Back on.
  const { tenants, choose, openSection } = useTenantView();
  const navigate = useNavigate();
  const [fixed, setFixed] = useState(false);
  const running = versions?.find((each) => each.state === 'active') ?? null;
  const document = (running?.document ?? latest?.document ?? null) as JsonObject | null;
  const tenant = tenantOfAccountIds(accountIdsOf(document), tenants);
  const where = tenants.find((each) => each.word === tenant)?.label ?? '';
  const menu = useWorkflowMenu({
    ruleId: rule.id,
    status,
    versions,
    lists,
    nav,
    withEdit: editor !== 'none' && rule.openable,
    canDuplicate: editor === 'workflows' && rule.openable,
  });
  const stopsHere = rule.stopped !== null && !rule.stopped.waitsForAdoption;
  const problems = problemsOf(versions);
  // When it last did something: its newest run, else its newest delivery.
  const newest = lastActive(lists, rule.id, versions);
  const below = !(stopsHere || fixed || menu.problem !== null) ? null : (
    <>
      {rule.stopped === null ? (
        fixed ? (
          <p role="status" data-slot="rule-back-on" className="text-ok">
            {STOPPED_COPY.backOn}
          </p>
        ) : null
      ) : rule.stopped.waitsForAdoption ? null : (
        <StoppedLine
          stopped={rule.stopped}
          document={document}
          tenant={tenant}
          where={where}
          onFixed={() => {
            setFixed(true);
            void lists.reloadRules();
          }}
          onLinear={
            navigate === null
              ? undefined
              : () => {
                  // The workflow's own workspace, never the one last shown (owner, 2026-11-26).
                  if (tenant !== null) choose({ kind: 'one', word: tenant });
                  openSection({ kind: 'linear' });
                  navigate({ screen: 'workspace' });
                }
          }
          onOpen={
            editor === 'workflows' && rule.openable ? () => nav.edit({ kind: 'edit', ruleId: rule.id }) : undefined
          }
        />
      )}
      {menu.problem === null ? null : <Problem message={menu.problem} />}
    </>
  );
  return (
    <ListItem
      current={current}
      onOpen={onOpen}
      disabled={!rule.openable}
      data-rule={rule.id}
      aside={
        <>
          <RowMenu label={WORKFLOW_MENU_COPY.more(rule.id)} items={menu.items} />
          {menu.dialogs}
        </>
      }
      below={below}
    >
      <RowLines
        title={<UntrustedText text={rule.id} />}
        when={newest === null ? null : <Short at={newest} />}
        meta={
          read === undefined || read.state === 'loading' ? (
            rule.openable ? (
              <LoadingLine />
            ) : null
          ) : isSlow(read) ? (
            SLOW_TO_ANSWER
          ) : read.state === 'error' ? (
            <span className="text-danger">
              <UntrustedText text={read.message} />
            </span>
          ) : (
            <span data-slot="rule-facts">{watchedWords(document, lists)}</span>
          )
        }
        status={
          rule.stopped === null ? (
            <span data-slot="rule-status" data-status={status}>
              {status === 'not-switched-on' ? (
                // Where its approval is, is its hover, and said with the row to a screen reader (N13.3).
                <WithTip tip={NOT_SWITCHED_ON_TIP} focusable={false}>
                  <StatusMark tone="warn">{RULES_COPY.status[status]}</StatusMark>
                </WithTip>
              ) : status === 'on' && latest !== null && dryRunOnly(latest.document) ? (
                <StatusMark tone="accent">{RULES_COPY.dryRun}</StatusMark>
              ) : status === 'on' && (problems ?? 0) > 0 ? (
                <StatusMark tone="warn">{RULES_COPY.problems(problems ?? 0)}</StatusMark>
              ) : (
                <StatusMark tone={STATUS_MARK[status]}>{RULES_COPY.status[status]}</StatusMark>
              )}
            </span>
          ) : (
            <span data-slot="rule-status">
              {rule.stopped.waitsForAdoption ? (
                // What it waits for is its hover, and said with the row to a screen reader (N13.3).
                <WithTip tip={STOPPED_COPY.waiting} focusable={false}>
                  <StatusMark tone="neutral">{STOPPED_COPY.waitingChip}</StatusMark>
                </WithTip>
              ) : (
                <StatusMark tone="warn">{STOPPED_COPY.chip}</StatusMark>
              )}
            </span>
          )
        }
      />
    </ListItem>
  );
}

/**
 * The screen's own action, at the end of its title row (owner feedback 2026-10-30): New workflow…, or New rule… on an
 * event service before the designer; there while the list is, a workflow's page beside it too; nothing in the editor or
 * on a run's page.
 */
export function WorkflowsActions({
  lists,
  nav,
  discover,
  kept,
}: {
  lists: EventsLists;
  nav: EventsNav;
  /** Discover workflows: its icon before New, pressed while its pane is open (board `workflows-discover.html`). */
  discover?: DiscoverOpen | undefined;
  /** What Discover kept: with some, the list shows, so the title's row offers Discover and New. */
  kept?: KeptFindings | undefined;
}) {
  const editor = useEditor();
  const canDiscover = useCanDiscoverWorkflows() && editor === 'workflows';
  if (nav.editing !== null || nav.run !== null) return null;
  const { rules } = lists;
  const taken = new Set(rules.state === 'ready' ? rules.value.map((rule) => rule.id) : []);
  // No workflow at all, and nothing kept: the page's empty state offers the ways to make one, so the title's row offers
  // none.
  const none = rules.state === 'ready' && rules.value.length === 0 && (kept?.rows?.length ?? 0) === 0;
  // Show is in the row under the title, with find and sort (People's head, the owner 2026-11-23): here, only Discover and
  // New, so the title's row never wraps.
  // The board's + New: its name says it all (New workflow…). Not beside the page's error state either: Try again first.
  const unread = rules.state === 'error' && !isSlow(rules);
  const make =
    none || unread ? null : <MakeWorkflow nav={nav} editor={editor} taken={taken} name={NEW_WORKFLOW_NAME} iconOnly />;
  // With no workflow, the empty page offers Discover first; its icon stands here only while its pane is open.
  const discoverIcon =
    discover === undefined || !canDiscover || unread || (none && !discover.on) ? null : (
      <ListIconButton
        label={DISCOVER_WORKFLOWS_COPY.open}
        icon={DISCOVER_ICON}
        pressed={discover.on}
        onClick={discover.onToggle}
      />
    );
  return (
    <>
      {discoverIcon}
      {make}
    </>
  );
}

/** New, the title row's last (board `workflows.html`'s + New): the start page on the designer, else the rule editor. */
function MakeWorkflow({
  nav,
  editor,
  taken,
  from = 'words',
  label,
  name,
  variant,
  iconOnly = false,
}: {
  nav: EventsNav;
  editor: Editor;
  taken: ReadonlySet<string>;
  from?: 'words' | 'empty';
  label?: string | undefined;
  name?: string | undefined;
  variant?: 'primary' | 'secondary' | undefined;
  /** The head's: a + icon alone, as Discover's, named New workflow… on hover (the owner, 2026-11-23). */
  iconOnly?: boolean;
}) {
  if (editor === 'workflows')
    return (
      // New workflow… opens the start page, named when it is first saved (0.37 round 4 §1.1); an empty page's two ways
      // open it at Describe it, or at an empty canvas.
      <NewWorkflowButton
        label={label}
        name={name}
        variant={variant}
        icon={label === undefined || name !== undefined}
        iconOnly={iconOnly}
        onNew={(tenant) =>
          nav.edit({
            kind: 'new',
            ruleId: newWorkflowId(taken),
            from,
            unnamed: true,
            ...(tenant === undefined ? {} : { tenant }),
          })
        }
      />
    );
  if (editor === 'rules') return <NewRule taken={taken} onStart={(ruleId) => nav.edit({ kind: 'new', ruleId })} />;
  return null;
}

/** What It's the same dropped (board `describe-already.html`): the words, the workspace the draft was for, and when. */
interface Dropped {
  readonly words: string;
  readonly tenant: string | undefined;
  readonly at: number;
}

/**
 * "What you wrote was dropped." at the window's foot, with Undo for `UNDO_MS` (board `describe-already.html`
 * `same-done`), raised once for each drop.
 */
function DroppedUndo({ dropped, onUndo }: { dropped: Dropped | null; onUndo: (dropped: Dropped) => void }) {
  const toast = useToast();
  const undo = useRef(onUndo);
  undo.current = onUndo;
  const raised = useRef<number | null>(null);
  useEffect(() => {
    if (dropped === null || raised.current === dropped.at) return;
    raised.current = dropped.at;
    toast.add({
      title: ALREADY_COPY.dropped,
      tone: 'ok',
      timeout: UNDO_MS,
      actionProps: { children: ALREADY_COPY.undo, onClick: () => undo.current(dropped) },
    });
  }, [dropped, toast]);
  return null;
}

/**
 * The list of workflows, a column of its own with Show at its top, and beside it the workflow open, its parts' rail the
 * column after the list; the designer, the rule editor and a run's page take the page.
 */
export function RulesTab({
  lists,
  nav,
  onScreen,
  discover,
  kept,
}: {
  lists: EventsLists;
  nav: EventsNav;
  onScreen?: ((screen: Screen) => void) | undefined;
  /** Discover workflows' pane, beside the list in place of a workflow's page (design 2026-11-22). */
  discover?: DiscoverOpen | undefined;
  /** What Discover kept (kept findings design 2026-11-23): the screen reads it, so the title's row knows it too. */
  kept?: KeptFindings | undefined;
}) {
  const editor = useEditor();
  const canDiscover = useCanDiscoverWorkflows() && editor === 'workflows' && discover !== undefined;
  const discovering = canDiscover && discover?.on === true;
  const navigate = useNavigate();
  const { current } = useTenantView();
  const [retrying, setRetrying] = useState(false);
  // The row under the title (People's head, the owner 2026-11-23): find, Show and sort, kept while the screen is open.
  const [filter, setFilter] = useState<Filter>('all');
  const [words, setWords] = useState('');
  const [searching, setSearching] = useState(false);
  const [sort, setSort] = useState<WorkflowsSort>('latest');
  // A found one open beside the list, in place of a workflow's page; a workflow opened from anywhere takes its place.
  const [found, setFound] = useState<KeptRef | null>(null);
  // What It's the same dropped, for Undo at the window's foot.
  const [dropped, setDropped] = useState<Dropped | null>(null);
  const find = useFind(words, kept?.workspaces ?? [], kept?.supported === true);
  const ruleOpen = nav.rule;
  useEffect(() => {
    if (ruleOpen !== null) setFound(null);
  }, [ruleOpen]);
  const canEdit = editor !== 'none';
  const editing = nav.editing;
  // A run's page and the designer are workspaces: the window's full width below the app bar (0.37 §2, §3).
  if (nav.run !== null && editing === null)
    return <RunPage runId={nav.run} backLabel={nav.rule ?? RULES_COPY.allWorkflows} onBack={() => nav.openRun(null)} />;
  if (editing !== null && editor === 'workflows')
    return (
      // The designer folds the app's sidebar to icons: the canvas needs the width (0.37 round 3, the owner's second look).
      <Workspace kind="fill" rail>
        <Suspense fallback={<LoadingSections sections={2} />}>
          <WorkflowEditor
            key={`${editing.kind}:${editing.ruleId}`}
            target={editing}
            lists={lists}
            onClose={() => {
              nav.edit(null);
              if (editing.kind === 'edit') nav.openRule(editing.ruleId);
              // A save in the designer may have made a new workflow, or a kept finding into one: the list's readings
              // are the screen's, kept while the designer had the tab, so both are read again (owner, 2026-12-04).
              void lists.reloadRules();
              void kept?.reload();
            }}
            onApproved={(ruleId) => {
              nav.edit(null);
              nav.openRule(ruleId);
              void lists.reloadRules();
              void kept?.reload();
            }}
            onAlready={{
              // It's the same: nothing was saved, so the draft is only closed; its words wait for Undo.
              same: (id, words) => {
                nav.edit(null);
                nav.openRule(id);
                setDropped({ words, tenant: editing.kind === 'new' ? editing.tenant : undefined, at: Date.now() });
              },
              // Make a variation: a new, unsaved copy of it, Describe it open with the words to change it by.
              variation: (id, words) => {
                const names = new Set(lists.rules.state === 'ready' ? lists.rules.value.map((rule) => rule.id) : []);
                nav.edit({
                  kind: 'new',
                  ruleId: variationId(id, names),
                  from: { copy: id, change: words },
                  unnamed: true,
                  ...(editing.kind === 'new' && editing.tenant !== undefined ? { tenant: editing.tenant } : {}),
                });
              },
            }}
          />
        </Suspense>
      </Workspace>
    );
  if (editing !== null)
    return (
      <RuleEditor
        key={`${editing.kind}:${editing.ruleId}`}
        target={editing}
        lists={lists}
        onClose={() => {
          nav.edit(null);
          if (editing.kind === 'edit') nav.openRule(editing.ruleId);
        }}
        onApproved={(ruleId) => {
          nav.edit(null);
          nav.openRule(ruleId);
          void lists.reloadRules();
        }}
      />
    );
  const { rules } = lists;
  const ruleId = nav.rule;
  const taken = new Set(rules.state === 'ready' ? rules.value.map((rule) => rule.id) : []);
  const retry = async () => {
    setRetrying(true);
    try {
      await lists.reloadRules();
    } finally {
      setRetrying(false);
    }
  };
  // None at all, or none read: one state in the page (L6), no list column beside an empty page.
  const pageState =
    // A list slow to answer says so quietly in the list, and is read again (`ReadProblem`): no error page for it.
    ruleId !== null ? undefined : rules.state === 'error' && !isSlow(rules) ? (
      <PageError
        title={RULES_COPY.unreadable}
        reason={<UntrustedText text={rules.message} />}
        onRetry={() => void retry()}
        retrying={retrying}
        more={
          navigate === null ? null : (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => navigate({ screen: 'settings', section: 'event-service' })}
            >
              {RULES_COPY.eventService}
            </Button>
          )
        }
      />
    ) : rules.state === 'ready' && rules.value.length === 0 && (kept?.rows?.length ?? 0) === 0 ? (
      <PageEmpty
        icon={Workflow}
        title={current === null ? RULES_COPY.empty : <UntrustedText text={RULES_COPY.emptyIn(current.label)} />}
        actions={
          editor === 'workflows' ? (
            <>
              {/* Discover leads (board `workflows-discover.html#empty`), Describe it… and Start from scratch after it. */}
              {canDiscover ? (
                <Button size="sm" variant="primary" data-slot="discover-from" onClick={discover?.onOpen}>
                  {RULES_COPY.discoverFrom}
                </Button>
              ) : null}
              <MakeWorkflow
                nav={nav}
                editor={editor}
                taken={taken}
                label={RULES_COPY.describe}
                variant={canDiscover ? 'secondary' : 'primary'}
              />
              <MakeWorkflow
                nav={nav}
                editor={editor}
                taken={taken}
                from="empty"
                label={RULES_COPY.scratch}
                variant="secondary"
              />
            </>
          ) : (
            <MakeWorkflow nav={nav} editor={editor} taken={taken} />
          )
        }
      />
    ) : undefined;
  const keptRows = kept?.rows ?? [];
  const foundOnly = rules.state === 'ready' && rules.value.length === 0 && keptRows.length > 0;
  const openFound = (ref: KeptRef) => {
    discover?.onClose();
    nav.openRule(null);
    setFound(ref);
  };
  return (
    // Not useful's Removed and Undo stand at the window's foot, past the found one's page that closed (§6).
    <Toast.Provider>
      <ListDetail
        label={RULES_COPY.list}
        detail={
          discovering ? (
            <DiscoverWorkflows
              rules={rules.state === 'ready' ? rules.value : null}
              onClose={() => discover?.onClose()}
              onMake={(seed, workspace) =>
                nav.edit({
                  kind: 'new',
                  ruleId: newWorkflowId(taken),
                  from: { discover: seed },
                  unnamed: true,
                  tenant: workspace,
                })
              }
              onOpenWorkflow={(id) => {
                discover?.onClose();
                nav.openRule(id);
              }}
              onFindingsChanged={kept === undefined ? undefined : () => void kept.reload()}
            />
          ) : ruleId === null ? (
            found === null ? null : (
              <FoundPage
                key={`${found.workspace}/${found.id}`}
                found={found}
                row={keptRows.find((row) => row.workspace === found.workspace && row.id === found.id) ?? null}
                onShown={(ref) => kept?.clearMark(ref)}
                onRemoved={() => {
                  setFound(null);
                  void kept?.reload();
                }}
                onRestored={(ref) => {
                  void kept?.reload().then(() => openFound(ref));
                }}
                onMake={(seed, workspace) =>
                  nav.edit({
                    kind: 'new',
                    ruleId: newWorkflowId(taken),
                    from: { discover: seed },
                    unnamed: true,
                    tenant: workspace,
                  })
                }
              />
            )
          ) : (
            <DetailRails>
              <RuleDetail
                key={ruleId}
                id={ruleId}
                lists={lists}
                nav={nav}
                onScreen={onScreen}
                canDuplicate={editor === 'workflows'}
                {...(canEdit
                  ? {
                      onEdit: (options?: { step?: string; restore?: number }) =>
                        nav.edit({ kind: 'edit', ruleId, ...(editor === 'workflows' ? (options ?? {}) : {}) }),
                    }
                  : {})}
              />
            </DetailRails>
          )
        }
        placeholder={<NothingOpen title={foundOnly ? FOUND_COPY.chooseOne : RULES_COPY.nothingOpen} />}
        onBack={() => {
          discover?.onClose();
          nav.openRule(null);
          setFound(null);
        }}
        busy={rules.state === 'loading'}
        empty={pageState}
        header={
          rules.state !== 'ready' || (rules.value.length === 0 && keptRows.length === 0) ? undefined : (
            <WorkflowsControls
              rules={rules.value}
              lists={lists}
              kept={keptRows}
              findable={kept?.supported === true}
              find={find}
              filter={filter}
              onFilter={setFilter}
              words={words}
              onWords={setWords}
              searching={searching}
              onSearching={setSearching}
              sort={sort}
              onSort={setSort}
            />
          )
        }
      >
        {rules.state === 'loading' ? (
          <RowsSkeleton rows={6} />
        ) : rules.state === 'error' ? (
          <ReadProblem value={rules} />
        ) : (
          <RuleCards
            rules={rules.value}
            lists={lists}
            nav={nav}
            editor={editor}
            kept={keptRows}
            findable={kept?.supported === true}
            find={find}
            filter={filter}
            words={words}
            sort={sort}
            current={discovering || found !== null ? null : nav.rule}
            currentFound={discovering || nav.rule !== null ? null : found}
            onOpen={(id) => {
              discover?.onClose();
              setFound(null);
              nav.openRule(id);
            }}
            onOpenFound={openFound}
          />
        )}
      </ListDetail>
      {/* A hairline all round, never a stripe down its left edge (the hard rule). */}
      <DroppedUndo
        dropped={dropped}
        onUndo={(back) => {
          // Back to Describe it, the words in its box, as they were before It's the same.
          setDropped(null);
          nav.edit({
            kind: 'new',
            ruleId: newWorkflowId(taken),
            from: 'words',
            unnamed: true,
            typed: back.words,
            ...(back.tenant === undefined ? {} : { tenant: back.tenant }),
          });
        }}
      />
      <Toast.Viewport toastClassName="border-l border-l-border" />
    </Toast.Provider>
  );
}

/** What find answered for the words now typed, or the one before while it waits; null where it matches by name. */
function answerOf(find: FindState): FindAnswer | null {
  return find.state === 'ready' ? find.answer : find.state === 'waiting' ? find.before : null;
}

/**
 * What find leaves (kept findings design §7, §11): with no words, everything; with an answer from the event service, what
 * it matched, closest first; where it couldn't be asked or hasn't answered yet, workflows whose name holds the words and
 * found ones whose title does.
 */
function finder(find: FindState, words: string) {
  const wanted = words.trim();
  const answer = wanted === '' ? null : answerOf(find);
  const ruleAt = (id: string) => answer?.workflows.indexOf(id) ?? -1;
  const keptAt = (row: KeptRow) =>
    answer?.findings.findIndex((each) => each.workspace === row.workspace && each.id === row.id) ?? -1;
  return {
    searching: wanted !== '',
    answer,
    rule: (id: string) => wanted === '' || (answer === null ? nameHolds(id, words) : ruleAt(id) >= 0),
    kept: (row: KeptRow) =>
      wanted === '' || (answer === null ? nameHolds(plainOf(row.title), words) : keptAt(row) >= 0),
    ruleAt,
    keptAt,
  };
}

type Finder = ReturnType<typeof finder>;

/** The workflows in view, each with where it stands, and whether some are still being placed in the workspace. */
function useRuleStatuses(rules: readonly RuleRow[], lists: EventsLists, matches: Finder) {
  const { view, showsAccount } = useTenantView();
  // In one workspace, a workflow whose versions are still read may be its own: until all are, nothing says none, nor
  // counts what is known so far as if it were all.
  const placing =
    view.kind === 'one' &&
    rules.some((rule) => {
      const read = lists.versions.get(rule.id);
      return rule.openable && (read === undefined || read.state === 'loading');
    });
  const statuses = rules
    // A workflow shows under the workspace of its trigger accounts: one not read yet, or naming none, only in All.
    .filter((rule) => {
      const versions = readVersions(lists, rule.id);
      return workflowInView(versions === null ? null : (currentVersion(versions)?.document ?? null), showsAccount);
    })
    // Find's words narrow it, so that Show's counts and the rows agree.
    .filter((rule) => matches.rule(rule.id))
    .map((rule) => ({
      rule,
      status: statusOf(rule.status, readVersions(lists, rule.id)) ?? rule.status,
    }));
  const fits = (each: Filter, { rule, status }: (typeof statuses)[number]) =>
    each === 'all' || (each === 'stopped' ? rule.stopped !== null : each === 'found' ? false : status === each);
  const count = (each: Filter) => statuses.filter((entry) => fits(each, entry)).length;
  return { placing, statuses, fits, count };
}

/** A choice's words: All, where they stand, Stopped, or Found by Discover. */
function filterWords(each: Filter): string {
  return each === 'all'
    ? RULES_COPY.all
    : each === 'stopped'
      ? STOPPED_COPY.filter
      : each === 'found'
        ? FOUND_COPY.group
        : RULES_COPY.status[each];
}

/**
 * The row under the list's title, as People's (the owner, 2026-11-23: "exactly like the people's header"): find, then
 * Show filling the row with its count, then sort; while find is open it covers the row alone (L2).
 */
function WorkflowsControls({
  rules,
  lists,
  kept,
  findable,
  find,
  filter,
  onFilter,
  words,
  onWords,
  searching,
  onSearching,
  sort,
  onSort,
}: {
  rules: readonly RuleRow[];
  lists: EventsLists;
  kept: readonly KeptRow[];
  /** The event service answers find, over workflows and found ones. */
  findable: boolean;
  find: FindState;
  filter: Filter;
  onFilter: (filter: Filter) => void;
  words: string;
  onWords: (words: string) => void;
  searching: boolean;
  onSearching: (open: boolean) => void;
  sort: WorkflowsSort;
  onSort: (sort: WorkflowsSort) => void;
}) {
  const label = findable ? FOUND_COPY.findLabel : RULES_COPY.find;
  return (
    <ListControls
      searching={searching}
      search={
        <ListSearch
          label={label}
          placeholder={RULES_COPY.findHint}
          value={words}
          onValueChange={onWords}
          open={searching}
          onOpenChange={onSearching}
        />
      }
    >
      <WorkflowsShow
        rules={rules}
        lists={lists}
        kept={kept}
        find={find}
        filter={filter}
        onFilter={onFilter}
        words={words}
      />
      <MenuButton
        icon={ArrowUpDown}
        ariaLabel={RULES_COPY.sort}
        align="end"
        groups={[{ items: SORTS.map((each) => ({ id: each, label: RULES_COPY.sorts[each], checked: sort === each })) }]}
        onPick={(id) => onSort(SORTS.find((each) => each === id) ?? 'latest')}
      />
    </ListControls>
  );
}

/** Whether a name holds find's words: any case, a dash or an underscore read as a space. */
function nameHolds(id: string, words: string): boolean {
  const plain = (text: string) =>
    text
      .toLowerCase()
      .replace(/[-_\s]+/gu, ' ')
      .trim();
  const wanted = plain(words);
  return wanted === '' || plain(id).includes(wanted);
}

/** The workflows in sort's order: the one that did something last first, those that never did after them; or by name. */
function sortRows<Row extends { readonly rule: RuleRow }>(
  rows: readonly Row[],
  sort: WorkflowsSort,
  lists: EventsLists,
): readonly Row[] {
  const byName = (a: Row, b: Row) => a.rule.id.localeCompare(b.rule.id);
  if (sort === 'name') return [...rows].sort(byName);
  const at = new Map(
    rows.map((row) => [row.rule.id, lastActive(lists, row.rule.id, readVersions(lists, row.rule.id))]),
  );
  return [...rows].sort((a, b) => (at.get(b.rule.id) ?? -1) - (at.get(a.rule.id) ?? -1) || byName(a, b));
}

/** A found one's title as Name, A to Z reads it: its words, past any quote or mark it opens with. */
function titleKey(row: KeptRow): string {
  return plainOf(row.title)
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .toLowerCase();
}

/** What Discover kept, in sort's order (§11): the one found last first, ties by its newest message; or by title. */
function sortKept(rows: readonly KeptRow[], sort: WorkflowsSort): readonly KeptRow[] {
  if (sort === 'name') return [...rows].sort((a, b) => titleKey(a).localeCompare(titleKey(b)));
  const time = (at: string | null) => (at === null ? -1 : Date.parse(at) || -1);
  return [...rows].sort((a, b) => time(b.foundAt) - time(a.foundAt) || time(b.last) - time(a.last));
}

/**
 * Show, in the row under the title (L2, board `workflows-kept-findings.html` `show`): one menu labelled by its choice and
 * how many it shows — All, On, Not switched on, Off, Stopped while one is, each with its count, the rows its choice shows
 * (W4) — and, under a line, Found by Discover. A choice with nothing in it is left out; All always stays. While a
 * workspace's workflows are still being placed, no count is said.
 */
function WorkflowsShow({
  rules,
  lists,
  kept,
  find,
  filter,
  onFilter,
  words,
}: {
  rules: readonly RuleRow[];
  lists: EventsLists;
  kept: readonly KeptRow[];
  find: FindState;
  filter: Filter;
  onFilter: (filter: Filter) => void;
  words: string;
}) {
  const matches = finder(find, words);
  const { placing, count: ruleCount } = useRuleStatuses(rules, lists, matches);
  const found = kept.filter(matches.kept).length;
  const count = (each: Filter) =>
    each === 'found' ? found : each === 'all' ? ruleCount('all') + found : ruleCount(each);
  // Stopped is offered while one is (WS22), as the board's tab is.
  const offered: readonly Filter[] =
    ruleCount('stopped') > 0 || filter === 'stopped' ? [...FILTERS, 'stopped'] : FILTERS;
  const filters = offered.filter((each) => each === 'all' || each === filter || placing || count(each) > 0);
  const groups: MenuGroup[] = [
    {
      items: filters.map((each) => ({
        id: each,
        label: filterWords(each),
        count: placing ? undefined : count(each),
        warn: (each === 'not-switched-on' || each === 'stopped') && count(each) > 0,
        checked: filter === each,
      })),
    },
    ...(found > 0 || filter === 'found'
      ? [{ items: [{ id: 'found', label: FOUND_COPY.group, count: found, checked: filter === 'found' }] }]
      : []),
  ];
  const chosen = filterWords(filter);
  return (
    // It fills the row between find and sort, as People's where-and-show menu does.
    <span data-slot="workflows-show" className="flex min-w-0 flex-1">
      <MenuButton
        fill
        label={chosen}
        count={placing && filter !== 'found' ? undefined : count(filter)}
        ariaLabel={RULES_COPY.showLabel(chosen)}
        groups={groups}
        onPick={(id) => onFilter(id as Filter)}
      />
    </span>
  );
}

/**
 * The list: the workflows Show and find leave, then Found by Discover under them (§11). With find's words, each group is
 * closest first and the workflows have a heading of their own; without the local model, one quiet line says find
 * matched words only (§7).
 */
function RuleCards({
  rules,
  lists,
  nav,
  editor,
  kept,
  findable,
  find,
  filter,
  words,
  sort,
  current,
  currentFound,
  onOpen,
  onOpenFound,
}: {
  rules: readonly RuleRow[];
  lists: EventsLists;
  nav: EventsNav;
  editor: Editor;
  kept: readonly KeptRow[];
  findable: boolean;
  find: FindState;
  filter: Filter;
  /** Find's words. */
  words: string;
  sort: WorkflowsSort;
  /** The workflow whose page is open beside the list: none while Discover workflows or a found one is. */
  current: string | null;
  /** The found one open beside the list. */
  currentFound: KeptRef | null;
  onOpen: (ruleId: string) => void;
  onOpenFound: (ref: KeptRef) => void;
}) {
  const matches = finder(find, words);
  const { placing, statuses, fits } = useRuleStatuses(rules, lists, matches);
  const byFind = matches.answer !== null;
  const shown =
    filter === 'found'
      ? []
      : byFind
        ? [...statuses.filter((entry) => fits(filter, entry))].sort(
            (a, b) => matches.ruleAt(a.rule.id) - matches.ruleAt(b.rule.id),
          )
        : sortRows(
            statuses.filter((entry) => fits(filter, entry)),
            sort,
            lists,
          );
  const foundRows =
    filter === 'all' || filter === 'found'
      ? byFind
        ? kept.filter(matches.kept).sort((a, b) => matches.keptAt(a) - matches.keptAt(b))
        : sortKept(kept.filter(matches.kept), sort)
      : [];
  const note = matches.searching && matches.answer?.mode === 'words' ? matches.answer.note : null;
  const wanted = words.trim();
  return (
    <>
      {note === null ? null : (
        <p
          role="status"
          data-slot="find-words-only"
          className="m-0 px-(--cue-space-3) pt-(--cue-space-2) text-(length:--cue-text-label) text-fg-subtle"
        >
          {FOUND_COPY.wordsOnly[note]}
        </p>
      )}
      {shown.length === 0 && placing ? (
        <LoadingRows />
      ) : shown.length === 0 && foundRows.length === 0 ? (
        <p className="m-0 px-(--cue-space-3) py-(--cue-space-2) text-(length:--cue-text-ui) text-fg-muted">
          {wanted === '' ? RULES_COPY.noneHere : findable ? FOUND_COPY.noneMatch(wanted) : RULES_COPY.noneMatch(wanted)}
        </p>
      ) : shown.length === 0 ? null : (
        <div data-slot="workflows-group" className="flex min-w-0 flex-col">
          {byFind && foundRows.length > 0 ? (
            <h2
              data-slot="workflows-group-head"
              className="m-0 flex min-w-0 items-center gap-(--cue-space-2) px-(--cue-space-3) pt-(--cue-space-2) pb-(--cue-space-1) font-medium text-(length:--cue-text-label) text-fg-subtle"
            >
              <span>{FOUND_COPY.workflows}</span>
              <span className="font-normal tabular-nums">{shown.length}</span>
            </h2>
          ) : null}
          <ListItems label={RULES_COPY.list}>
            {shown.map(({ rule }) => (
              <RuleCard
                key={rule.id}
                rule={rule}
                lists={lists}
                nav={nav}
                editor={editor}
                current={rule.id === current}
                onOpen={() => onOpen(rule.id)}
              />
            ))}
          </ListItems>
        </div>
      )}
      {shown.length > 0 && placing ? <LoadingRows rows={1} /> : null}
      <FoundRows rows={foundRows} current={currentFound} onOpen={onOpenFound} apart={shown.length > 0} />
    </>
  );
}
