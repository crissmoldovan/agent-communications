/**
 * Review and approve, as a page in the editor's frame (screens rework design 2026-11-16, L7, J2; board
 * `workflow-review.html`), not a dialog: one toolbar — back, "Approve version 5 of client-asks", what runs until then,
 * the name typed to approve, Approve and switch on, and ⋯ with Copy the fingerprint — then what changed down the left
 * (each step by its title), the test cases' line and everything it does, folded; the workflow drawn afresh in the
 * middle, the changed steps marked; and what leaves this Mac down the right, with the exact change folded under it.
 *
 * How it is approved is `RuleReview`'s, unchanged (`useReviewApproval`): the typed name, `rule approve` for exactly
 * this approval and its digest, which Rust answers only for the activation the app prepared — the window never sees a
 * challenge — Approve in Terminal where the app cannot attest the person, and Back, or leaving, revokes. Every part the
 * workflow's author wrote is author text; nothing a sender wrote is in a preview.
 *
 * A version that starts a native session (design 2026-11-21 §8, §9.2, board `native-sessions.html`): What leaves this Mac
 * has Claude Code's row, and The session it starts gives the approval view's own lines for each start step, as the event
 * service built them. One the event service refused for a native session's reason (§7.10) is drawn the same way, with
 * the refusal and its fix in place of Approve and nothing to approve (`RefusedReviewPage`, `#approve-refused`): it was
 * never prepared, so leaving it revokes nothing, and there are no session lines, since no approval view was read.
 */
import { Button, InfoTip, Input } from '@cueplusplus/ui';
import { type ReactNode, useMemo, useState } from 'react';
import { type AccountNames, aliasOf } from '../../account-aliases.ts';
import { useBridge } from '../../bridge-context.tsx';
import { ListItem, ListItems, RowLines } from '../../components/ListItems.tsx';
import { LoadingLine } from '../../components/Loading.tsx';
import { OwnerConfirming } from '../../components/OwnerConfirming.tsx';
import { RowMenu } from '../../components/RowMenu.tsx';
import { TerminalResult } from '../../components/TerminalResult.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { changedSections } from '../../events-rules.ts';
import { useCall } from '../../hooks/use-call.ts';
import type { Call } from '../../ipc.ts';
import { readJudgeRoutes } from '../../providers.ts';
import { REVIEW_COPY } from '../../rule-editor/copy.ts';
import { asksHostedJudge, judgesAsked, whatChanges, whatLeaves } from '../../rule-editor/submit.ts';
import { approvalLines, PREVIEW_LINES_MAX } from '../../workflows/approve.ts';
import { inWords } from '../../workflows/canvas.ts';
import { compareDrafts, stepMarks } from '../../workflows/compare.ts';
import {
  NATIVE_REFUSAL_COPY,
  NATIVE_REFUSAL_FIXES,
  type NativeRefusal,
  type NativeRefusalFix,
} from '../../workflows/native-refusals.ts';
import { stepName } from '../../workflows/wall-fixes.ts';
import { Sentence } from '../events/parts.tsx';
import { LocalJudgeNotChecked, type PreparedReview, useReviewApproval } from '../events/RuleReview.tsx';
import { Designer } from './Designer.tsx';
import { EditorFrame } from './EditorFrame.tsx';
import { PAGE_WORDS } from './page/facts.ts';
import { stepsThatDiffer } from './page/words.ts';
import { viewOnlyContext } from './step-look.tsx';
import { TEST_COPY } from './test/copy.ts';

const JUDGE_ROUTES: Call = { kind: 'judgeRoutes' };

