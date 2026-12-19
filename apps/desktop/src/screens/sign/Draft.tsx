/**
 * How agents sign's draft, applied in one review (the owner, 2026-11-18: "I make the changes and then a banner says
 * 'Apply your changes', and it prevents me from navigating away … When I say 'Review and approve', it shows me what it's
 * going to do in a pop-up. Then, when I approve, it shows a spinner, and then everything is approved").
 *
 * - The rows, Add custom, Remove custom and Posts change only the draft (`draft.ts`). Nothing goes to core until
 *   Approve.
 * - The draft is one op of the page's kit (`components/DraftKit.tsx`): its banner, its way-out question and its review.
 *   How agents sign makes a kit of its own; an account's page holds one for all its tabs, and the account's tag is part
 *   of it.
 * - The review lists each change under Default or its account, Now → After, marking those that wait for the person's
 *   yes, with core's own words for the whole set — read without writing anything (`label apply --dry-run`) — under Exact
 *   change.
 * - Approve sends the set to core once (`label apply`): core applies at once what only adds, and prepares one approval
 *   for the rest, which the kit answers with the page's other approvals — on a Mac after one macOS prompt
 *   (`approval_set.rs`); where nothing attests the app, in Terminal.
 * - Applied, the values are read again and the draft is emptied. Refused, the review names the change; what applied is
 *   read again, and the rest of the draft stays.
 */
import { createContext, type ReactNode, useContext, useMemo, useState } from 'react';
import type { LabelAccountView, LabelReport } from '../../cli-types.ts';
import {
  DRAFT_COPY,
  DraftBar,
  DraftKit,
  type DraftOp,
  type DraftRow,
  type DryRunRead,
  useDraftHost,
  useDraftKit,
  useDraftPart,
} from '../../components/DraftKit.tsx';
import type { LabelBatchChange } from '../../ipc.ts';
import { accountStates, defaultStates, LABEL_LOOK_COPY, type TagStates } from '../../label-look.ts';
import { describeAccount, describeCustom, describeDefaults, describePosts } from './describe.ts';
import {
  DEFAULTS,
  type DraftChange,
  draftChanges,
  type LabelDraft,
  type PartEdit,
  withCustom,
  withPartEdit,
  withStyle,
} from './draft.ts';
import { type StepWords, TAG_ROWS_COPY } from './TagRows.tsx';

export { DRAFT_COPY, DraftBar };

/** The review's heading for the label's own kit. */
const what = (count: number) => `${count} ${count === 1 ? 'change' : 'changes'} to how agents sign`;

/** What a core's dry run of the set says (`LabelApplyPreview`). */
interface ApplyPreview {
  readonly steps: readonly { readonly index: number; readonly summary: string; readonly waits: boolean }[];
  readonly effects: readonly string[];
  readonly approvalRequired: boolean;
}

/** Core's dry run, as the kit reads it: which change waits, its words for the set, and what its approval binds. */
function readPreview(data: unknown, count: number): DryRunRead | null {
  const preview = data as Partial<ApplyPreview> | null;
  if (preview === null || typeof preview !== 'object' || !Array.isArray(preview.steps)) return null;
  const steps = preview.steps;
  const effects = Array.isArray(preview.effects) ? preview.effects.filter((each) => typeof each === 'string') : [];
  return {
    waits: Array.from({ length: count }, (_, index) => steps.find((step) => step.index === index)?.waits === true),
    exact: [
      ...steps.map((step) => `${step.index + 1}. ${step.summary}`),
      ...(effects.length > 0 ? ['', ...effects] : []),
    ].join('\n'),
    effects,
  };
}

/** Everything the rows and the parts change, and read the label through. */
export interface LabelDraftState {
  readonly report: LabelReport;
  readonly draft: LabelDraft;
  readonly canChange: boolean;
  readonly changes: readonly DraftChange[];
  readonly yourName: (view: LabelAccountView) => string | null;
  /** Whether the page's kit holds this draft with others (an account's page): its banner is the page's, not the tag's. */
  readonly hosted: boolean;
  setPart(scope: string, part: Parameters<typeof withPartEdit>[2], edit: PartEdit): void;
  setCustom(account: string, custom: boolean): void;
  setStyle(account: string, style: 'app' | 'labelled'): void;
  discard(): void;
  review(): void;
}

const LabelDraftContext = createContext<LabelDraftState | null>(null);

export function useLabelDraft(): LabelDraftState {
  const draft = useContext(LabelDraftContext);
  if (draft === null) throw new Error('the tag’s rows need a LabelDraftProvider');
  return draft;
}

interface LabelDraftProps {
  report: LabelReport;
  reload: () => Promise<void>;
  canChange: boolean;
  yourName: (view: LabelAccountView) => string | null;
  who: (view: LabelAccountView) => string;
  children: ReactNode;
}

/**
 * The draft of one part — How agents sign, or an account's tag — over core's label as read (`report`). In the page's kit
 * where one holds it (an account's page), else in a kit of its own. `who` names an account in the review as its rows do;
 * `yourName` is the channel's own name for the person there, where the app knows it.
 */
export function LabelDraftProvider(props: LabelDraftProps) {
  const host = useDraftHost();
  return host === null ? (
    <DraftKit what={what}>
      <LabelDraftInner {...props} hosted={false} />
    </DraftKit>
  ) : (
    <LabelDraftInner {...props} hosted />
  );
}

