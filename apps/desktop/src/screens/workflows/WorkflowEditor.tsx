/**
 * A workflow in the designer (workflows design §11.2–§11.3, the approved prototype's WorkflowDesigner): Events →
 * Workflows opens it in place of the rule editor once the event service has workflows (0.36.0). It holds one thing,
 * the canonical workflow document, and draws it; every change is a pure function of it. A straight line is drawn as the
 * graph it already is and written as a flow only when a change needs one, so opening one and leaving it untouched makes
 * no call at all, and Save stays off.
 *
 * Save draft stores what the workflow needs — each changed or new target as a version of its own, then the workflow's
 * next version — and Review and approve… prepares that version's activation and shows its own preview (`RuleReview`).
 * Nothing switches on until the person approves it there; the version that runs keeps running until then.
 *
 * Describe it… (0.36.0 §11.4) drafts the workflow from the person's words into the same document, as any edit: open at
 * once for a new workflow started from their own words, and saved nowhere until they save it. A new workflow opens on
 * Describe it's start page (0.37 round 4, design 2026-10-30 §1.1) with no name: its name is asked at its first save
 * (`NameDialog`), offered as the draft calls itself, and the workflow is stored under it. A test case — kept from
 * its questions (0.37 round 3 §1.8), or made in the Test panel (§2.5) — is added to a saved workflow at once, and held
 * for a new one until its first save stores it (`useCases`). Review and approve… runs the cases on the version it
 * prepares, and the review says how many pass (§2.5).
 *
 * Its frame (the 0.37 layout §3) is the window's below the app bar (`Workspace`, placed by the Workflows tab): a
 * toolbar with every control, then the palette, the canvas and the properties, each scrolling on its own.
 *
 * Whether Claude Stream is off is read once, from `integration show agent-sessions` (design
 * 2026-11-19-no-claude-stream-for-now §4): while it is, a step that needs it is marked, which keeps the workflow from
 * Review and approve… but not from Save draft. Native sessions (design 2026-11-21) left only a delivery to a session
 * found by its folder needing it. A version the event service refuses for a native session's reason (§7.10) opens the
 * review with the refusal and its fix in place of Approve (§9.2, `#approve-refused`).
 */