export const REVIEW_PAGE_COPY = {
  title: (ruleId: string, version: number, first: boolean) =>
    first ? `Approve ${ruleId}` : `Approve version ${version} of ${ruleId}`,
  nothingRuns: 'Nothing runs yet',
  onUntil: (version: number) => `Version ${version} is on until then`,
  back: 'Back to editing',
  changed: (version: number) => `What changed since version ${version}`,
  nothingChanged: 'Nothing changed in its steps',
  aNew: 'A new workflow',
  everything: 'Everything it does',
  leaves: 'What leaves this Mac',
  session: 'The session it starts',
  sessionOf: (step: string) => `The session ${step} starts`,
  exact: 'Exact change',
  more: 'More for this approval',
  copyFingerprint: 'Copy the fingerprint',
  offMac: 'Off macOS: approved in Terminal',
  changes: 'What changes',
  canvas: 'The workflow, as it would switch on',
  tooLong: (count: number) =>
    `It does ${count} things: more than anyone checks at a glance. Split it into smaller workflows.`,
  gate: (section: string) => section.charAt(0).toUpperCase() + section.slice(1),
  added: 'A new step',
  removed: 'Taken out',
  addCase: 'Add one ›',
} as const;

/** What changed in a step, as the review says it: the new version's side of `stepsThatDiffer`. */
function changeWords(what: string): string {
  if (what === PAGE_WORDS.its.removed) return REVIEW_PAGE_COPY.added;
  if (what === PAGE_WORDS.its.added) return REVIEW_PAGE_COPY.removed;
  return what;
}

/** What the review page draws, approvable or refused: the version, its document, the one that runs, and its parts. */
export type ShownReview = Pick<PreparedReview, 'ruleId' | 'version' | 'rule' | 'running' | 'cases' | 'sessions'>;

/**
 * The review page's frame, whatever it offers (board `workflow-review.html`): the toolbar with `actions`, what changed
 * down the left, the workflow drawn afresh, and what leaves this Mac down the right under `top`, with The session it
 * starts and the exact change. `busy` keeps "Add one ›" off while the toolbar works; `onBack` is Back's.
 */
