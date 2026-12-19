/**
 * Review and approve (0.33.0, design §3.1, the prototype's dialog): the activation the editor prepared, as its own
 * preview says it — what changes, and what leaves this Mac — and the person's approval of it. On macOS, where the app
 * attests the person, they type the rule's name and press Approve and switch on; only that runs `rule approve`, for
 * exactly this approval and its digest, which Rust answers only for the activation the app prepared. Where it cannot
 * (Windows and Linux), or when the event service refuses the app's approval for that reason, the review offers Approve
 * in Terminal instead: the events service's `approve <approval-id>`, opened as Bind in Terminal is, which shows the
 * preview again and asks for its challenge there. Back, or leaving before the terminal opened, revokes the approval:
 * the new version is never switched on, and the one that runs keeps running.
 *
 * A workflow with steps (0.36.0) is reviewed from its numbered effects beside its graph, laid out afresh, and what
 * changed step by step (`Approve.tsx`); the typed name, the terminal and Back are the same.
 */
import { Button, Dialog, Field, FieldLabel, Input, Spinner } from '@cueplusplus/ui';
import { FlaskConical, Plus } from 'lucide-react';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { AccountNames } from '../../account-aliases.ts';
import { aliasOf } from '../../account-aliases.ts';
import { useBridge } from '../../bridge-context.tsx';
import { refusedAsUnattested } from '../../components/DoInTerminal.tsx';
import { LoadingLine } from '../../components/Loading.tsx';
import { activationProblem, OwnerConfirming } from '../../components/OwnerConfirming.tsx';
import { TerminalResult } from '../../components/TerminalResult.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { useCall } from '../../hooks/use-call.ts';
import { type Call, errorMessage, type TerminalOutcome } from '../../ipc.ts';
import { isMac } from '../../platform.ts';
import { localJudgeAddress, readJudgeRoutes, readLocalModelStatus } from '../../providers.ts';
import { REVIEW_COPY as COPY } from '../../rule-editor/copy.ts';
import { isObject, type JsonObject } from '../../rule-editor/model.ts';
import { asksHostedJudge, judgesAsked, whatChanges, whatLeaves } from '../../rule-editor/submit.ts';
import { Sentence } from './parts.tsx';

/**
 * A workflow with steps is approved from its numbered effects beside its graph (0.36.0, `Approve.tsx`), which loads with
 * the designer's chunk; a straight line keeps the review it always had.
 */
const FlowApproval = lazy(() =>
  import('../workflows/Approve.tsx').then((module) => ({ default: module.FlowApproval })),
);

/** An activation the editor prepared, waiting for the person. */
const JUDGE_ROUTES: Call = { kind: 'judgeRoutes' };

export interface PreparedReview {
  ruleId: string;
  version: number;
  approvalId: string;
  digest: string;
  /** The rule the activation would switch on, as its own preview says it. */
  rule: JsonObject;
  /** The version that runs now, and its document; null for a new rule. */
  running: { version: number; document: JsonObject | null } | null;
  /**
   * What a workflow's test cases come to on this version (0.37 round 3 §2.5): "9 of 9 test cases pass on this
   * version", or "No test cases". A line of the review, never part of what is approved.
   */
  cases?: string | null;
  /**
   * The sessions it starts, in the approval view's own words (native sessions design 2026-11-21 §8, §9.2): each start
   * step's lines, read before Approve. None for a version that starts none.
   */
  sessions?: readonly { readonly step: string; readonly lines: readonly string[] }[];
}

/**
 * A local judge is said to stay on this Mac, which only its server can say. The service asked it when this was prepared, and
 * refused a model it runs elsewhere; a server that can't be asked is not passed as fine. It is the person's own read of the
 * loopback address, and a line of the review, never part of what is approved.
 */
export function LocalJudgeNotChecked({ endpoint, model }: { endpoint: unknown; model: unknown }) {
  const address = localJudgeAddress(endpoint);
  const asked = address !== null && typeof model === 'string';
  const { result } = useCall<unknown>(asked ? { kind: 'judgeLocalStatus', url: address, model } : null);
  if (!asked || result.state === 'loading') return null;
  const status = result.state === 'ready' ? readLocalModelStatus(result.value) : null;
  if (status !== null && status.state !== 'nothing-answering' && status.state !== 'unrecognised') return null;
  return <li data-slot="local-not-checked">{COPY.localNotChecked(address, model)}</li>;
}

