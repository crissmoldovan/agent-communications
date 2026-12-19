/**
 * The workflow editor's frame (the 0.37 layout §3, §4) and the three views of one workflow, in step (workflows design
 * §11.3, W17, W20): the canvas, the text and the JSON, over one document and one undo stack of whole documents.
 *
 * - **Two rows over the canvas** (round 3, the owner's second look: one row of everything overlapped in a 1000-pixel
 *   window). The title row (`EditorTitle`): back, the workflow's name and the page's help, the version and the
 *   problems — a count that opens a list whose every line selects what it is about — and Cancel, Save draft and Review
 *   and approve…. Then the editor's toolbar (cue-ui's `Toolbar`, the ARIA toolbar pattern): the view switch, which
 *   way the graph reads (`DirectionSwitch`: top to bottom or left to right, one choice for every graph in the app),
 *   Describe it…, Test with the score of the last run of the test cases ("8 of 9 cases pass"), Simplify…, Analyse…
 *   (a tool of its own, the owner's word of 2026-11-09), Undo and Redo.
 * - **The canvas** is three panes (`Designer`): the palette, the canvas, and the side pane, which holds the properties
 *   of what is selected — the workflow's own with nothing selected — or the test cases, a simpler version, or Analyse's
 *   suggestions.
 * - **Describe it as a stage of its own** (0.37 round 4, design 2026-10-30 §1.1). A new workflow opens on the start
 *   page (`DescribeStart`): its words, what it may look things up in, who drafts it, and Start, or "Start from scratch
 *   instead", the empty designer. On Start the page is the conversation, full width, with no canvas until the agent's
 *   first draft reads. Then it splits: the conversation on the left, the graph in the middle, and the inspector on the
 *   right only while a step is selected (Escape, or selecting nothing, closes it), under one header row (board
 *   `describe.html`): back, the title, "Describe it · Your Claude" with the conversation's ⋯, and **Done** — back to
 *   the designer, its palette and its toolbar, the conversation kept to carry on — beside Save draft… and Review and
 *   approve…. Describe it… on a saved workflow opens the same split, the saved version the draft to change, and
 *   **Compare with saved** shows round 3's Now | Draft beside each other (`SplitCanvas`). The step selected on the
 *   canvas is the one the person is talking about.
 * - **Text → document:** each edit is parsed (`parseRuleText`). When it parses, the document is replaced, and the
 *   canvas beside the text is drawn again. When it does not, the canvas keeps the last good document, dimmed, with
 *   "The text has a mistake on line 12", and the other views wait until the text reads.
 * - **Document → text:** `printRuleText`, which reads no position, so the text is the same wherever the boxes are.
 * - **JSON:** the canonical document, read-only: what is approved.
 *
 * Test (0.37 round 3 §2.5), in Try it's place, opens the workflow's test cases: each runs a message through the same
 * document with nothing sent, and the canvas lights the path the case pressed took, its steps numbered and each one's
 * outcome beside it, under a strip that says what its run came to. Its button again, or Escape, returns to the
 * properties. A failed case can be handed to Describe it, whose topic is then the step it went another way at. Find
 * real examples (§3) makes cases from the person's own messages; the ones they said yes to are offered to Describe it
 * — "Let your Claude on this Mac read the 3 examples you picked?", naming the provider of a key instead — and sent only
 * on their yes, as examples (§3.4); a provider chosen after that yes is asked about again (security review L1).
 */
import { Button, Chip, IconButton, SegmentedControl, Toggle, Toolbar, Tooltip } from '@cueplusplus/ui';
import { ArrowLeft, Columns2, FlaskConical, Lightbulb, Redo2, Sparkles, Undo2, X } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { accountIdsOf } from '../../events-rules.ts';
import { isAccountName } from '../../grammar.ts';
import { canonical, type JsonObject } from '../../rule-editor/model.ts';
import { parseRuleText, printRuleText, type RuleTextError } from '../../rule-text.ts';
import { tenantOfAccountIds } from '../../tenants.ts';
import { compareDrafts, type DraftMarks, NO_MARK, type StepMark, stepMarks } from '../../workflows/compare.ts';
import type { DescribeCaseV1, DescribeQuestionV2, WorkflowCaseInputV1 } from '../../workflows/conversation-types.ts';
import { EDITOR_LAYOUT_COPY } from '../../workflows/copy.ts';
import type { DiscoverSeedV1 } from '../../workflows/discover-writeup-types.ts';
import type { DocumentHistory } from '../../workflows/history.ts';
import { RuleJsonPane, RuleTextPane } from '../events/RuleText.tsx';
import { useTenantView } from '../tenant/TenantProvider.tsx';
import { useAiAccountList } from '../tenant/use-ai-accounts.ts';
import { useAnalyse } from './analyse/use-analyse.ts';
import { ConversationMenu, ConversationPanel } from './conversation/Conversation.tsx';
import { START_COPY } from './conversation/copy.ts';
import { LinearPickScope } from './conversation/LinearTeamPick.tsx';
import {
  CaseMessage,
  type Keeping,
  type KeptCase,
  keepCases,
  PlayedCaseStrip,
  usePlayedCase,
} from './conversation/PlayedCase.tsx';
import { QuestionCard } from './conversation/QuestionCard.tsx';
import { keepProposed } from './conversation/Reply.tsx';
import { type AlreadyHave, DescribeStart, type LookupAccount } from './conversation/Start.tsx';
import { stepIdsOf, useConversation } from './conversation/use-conversation.ts';
import { WhatWasSeenHere } from './conversation/WhatWasSeen.tsx';
import { DESCRIBE_COPY } from './Describe.tsx';
import { Designer, type DesignerContext, type SidePane } from './Designer.tsx';
import { DirectionSwitch } from './DirectionSwitch.tsx';
import { describeJob, describeOffered } from './describe-tenant.ts';
import { type EditorProblem, EditorTitle } from './EditorTitle.tsx';
import { SplitCanvas } from './SplitCanvas.tsx';
import { SettingsPanel } from './StepSettings.tsx';
import { SIMPLIFY_COPY } from './simplify/copy.ts';
import { SUGGEST_COPY, SuggestPane } from './suggest/SuggestPane.tsx';
import type { AgentSimpler } from './suggest/use-simpler.ts';
import { TEST_COPY } from './test/copy.ts';
import type { DiscoverExamples } from './test/discover-examples.ts';
import { litOf, pathOf, verdictOf } from './test/model.ts';
import { CaseStrip, type ShownCase } from './test/parts.tsx';
import { ExamplesOffer, type PickedExample, RealExamples } from './test/RealExamples.tsx';
import { TestPanel } from './test/TestPanel.tsx';
import type { Cases } from './test/use-cases.ts';