function ReviewLayout({
  review,
  names,
  actions,
  top,
  busy,
  onBack,
  onAddCase,
}: {
  review: ShownReview;
  names: AccountNames;
  actions: ReactNode;
  top: ReactNode;
  busy: boolean;
  onBack: () => Promise<void>;
  onAddCase?: (() => void) | undefined;
}) {
  const [everythingOpen, setEverythingOpen] = useState(false);
  const before = review.running?.document ?? null;
  const first = review.running === null;
  const C = REVIEW_PAGE_COPY;
  // A hosted judge's words come from the event service's own routes table, as the dialog reads them.
  const hosted = asksHostedJudge(review.rule);
  const routes = useCall<unknown>(hosted ? JUDGE_ROUTES : null).result;
  const routesLoading = hosted && routes.state === 'loading';
  const leaves = whatLeaves(review.rule, routes.state === 'ready' ? readJudgeRoutes(routes.value) : null);
  const lines = approvalLines(review.rule);
  // A straight line has no steps to number: what it does is the gate's own lines, as the dialog says them.
  const straight = lines.length === 0 ? whatChanges(null, review.rule, (id) => aliasOf(names, id)) : [];
  // What changed since the version that runs, each step by its title (W1), and each part of the gate.
  const differs = useMemo(() => (before === null ? [] : stepsThatDiffer(review.rule, before)), [before, review.rule]);
  const gate = before === null ? [] : changedSections(before, review.rule).filter((each) => each !== 'where they go');
  const [picked, setPicked] = useState<string | null>(null);
  const selected = picked ?? differs[0]?.stepId ?? null;
  // Each change marked on the canvas, and the one the page shows ringed (board `workflow-review.html`).
  const marks = useMemo(() => {
    if (before === null) return null;
    const all = stepMarks(compareDrafts(before, review.rule), null);
    const shown = selected === null ? undefined : all.get(selected);
    if (selected !== null && shown !== undefined) all.set(selected, { ...shown, picked: true });
    return all;
  }, [before, review.rule, selected]);
  const sessions = review.sessions ?? [];
  const everything = (
    <ol
      data-slot="review-everything"
      className="m-0 flex flex-col gap-(--cue-space-2) pl-(--cue-space-5) text-fg-muted"
    >
      {lines.map((line) => (
        <li key={line.number} data-line={line.number}>
          <Sentence parts={inWords(review.rule, line.parts)} names={names} />
        </li>
      ))}
      {straight.map((line, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the lines come in the sections' fixed order.
        <li key={index} data-line={index + 1}>
          <Sentence parts={line} names={names} />
        </li>
      ))}
    </ol>
  );
  const exact = useMemo(() => JSON.stringify(review.rule, null, 2), [review.rule]);
  return (
    <EditorFrame
      slot="review"
      label={C.title(review.ruleId, review.version, first)}
      back={{ label: C.back, onBack: () => void onBack() }}
      title={C.title(review.ruleId, review.version, first)}
      state={
        first
          ? { tone: 'neutral', words: C.nothingRuns }
          : { tone: 'ok', words: C.onUntil(review.running?.version ?? 0) }
      }
      actions={actions}
      leftLabel={C.changes}
      leftWidth="w-72"
      left={
        <>
          <h3 className="m-0 font-semibold text-(length:--cue-text-body) text-fg">
            {first ? C.aNew : C.changed(review.running?.version ?? 0)}
          </h3>
          {first ? (
            everything
          ) : differs.length === 0 && gate.length === 0 ? (
            <p className="m-0 text-fg-muted">{C.nothingChanged}</p>
          ) : (
            <ListItems label={C.changed(review.running?.version ?? 0)}>
              {gate.map((section) => (
                <ListItem key={section} current={false} onOpen={() => undefined} disabled>
                  <RowLines title={C.gate(section)} />
                </ListItem>
              ))}
              {differs.map((each) => (
                <ListItem
                  key={each.stepId}
                  current={each.stepId === selected}
                  onOpen={() => setPicked(each.stepId)}
                  data-changed={each.stepId}
                >
                  <RowLines title={<UntrustedText text={each.title} />} meta={changeWords(each.what)} />
                </ListItem>
              ))}
            </ListItems>
          )}
          {review.cases == null ? null : review.cases === TEST_COPY.reviewNone ? (
            // None yet: the line quiet, and a way to add one (board `workflow-review.html`).
            <p
              data-slot="review-cases"
              data-none=""
              className="m-0 flex flex-wrap items-center gap-x-(--cue-space-2) border-border border-t pt-(--cue-space-2) text-(length:--cue-text-ui) text-fg-muted"
            >
              {review.cases}
              {onAddCase === undefined ? null : (
                <button
                  type="button"
                  data-slot="review-add-case"
                  disabled={busy}
                  onClick={() => void onBack().then(onAddCase)}
                  className="cursor-pointer border-0 bg-transparent p-0 text-accent hover:underline disabled:cursor-default disabled:opacity-50"
                >
                  {C.addCase}
                </button>
              )}
            </p>
          ) : (
            <p
              data-slot="review-cases"
              className="m-0 border-border border-t pt-(--cue-space-2) text-(length:--cue-text-ui) text-fg"
            >
              {review.cases}
            </p>
          )}
          {lines.length > PREVIEW_LINES_MAX ? (
            <p role="alert" className="m-0 text-(length:--cue-text-ui) text-warn">
              {C.tooLong(lines.length)}
            </p>
          ) : null}
          {first ? null : (
            <div className="flex flex-col gap-(--cue-space-2) border-border border-t pt-(--cue-space-2)">
              <button
                type="button"
                aria-expanded={everythingOpen}
                onClick={() => setEverythingOpen(!everythingOpen)}
                className="flex cursor-pointer items-center gap-(--cue-space-1) border-0 bg-transparent p-0 text-left text-(length:--cue-text-ui) text-fg-muted hover:text-fg"
              >
                <span aria-hidden="true">{everythingOpen ? '▾' : '›'}</span>
                {C.everything}
              </button>
              {everythingOpen ? everything : null}
            </div>
          )}
        </>
      }
      center={
        <Designer
          fill
          readOnly
          fresh
          document={review.rule}
          onChange={() => undefined}
          context={viewOnlyContext(names)}
          label={C.canvas}
          marks={marks}
          // The step picked on the left is brought into view, as a selection is.
          selected={selected}
          onSelect={() => undefined}
          onPick={(id) => setPicked(differs.some((each) => each.stepId === id) ? id : picked)}
        />
      }
      rightLabel={C.leaves}
      right={
        <>
          {top}
          <h3 className="m-0 font-semibold text-(length:--cue-text-body) text-fg">{C.leaves}</h3>
          {routesLoading ? <LoadingLine wide /> : null}
          <ul
            hidden={routesLoading || undefined}
            data-slot="review-leaves"
            className="m-0 flex list-none flex-col gap-(--cue-space-3) p-0 text-(length:--cue-text-ui) text-fg"
          >
            {leaves.map((line, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the lines come in the rule's fixed order.
              <li key={index}>
                <Sentence parts={line} names={names} />
              </li>
            ))}
            {judgesAsked(review.rule)
              .filter(({ judge }) => judge.kind === 'local-endpoint')
              .map(({ judge }) => (
                <LocalJudgeNotChecked
                  key={`${String(judge.judgeId)}@${String(judge.version)}`}
                  endpoint={judge.endpoint}
                  model={judge.model}
                />
              ))}
          </ul>
          {sessions.map((session) => (
            // The approval view's own lines, as the event service built them (§8): never the app's.
            <section
              key={session.step}
              data-slot="review-session"
              data-step={session.step}
              className="flex flex-col gap-(--cue-space-2) border-border border-t pt-(--cue-space-2)"
            >
              <h3 className="m-0 font-semibold text-(length:--cue-text-body) text-fg">
                {sessions.length === 1 ? (
                  C.session
                ) : (
                  <UntrustedText text={C.sessionOf(stepName(review.rule, session.step))} />
                )}
              </h3>
              <ul className="m-0 flex list-disc flex-col gap-(--cue-space-2) pl-(--cue-space-5) text-(length:--cue-text-ui) text-fg">
                {session.lines.map((line, index) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: the lines come in §8's fixed order.
                  <li key={index}>
                    <UntrustedText text={line} />
                  </li>
                ))}
              </ul>
            </section>
          ))}
          <details data-slot="exact-change" className="border-border border-t pt-(--cue-space-2)">
            <summary className="cursor-pointer text-(length:--cue-text-ui) text-fg-muted">{C.exact}</summary>
            <pre className="m-0 mt-(--cue-space-2) max-h-96 overflow-auto whitespace-pre-wrap break-all rounded-control bg-surface-2 p-(--cue-space-2) font-mono text-(length:--cue-text-label) text-fg-muted">
              <UntrustedText text={exact} />
            </pre>
          </details>
        </>
      }
    />
  );
}