/**
 * The approval of a prepared review, whatever draws it (the dialog here; a workflow's review page, `Review.tsx`): the
 * typed name, Approve — `rule approve` for exactly this approval and its digest, which Rust answers only for the
 * activation the app prepared, the window never seeing its challenge — the Terminal fallback where the app cannot attest
 * the person, and Back, which revokes. Leaving it any other way revokes it too, a moment after it unmounts. On a Mac,
 * Approve goes to Rust as a set of one (`approval_set.rs`): macOS asks for the device's owner first, and while it does
 * the review says so (`asking`); declined, nothing is switched on and it stays waiting.
 */
export function useReviewApproval(
  review: PreparedReview,
  {
    onApproved,
    onClosed,
  }: {
    onApproved: () => void;
    /** Revoked, or left: nothing was switched on. */
    onClosed: (problem: string | null) => void;
  },
) {
  const bridge = useBridge();
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // Where the app cannot attest the person, the approval is the terminal's; on macOS too once the event service says so.
  const [atTerminal, setAtTerminal] = useState(() => !isMac());
  const [opened, setOpened] = useState<TerminalOutcome | null>(null);
  // Whether Approve or Back has the approval in hand: then leaving revokes nothing.
  const handled = useRef(false);
  const { approvalId, digest } = review;

  // Left behind — the editor closed, or the screen changed — revokes the approval as it goes, as `ChangePreview` does:
  // a moment after the unmount, so React's StrictMode rehearsal, which mounts it again at once, revokes nothing.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      setTimeout(() => {
        if (mounted.current || handled.current) return;
        handled.current = true;
        bridge.revokePreview(approvalId).catch(() => undefined);
      }, 0);
    };
  }, [bridge, approvalId]);

  const approve = async () => {
    if (typed !== review.ruleId) return;
    setBusy(true);
    setAsking(isMac());
    setProblem(null);
    handled.current = true;
    try {
      const result = await bridge.cli({ kind: 'eventsRuleApprove', approvalId, digest });
      if (result.status === 'ok') {
        onApproved();
        return;
      }
      handled.current = false;
      // The event service refuses an approval from a process it cannot attest as the person's app, or its words are too
      // long for one macOS prompt: approve it at a terminal instead, where the person types its challenge.
      if (result.status === 'failed' && refusedAsUnattested(result.code)) setAtTerminal(true);
      setProblem(activationProblem(COPY.notApproved, result));
    } catch (error) {
      handled.current = false;
      setProblem(`${COPY.notApproved}: ${errorMessage(error)}`);
    } finally {
      setBusy(false);
      setAsking(false);
    }
  };

  const approveInTerminal = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const outcome = await bridge.openInTerminal({ kind: 'ruleApprove', approvalId });
      // The approval is the terminal's now: leaving the dialog no longer revokes it. Back still does.
      handled.current = true;
      setOpened(outcome);
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const back = async () => {
    setBusy(true);
    handled.current = true;
    let revoked: string | null = null;
    try {
      const result = await bridge.revokePreview(approvalId);
      if (result.status !== 'ok') revoked = result.status === 'failed' ? result.message : COPY.revoked;
    } catch (error) {
      revoked = errorMessage(error);
    } finally {
      setBusy(false);
    }
    onClosed(revoked);
  };

  return { typed, setTyped, busy, asking, problem, atTerminal, opened, approve, approveInTerminal, back };
}

