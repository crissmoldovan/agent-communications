/**
 * A workflow's More menu (owner feedback 2026-10-30): what can be done to one workflow, from its row in the list and from
 * its own page — Edit…, Duplicate…, Turn off…, Turn on… and Remove… — each asked before it happens.
 *
 * - **Turn off…** and **Remove…** are tightenings the app applies itself (DA10), once their dialog is answered. Remove
 *   also deletes the workflow's test cases, and the workflow leaves the list; its versions stay, for its runs and
 *   deliveries.
 * - **Turn on…** is the person's approval, never the app's: it prepares the switch-on of the latest version and opens the
 *   same review an edit's approval opens (`RuleReview`), where they type the workflow's name. A workflow never switched
 *   on has the same as its page's primary action, Review and switch on… (`switchOn`), rather than a menu item.
 * - **Duplicate…** names the copy, then opens the designer on it (`DuplicateWorkflow`).
 * - **Copy to another workspace…** opens the designer on an unsaved draft for that workspace (`CopyWorkflow`, WS23). A
 *   workflow never moves, so there is no Move here: the first one runs on until the person removes it.
 */
import { AlertDialog } from '@cueplusplus/ui';
import { lazy, type ReactNode, Suspense, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import { type RowMenuItem, SEPARATOR } from '../../components/RowMenu.tsx';
import { Workspace } from '../../components/Workspace.tsx';
import { COPY } from '../../copy.ts';
import type { RuleStatus, RuleVersionView } from '../../events-rules.ts';
import { type Call, errorMessage } from '../../ipc.ts';
import { prepareReview } from '../../workflows/save.ts';
import type { EventsLists, EventsNav } from '../events/lists.ts';
import type { PreparedReview } from '../events/RuleReview.tsx';
import { COPY_WORKFLOW_COPY, CopyWorkflow, workspaceOfAccounts } from '../tenant/CopyWorkflow.tsx';
import { useTenantView } from '../tenant/TenantProvider.tsx';
import { copyName, DuplicateWorkflow } from './NewWorkflow.tsx';

/** The review draws the workflow on React Flow: it loads with the designer's code, only when it is opened. */
const ReviewPage = lazy(() => import('./Review.tsx').then((module) => ({ default: module.ReviewPage })));

export const WORKFLOW_MENU_COPY = {
  more: (id: string) => `More for ${id}`,
  edit: 'Edit…',
  duplicate: 'Duplicate…',
  turnOff: 'Turn off…',
  turnOn: 'Turn on…',
  remove: 'Remove…',
  turnOffTitle: (id: string) => `Turn off ${id}?`,
  turnOffBody:
    'It stops at once, and anything it had waiting to be passed on is cancelled. It stays in the list as off; turning it back on needs your approval.',
  turnOffAction: 'Turn off',
  removeTitle: (id: string) => `Remove ${id}?`,
  removeBody:
    'It stops at once, anything it had waiting to be passed on is cancelled, and its test cases are deleted. It leaves the list. What it already did stays in Messages and Deliveries.',
  removeAction: 'Remove',
  unreadable: 'That answer could not be read.',
} as const;

export interface WorkflowMenu {
  items: (RowMenuItem | typeof SEPARATOR)[];
  /** The dialogs the items open: render them beside the menu. */
  dialogs: ReactNode;
  /** What the last change came to when it failed. */
  problem: string | null;
  /**
   * Review and switch on…, for a workflow never switched on: its latest version's switch-on prepared, and the review
   * opened, as Turn on… does for one turned off. Null for any other workflow.
   */
  switchOn: (() => void) | null;
  /** Whether a change of the menu's is running. */
  busy: boolean;
}

/** The trigger accounts of a workflow's latest version, read as any JSON: none when it says none. */
function accountsOfLatest(versions: readonly RuleVersionView[] | null): readonly string[] {
  const latest = versions?.reduce<RuleVersionView | null>(
    (best, each) => (best === null || each.version > best.version ? each : best),
    null,
  );
  const source = (latest?.document as { source?: { accountIds?: unknown } } | null | undefined)?.source;
  return Array.isArray(source?.accountIds)
    ? source.accountIds.filter((id): id is string => typeof id === 'string')
    : [];
}

export function useWorkflowMenu({
  ruleId,
  status,
  versions,
  lists,
  nav,
  withEdit,
  canDuplicate,
  onRemoved,
}: {
  ruleId: string;
  status: RuleStatus | null;
  versions: readonly RuleVersionView[] | null;
  lists: EventsLists;
  nav: EventsNav;
  /** Edit… in the menu: in a list row; a workflow's page has its own Edit… button. */
  withEdit: boolean;
  /** Duplicate…, where the event service has the designer. */
  canDuplicate: boolean;
  /** After Remove…: a workflow's page goes back to the list. */
  onRemoved?: (() => void) | undefined;
}): WorkflowMenu {
  const bridge = useBridge();
  const [confirm, setConfirm] = useState<'off' | 'remove' | null>(null);
  const [review, setReview] = useState<PreparedReview | null>(null);
  const [duplicating, setDuplicating] = useState<string | null>(null);
  const [copying, setCopying] = useState<string | null>(null);
  const { tenants } = useTenantView();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const C = WORKFLOW_MENU_COPY;

  const apply = async (call: Call, after?: () => void) => {
    setBusy(true);
    setProblem(null);
    try {
      const result = await bridge.cli(call);
      if (result.status === 'ok') {
        after?.();
        await lists.reloadRules();
      } else setProblem(result.status === 'failed' ? result.message : C.unreadable);
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const latest = versions === null || versions.length === 0 ? null : Math.max(...versions.map((each) => each.version));
  const turnOn = async () => {
    if (latest === null) return;
    setBusy(true);
    setProblem(null);
    try {
      const prepared = await prepareReview(bridge, ruleId, latest);
      if (prepared.ok)
        setReview({
          ruleId,
          version: latest,
          approvalId: prepared.approvalId,
          digest: prepared.digest,
          rule: prepared.rule,
          sessions: prepared.sessions,
          running: null,
          // What its test cases come to on this version, as the editor's review says it (board `workflow-review.html`).
          // It reads the flow, so it loads with the designer's code, lazily, as the review itself does.
          cases: await import('./test/review-line.ts').then(({ casesLine }) =>
            casesLine(bridge, ruleId, prepared.rule),
          ),
        });
      else setProblem(prepared.problem);
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  const approved = () => {
    setReview(null);
    void lists.reloadRules();
  };

  const taken = new Set(lists.rules.state === 'ready' ? lists.rules.value.map((rule) => rule.id) : []);
  const items: (RowMenuItem | typeof SEPARATOR)[] = [
    ...(withEdit && versions !== null ? [{ label: C.edit, onSelect: () => nav.edit({ kind: 'edit', ruleId }) }] : []),
    ...(canDuplicate ? [{ label: C.duplicate, onSelect: () => setDuplicating(ruleId) }] : []),
    ...(canDuplicate && tenants.length > 1
      ? [{ label: COPY_WORKFLOW_COPY.menu, onSelect: () => setCopying(ruleId) }]
      : []),
    SEPARATOR,
    ...(status === 'on' ? [{ label: C.turnOff, disabled: busy, onSelect: () => setConfirm('off') }] : []),
    ...(status === 'off' && latest !== null
      ? [{ label: C.turnOn, disabled: busy, onSelect: () => void turnOn() }]
      : []),
    SEPARATOR,
    { label: C.remove, danger: true, disabled: busy, onSelect: () => setConfirm('remove') },
  ];

  const dialogs = (
    <>
      <AlertDialog.Root open={confirm !== null} onOpenChange={(next) => (next ? undefined : setConfirm(null))}>
        <AlertDialog.Content>
          <AlertDialog.Title>{confirm === 'remove' ? C.removeTitle(ruleId) : C.turnOffTitle(ruleId)}</AlertDialog.Title>
          <AlertDialog.Description>{confirm === 'remove' ? C.removeBody : C.turnOffBody}</AlertDialog.Description>
          <AlertDialog.Footer>
            <AlertDialog.Cancel>{COPY.cancel}</AlertDialog.Cancel>
            <AlertDialog.Action
              tone="danger"
              onClick={() =>
                void (confirm === 'remove'
                  ? apply({ kind: 'eventsRuleRemove', ruleId }, onRemoved)
                  : apply({ kind: 'eventsRuleDisable', ruleId }))
              }
            >
              {confirm === 'remove' ? C.removeAction : C.turnOffAction}
            </AlertDialog.Action>
          </AlertDialog.Footer>
        </AlertDialog.Content>
      </AlertDialog.Root>
      {review === null ? null : (
        // Review and switch on… and Turn on… open the review in the editor's frame (L7), over the screen.
        <Workspace kind="fill" rail>
          <Suspense fallback={null}>
            <ReviewPage
              review={review}
              names={lists.names}
              onApproved={approved}
              onDone={approved}
              onClosed={(revokeProblem) => {
                setReview(null);
                setProblem(revokeProblem);
              }}
              // "Add one ›": the editor, its test cases open beside the canvas.
              onAddCase={() => nav.edit({ kind: 'edit', ruleId, open: 'test' })}
            />
          </Suspense>
        </Workspace>
      )}
      {canDuplicate ? (
        <DuplicateWorkflow
          source={duplicating}
          taken={taken}
          onClose={() => setDuplicating(null)}
          onStart={(id, from) => nav.edit({ kind: 'new', ruleId: id, from })}
        />
      ) : null}
      {canDuplicate ? (
        <CopyWorkflow
          source={copying}
          from={workspaceOfAccounts(tenants, accountsOfLatest(versions))}
          tenants={tenants}
          onClose={() => setCopying(null)}
          onDraft={(word) =>
            nav.edit({
              kind: 'new',
              ruleId: copyName(ruleId, taken),
              from: { copy: ruleId, tenant: word },
              unnamed: true,
            })
          }
        />
      ) : null}
    </>
  );
  const switchOn = status === 'not-switched-on' && latest !== null ? () => void turnOn() : null;
  return { items, dialogs, problem, switchOn, busy };
}