export function ReviewPage({
  review,
  names,
  onApproved,
  onClosed,
  onDone,
  onAddCase,
}: {
  review: PreparedReview;
  names: AccountNames;
  onApproved: () => void;
  /** Revoked, or left: nothing was switched on. */
  onClosed: (problem: string | null) => void;
  /** Left after Approve in Terminal: whether it was approved there is read again, not assumed. */
  onDone: () => void;
  /**
   * "Add one ›" beside "No test cases" (board `workflow-review.html`): the review is left as Back leaves it — the
   * approval revoked — and the test cases open beside the canvas. Without it, the line says only that there are none.
   */
  onAddCase?: (() => void) | undefined;
}) {
  const bridge = useBridge();
  const { typed, setTyped, busy, asking, problem, atTerminal, opened, approve, approveInTerminal, back } =
    useReviewApproval(review, { onApproved, onClosed });
  const C = REVIEW_PAGE_COPY;
  return (
    <ReviewLayout
      review={review}
      names={names}
      busy={busy}
      onBack={back}
      onAddCase={onAddCase}
      actions={
        <>
          {atTerminal ? (
            opened === null ? (
              <Button size="sm" variant="primary" loading={busy} onClick={() => void approveInTerminal()}>
                {REVIEW_COPY.approveInTerminal}
              </Button>
            ) : (
              <Button size="sm" variant="primary" onClick={onDone}>
                {REVIEW_COPY.done}
              </Button>
            )
          ) : (
            <>
              <Input
                aria-label={REVIEW_COPY.typeToApprove(review.ruleId)}
                placeholder={REVIEW_COPY.typeToApprove(review.ruleId)}
                value={typed}
                spellCheck={false}
                autoComplete="off"
                className="w-56"
                onValueChange={(value: string) => setTyped(value)}
              />
              <Button
                size="sm"
                variant="primary"
                loading={busy}
                disabled={typed !== review.ruleId}
                onClick={() => void approve()}
              >
                {REVIEW_COPY.approve}
              </Button>
            </>
          )}
          <RowMenu
            always
            label={C.more}
            items={[
              { label: C.copyFingerprint, onSelect: () => void bridge.copyText(review.digest).catch(() => undefined) },
            ]}
          />
        </>
      }
      top={
        <>
          {asking ? <OwnerConfirming /> : null}
          {problem === null ? null : (
            <p role="alert" className="m-0 text-danger">
              <UntrustedText text={problem} />
            </p>
          )}
          {atTerminal ? (
            <div data-slot="at-terminal" className="flex flex-col gap-(--cue-space-1)">
              <p className="m-0 text-fg">
                {opened === null ? REVIEW_COPY.atTerminal : REVIEW_COPY.inTerminal(review.version)}
              </p>
              {opened === null ? null : <TerminalResult outcome={opened} />}
            </div>
          ) : null}
        </>
      }
    />
  );
}