export function RuleReview({
  review,
  names,
  onApproved,
  onClosed,
  onDone,
}: {
  review: PreparedReview;
  names: AccountNames;
  onApproved: () => void;
  /** Revoked, or left: nothing was switched on. */
  onClosed: (problem: string | null) => void;
  /** Left after Approve in Terminal: whether it was approved there is read again, not assumed. */
  onDone: () => void;
}) {
  const { typed, setTyped, busy, asking, problem, atTerminal, opened, approve, approveInTerminal, back } =
    useReviewApproval(review, { onApproved, onClosed });
  const { digest } = review;
  const before = review.running?.document ?? null;
  const flow = isObject(review.rule.flow);
  const changes = flow ? [] : whatChanges(before, review.rule, (id) => aliasOf(names, id));
  // A hosted judge's words come from the event service's own routes table: what its provider keeps above all.
  const hosted = asksHostedJudge(review.rule);
  const routes = useCall<unknown>(hosted ? JUDGE_ROUTES : null).result;
  // Until the routes answer, what a hosted judge's company keeps isn't known: loading, not "could not be read".
  const routesLoading = hosted && routes.state === 'loading';
  const leaves = whatLeaves(review.rule, routes.state === 'ready' ? readJudgeRoutes(routes.value) : null);
  const localJudges = judgesAsked(review.rule).filter(({ judge }) => judge.kind === 'local-endpoint');
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        // Once the terminal has it, closing the dialog leaves it there: only Back revokes.
        if (open || busy) return;
        if (opened === null) void back();
        else onDone();
      }}
    >
      <Dialog.Content width={flow ? 'lg' : 'md'} showCloseButton={false}>
        <Dialog.Title>{COPY.title(review.version, review.ruleId)}</Dialog.Title>
        <Dialog.Description>
          {review.running === null ? COPY.nothingRuns : COPY.running(review.running.version)}
        </Dialog.Description>
        <div className="flex flex-col gap-(--cue-space-3)">
          {flow ? (
            <Suspense fallback={<Spinner size="sm" label={COPY.preparing} />}>
              <FlowApproval
                rule={review.rule}
                before={before}
                beforeVersion={review.running?.version ?? null}
                names={names}
              />
            </Suspense>
          ) : (
            <section aria-label={COPY.whatChanges} className="flex flex-col gap-(--cue-space-1)">
              <h3 className="font-medium text-fg">{COPY.whatChanges}</h3>
              <ul className="flex flex-col gap-(--cue-space-1)">
                {changes.map((line, index) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: the lines come in the sections' fixed order.
                  <li key={index} className="flex items-start gap-(--cue-space-2)">
                    <Plus aria-hidden="true" className="mt-0.5 size-(--cue-icon-sm) shrink-0 text-ok" />
                    <span>
                      <Sentence parts={line} names={names} />
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {review.cases == null ? null : (
            <p data-slot="review-cases" className="flex items-center gap-(--cue-space-2) text-fg">
              <FlaskConical aria-hidden="true" className="size-(--cue-icon-sm) shrink-0 text-fg-muted" />
              {review.cases}
            </p>
          )}
          <section aria-label={COPY.whatLeaves} className="rounded-control bg-warn-subtle p-(--cue-space-3)">
            <h3 className="font-semibold text-fg">{COPY.whatLeaves}</h3>
            {routesLoading ? <LoadingLine wide /> : null}
            <ul hidden={routesLoading || undefined} className="flex flex-col gap-(--cue-space-1)">
              {leaves.map((line, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: the lines come in the rule's fixed order.
                <li key={index}>
                  <Sentence parts={line} names={names} />
                </li>
              ))}
              {localJudges.map(({ judge }) => (
                <LocalJudgeNotChecked
                  key={`${String(judge.judgeId)}@${String(judge.version)}`}
                  endpoint={judge.endpoint}
                  model={judge.model}
                />
              ))}
            </ul>
          </section>
          <p className="text-(length:--cue-text-label) text-fg-muted">
            {COPY.fingerprint}: <span className="break-all font-mono">{digest}</span>
          </p>
          {atTerminal ? (
            <div data-slot="at-terminal" className="flex flex-col gap-(--cue-space-1)">
              <p className="text-fg">{opened === null ? COPY.atTerminal : COPY.inTerminal(review.version)}</p>
              {opened === null ? null : <TerminalResult outcome={opened} />}
            </div>
          ) : (
            <Field name="confirm">
              <FieldLabel>{COPY.typeToApprove(review.ruleId)}</FieldLabel>
              <Input
                value={typed}
                spellCheck={false}
                autoComplete="off"
                onValueChange={(value: string) => setTyped(value)}
              />
            </Field>
          )}
          {asking ? <OwnerConfirming /> : null}
          {problem === null ? null : (
            <p role="alert" className="text-danger">
              <UntrustedText text={problem} />
            </p>
          )}
        </div>
        <Dialog.Footer>
          <Button variant="ghost" disabled={busy} onClick={() => void back()}>
            {COPY.back}
          </Button>
          {!atTerminal ? (
            <Button variant="primary" loading={busy} disabled={typed !== review.ruleId} onClick={() => void approve()}>
              {COPY.approve}
            </Button>
          ) : opened === null ? (
            <Button variant="primary" loading={busy} onClick={() => void approveInTerminal()}>
              {COPY.approveInTerminal}
            </Button>
          ) : (
            <Button variant="primary" onClick={onDone}>
              {COPY.done}
            </Button>
          )}
        </Dialog.Footer>
      </Dialog.Content>
    </Dialog.Root>
  );
}