export type View = 'canvas' | 'text' | 'json';

/**
 * A window narrower than this, in pixels, compares the draft with what is saved with Now hidden, so the draft has the
 * room (round 3, the owner's second look: at 1000 pixels both canvases were too small to read). Show Now brings it back.
 */
const COMPARE_ROOMY_PX = 1300;

/** Whether the window is narrower than Now beside the draft needs; never in jsdom, which has no media. */
function cramped(): boolean {
  return globalThis.matchMedia?.(`(max-width: ${COMPARE_ROOMY_PX - 1}px)`).matches === true;
}

/** At most this many real examples go to Describe it in one turn (§3.4). */
const EXAMPLES_AT_ONCE = 10;

/** What the side pane beside the canvas shows. */
type Pane = 'properties' | 'test' | 'suggest';

/**
 * Where the editor is (round 4 §1.1): the designer as it was; or with the conversation open, its start page, the
 * conversation alone while a new workflow has no draft to show, or the conversation beside the canvas.
 */
export type Stage = 'designer' | 'start' | 'working' | 'ready';

/** Suggestions' words (board `workflow-tools.html`): one tool, one pane, for Analyse and a simpler version. */
export { SUGGEST_COPY };

export const VIEWS_COPY = {
  viewAs: 'View as',
  views: { canvas: 'Canvas', text: 'Text', json: 'JSON' },
  undo: 'Undo',
  redo: 'Redo',
  cancel: 'Cancel',
  /** Beside the conversation, on the one header row (board `describe.html`): back to the designer, the conversation kept. */
  done: 'Done',
  compare: 'Compare with saved',
  closeInspector: 'Close the properties',
  mistake: (line: number) => `The text has a mistake on line ${line}`,
  notSaved: 'A draft, not saved',
  fixFirst: 'Fix the text first: the other views show the workflow once it reads.',
} as const;

export type { EditorProblem } from './EditorTitle.tsx';

export interface ViewsProps {
  history: DocumentHistory;
  context: DesignerContext;
  /** The editor's title — "Edit client-asks" — and what its chips say beside it. */
  title: string;
  chips: ReactNode;
  back: { label: string; onBack: () => void };
  /**
   * Describe it…: the conversation in the side pane, open at once for a workflow started from the person's words.
   * `now` is the version saved — what the draft is told apart from — or null for a workflow never saved.
   */
  describe: {
    ruleId: string;
    version: number;
    onDraft: (next: JsonObject) => void;
    startOpen: boolean;
    now: JsonObject | null;
    /**
     * A new workflow started from the start page (round 4 §1.1): it shows the start page, then the conversation alone,
     * until a draft reads.
     */
    fresh?: boolean;
    /** The workflow's name, which each draft is given; null while it has none, when the model's own is kept. */
    name?: string | null;
    /**
     * Keeps a test case the person kept from the conversation (§1.8): added to a saved workflow, or held for a new
     * one's first save. Without it, no case is offered to keep.
     */
    keepCase?: (input: WorkflowCaseInputV1) => Promise<KeptCase>;
    /** The workspace a new workflow is for, the person's answer in All: its accounts say once it has any (WS18). */
    tenant?: string | undefined;
    /**
     * A finding of Discover workflows it opened from (hand-over design 2026-11-22 §5, §8): its write-up on What was
     * seen, or its words on the start page when the write-up couldn't be made.
     */
    seed?: DiscoverSeedV1 | null;
    /**
     * The seed with what Try again's write-up came to, or a kept finding's that Use what was seen opened with the
     * workspace it is kept in (kept findings design 2026-11-23 §10); null, back from that finding's What was seen.
     * Held by the editor.
     */
    onSeed?: (seed: DiscoverSeedV1 | null, workspace?: string) => void;
    /** The event service keeps Discover's findings (kept findings design 2026-11-23): the start page may offer one. */
    findings?: boolean;
    /** The workflows the person has, for the start page's "You already have this" (board `describe-already.html`). */
    already?: AlreadyHave | undefined;
    /** Words waiting in Describe it's box as it opens, not sent: a variation's, to change the copy by. */
    prefill?: string | undefined;
    /** The person's words in the start page's box as it opens: Undo after It's the same. */
    typed?: string | undefined;
  };
  /** The workflow's test cases (§2), kept or held for its first save. */
  cases: Cases;
  /** Discover's messages kept as test cases (hand-over design 2026-11-22 §6): where it stands, and what is offered. */
  discover?: DiscoverExamples | undefined;
  /**
   * Analyse… (the owner's word, 2026-11-09): the version `workflow analyse` reads when it is sent no draft, as the
   * editor holds it, or null when none is this document's — never saved, or a version runs other than the one saved
   * here. Whenever the document is not exactly that version, Analyse sends it as a draft.
   */
  analyseSaved: JsonObject | null;
  problems: readonly EditorProblem[];
  /** Cancel, Save draft and Review and approve…, at the title row's end. */
  actions: ReactNode;
  /** A line under the toolbar: what a save or a step came to. */
  notice: ReactNode;
  /** What is left to fix, as the problems list is headed; what a save makes while nothing is. */
  footer: string;
  /**
   * A step to select from outside the canvas, as a problem's line selects it: Approve's refusal asks for the step a fix is
   * made at (workspaces design WS33). Each new `at` selects it again.
   */
  selectRequest?: { stepId: string | null; at: number } | null;
  /**
   * The side pane to open from outside: the test cases, from the review's "Add one ›" (board `workflow-review.html`).
   * Each new `at` opens it again.
   */
  paneRequest?: { pane: 'test'; at: number } | null;
}