function LabelDraftInner({
  report,
  reload,
  canChange,
  yourName,
  who,
  hosted,
  children,
}: LabelDraftProps & { hosted: boolean }) {
  const kit = useDraftKit();
  const [draft, setDraft] = useState<LabelDraft>({});
  const changes = useMemo(() => draftChanges(report, draft, yourName), [report, draft, yourName]);
  useDraftPart('label', {
    order: 0,
    ops: changes.length === 0 ? [] : [labelOp(report, changes, who, yourName)],
    discard: () => setDraft({}),
    reload,
  });
  const value = useMemo<LabelDraftState>(
    () => ({
      report,
      draft,
      canChange,
      changes,
      yourName,
      hosted,
      setPart: (scope, part, edit) => setDraft((now) => withPartEdit(now, scope, part, edit)),
      setCustom: (account, custom) => setDraft((now) => withCustom(now, account, custom)),
      setStyle: (account, style) => setDraft((now) => withStyle(now, account, style)),
      discard: () => setDraft({}),
      review: () => kit?.review(),
    }),
    [report, draft, canChange, changes, yourName, hosted, kit],
  );
  return <LabelDraftContext.Provider value={value}>{children}</LabelDraftContext.Provider>;
}

/**
 * The label's draft as one op of the page's set: one `label apply` of every change, its approval answered with the
 * set's, its dry run read as the review opens; a row for each change, under Default or its account.
 */
function labelOp(
  report: LabelReport,
  changes: readonly DraftChange[],
  who: (view: LabelAccountView) => string,
  yourName: (view: LabelAccountView) => string | null,
): DraftOp {
  const batch: LabelBatchChange[] = changes.map((each) => each.batch);
  const rows: DraftRow[] = saidOf(report, changes, who, yourName).map((said) => {
    const view = report.accounts.find((one) => one.account === said.scope);
    return {
      id: JSON.stringify(batch[said.index]),
      group: said.scope === DEFAULTS ? 'defaults' : said.scope,
      groupTitle: said.scope === DEFAULTS ? TAG_ROWS_COPY.default : view === undefined ? said.scope : who(view),
      title: said.title,
      now: said.now,
      after: said.after,
      line: said.line,
      warn: said.warn,
    };
  });
  return {
    id: 'label',
    rows,
    prepare: { kind: 'labelApply', changes: batch },
    answer: (approvalId) => ({ kind: 'labelApply', changes: batch, appApproval: approvalId }),
    dryRun: {
      call: { kind: 'labelApplyPreview', changes: batch },
      read: (data) => readPreview(data, batch.length),
      bound: (prepared) => prepared.label?.effects,
    },
    failedRow: (message) => failedOf(message, batch),
  };
}

/** A change, as the review says it: Now → After as a person reads it, and whose it is. */
interface Said extends StepWords {
  readonly index: number;
  readonly scope: string;
}

/** Each change in the review's words, from what is saved: the defaults', or its account's. */
function saidOf(
  report: LabelReport,
  changes: readonly DraftChange[],
  who: (view: LabelAccountView) => string,
  yourName: (view: LabelAccountView) => string | null,
): Said[] {
  const defaults = defaultStates(report);
  return changes.map(({ scope, batch }, index) => {
    const words = (): StepWords => {
      if (scope === DEFAULTS) {
        if (batch.change === 'show') {
          return describeDefaults(
            report,
            defaults,
            { kind: 'switch', part: batch.part, on: batch.to === 'on' },
            yourName,
          );
        }
        const part = batch.change === 'name' ? 'name' : batch.change === 'word' ? 'word' : 'icon';
        const value =
          batch.change === 'name'
            ? batch.name
            : batch.change === 'word'
              ? batch.word
              : batch.change === 'icon'
                ? batch.icon
                : '';
        return describeDefaults(report, defaults, { kind: 'value', part, value }, yourName);
      }
      const view = report.accounts.find((each) => each.account === scope);
      const line = view === undefined ? scope : who(view);
      const you = view === undefined ? null : yourName(view);
      const states: TagStates | null = view === undefined ? null : accountStates(report, view, you);
      const following: TagStates = { ...defaults, name: { ...defaults.name, value: you ?? report.name } };
      if (batch.change === 'custom') return describeCustom(line);
      if (batch.change === 'style') {
        const name = you ?? report.name ?? LABEL_LOOK_COPY.yourSlackName;
        return batch.style === 'labelled'
          ? describePosts(line, view?.look?.phrase ?? null, name)
          : { title: DRAFT_COPY.postsAsApp(line), now: LABEL_LOOK_COPY.asYou, after: LABEL_LOOK_COPY.asApp };
      }
      if (states === null) return { title: line, now: '', after: '' };
      switch (batch.change) {
        case 'reset':
          return describeAccount(line, states, following, { kind: 'reset' });
        case 'show':
          return describeAccount(line, states, following, {
            kind: 'switch',
            part: batch.part,
            on: batch.to === 'default' ? following[batch.part].on : batch.to === 'on',
          });
        case 'accountDefault':
          return describeAccount(line, states, following, { kind: 'default', part: batch.part });
        case 'accountName':
          return describeAccount(line, states, following, { kind: 'value', part: 'name', value: batch.name });
        case 'accountWord':
          return describeAccount(line, states, following, { kind: 'value', part: 'word', value: batch.word });
        case 'accountIcon':
          return describeAccount(line, states, following, { kind: 'value', part: 'icon', value: batch.icon });
        default:
          return { title: line, now: '', after: '' };
      }
    };
    return { ...words(), index, scope };
  });
}

/**
 * The change a refusal names, from core's "change 2: …", as its words in the set it was sent with — so it is still
 * found once what applied is read again and the set is shorter — or none.
 */
function failedOf(message: string, sent: readonly LabelBatchChange[]): string | null {
  const found = /^change (\d+):/u.exec(message);
  const change = found === null ? undefined : sent[Number(found[1]) - 1];
  return change === undefined ? null : JSON.stringify(change);
}