/**
 * A version the event service refused for a native session's reason (design 2026-11-21 §8, §9.2, `#approve-refused`):
 * the review as it would be, Approve kept off, and the refusal at the head of what leaves this Mac with the one button
 * that fixes it — Agent sessions ›, AI accounts › or Back to editing (`onFix`). Nothing was prepared, so Back revokes
 * nothing; and with no approval view read, it has no session lines.
 */
export function RefusedReviewPage({
  review,
  refusal,
  names,
  onBack,
  onFix,
}: {
  review: ShownReview;
  refusal: NativeRefusal;
  names: AccountNames;
  onBack: () => void;
  /**
   * The fix pressed. Null where this window cannot open where a fix is made: Back to editing is then Back, and the
   * others are left out.
   */
  onFix: ((fix: NativeRefusalFix) => void) | null;
}) {
  const title = NATIVE_REFUSAL_COPY.titles[refusal.reason];
  const detail = NATIVE_REFUSAL_COPY.details[refusal.reason];
  const fix = NATIVE_REFUSAL_FIXES[refusal.reason];
  return (
    <ReviewLayout
      review={review}
      names={names}
      busy={false}
      onBack={async () => onBack()}
      actions={
        <>
          <Input
            aria-label={REVIEW_COPY.typeToApprove(review.ruleId)}
            placeholder={REVIEW_COPY.typeToApprove(review.ruleId)}
            value=""
            readOnly
            disabled
            className="w-56"
          />
          <Button size="sm" variant="primary" disabled title={title}>
            {REVIEW_COPY.approve}
          </Button>
        </>
      }
      top={
        <div
          role="alert"
          data-slot="review-refused"
          data-reason={refusal.reason}
          className="flex flex-col gap-(--cue-space-2) rounded-control bg-warn-subtle p-(--cue-space-3)"
        >
          <p className="m-0 flex items-center gap-(--cue-space-1) font-semibold text-fg">
            {title}
            {detail === undefined ? null : <InfoTip label={NATIVE_REFUSAL_COPY.why} text={detail} />}
          </p>
          {onFix === null && fix !== 'edit' ? null : (
            <div>
              <Button size="sm" variant="secondary" onClick={() => (onFix === null ? onBack() : onFix(fix))}>
                {NATIVE_REFUSAL_COPY.fixes[fix]}
              </Button>
            </div>
          )}
        </div>
      }
    />
  );
}