export function Views({
  history,
  context,
  title,
  chips,
  back,
  describe,
  cases,
  discover,
  analyseSaved,
  problems,
  actions,
  notice,
  footer,
  selectRequest = null,
  paneRequest = null,
}: ViewsProps) {
  const { document } = history;
  const [view, setView] = useState<View>('canvas');
  const [pane, setPane] = useState<Pane>('properties');
  // Whether the conversation is open (round 4 §1.1), and whether the canvas compares the draft with what is saved.
  const [talking, setTalking] = useState(describe.startOpen);
  const [comparing, setComparing] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [problemsOpen, setProblemsOpen] = useState(false);
  const [text, setText] = useState('');
  const [mistake, setMistake] = useState<RuleTextError | null>(null);
  // The document the text last read to: a change that came from elsewhere (the canvas, Undo) prints the text again.
  const read = useRef<string | null>(null);
  const frame = useRef<HTMLElement>(null);
  const bridge = useBridge();
  // The test case the canvas shows, with its run on the draft; and words put in Describe it's composer to fix one.
  const [shown, setShown] = useState<ShownCase | null>(null);
  const [prefill, setPrefill] = useState<{ key: number; text: string } | null>(() =>
    describe.prefill === undefined || describe.prefill === '' ? null : { key: 0, text: describe.prefill },
  );
  // The real examples the person said yes to, until they let their Claude read them or say no (§3.4).
  const [picked, setPicked] = useState<readonly PickedExample[]>([]);
  // The finding it opened from (hand-over §5): What was seen, or the start page with why it couldn't be written up.
  const seed = describe.seed ?? null;
  // Back from What was seen that Use what was seen opened (kept findings §10): the start page, the person's words in it.
  const [typedBack, setTypedBack] = useState(describe.typed ?? '');
  const typed = seed?.typed ?? '';
  const onSeed = describe.onSeed;
  const backToStart =
    typed === '' || onSeed === undefined
      ? null
      : () => {
          setTypedBack(typed);
          onSeed(null);
        };
  const [testAt, setTestAt] = useState<{ view: 'examples'; at: number } | null>(null);
  // Your Claude's simpler version (§4), asked for or come back; and the step the suggestion picked is about.
  const [agentSimpler, setAgentSimpler] = useState<AgentSimpler | null>(null);
  const [suggested, setSuggested] = useState<string | null>(null);
  // The questions whose case the person kept, until the agent's next draft — which carries their answers — comes.
  const keeping = useRef<readonly Keeping[]>([]);
  // What Describe it could look things up in (round 4 §3.5): every Slack workspace and Gmail inbox the app lists.
  const listed: readonly LookupAccount[] = useMemo(() => {
    const seen = new Set<string>();
    return [...context.names.values()].flatMap((name) => {
      // Only a name the event service takes for a look-up (an account's `organisation/platform`), each once.
      if ((name.channel !== 'slack' && name.channel !== 'gmail') || seen.has(name.alias) || !isAccountName(name.alias))
        return [];
      seen.add(name.alias);
      return [{ alias: name.alias, channel: name.channel }];
    });
  }, [context.names]);
  // Which workspace this draft is for (WS13, WS18): what its accounts say, else what the person said, else the one shown.
  const { tenants, view: shownView, supported } = useTenantView();
  const accountIds = accountIdsOf(document).join(',');
  const tenantWord = useMemo(() => {
    const ids = accountIds === '' ? [] : accountIds.split(',');
    if (!supported) return null;
    return tenantOfAccountIds(ids, tenants) ?? describe.tenant ?? (shownView.kind === 'one' ? shownView.word : null);
  }, [accountIds, tenants, describe.tenant, shownView, supported]);
  const tenantHere = tenants.find((tenant) => tenant.word === tenantWord) ?? null;
  const { accounts: aiAccounts } = useAiAccountList({ off: tenantWord === null });
  const whoMayDraft = useMemo(
    () => (tenantWord === null ? null : describeOffered(aiAccounts, tenantWord)),
    [aiAccounts, tenantWord],
  );
  // It looks only in this workspace's accounts, as the gateway would leave any other out; and it offers only those
  // (screen audit 2026-11-16: inside one workspace it offered another's). With no workspace for the draft, every one.
  const accounts: readonly LookupAccount[] = useMemo(
    () =>
      listed.filter(
        (account) => tenantHere === null || tenantHere.accounts.some((each) => each.name === account.alias),
      ),
    [listed, tenantHere],
  );
  const aliases = useMemo(() => accounts.map((account) => account.alias), [accounts]);
  const talk = useConversation({
    tenant: tenantWord,
    offered: whoMayDraft,
    job: describeJob(tenantHere?.jobs.describe),
    ruleId: describe.ruleId,
    version: describe.version,
    document,
    saved: describe.now !== null,
    onDraft: describe.onDraft,
    accounts: aliases,
    ...(describe.name === undefined ? {} : { name: describe.name }),
    onReply: (_reply, draft, turnId) => {
      const kept = keeping.current;
      const keep = describe.keepCase;
      if (kept.length === 0 || keep === undefined || draft === null) return;
      keeping.current = [];
      void keepCases(bridge, draft, kept, keep).then((words) => talk.noteKept(turnId, words));
    },
    // Your Claude's simpler version comes back to A simpler version, to be checked before it is offered (§4.2).
    onProposal: (draft, answered) => {
      setAgentSimpler({ state: 'answered', document: draft, say: answered.result.say });
      setView('canvas');
      setPane('suggest');
    },
  });
  // Analyse's suggestions (the owner's word, 2026-11-09), kept here so the pane's tabs and the conversation keep them:
  // run only when the person presses it, on the workflow under its own name, and applied as any edit.
  const analysing = useAnalyse({
    ruleId: describe.name ?? describe.ruleId,
    document,
    saved: analyseSaved,
    tenant: tenantWord,
    onApply: history.change,
  });
  // The question the card shows, whose step is marked asked about on the draft, and whether Now is hidden.
  const [asking, setAsking] = useState<DescribeQuestionV2 | null>(null);
  const [hideNow, setHideNow] = useState(false);
  // Where the editor is: no canvas for a new workflow until the agent's first draft reads (round 4 §1.1).
  const drafted = stepIdsOf(document).length > 0;
  const stage: Stage = !talking
    ? 'designer'
    : describe.fresh === true && !drafted
      ? talk.turns.length === 0
        ? 'start'
        : 'working'
      : 'ready';
  const { reply, highlight } = talk;
  const marks: DraftMarks = useMemo(
    () => ({
      // The steps the last reply's questions are about stay dashed until the next draft comes.
      undecided: (reply?.result.questions ?? []).flatMap((question) => (question.step === null ? [] : [question.step])),
      asked: asking?.step ?? null,
      highlight,
    }),
    [asking, highlight, reply],
  );
  // A question's case, played out on the draft as the question shows (§1.8).
  const played = usePlayedCase(asking, document);
  const draftMarks: DraftMarks = useMemo(() => ({ ...marks, path: played.path }), [marks, played.path]);

  useEffect(() => {
    if (view !== 'text' || canonical(document) === read.current) return;
    read.current = canonical(document);
    setText(printRuleText(document));
    setMistake(null);
  }, [document, view]);

  const onText = (value: string) => {
    setText(value);
    const parsed = parseRuleText(value);
    if (!parsed.ok) {
      setMistake(parsed.errors[0] ?? { line: 1, column: 1, message: '' });
      return;
    }
    setMistake(null);
    read.current = canonical(parsed.doc);
    history.change(parsed.doc as JsonObject);
  };

  const stuck = view === 'text' && mistake !== null;
  const toView = (next: View) => {
    if (next === view || stuck) return;
    if (next === 'text') read.current = null;
    setView(next);
  };

  /** The side pane shows `next`. */
  const showPane = (next: Pane) => setPane(next);

  /** The side pane shows `next`, on the canvas; showing what it shows already puts it back to the properties. */
  const toPane = (next: Pane) => {
    if (stuck) return;
    setView('canvas');
    // From the toolbar, Test opens at its list: Discover's Look at them opened it at Find real examples only once.
    setTestAt(null);
    showPane(pane === next ? 'properties' : next);
  };

  /** Opens the conversation, on the canvas; closing it puts it away, to be carried on (§1.12). */
  const openTalk = () => {
    setView('canvas');
    setTalking(true);
  };
  const closeTalk = () => {
    talk.close();
    setTalking(false);
    setComparing(false);
  };
  /** Describe it…, from the designer's toolbar; Done, on Describe it's header row, closes it again. */
  const startTalk = () => {
    if (!stuck) openTalk();
  };

  /** Compare with saved (round 4 §1.1): round 3's Now | Draft, opened with Now hidden in a narrow window. */
  const toCompare = (on: boolean) => {
    if (on) setHideNow(cramped());
    setComparing(on);
  };

  // A part a control cannot say opens the text, where every part can be said. A Linear step's settings show the issue
  // one of the kept real examples would make (design 2026-11-22-describe-linear §9).
  const examples = useMemo(
    () => cases.rows.flatMap((row) => (row.input.source.kind === 'real' ? [row.input] : [])),
    [cases.rows],
  );
  const withText: DesignerContext = useMemo(() => {
    const onEditAsText = () => {
      read.current = null;
      setView('text');
    };
    return { ...context, onEditAsText, visual: { ...context.visual, onEditAsText }, examples };
  }, [context, examples]);

  const isTesting = view === 'canvas' && pane === 'test';
  // The case shown: its path drawn live and numbered, each step's outcome beside its number (§2.5).
  const tested = useMemo(
    () =>
      !isTesting || shown === null
        ? { lit: null, marks: null }
        : {
            lit: litOf(shown.result),
            marks: stepMarks(null, { undecided: [], asked: null, highlight: [], path: pathOf(shown.result) }),
          },
    [isTesting, shown],
  );
  // The score of the last runs, once every case has run on the draft as it stands.
  const results = cases.resultsFor(document);
  const score = useMemo(() => {
    if (cases.rows.length === 0 || cases.rows.some((row) => !results.has(row.key))) return null;
    const passed = cases.rows.filter((row) => {
      const result = results.get(row.key);
      return result !== undefined && verdictOf(result) === 'passes';
    }).length;
    return { passed, total: cases.rows.length };
  }, [cases.rows, results]);

  // Discover's kept examples the person acted on (hand-over design §6): offered once each, beside the ones picked.
  const discoverOffer = discover?.offer;
  const offeredOnce = useRef(new Set<string>());
  useEffect(() => {
    const fresh = (discoverOffer ?? []).filter((each) => !offeredOnce.current.has(each.sourceId));
    if (fresh.length === 0) return;
    for (const each of fresh) offeredOnce.current.add(each.sourceId);
    setPicked((before) => [
      ...before,
      ...fresh.filter((each) => !before.some((had) => had.sourceId === each.sourceId)),
    ]);
  }, [discoverOffer]);

  // Only the examples still kept as cases are offered: one forgotten or removed since is never read.
  const offered = useMemo(() => {
    const kept = new Set(
      cases.rows.flatMap((row) => (row.input.source.kind === 'real' ? [row.input.source.sourceId] : [])),
    );
    return picked.filter((each) => kept.has(each.sourceId)).slice(0, EXAMPLES_AT_ONCE);
  }, [cases.rows, picked]);

  /** The suggestion picked is about `stepId`: marked, and selected so the canvas brings it into view. */
  const pickSuggested = useCallback((stepId: string | null) => {
    setSuggested(stepId);
    if (stepId !== null) setSelected(stepId);
  }, []);

  /** Ask your Claude for a simpler version (§4.1): in Describe it, its draft held for checking rather than used. */
  const askSimpler = () => {
    openTalk();
    if (talk.running) return;
    setAgentSimpler({ state: 'waiting' });
    talk.send({ kind: 'message', text: SIMPLIFY_COPY.agentAsk, about: null }, { proposal: true });
  };

  /** Ask Describe it to fix the draft (§2.5): its topic the step the case went another way at, the failure said. */
  const askDescribe = (failure: string, step: string | null) => {
    openTalk();
    setPane('properties');
    setSelected(step);
    setPrefill({ key: Date.now(), text: TEST_COPY.fixMessage(failure) });
  };

  // Escape inside the editor, and not in something open over it (a menu, a dialog), leaves Test; beside the
  // conversation, it closes the inspector, unless it was pressed in a field.
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    if (!(event.target instanceof Node) || frame.current?.contains(event.target) !== true) return;
    if (isTesting) showPane('properties');
    else if (
      stage === 'ready' &&
      pane === 'properties' &&
      selected !== null &&
      !(event.target instanceof HTMLElement && event.target.closest('input, textarea, [contenteditable="true"]'))
    )
      setSelected(null);
  };

  const pick = (problem: EditorProblem) => {
    setProblemsOpen(false);
    setView('canvas');
    showPane('properties');
    setSelected(problem.stepId);
  };

  // A step asked for from outside (Approve's refusal): selected on the canvas, its properties open.
  const asked = selectRequest?.at ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new request selects once; `pick` is this render's.
  useEffect(() => {
    if (selectRequest == null) return;
    pick({ stepId: selectRequest.stepId });
  }, [asked]);

  // A pane asked for from outside (the review's "Add one ›"): the canvas, with the test cases beside it.
  const paneAsked = paneRequest?.at ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new request opens it once.
  useEffect(() => {
    if (paneRequest == null) return;
    setView('canvas');
    setPane(paneRequest.pane);
  }, [paneAsked]);

  /** Keeps the test cases a turn proposed (round 4 §3.4): each run on the draft, then added as any kept case is. */
  const keepTurnCases = describe.keepCase;
  const keepTheProposed =
    keepTurnCases === undefined
      ? undefined
      : async (turnId: number, kases: readonly DescribeCaseV1[], draft: JsonObject) => {
          const words = await keepProposed(bridge, draft, kases, keepTurnCases);
          talk.noteProposedKept(turnId, words ?? '');
        };

  // A question card in this workspace's Linear scope (design 2026-11-22-describe-linear §4.2): it offers to connect
  // Linear and lists its teams. Where the app can't say the workspace, it is asked as ever.
  const withLinear = (key: number, card: ReactNode) =>
    tenantWord === null ? (
      card
    ) : (
      <LinearPickScope key={key} tenant={tenantWord}>
        {card}
      </LinearPickScope>
    );

  // The question card and the offers about real examples, drawn in the conversation where the agent asks.
  const questions = (
    <>
      {talk.examplesAsk === null ? null : (
        // Another provider chosen after the yes (L1): asked again, and nothing is sent until it is answered.
        <ExamplesOffer
          count={talk.examplesAsk.count}
          provider={talk.provider}
          busy={talk.running}
          onYes={talk.allowExamples}
          onNo={talk.dropExamples}
        />
      )}
      {offered.length === 0 || talk.words === null || talk.examplesAsk !== null ? null : (
        <ExamplesOffer
          count={offered.length}
          provider={talk.provider}
          busy={talk.running}
          onYes={() => {
            const sent = new Set(offered.map((each) => each.sourceId));
            talk.send({ kind: 'examples', examples: offered.map((each) => each.message) });
            setPicked((before) => before.filter((each) => !sent.has(each.sourceId)));
          }}
          onNo={() => setPicked([])}
        />
      )}
      {talk.question === null
        ? null
        : withLinear(
            talk.question.key,
            <QuestionCard
              key={talk.question.key}
              questions={talk.question.questions}
              document={document}
              busy={talk.running}
              onSend={(answers, keep, linear) => {
                keeping.current = (talk.question?.questions ?? []).flatMap((question) =>
                  question.case !== null && keep.includes(question.id) && describe.keepCase !== undefined
                    ? [{ question, kase: question.case }]
                    : [],
                );
                talk.send({ kind: 'answers', answers, ...(linear === undefined ? {} : { linear }) });
              }}
              onCurrent={setAsking}
              played={asking?.case == null ? null : <CaseMessage kase={asking.case} />}
            />,
          )}
    </>
  );

  // The conversation: the page while a new workflow has no draft, the left pane beside the canvas once it has one.
  const conversation = (layout: 'full' | 'pane') => (
    <ConversationPanel
      talk={talk}
      document={document}
      names={context.names}
      // While the conversation is open, the step selected on the canvas is the one the person is talking about (§1.7).
      topic={selected}
      onTopic={setSelected}
      prefill={prefill}
      layout={layout}
      accounts={accounts}
      accountsLoading={context.namesLoading === true}
      questions={questions}
      {...(keepTheProposed === undefined ? {} : { keepProposed: keepTheProposed })}
    />
  );

  /** The right side's own content: the test cases, a simpler version, Analyse, or the properties of what is selected. */
  const sideContent = (current: string | null, checks: Parameters<SidePane>[1], select: (id: string | null) => void) =>
    pane === 'test' ? (
      <TestPanel
        key={testAt?.at ?? 'test'}
        cases={cases}
        document={document}
        names={context.names}
        onLight={setShown}
        onAskDescribe={askDescribe}
        {...(testAt === null ? {} : { opening: testAt.view })}
        discover={discover === undefined ? undefined : { examples: discover, seed }}
        findExamples={(done) => (
          <RealExamples
            document={document}
            names={context.names}
            cases={cases}
            onPicked={(example) => setPicked((before) => [...before, example])}
            onLight={setShown}
            onDone={() => {
              done();
            }}
          />
        )}
        onClose={() => showPane('properties')}
      />
    ) : pane === 'suggest' ? (
      // Suggestions (board `workflow-tools.html`): Analyse and a simpler version in one pane, under one header.
      <SuggestPane
        analysing={analysing}
        cases={cases}
        agent={agentSimpler}
        document={document}
        names={context.names}
        choice={tenantHere?.jobs.analyse ?? null}
        tenant={tenantWord}
        onApply={(next) => {
          if (agentSimpler?.state === 'answered') setAgentSimpler(null);
          history.change(next);
        }}
        onAskAgent={askSimpler}
        onPick={pickSuggested}
        onClose={() => showPane('properties')}
      />
    ) : current === null && talking ? null : (
      <SettingsPanel
        document={document}
        selected={current}
        problems={checks}
        onChange={history.change}
        onSelect={select}
        context={withText}
      />
    );

  /**
   * Beside the conversation (round 4 §1.1, the owner's reference: Cursor's right panel), the right side is there only
   * while a step is selected or a panel is open; beside the palette, it is the designer's side pane as before. What it
   * shows is chosen once, in the toolbar across the top (Test, Simplify…, Analyse…, each pressed again to go back to
   * the properties; the owner's layout rule, 2026-10-29), so no row here repeats them. A panel closes with its own Close;
   * the properties with × here, which selects nothing.
   */
  const side: SidePane = (current, checks, select) =>
    !talking || pane !== 'properties' ? (
      sideContent(current, checks, select)
    ) : (
      <div data-slot="inspector" className="flex min-h-0 flex-col gap-(--cue-space-3)">
        <div className="flex items-center justify-end">
          <IconButton
            size="sm"
            icon={X}
            aria-label={VIEWS_COPY.closeInspector}
            title={VIEWS_COPY.closeInspector}
            onClick={() => select(null)}
          />
        </div>
        {sideContent(current, checks, select)}
      </div>
    );

  // The marks and the lit path on the canvas: a test case's while Test is open; beside the conversation, the draft's
  // against what is saved, the questions', and a case played out.
  const conversed = useMemo(
    () => stepMarks(describe.now === null ? null : compareDrafts(describe.now, document), draftMarks),
    [describe.now, document, draftMarks],
  );
  // The step the suggestion picked is about, marked "Suggested" and ringed (board `workflow-tools.html`).
  const isSuggesting = view === 'canvas' && pane === 'suggest';
  const suggestedMarks = useMemo(
    () =>
      suggested === null ? null : new Map([[suggested, { ...NO_MARK, picked: true, suggested: true } as StepMark]]),
    [suggested],
  );
  const canvasMarks = isTesting ? tested.marks : isSuggesting ? suggestedMarks : talking ? conversed : null;
  const canvasLit = isTesting ? tested.lit : talking ? played.lit : null;
  const compareBar =
    describe.now === null ? null : (
      <div data-slot="compare-bar" className="flex shrink-0 items-center gap-(--cue-space-2)">
        <Toggle size="sm" icon={Columns2} pressed={comparing} onPressedChange={toCompare}>
          {VIEWS_COPY.compare}
        </Toggle>
      </div>
    );

  // Describe it beside its draft (board `describe.html`, the question with the draft beside it): one header row — back,
  // the title, what it is and what drafts it with the conversation's ⋯, the problems when there are any, and Done, back
  // to the designer with the conversation kept, before Save draft… and Review and approve… — over the conversation and
  // the canvas. No toolbar and no header of the conversation's own: the designer's tools are the designer's.
  const describing = talking && stage === 'ready';
  const describeBy = (
    <>
      <span data-slot="describe-by" className="truncate">
        {`${DESCRIBE_COPY.title} · ${DESCRIBE_COPY.providerNames[talk.provider]}`}
      </span>
      <ConversationMenu talk={talk} accounts={accounts} workspace={tenantHere?.label ?? null} />
    </>
  );

  // The start page and the conversation alone (round 4 §1.1): the page's own header, back and the workflow's title.
  if (stage === 'start' || stage === 'working')
    return (
      <section
        ref={frame}
        aria-label={title}
        data-slot="workflow-editor"
        data-stage={stage}
        className="flex min-h-0 min-w-0 flex-1 flex-col"
      >
        <div
          data-slot="editor-title"
          className="flex shrink-0 items-center gap-(--cue-space-2) border-border border-b bg-surface-1 px-(--cue-space-3) py-(--cue-space-2)"
        >
          <Tooltip.Root>
            <Tooltip.Trigger
              render={<IconButton size="sm" icon={ArrowLeft} aria-label={back.label} onClick={back.onBack} />}
            />
            <Tooltip.Content side="bottom">
              <UntrustedText text={back.label} />
            </Tooltip.Content>
          </Tooltip.Root>
          <h2 className="min-w-0 shrink truncate font-semibold text-(length:--cue-text-emphasis) text-fg">
            {START_COPY.title}
          </h2>
          {/* What it is and what drafts it, one quiet line (board `describe.html`). */}
          <span data-slot="describe-by" className="truncate text-(length:--cue-text-ui) text-fg-muted">
            {`${DESCRIBE_COPY.title} · ${DESCRIBE_COPY.providerNames[talk.provider]}`}
          </span>
          <span className="flex-1" />
          {/* The conversation's menu, in the page's header while the conversation is the page. */}
          {stage === 'working' ? (
            <ConversationMenu talk={talk} accounts={accounts} workspace={tenantHere?.label ?? null} />
          ) : null}
          <Button size="sm" variant="ghost" onClick={back.onBack}>
            {VIEWS_COPY.cancel}
          </Button>
        </div>
        {notice}
        {stage === 'start' && seed !== null && seed.writeup !== null ? (
          // A finding written up (hand-over §5): What was seen, before Describe it starts.
          <WhatWasSeenHere
            seed={seed}
            talk={talk}
            accounts={accounts}
            accountsLoading={context.namesLoading === true}
            workspace={tenantHere?.label ?? null}
            onStart={(edits) => talk.send({ kind: 'message', text: '', about: null }, { writeup: { seed, edits } })}
            onBack={backToStart ?? back.onBack}
          />
        ) : stage === 'start' ? (
          <DescribeStart
            talk={talk}
            accounts={accounts}
            accountsLoading={context.namesLoading === true}
            onScratch={closeTalk}
            workspace={tenantHere?.label ?? null}
            seed={seed}
            onSeed={describe.onSeed}
            findings={describe.findings === true}
            typed={typedBack}
            already={describe.already}
          />
        ) : (
          conversation('full')
        )}
      </section>
    );

  return (
    <section
      ref={frame}
      aria-label={title}
      data-slot="workflow-editor"
      data-stage={stage}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      onKeyDown={onKeyDown}
    >
      <EditorTitle
        title={title}
        back={back}
        chips={describing ? describeBy : chips}
        problems={problems}
        problemsOpen={problemsOpen}
        onProblemsOpen={setProblemsOpen}
        onPick={pick}
        heading={footer}
        names={context.names}
        {...(describing ? { help: null } : {})}
        actions={
          describing ? (
            <>
              <Button size="sm" variant="secondary" data-slot="describe-done" onClick={closeTalk}>
                {VIEWS_COPY.done}
              </Button>
              {actions}
            </>
          ) : (
            actions
          )
        }
      />
      {describing ? null : (
        <Toolbar.Root aria-label={EDITOR_LAYOUT_COPY.toolbar} className="gap-(--cue-space-2) px-(--cue-space-3)">
          <SegmentedControl
            indicator
            aria-label={VIEWS_COPY.viewAs}
            size="sm"
            value={view}
            items={(['canvas', 'text', 'json'] as const).map((each) => ({
              value: each,
              label: VIEWS_COPY.views[each],
              disabled: stuck && each !== 'text',
            }))}
            onValueChange={(value) => toView(value as View)}
          />
          <Toolbar.Separator />
          {/* Which way the graph reads, for every canvas in the app (the owner's word, 2026-11-04); the JSON has none. */}
          <DirectionSwitch disabled={view === 'json'} />
          <Toolbar.Separator />
          <Toolbar.Group aria-label={`${DESCRIBE_COPY.title}, ${TEST_COPY.test}, ${SUGGEST_COPY.title}`}>
            <Toolbar.Button icon={Sparkles} disabled={stuck} onClick={startTalk}>
              {DESCRIBE_COPY.open}
            </Toolbar.Button>
            <Toolbar.Button
              icon={FlaskConical}
              aria-pressed={isTesting}
              disabled={stuck}
              onClick={() => toPane('test')}
            >
              {TEST_COPY.test}
            </Toolbar.Button>
            {score === null ? null : (
              <Chip tone={score.passed === score.total ? 'ok' : 'warn'} data-slot="case-score">
                {TEST_COPY.score(score.passed, score.total)}
              </Chip>
            )}
            {/* One tool for suggestions (board `designer.html`): Analyse and a simpler version, in one pane. */}
            <Toolbar.Button
              icon={Lightbulb}
              aria-pressed={view === 'canvas' && pane === 'suggest'}
              disabled={stuck}
              onClick={() => toPane('suggest')}
            >
              {SUGGEST_COPY.open}
            </Toolbar.Button>
          </Toolbar.Group>
          <Toolbar.Separator />
          <Toolbar.Group aria-label={`${VIEWS_COPY.undo}, ${VIEWS_COPY.redo}`}>
            <Toolbar.Button
              icon={Undo2}
              aria-label={VIEWS_COPY.undo}
              title={VIEWS_COPY.undo}
              disabled={!history.canUndo || mistake !== null}
              onClick={history.undo}
            />
            <Toolbar.Button
              icon={Redo2}
              aria-label={VIEWS_COPY.redo}
              title={VIEWS_COPY.redo}
              disabled={!history.canRedo || mistake !== null}
              onClick={history.redo}
            />
          </Toolbar.Group>
        </Toolbar.Root>
      )}
      {notice}
      {view === 'canvas' ? (
        <Designer
          // The conversation's panes and the designer's are laid out apart: each opens at its own widths.
          key={talking ? 'talking' : 'designing'}
          workspace
          fill
          document={document}
          onChange={history.change}
          context={withText}
          selected={selected}
          onSelect={setSelected}
          side={side}
          sideHolds={pane !== 'properties'}
          sideWhen={talking ? 'selected' : 'always'}
          // Beside the conversation, the graph is fitted to its pane (round 4): whole when it can be read so.
          fit={talking}
          onSideClosed={() => showPane('properties')}
          readOnly={isTesting}
          lit={canvasLit}
          marks={canvasMarks}
          strip={
            isTesting && shown !== null ? (
              <CaseStrip shown={shown} document={document} names={context.names} />
            ) : talking ? (
              <>
                {compareBar}
                {/* A draft never saved says so, and whose it is, in one quiet line (board `describe.html`). */}
                {describe.now === null ? (
                  <p
                    data-slot="draft-strip"
                    className="m-0 flex shrink-0 flex-wrap gap-x-(--cue-space-3) px-(--cue-space-1) text-(length:--cue-text-ui) text-fg-muted"
                  >
                    <span>{VIEWS_COPY.notSaved}</span>
                    {tenantHere === null ? null : (
                      <>
                        <span aria-hidden="true">·</span>
                        <UntrustedText text={tenantHere.label} />
                      </>
                    )}
                  </p>
                ) : null}
                <PlayedCaseStrip played={played} document={document} names={context.names} />
              </>
            ) : undefined
          }
          {...(talking ? { leading: conversation('pane') } : {})}
          {...(talking && comparing && describe.now !== null
            ? {
                center: (
                  <div data-slot="comparing" className="flex min-h-0 min-w-0 flex-1 flex-col pt-(--cue-space-3)">
                    <div className="px-(--cue-space-3)">{compareBar}</div>
                    <SplitCanvas
                      now={describe.now}
                      draft={document}
                      marks={draftMarks}
                      lit={played.lit}
                      strip={<PlayedCaseStrip played={played} document={document} names={context.names} />}
                      onPick={setSelected}
                      onClear={() => setSelected(null)}
                      selected={selected}
                      hideNow={hideNow}
                      onHideNow={setHideNow}
                      onChange={history.change}
                      context={withText}
                    />
                  </div>
                ),
              }
            : {})}
        />
      ) : view === 'text' ? (
        <div className="flex min-h-0 flex-1 gap-(--cue-space-4) p-(--cue-space-3)">
          <div className="flex min-h-0 min-w-0 flex-[3_1_0] flex-col gap-(--cue-space-2) overflow-y-auto">
            <RuleTextPane text={text} onText={onText} />
          </div>
          <div className="flex min-h-0 min-w-0 flex-[2_1_0] flex-col gap-(--cue-space-2)">
            {mistake === null ? null : (
              <div role="alert" className="flex flex-col gap-(--cue-space-1)">
                <p className="font-semibold text-danger">{VIEWS_COPY.mistake(mistake.line)}</p>
                <p className="text-(length:--cue-text-label) text-fg-muted">
                  <UntrustedText text={mistake.message} />
                </p>
                <p className="text-(length:--cue-text-label) text-fg-muted">{VIEWS_COPY.fixFirst}</p>
              </div>
            )}
            <Designer
              fill
              document={document}
              onChange={() => undefined}
              context={withText}
              readOnly
              dimmed={mistake !== null}
            />
          </div>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto p-(--cue-space-3)">
          <RuleJsonPane document={document} />
        </div>
      )}
    </section>
  );
}