import { Button, Spinner } from '@cueplusplus/ui';
import { useCallback, useMemo, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import { InfoPopover } from '../../components/InfoPopover.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { useAppData } from '../../data.tsx';
import { accountIdsOf, currentVersion, type RuleVersionView } from '../../events-rules.ts';
import { supports } from '../../gates.ts';
import { useCall } from '../../hooks/use-call.ts';
import { readAgentSessions, readLinear } from '../../integrations.ts';
import { type Bridge, type Call, errorMessage } from '../../ipc.ts';
import { useNavigate } from '../../navigation.tsx';
import { readJudgeShow, readListedJudges } from '../../providers.ts';
import { blocking, draftChecks } from '../../rule-editor/checks.ts';
import { REVIEW_COPY } from '../../rule-editor/copy.ts';
import {
  canonical,
  copyOf,
  isObject,
  type JsonObject,
  newRule,
  nextVersion,
  setJudge,
} from '../../rule-editor/model.ts';
import { knownTargets, readTargetVersions } from '../../rule-editor/submit.ts';
import { tenantOfAccountIds } from '../../tenants.ts';
import { designerChecks } from '../../workflows/checks.ts';
import type { DiscoverSeedV1 } from '../../workflows/discover-writeup-types.ts';
import { copyForTenant, FLOW_LIMIT_DEFAULTS, isEventSegment } from '../../workflows/flow.ts';
import { useDocumentHistory } from '../../workflows/history.ts';
import { type NativeRefusal, nativeRefusalOf } from '../../workflows/native-refusals.ts';
import { prepareReview, saveWorkflow } from '../../workflows/save.ts';
import { readCheck } from '../../workflows/types.ts';
import { stepName } from '../../workflows/wall-fixes.ts';
import type { EventsLists } from '../events/lists.ts';
import { Problem } from '../events/parts.tsx';
import type { EditTarget } from '../events/RuleEditor.tsx';
import type { PreparedReview } from '../events/RuleReview.tsx';
import type { JudgeChoice, VisualContext } from '../events/RuleVisual.tsx';
import { COPY_WORKFLOW_COPY, leftOutWords } from '../tenant/CopyWorkflow.tsx';
import { useTenantView } from '../tenant/TenantProvider.tsx';
import { haveWorkflows } from './conversation/already.ts';
import { ALREADY_COPY } from './conversation/copy.ts';
import type { DesignerContext } from './Designer.tsx';
import { useConnectLinearHere } from './LinearConnectHere.tsx';
import { LinearReadsProvider, useLinearReadsStore } from './linear-reads.tsx';
import { NameDialog } from './NewWorkflow.tsx';
import { RefusedDialog, type WallProblem, wallProblemsOf } from './Refused.tsx';
import { RefusedReviewPage, ReviewPage, type ShownReview } from './Review.tsx';
import { useDiscoverExamples, useFindingMade, useMadeFinding } from './test/discover-examples.ts';
import { casesLine } from './test/review-line.ts';
import { useCases } from './test/use-cases.ts';
import { type EditorProblem, Views } from './Views.tsx';

export const WORKFLOW_EDITOR_COPY = {
  allWorkflows: 'All workflows',
  /** A new workflow not named yet (round 4 §1.1). */
  unnamedTitle: 'New workflow',
  newTitle: (id: string) => `New workflow ${id}`,
  editTitle: (id: string) => `Edit ${id}`,
  draft: (version: number) => `Version ${version}, a draft`,
  saved: (version: number) => `Version ${version}, saved`,
  isOn: (version: number) => `version ${version} is on`,
  /** The status bar's words: what a save makes. That nothing runs until it is approved is the editor's help's. */
  footer: (version: number) => `Saves as version ${version}`,
  savedLine: (version: number) => `Saved as version ${version}. Nothing runs until you approve it.`,
  saving: 'Saving…',
  saveDraft: 'Save draft',
  review: 'Review and approve…',
  cancel: 'Cancel',
  fixFirst: (count: number) =>
    count === 1 ? 'One thing to fix before it can be saved.' : `${count} things to fix before it can be saved.`,
  casesNotKept: (count: number, why: string) =>
    count === 1
      ? `Saved, but 1 test case from Describe it could not be kept: ${why}`
      : `Saved, but ${count} test cases from Describe it could not be kept: ${why}`,
} as const;

const TARGETS: Call = { kind: 'eventsTargetsList' };
const JUDGES: Call = { kind: 'judgesList' };
const LINEAR: Call = { kind: 'integrationShow', integration: 'linear' };
const AGENT_SESSIONS: Call = { kind: 'integrationShow', integration: 'agent-sessions' };

/** A judge version's key, `<id>@<version>`, as the pickers name it. */
const judgeKey = (judge: { judgeId: string; version: number }) => `${judge.judgeId}@${judge.version}`;

/** Every workflow document the app read, newest last: where a stored target's exact copy is found. */
function documentsOf(lists: EventsLists): JsonObject[] {
  return [...lists.versions.values()].flatMap((read) =>
    read.state === 'ready'
      ? read.value.flatMap((version) => (isObject(version.document) ? [version.document as JsonObject] : []))
      : [],
  );
}

/** A workflow with no steps yet: what an empty canvas starts from. */
function emptyWorkflow(ruleId: string, account: { id: string; channel: string } | null): JsonObject {
  return {
    ...newRule(ruleId, account),
    targets: [],
    flow: { flowVersion: 1, start: '', steps: {}, limits: { ...FLOW_LIMIT_DEFAULTS } },
  };
}

/** A copy of another workflow's current version, as version 1 of `ruleId`; its events named after its new id. */
function copyWorkflow(ruleId: string, source: JsonObject): JsonObject {
  return named({ ...copyOf(source), version: 1 }, ruleId);
}

/** `document` under the name `ruleId`, its events named after it too. */
function named(document: JsonObject, ruleId: string): JsonObject {
  const next: JsonObject = { ...document, ruleId };
  if (isObject(next.flow) && isObject(next.flow.events) && isEventSegment(ruleId))
    next.flow = { ...next.flow, events: { ...next.flow.events, workflow: ruleId } };
  return next;
}

/** What the editor opens on: the next version of the workflow, an empty canvas, a copy, or a new straight line. */
export function startDocument(
  target: EditTarget,
  versions: readonly RuleVersionView[] | null,
  lists: EventsLists,
  /** The accounts of the workspace a new workflow is for, when it says: it starts on one of them (WS13). */
  accountsHere?: ReadonlySet<string> | null,
): JsonObject {
  if (target.kind === 'edit' && versions !== null) {
    const latest = Math.max(0, ...versions.map((each) => each.version));
    // An older version restored as a draft (L7): its document, as the next version.
    const restored =
      target.restore === undefined ? null : versions.find((each) => each.version === target.restore)?.document;
    if (restored != null) return nextVersion(restored as JsonObject, latest);
    const current = currentVersion(versions);
    if (current?.document != null) return nextVersion(current.document as JsonObject, latest);
  }
  const known = [...lists.names.entries()].filter(([id]) => accountsHere == null || accountsHere.has(id));
  const first = known.find(([, name]) => name.channel === 'gmail') ?? known[0];
  const account = first === undefined ? null : { id: first[0], channel: first[1].channel };
  if (target.kind === 'new' && typeof target.from === 'object' && 'copy' in target.from) {
    const read = lists.versions.get(target.from.copy);
    const current = read?.state === 'ready' ? currentVersion(read.value) : null;
    if (isObject(current?.document))
      return target.from.tenant === undefined
        ? copyWorkflow(target.ruleId, current.document as JsonObject)
        : (copyForTenant(current.document as never, target.ruleId).draft as JsonObject);
  }
  if (target.kind === 'new' && target.from !== undefined) return emptyWorkflow(target.ruleId, account);
  return newRule(target.ruleId, account);
}

/**
 * The wall's reasons for a draft, from the person's own `workflow check` (WS20): none when it crosses nothing, or when the
 * check can't be read, and then the event service's own refusal at approval says why.
 */
async function wallReasons(bridge: Pick<Bridge, 'cli'>, document: JsonObject): Promise<WallProblem[]> {
  try {
    const checked = await bridge.cli({ kind: 'eventsRuleCheck', document });
    return checked.status === 'ok' ? wallProblemsOf(readCheck(checked.data)) : [];
  } catch {
    return [];
  }
}

export function WorkflowEditor({
  target,
  lists,
  onClose,
  onApproved,
  onAlready,
}: {
  target: EditTarget;
  lists: EventsLists;
  onClose: () => void;
  onApproved: (ruleId: string, version: number) => void;
  /**
   * What Is it the same? leaves the start page for (board `describe-already.html`): It's the same, which drops the words
   * and opens the workflow, and Make a variation, a copy of it with the words to change it by. Without it, the start
   * page offers no workflow the person has.
   */
  onAlready?: { same: (id: string, words: string) => void; variation: (id: string, words: string) => void };
}) {
  const bridge = useBridge();
  const { installation, eventsVersion } = useAppData();
  const home = installation.state === 'ready' ? (installation.value.home ?? null) : null;
  const versions = useMemo(() => {
    const read = lists.versions.get(target.ruleId);
    return read?.state === 'ready' ? read.value : null;
  }, [lists.versions, target.ruleId]);
  const running = versions?.find((each) => each.state === 'active') ?? null;
  const { tenants, view: shownView, choose, openSection } = useTenantView();
  const tenant = target.kind === 'new' ? target.tenant : undefined;
  const [stored] = useState<JsonObject>(() => {
    const here = tenant === undefined ? undefined : tenants.find((each) => each.word === tenant);
    return startDocument(
      target,
      versions,
      lists,
      here === undefined ? null : new Set(here.accounts.map(({ id }) => id)),
    );
  });
  const history = useDocumentHistory(() => stored);
  const { document, apply } = history;
  // The Linear teams its steps' settings read (design 2026-11-22-describe-linear §12): what they say is gone is a problem.
  const linearReads = useLinearReadsStore();
  const [saved, setSaved] = useState<JsonObject | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [review, setReview] = useState<PreparedReview | null>(null);
  // Refused at approval for a native session's reason (design 2026-11-21 §9.2): the review, with the refusal in place
  // of Approve.
  const [refusedReview, setRefusedReview] = useState<{ review: ShownReview; refusal: NativeRefusal } | null>(null);
  // Refused at approval (workspaces design WS20, WS33): the wall's reasons the person's own check gave, with their fixes.
  const [refused, setRefused] = useState<{ document: JsonObject; problems: WallProblem[] } | null>(null);
  // A step asked for as the editor opens ("Edit this step ›" on a workflow's page): selected at once.
  const [selectRequest, setSelectRequest] = useState<{ stepId: string | null; at: number } | null>(() =>
    target.kind === 'edit' && target.step !== undefined ? { stepId: target.step, at: 0 } : null,
  );
  // The test cases opened beside the canvas: from the start ("Add one ›" on the workflow's own review), or the review's.
  const [paneRequest, setPaneRequest] = useState<{ pane: 'test'; at: number } | null>(() =>
    target.kind === 'edit' && target.open === 'test' ? { pane: 'test', at: 0 } : null,
  );
  // Its name: the target's, or none yet for a new workflow named when it is first saved (round 4 §1.1).
  const [name, setName] = useState<string | null>(
    target.kind === 'new' && target.unnamed === true ? null : target.ruleId,
  );
  const ruleId = name ?? target.ruleId;
  const [naming, setNaming] = useState<((chosen: string | null) => void) | null>(null);
  const taken = useMemo(
    () => new Set(lists.rules.state === 'ready' ? lists.rules.value.map((rule) => rule.id) : []),
    [lists.rules],
  );
  // A finding of Discover workflows (hand-over design 2026-11-22 §5, §8): What was seen, or Describe it's start page with
  // why it couldn't be written up. Held here, so Try again can give it its write-up; read before the test cases, so what
  // keeps its messages as cases can follow them (hand-over plan, step 0).
  const [seed, setSeed] = useState<DiscoverSeedV1 | null>(() =>
    target.kind === 'new' && typeof target.from === 'object' && 'discover' in target.from ? target.from.discover : null,
  );
  // The workspace a kept finding is kept in (kept findings design 2026-11-23 §9): Discover's, which a new workflow made
  // from a finding is for; or the one Use what was seen read it in, which comes with its seed.
  const [findingWorkspace, setFindingWorkspace] = useState<string | null>(
    target.kind === 'new' ? (target.tenant ?? null) : null,
  );
  const onSeed = useCallback((next: DiscoverSeedV1 | null, kept?: string) => {
    setSeed(next);
    if (kept !== undefined) setFindingWorkspace(kept);
  }, []);
  // The test cases: the event service's for a saved workflow, held here for one never saved until its first save.
  const cases = useCases({ ruleId, saved: !(target.kind === 'new' && saved === null) });
  // Discover's messages, kept as its test cases once the draft's trigger reads (hand-over design 2026-11-22 §6): here,
  // beside the cases, so they are kept with the Test pane closed.
  const discover = useDiscoverExamples({ seed, document, cases });

  const navigate = useNavigate();
  // An event service with workspaces says what crosses the wall, with fixes, before an approval is prepared (WS20).
  const walled =
    eventsVersion !== 'absent' && eventsVersion.state === 'ready' && supports(eventsVersion.value, 'tenants');
  // An event service that keeps Discover's findings (kept findings design 2026-11-23), as Discover's own gate reads it.
  const keepsFindings =
    eventsVersion !== 'absent' && eventsVersion.state === 'ready' && supports(eventsVersion.value, 'discoverWorkflows');
  const targetsRead = useCall<unknown>(TARGETS).result;
  const judges = useCall<unknown>(JUDGES).result;
  const { result: linearRead, reload: reloadLinear } = useCall<unknown>(LINEAR);
  const linear = linearRead.state === 'ready' ? readLinear(linearRead.value) : null;
  const sessionsRead = useCall<unknown>(AGENT_SESSIONS).result;
  const streamOff = sessionsRead.state === 'ready' && readAgentSessions(sessionsRead.value)?.streamOff === true;
  const documents = useMemo(() => documentsOf(lists), [lists]);
  // A copy for another workspace (WS23): the workspace it is for is kept here, beside the draft, and only its accounts are
  // offered. The event service stores nothing until Save, and from then on its accounts say where it belongs.
  const copyFor =
    target.kind === 'new' && typeof target.from === 'object' && 'copy' in target.from ? target.from : null;
  const draftFor =
    copyFor?.tenant === undefined ? null : (tenants.find((each) => each.word === copyFor.tenant) ?? null);
  const fromWords = target.kind === 'new' && (target.from === 'words' || seed !== null);
  // Make a variation (board `describe-already.html`): the workflow it copies, and the words waiting to change it by.
  const variation =
    target.kind === 'new' &&
    typeof target.from === 'object' &&
    'copy' in target.from &&
    target.from.change !== undefined
      ? { of: target.from.copy, change: target.from.change }
      : null;
  // What the copy blanked for the person to fill in (WS23), said beside the draft by kind and place, never an id.
  const [leftOut] = useState(() => {
    if (!(target.kind === 'new' && typeof target.from === 'object' && 'copy' in target.from)) return null;
    if (target.from.tenant === undefined) return null;
    const read = lists.versions.get(target.from.copy);
    const current = read?.state === 'ready' ? currentVersion(read.value) : null;
    if (!isObject(current?.document)) return null;
    const copied = copyForTenant(current.document as never, target.ruleId);
    return leftOutWords(copied.leftOut, (stepId) => stepName(copied.draft as JsonObject, stepId));
  });
  const offered = useMemo(() => {
    if (draftFor === null) return lists.names;
    const here = new Set(draftFor.accounts.map(({ id }) => id));
    return new Map([...lists.names].filter(([id]) => here.has(id)));
  }, [draftFor, lists.names]);
  const needsAccount =
    draftFor !== null &&
    (() => {
      const accounts = isObject(document.source) ? document.source.accountIds : null;
      const here = new Set(draftFor.accounts.map(({ id }) => id));
      return !Array.isArray(accounts) || accounts.length === 0 || accounts.some((id) => !here.has(id as string));
    })();
  // Every live judge `judges list` names is offered; the one chosen is embedded exactly as `judge show` gives its
  // document, read once per version, as the rule editor does.
  const [judgeDocuments, setJudgeDocuments] = useState<ReadonlyMap<string, JsonObject>>(() => new Map());
  const [judgeReading, setJudgeReading] = useState(false);
  const [judgeProblem, setJudgeProblem] = useState<string | null>(null);
  const judgeChoices: JudgeChoice[] = useMemo(() => {
    const listed = judges.state === 'ready' ? (readListedJudges(judges.value) ?? []) : [];
    return listed
      .filter((judge) => judge.revokedAt === null)
      .map((judge) => ({
        judgeId: judge.judgeId,
        version: judge.version,
        kind: judge.kind,
        provider: judge.provider,
        document: judgeDocuments.get(judgeKey(judge)) ?? null,
      }));
  }, [judgeDocuments, judges]);
  const readJudge = useCallback(
    async (choice: JudgeChoice): Promise<JsonObject | null> => {
      if (choice.document !== null) return choice.document;
      try {
        const result = await bridge.cli({ kind: 'judgeShow', judgeId: choice.judgeId, version: choice.version });
        const judge = result.status === 'ok' ? (readJudgeShow(result.data, choice) as JsonObject | null) : null;
        if (judge !== null) setJudgeDocuments((before) => new Map(before).set(judgeKey(choice), judge));
        return judge;
      } catch {
        return null;
      }
    },
    [bridge],
  );
  // Its accounts say which workspace it is in (WS18); until it has any, what the person said, else the one shown.
  const accountIds = accountIdsOf(document).join(',');
  const workspace = useMemo(() => {
    const ids = accountIds === '' ? [] : accountIds.split(',');
    return tenantOfAccountIds(ids, tenants) ?? tenant ?? (shownView.kind === 'one' ? shownView.word : null);
  }, [accountIds, tenants, tenant, shownView]);
  // The workflows the person has in this draft's workspace, for "You already have this" on the start page.
  const rulesRead = lists.rules;
  const runsRead = lists.runs;
  const already = useMemo(() => {
    if (onAlready === undefined || target.kind !== 'new' || target.from !== 'words' || rulesRead.state !== 'ready')
      return undefined;
    const runs = runsRead === 'off' || runsRead.state !== 'ready' ? [] : runsRead.value;
    const workflows = haveWorkflows({ rules: rulesRead.value, versions: lists.versions, runs }).filter(
      (each) =>
        workspace === null ||
        tenants.length === 0 ||
        tenantOfAccountIds(accountIdsOf(each.document), tenants) === workspace,
    );
    return { workflows, names: lists.names, onSame: onAlready.same, onVariation: onAlready.variation };
  }, [onAlready, target, rulesRead, runsRead, lists.versions, lists.names, workspace, tenants]);
  // Connecting Linear from the canvas opens the connect sheet here, for the workflow's own workspace (Linear app connect
  // G5): nothing navigates away.
  const linearHere = useConnectLinearHere(workspace, () => void reloadLinear());
  const openLinearHere = linearHere.open;
  // A saved workflow made from a kept finding (§9): the finding read again as it opens, so its examples not yet cases
  // are kept; and the finding a seed came from, marked made at the first save and removed once none of them waits.
  useMadeFinding({
    on: keepsFindings && target.kind === 'edit' && seed === null,
    workspace,
    ruleId: target.ruleId,
    onFound: onSeed,
  });
  const madeFinding = useFindingMade({
    on: keepsFindings,
    seed,
    workspace: findingWorkspace ?? workspace,
    made: target.kind === 'edit',
    examples: discover,
    cases,
  });
  const context: DesignerContext = useMemo(() => {
    const listed = targetsRead.state === 'ready' ? readTargetVersions(targetsRead.value) : null;
    const takenTargetIds = new Set(listed?.keys() ?? []);
    const webhooks = documents.flatMap((each) =>
      Array.isArray(each.targets)
        ? each.targets.filter((one): one is JsonObject => isObject(one) && one.kind === 'webhook')
        : [],
    );
    const onEditAsText = () => undefined;
    const visual: VisualContext = {
      names: offered,
      judges: judgeChoices,
      judgesLoading: judges.state === 'loading',
      onChooseJudge: (choice) => {
        setJudgeProblem(null);
        if (choice === null) {
          apply((current) => setJudge(current, null));
          return;
        }
        setJudgeReading(true);
        void readJudge(choice).then((judge) => {
          setJudgeReading(false);
          if (judge === null) setJudgeProblem('That judge’s details could not be read.');
          else apply((current) => setJudge(current, judge));
        });
      },
      judgeReading,
      judgeProblem,
      linear,
      takenTargetIds,
      onEditAsText,
      onIntegrations:
        navigate === null && openLinearHere === null
          ? null
          : (fix) => {
              // In place, where the workflow's workspace is known: the connect sheet over the editor.
              if (fix === 'linear' && openLinearHere !== null) {
                openLinearHere();
                return;
              }
              if (navigate === null) return;
              if (fix === 'linear') {
                // The workflow's own workspace, never the one last shown (owner, 2026-11-26).
                if (workspace !== null) choose({ kind: 'one', word: workspace });
                openSection({ kind: 'linear' });
                navigate({ screen: 'workspace' });
              } else navigate({ screen: 'settings', section: 'integrations' });
            },
    };
    return {
      names: offered,
      namesLoading: lists.namesLoading === true,
      takenTargetIds,
      webhooks,
      judges: judgeChoices,
      judgesLoading: judges.state === 'loading',
      readJudge,
      linear,
      tenant: workspace,
      visual,
      onEditAsText,
      streamOff,
    };
  }, [
    apply,
    choose,
    documents,
    judgeChoices,
    judgeProblem,
    judgeReading,
    judges.state,
    lists.namesLoading,
    linear,
    navigate,
    offered,
    openLinearHere,
    openSection,
    readJudge,
    streamOff,
    targetsRead,
    workspace,
  ]);

  const version = typeof document.version === 'number' ? document.version : 1;
  const base = saved ?? stored;
  const changed = canonical(document) !== canonical(base);
  const fresh = target.kind === 'new' && saved === null;
  const flowProblems = designerChecks(document, { streamOff, linear: linearReads.reads });
  const straightProblems = isObject(document.flow)
    ? []
    : draftChecks(document, { accounts: lists.names, lanes: null, linear: null, sessions: null, home });
  // A step that needs Claude Stream, while it is off, keeps the workflow from approval only: a draft may hold it.
  const needsStream = flowProblems.some((each) => each.stream === true);
  // A value gone from Linear keeps it from approval only, as activation refuses it: a draft may hold it.
  const goneFromLinear = flowProblems.some((each) => each.gone === true);
  const blocked =
    needsAccount ||
    flowProblems.some((each) => each.stream !== true && each.gone !== true) ||
    blocking(straightProblems);
  const canSave = !busy && !blocked && (changed || fresh);
  const canReview = !busy && !blocked && !needsStream && !goneFromLinear && (changed || fresh || saved !== null);

  const fail = (message: string) => {
    setProblem(message);
    setBusy(false);
  };

  /** The name a workflow not named yet is saved under, asked now; null when the person cancels. */
  const askName = () => new Promise<string | null>((resolve) => setNaming(() => resolve));

  /** Stores the targets and the workflow's version; the version stored, or null when a step failed. */
  const save = async (): Promise<{ document: JsonObject; version: number } | null> => {
    // A workflow not named yet is named first: the name it is asked for is the one it keeps.
    let id = ruleId;
    let toSave = document;
    if (name === null) {
      const chosen = await askName();
      if (chosen === null) {
        setBusy(false);
        return null;
      }
      id = chosen;
      toSave = named(document, chosen);
      setName(chosen);
    }
    const outcome = await saveWorkflow(bridge, {
      isNew: target.kind === 'new' && saved === null,
      ruleId: id,
      document: toSave,
      known: knownTargets(documents),
      tenant: workspace,
    });
    if (!outcome.ok) {
      fail(outcome.problem);
      return null;
    }
    history.reset(outcome.document);
    setSaved(outcome.document);
    // The cases held for the first save are stored now that the workflow is; one that is refused is said.
    const refused = await cases.storeHeld(id);
    if (refused.length > 0) setProblem(WORKFLOW_EDITOR_COPY.casesNotKept(refused.length, refused[0] ?? ''));
    // The kept finding it was made from leaves the list (§9): a draft counts.
    madeFinding.saved(id);
    return { document: outcome.document, version: outcome.version };
  };

  const saveDraft = async () => {
    setBusy(true);
    setProblem(null);
    setNotice(null);
    try {
      const done = await save();
      if (done === null) return;
      setNotice(WORKFLOW_EDITOR_COPY.savedLine(done.version));
      setBusy(false);
    } catch (error) {
      fail(errorMessage(error));
    }
  };

  const prepare = async () => {
    setBusy(true);
    setProblem(null);
    setNotice(null);
    try {
      let at = saved === null ? null : { document: saved, version };
      if (at === null || changed) at = await save();
      if (at === null) return;
      const id = typeof at.document.ruleId === 'string' ? at.document.ruleId : ruleId;
      // What reaches outside the workspace is said with its fixes before an approval is prepared, and again if the
      // event service refuses one for it (WS20): the person's own check, which names what the person may see.
      const wall = walled ? await wallReasons(bridge, at.document) : [];
      if (wall.length > 0) {
        setRefused({ document: at.document, problems: wall });
        setBusy(false);
        return;
      }
      const prepared = await prepareReview(bridge, id, at.version);
      if (!prepared.ok) {
        const late = walled ? await wallReasons(bridge, at.document) : [];
        if (late.length > 0) {
          setRefused({ document: at.document, problems: late });
          setBusy(false);
          return;
        }
        // A native session's refusal shows in place of Approve, with its fix (§9.2): nothing was prepared.
        const refusal = nativeRefusalOf(prepared.problem);
        if (refusal !== null) {
          setRefusedReview({
            refusal,
            review: {
              ruleId: id,
              version: at.version,
              rule: at.document,
              running:
                running === null
                  ? null
                  : { version: running.version, document: (running.document as JsonObject | null) ?? null },
            },
          });
          setBusy(false);
          return;
        }
        return fail(prepared.problem);
      }
      // The review says what the workflow's test cases come to on this version.
      const tested = await casesLine(bridge, id, at.document);
      setReview({
        ruleId: id,
        version: at.version,
        approvalId: prepared.approvalId,
        digest: prepared.digest,
        rule: prepared.rule,
        sessions: prepared.sessions,
        running:
          running === null
            ? null
            : { version: running.version, document: (running.document as JsonObject | null) ?? null },
        cases: tested,
      });
      setBusy(false);
    } catch (error) {
      fail(errorMessage(error));
    }
  };

  const COPY = WORKFLOW_EDITOR_COPY;
  const title = name === null ? COPY.unnamedTitle : target.kind === 'new' ? COPY.newTitle(name) : COPY.editTitle(name);
  // The name a workflow not named yet is offered at its first save: the draft's own, when it can be used.
  // A variation's name is offered as its stand-in, `<id>-variation`, when it is first saved.
  const suggested =
    variation !== null && !taken.has(target.ruleId)
      ? target.ruleId
      : typeof document.ruleId === 'string' && document.ruleId !== target.ruleId && !taken.has(document.ruleId)
        ? document.ruleId
        : '';
  const problems: EditorProblem[] = [
    ...flowProblems.map((each) => ({
      stepId: each.stepId,
      message: each.message,
      ...(each.stepId === null ? {} : { where: stepName(document, each.stepId) }),
    })),
    ...straightProblems
      .filter((check) => check.tone === 'error')
      .map((check) => ({ stepId: null, parts: check.parts })),
  ];
  return (
    <LinearReadsProvider store={linearReads}>
      <div
        hidden={review !== null || refusedReview !== null || undefined}
        className="flex min-h-0 min-w-0 flex-1 flex-col"
      >
        <Views
          history={history}
          context={context}
          title={title}
          back={{ label: target.kind === 'new' ? COPY.allWorkflows : target.ruleId, onBack: onClose }}
          // One quiet line (board `designer.html`): "Version 5, a draft · version 4 is on", never chips (L3).
          chips={
            <span data-slot="editor-version" className="truncate">
              <UntrustedText
                text={[
                  saved !== null && !changed ? COPY.saved(version) : COPY.draft(version),
                  running === null ? null : COPY.isOn(running.version),
                  draftFor === null ? null : COPY_WORKFLOW_COPY.draftFor(draftFor.label),
                ]
                  .filter((part): part is string => part !== null)
                  .join(' · ')}
              />
            </span>
          }
          describe={{
            // The conversation is kept under the name the editor opened with, so naming the workflow keeps it.
            ruleId: target.ruleId,
            name,
            fresh: fromWords && saved === null,
            version,
            onDraft: (next) => apply(() => next),
            startOpen: fromWords || variation !== null,
            seed,
            onSeed,
            findings: keepsFindings,
            already,
            prefill: variation?.change,
            typed: target.kind === 'new' ? target.typed : undefined,
            // What is saved, for the draft to be told apart from: nothing, for a workflow never saved.
            now: fresh ? null : base,
            keepCase: cases.add,
            tenant,
          }}
          cases={cases}
          discover={discover}
          // What `workflow analyse` reads with no draft is the version that runs, else the newest: what was opened or saved
          // here, unless a version runs that isn't the one saved here. None for a workflow never saved.
          analyseSaved={fresh || (saved !== null && running !== null) ? null : base}
          problems={problems}
          footer={problems.length > 0 ? COPY.fixFirst(problems.length) : COPY.footer(version)}
          selectRequest={selectRequest}
          paneRequest={paneRequest}
          notice={
            notice === null && problem === null && !needsAccount && leftOut === null && variation === null ? null : (
              <div className="shrink-0 border-border border-b px-(--cue-space-4) py-(--cue-space-2)">
                {variation === null ? null : (
                  <p
                    data-slot="variation-of"
                    className="m-0 flex flex-wrap items-center gap-(--cue-space-1) text-fg-muted"
                  >
                    <span>{`${ALREADY_COPY.copyOf(variation.of)} · ${ALREADY_COPY.staysAsItIs(variation.of)}`}</span>
                    <InfoPopover
                      term={ALREADY_COPY.copyOf(variation.of)}
                      label={ALREADY_COPY.copyAbout}
                      sentences={ALREADY_COPY.copyInfo(variation.of)}
                    />
                  </p>
                )}
                {leftOut === null ? null : (
                  <p data-slot="copy-left-out" className="text-fg-muted">
                    {leftOut}
                  </p>
                )}
                {needsAccount && draftFor !== null ? (
                  <p role="status" className="text-fg-muted">
                    {COPY_WORKFLOW_COPY.needsAccount(draftFor.label)}
                  </p>
                ) : null}
                {notice === null ? null : (
                  <p role="status" className="text-fg-muted">
                    {notice}
                  </p>
                )}
                {problem === null ? null : <Problem message={problem} />}
              </div>
            )
          }
          actions={
            <>
              {busy ? <Spinner size="sm" label={COPY.saving} /> : null}
              {/* Back leaves, asking nothing (board `designer.html`): no Cancel beside Save draft. */}
              <Button size="sm" variant="ghost" disabled={!canSave} onClick={() => void saveDraft()}>
                {COPY.saveDraft}
              </Button>
              <Button size="sm" variant="primary" loading={busy} disabled={!canReview} onClick={() => void prepare()}>
                {COPY.review}
              </Button>
            </>
          }
        />
      </div>
      {refused === null ? null : (
        <RefusedDialog
          document={refused.document}
          problems={refused.problems}
          tenant={workspace}
          judges={judgeChoices}
          readJudge={readJudge}
          onDocument={(next) => apply(() => next)}
          onSelect={(stepId) => setSelectRequest({ stepId, at: Date.now() })}
          onClose={() => setRefused(null)}
        />
      )}
      <NameDialog
        open={naming !== null}
        suggested={suggested}
        taken={taken}
        onName={(chosen) => {
          naming?.(chosen);
          setNaming(null);
        }}
      />
      {refusedReview === null ? null : (
        <RefusedReviewPage
          review={refusedReview.review}
          refusal={refusedReview.refusal}
          names={lists.names}
          onBack={() => setRefusedReview(null)}
          onFix={
            navigate === null
              ? null
              : (fix) => {
                  if (fix !== 'edit') {
                    navigate(
                      fix === 'ai-accounts'
                        ? { screen: 'ai-accounts' }
                        : { screen: 'settings', section: 'integrations' },
                    );
                    return;
                  }
                  // Back to the draft, the step the refusal names selected when it is one.
                  setRefusedReview(null);
                  const at = refusedReview.refusal.at;
                  const steps = isObject(document.flow) && isObject(document.flow.steps) ? document.flow.steps : {};
                  if (Object.hasOwn(steps, at)) setSelectRequest({ stepId: at, at: Date.now() });
                }
          }
        />
      )}
      {review === null ? null : (
        // Review and approve is a page in the editor's frame (L7), over the editor, which keeps its state under it.
        <ReviewPage
          review={review}
          names={lists.names}
          onApproved={() => onApproved(review.ruleId, review.version)}
          onDone={() => onApproved(review.ruleId, review.version)}
          // "Add one ›" (board `workflow-review.html`): back to the editor, its test cases beside the canvas.
          onAddCase={() => setPaneRequest({ pane: 'test', at: Date.now() })}
          onClosed={(revokeProblem) => {
            setReview(null);
            setProblem(revokeProblem);
            setNotice(revokeProblem === null ? REVIEW_COPY.revoked : null);
          }}
        />
      )}
      {linearHere.sheet}
    </LinearReadsProvider>
  );
}
