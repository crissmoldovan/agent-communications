/**
 * One draft per page, applied in one review (the owner, 2026-11-18: "I make the changes and then a banner says 'Apply
 * your changes', and it prevents me from navigating away … When I say 'Review and approve', it shows me what it's going
 * to do in a pop-up. Then, when I approve, it shows a spinner, and then everything is applied"). How agents sign, an
 * account's page, Updates, Search on this Mac and the event service's switch each hold one.
 *
 * - A page's parts change only their own state, and say what that comes to as `DraftOp`s: each the existing call that
 *   applies it, with the rows the review lists for it (`useDraftPart`). Nothing goes to core until Approve.
 * - While a part holds changes, the banner (`DraftBar`) counts them, with Discard and Review and approve; every way out
 *   asks first — Stay, or Discard and leave (`leave-guard.ts`).
 * - Review and approve lists every change, grouped, Now → After, marking those that wait for the person's yes; core's
 *   own words, where core can say them without writing anything (a dry run), under Exact change.
 * - Approve prepares each change through its own call, in order: what only takes away applies there and then; what waits
 *   comes back with core's preview. A preview that says otherwise than the dry run the review showed stops it, and the
 *   review is read again. Then one call answers the whole set (`approvalSetAnswer`): Rust asks macOS once for the
 *   device's owner, in words it builds from core's previews alone, and answers each in order. A set with nothing that
 *   waits asks nobody. A Rust act (the event service's switch) runs last.
 * - Applied, the parts read again, the banner goes and a toast says so. Refused, the review names the change; what
 *   applied is read again, and the rest of the draft stays. Where nothing attests the app, each waiting change is
 *   approved in Terminal.
 */
import { AlertDialog, Button, Chip, Dialog, Toast, useToast } from '@cueplusplus/ui';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useBridge } from '../bridge-context.tsx';
import { type Call, type CliResult, errorMessage, type TerminalOutcome } from '../ipc.ts';
import { useLeaveGuard } from '../leave-guard.ts';
import { APPROVE_CARD_COPY, ApproveCard } from './ApproveCard.tsx';
import { refusedAsUnattested, setupsAtTerminal } from './DoInTerminal.tsx';
import { OwnerConfirming } from './OwnerConfirming.tsx';
import { TerminalResult } from './TerminalResult.tsx';
import { UntrustedText } from './UntrustedText.tsx';

export const DRAFT_COPY = {
  /** The banner (board: "Apply your changes"): how many, and the two ways on. */
  notApplied: (count: number) => `${count} ${count === 1 ? 'change' : 'changes'} not applied`,
  discard: 'Discard',
  review: 'Review and approve',
  /** The review's title. */
  reviewTitle: 'Review and approve',
  approveInTerminal: 'Approve in Terminal',
  needsApproval: 'Needs approval',
  failed: 'Failed',
  close: 'Close',
  reading: 'Reading what core will do…',
  /** The toast once it is applied. */
  applied: 'Applied',
  /** Leaving with changes not applied. */
  leaveTitle: (count: number) => `${count} ${count === 1 ? 'change' : 'changes'} not applied`,
  stay: 'Stay',
  discardAndLeave: 'Discard and leave',
  /** What a refusal says, from core's words. */
  notApproved: (message: string) => `Not applied: ${message}`,
  /** Core's words for the set moved between the review and the approval: it is shown again, and not answered. */
  changedSince: 'What this does changed since you opened it. Review it again.',
  /** A change that only takes away came back waiting. */
  unexpected: 'core asked for an approval this change should not need',
  postsAsApp: (who: string) => `${who} posts as the app`,
  /** Beside what the draft changed and is not applied yet. */
  changedMark: 'Changed',
  on: 'On',
  off: 'Off',
} as const;

/** A quiet mark beside what the draft changed and is not applied yet: a dot and the word, never a stripe. */
export function DraftMark() {
  return (
    <span
      data-slot="draft-changed"
      className="inline-flex shrink-0 items-center gap-(--cue-space-1) text-(length:--cue-text-label) text-warn"
    >
      <span aria-hidden="true" className="size-[0.375rem] shrink-0 rounded-full bg-warn" />
      {DRAFT_COPY.changedMark}
    </span>
  );
}

/** On or Off, as the review says a switch. */
export function onOff(on: boolean): string {
  return on ? DRAFT_COPY.on : DRAFT_COPY.off;
}

/** What core answered a change that waits: its approval, its preview and, for a label batch, what it binds. */
export type Pending = Extract<CliResult, { status: 'approvalPending' }>;

/** One change as the review lists it: whose, Now → After. */
export interface DraftRow {
  /** Unique in the page's draft, and the same once what applied is read again. */
  readonly id: string;
  /** Its group, and the group's title. */
  readonly group: string;
  readonly groupTitle: string;
  readonly title: string;
  readonly now: string;
  readonly after: string;
  readonly line?: string | undefined;
  readonly warn?: boolean | undefined;
  /** Whether it waits for the person's yes, where the page knows; a dry run's answer comes first. */
  readonly waits?: boolean | undefined;
}

/** What core's dry run of an op says. */
export interface DryRunRead {
  /** For each of the op's rows, in order: whether it waits. */
  readonly waits: readonly boolean[];
  /** Core's words, under Exact change. */
  readonly exact: string;
  /** The lines core's approval binds: what it prepared binds the same, word for word, or it changed since the review. */
  readonly effects: readonly string[];
}

/** One thing the draft does: the existing call that applies it, and the rows it is in the review. */
export interface DraftOp {
  readonly id: string;
  /** What the review lists for it; none where it carries on the op before it (one rule of several taken away). */
  readonly rows: readonly DraftRow[];
  /** Core's call: it applies at once, or prepares one approval. */
  readonly prepare?: Call | undefined;
  /** The call that answers its approval in the app; none for one that only takes away, which never waits. */
  readonly answer?: ((approvalId: string) => Call) | undefined;
  /**
   * Core's dry run: read as the review opens, and Approve waits for it. `bound` is the lines the approval core prepared
   * binds, as Rust read them from core's answer; they must be the dry run's, word for word, or nothing is answered.
   */
  readonly dryRun?:
    | {
        readonly call: Call;
        readonly read: (data: unknown) => DryRunRead | null;
        readonly bound: (prepared: Pending) => readonly string[] | undefined;
      }
    | undefined;
  /** A Rust act (the event service's switch), run once the rest is applied. */
  readonly act?: (() => Promise<void>) | undefined;
  /** The row a refusal names, from core's words; else its first. */
  readonly failedRow?: ((message: string) => string | null) | undefined;
}

/** One part's draft, as the page's kit holds it. */
export interface DraftSource {
  /** Where its ops come in the set: lower first. */
  readonly order: number;
  readonly ops: readonly DraftOp[];
  /** Empties it: Discard, or leaving. */
  discard(): void;
  /** Applied: empties it, once it is read again. */
  applied(): void;
  /** Reads what it shows again. */
  reload(): Promise<void>;
}

interface Host {
  register(id: string, source: DraftSource | null): void;
}

interface KitState {
  readonly count: number;
  discard(): void;
  review(): void;
}

const HostContext = createContext<Host | null>(null);
const KitContext = createContext<KitState | null>(null);

/** The page's kit, if one holds this part: a part makes its own only where none does. */
export function useDraftHost(): Host | null {
  return useContext(HostContext);
}

/** The banner's count and buttons; null outside a kit. */
export function useDraftKit(): KitState | null {
  return useContext(KitContext);
}

/** What an op is, as words: the same words are the same op, whatever its functions' identity. */
function opKey(op: DraftOp): unknown {
  return {
    id: op.id,
    rows: op.rows,
    prepare: op.prepare ?? null,
    answers: op.answer !== undefined,
    dryRun: op.dryRun?.call ?? null,
    acts: op.act !== undefined,
  };
}

/**
 * Puts a part's draft in the page's kit while it is mounted: its ops in order, how to empty it, and how to read it again.
 * Held by what the ops say, so a part may build them afresh on every render.
 */
export function useDraftPart(
  id: string,
  part: { order: number; ops: readonly DraftOp[]; discard(): void; reload(): Promise<void> },
): void {
  const host = useContext(HostContext);
  const latest = useRef(part);
  latest.current = part;
  const key = JSON.stringify([part.order, part.ops.map(opKey)]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` is the ops, as their words; the rest is read through `latest`.
  const source = useMemo<DraftSource>(
    () => ({
      order: latest.current.order,
      ops: latest.current.ops,
      discard: () => latest.current.discard(),
      applied: () => latest.current.discard(),
      reload: () => latest.current.reload(),
    }),
    [key],
  );
  useEffect(() => {
    host?.register(id, source);
  }, [host, id, source]);
  useEffect(
    () => () => {
      host?.register(id, null);
    },
    [host, id],
  );
}

/**
 * A page's one draft: its parts' ops in order, the banner's state, the way-out question and the review. `what` says the
 * set in the review's heading.
 */
export function DraftKit({ what, children }: { what: (count: number) => string; children: ReactNode }) {
  const [sources, setSources] = useState<ReadonlyMap<string, DraftSource>>(() => new Map());
  const [reviewing, setReviewing] = useState(false);
  const [leaving, setLeaving] = useState<{ go: () => void } | null>(null);
  const register = useCallback((id: string, source: DraftSource | null) => {
    setSources((now) => {
      if ((now.get(id) ?? null) === source) return now;
      const next = new Map(now);
      if (source === null) next.delete(id);
      else next.set(id, source);
      return next;
    });
  }, []);
  const host = useMemo<Host>(() => ({ register }), [register]);
  const ordered = useMemo(() => [...sources.values()].sort((a, b) => a.order - b.order), [sources]);
  const ops = useMemo(() => ordered.flatMap((source) => source.ops), [ordered]);
  const count = ops.reduce((sum, op) => sum + op.rows.length, 0);
  const latest = useRef(ordered);
  latest.current = ordered;
  const discard = useCallback(() => {
    for (const source of latest.current) source.discard();
  }, []);
  useLeaveGuard(count > 0, (go) => setLeaving({ go }));
  const kit = useMemo<KitState>(() => ({ count, discard, review: () => setReviewing(true) }), [count, discard]);
  return (
    <Toast.Provider>
      <HostContext.Provider value={host}>
        <KitContext.Provider value={kit}>
          {children}
          {reviewing && count > 0 ? (
            <Review
              ops={ops}
              what={what(count)}
              reload={async () => {
                await Promise.all(latest.current.map((source) => source.reload()));
              }}
              onApplied={() => {
                for (const source of latest.current) source.applied();
              }}
              onClose={() => setReviewing(false)}
            />
          ) : null}
          <AlertDialog.Root
            open={leaving !== null}
            onOpenChange={(open: boolean) => {
              if (!open) setLeaving(null);
            }}
          >
            <AlertDialog.Content data-slot="draft-leave">
              <AlertDialog.Title>{DRAFT_COPY.leaveTitle(count)}</AlertDialog.Title>
              <AlertDialog.Footer>
                <AlertDialog.Cancel autoFocus>{DRAFT_COPY.stay}</AlertDialog.Cancel>
                <AlertDialog.Action
                  tone="danger"
                  onClick={() => {
                    const go = leaving?.go;
                    setLeaving(null);
                    discard();
                    go?.();
                  }}
                >
                  {DRAFT_COPY.discardAndLeave}
                </AlertDialog.Action>
              </AlertDialog.Footer>
            </AlertDialog.Content>
          </AlertDialog.Root>
        </KitContext.Provider>
      </HostContext.Provider>
      {/* A hairline all round, never a stripe down its left edge (the hard rule): the toast's own rail is put back. */}
      <Toast.Viewport toastClassName="border-l border-l-border" />
    </Toast.Provider>
  );
}

/** The banner at the top of the page, while its draft holds changes: the count, Discard, Review and approve. */
export function DraftBar() {
  const kit = useDraftKit();
  const count = kit?.count ?? 0;
  if (kit === null || count === 0) return null;
  // Sticky on the page's own ground, so what scrolls under it never shows through its tint.
  return (
    <div className="sticky top-0 z-10 min-w-0 bg-bg">
      <section
        aria-label={DRAFT_COPY.notApplied(count)}
        data-slot="draft-bar"
        className="flex min-w-0 flex-wrap items-center gap-(--cue-space-3) rounded-surface border border-warn bg-(--cue-warn-soft) px-(--cue-space-4) py-(--cue-space-3)"
      >
        <span aria-hidden="true" className="size-[0.5rem] shrink-0 rounded-full bg-warn" />
        <span data-slot="draft-count" className="min-w-0 flex-1 font-semibold text-(length:--cue-text-body) text-fg">
          {DRAFT_COPY.notApplied(count)}
        </span>
        <span className="flex shrink-0 items-center gap-(--cue-space-2)">
          <Button size="sm" variant="secondary" data-slot="draft-discard" onClick={kit.discard}>
            {DRAFT_COPY.discard}
          </Button>
          <Button size="sm" variant="primary" data-slot="draft-review" onClick={kit.review}>
            {DRAFT_COPY.review}
          </Button>
        </span>
      </section>
    </div>
  );
}

/** What `approvalSetAnswer` answers: how many applied, and the one that did not. */
interface SetAnswered {
  readonly answered: number;
  /** Where the set's words did not fit one prompt (`APP_SET_TOO_LONG`): how many, from the first, do. */
  readonly fits: number;
  readonly failed: {
    readonly index: number;
    readonly code: string;
    readonly message: string;
    readonly hint: string | null;
  } | null;
}

function readSetAnswered(data: unknown): SetAnswered | null {
  if (typeof data !== 'object' || data === null) return null;
  const value = data as { answered?: unknown; fits?: unknown; failed?: unknown };
  if (typeof value.answered !== 'number') return null;
  const fits = typeof value.fits === 'number' ? value.fits : 0;
  if (value.failed === null || value.failed === undefined) return { answered: value.answered, fits, failed: null };
  const failed = value.failed as { index?: unknown; code?: unknown; message?: unknown; hint?: unknown };
  if (typeof failed.index !== 'number' || typeof failed.message !== 'string') return null;
  return {
    answered: value.answered,
    fits,
    failed: {
      index: failed.index,
      code: typeof failed.code === 'string' ? failed.code : '',
      message: failed.message,
      hint: typeof failed.hint === 'string' ? failed.hint : null,
    },
  };
}

/**
 * Whether what core prepared is what the person reviewed: the lines its approval binds, as Rust read them from core's
 * answer, are the dry run's, word for word. Without either, it is not.
 */
export function sameAsDryRun(bound: readonly string[] | undefined, dry: DryRunRead | undefined): boolean {
  return bound !== undefined && dry !== undefined && JSON.stringify(bound) === JSON.stringify(dry.effects);
}

/** A change prepared and waiting: its op, and what core answered. */
interface Waiting {
  readonly op: DraftOp;
  readonly approvalId: string;
  readonly pending: Pending;
}

/** Why it stopped: the words, and the row they name. */
interface Problem {
  readonly text: string;
  readonly failed: string | null;
}

/**
 * Review and approve (board: a pop-up): every change, grouped, Now → After, those that wait marked; core's words under
 * Exact change; Approve, with its spinner, until it is applied or refused.
 */
function Review({
  ops,
  what,
  reload,
  onApplied,
  onClose,
}: {
  ops: readonly DraftOp[];
  what: string;
  reload: () => Promise<void>;
  onApplied: () => void;
  onClose: () => void;
}) {
  const bridge = useBridge();
  const toast = useToast();
  const [dry, setDry] = useState<Readonly<Record<string, DryRunRead>>>({});
  const [reads, setReads] = useState(0);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  // Refused in the app as unattested, or off a Mac: each waiting change is the terminal's from here on.
  const [terminal, setTerminal] = useState<readonly Waiting[] | null>(null);
  const [opened, setOpened] = useState<TerminalOutcome | null>(null);

  const failedRowOf = (op: DraftOp, message: string): string | null =>
    op.failedRow?.(message) ?? op.rows[0]?.id ?? null;

  // Core's own words for each op that has a dry run, read without writing anything, each time the set is another.
  const dryCalls = ops.flatMap((op) => (op.dryRun === undefined ? [] : [{ op, call: op.dryRun.call }]));
  const key = JSON.stringify(dryCalls.map((each) => each.call));
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` is the set of dry runs, as its words; `reads` reads it again.
  useEffect(() => {
    let live = true;
    setDry({});
    void (async () => {
      const read: Record<string, DryRunRead> = {};
      for (const { op, call } of dryCalls) {
        try {
          const result = await bridge.cli(call);
          if (!live) return;
          if (result.status === 'ok') {
            const said = op.dryRun?.read(result.data) ?? null;
            if (said !== null) read[op.id] = said;
          } else if (result.status === 'failed') {
            setProblem({ text: DRAFT_COPY.notApproved(result.message), failed: failedRowOf(op, result.message) });
          }
        } catch (error) {
          if (live) setProblem({ text: DRAFT_COPY.notApproved(errorMessage(error)), failed: null });
        }
      }
      if (live) setDry(read);
    })();
    return () => {
      live = false;
    };
  }, [bridge, key, reads]);

  const revoke = (waiting: readonly Waiting[]) => {
    for (const each of waiting) bridge.revokePreview(each.approvalId).catch(() => undefined);
  };
  const refused = async (op: DraftOp | null, message: string, hint: string | null) => {
    // What applied at once is read again; the rest of the draft stays.
    await reload();
    setProblem({
      text: [DRAFT_COPY.notApproved(message), hint].filter(Boolean).join(' '),
      failed: op === null ? null : failedRowOf(op, message),
    });
  };
  const done = async (set: readonly DraftOp[]) => {
    // A Rust act comes last, once what core holds is applied.
    for (const op of set) if (op.act !== undefined) await op.act();
    await reload();
    onApplied();
    toast.add({ title: DRAFT_COPY.applied, tone: 'ok', timeout: 2500 });
    onClose();
  };

  const approve = async () => {
    const set = [...ops];
    setBusy(true);
    setProblem(null);
    const waiting: Waiting[] = [];
    try {
      for (const op of set) {
        if (op.prepare === undefined) continue;
        const prepared = await bridge.cli(op.prepare);
        if (prepared.status === 'ok') continue;
        if (prepared.status === 'approvalPending' && op.answer !== undefined) {
          waiting.push({ op, approvalId: prepared.approvalId, pending: prepared });
          continue;
        }
        if (prepared.status === 'approvalPending') {
          // A change that only takes away never waits: nothing is sent to answer it.
          revoke([...waiting, { op, approvalId: prepared.approvalId, pending: prepared }]);
          await refused(op, DRAFT_COPY.unexpected, null);
          return;
        }
        revoke(waiting);
        await refused(
          op,
          prepared.status === 'failed' ? prepared.message : 'core did not apply it',
          prepared.status === 'failed' ? prepared.hint : null,
        );
        return;
      }
      // Answered only for what the person reviewed: what core prepared binds the dry run's lines, word for word. Otherwise
      // nothing is answered, every approval is taken back, and the review reads core's words again.
      const moved = waiting.some(
        (each) => each.op.dryRun !== undefined && !sameAsDryRun(each.op.dryRun.bound(each.pending), dry[each.op.id]),
      );
      if (moved) {
        revoke(waiting);
        await reload();
        setReads((now) => now + 1);
        setProblem({ text: DRAFT_COPY.changedSince, failed: null });
        return;
      }
      if (waiting.length === 0) {
        await done(set);
        return;
      }
      // Every change that waits, answered in as few sets as macOS can name whole (security review of the set call): Rust
      // asks nothing for a set whose words don't fit one prompt, and says how many, from the first, do. Each set is its
      // own prompt, in order, stopping at the first not applied; a change whose own words never fit is the terminal's.
      const answerOf = (each: Waiting) => (each.op.answer as (id: string) => Call)(each.approvalId);
      let rest: readonly Waiting[] = waiting;
      let size = rest.length;
      const atTerminal: Waiting[] = [];
      while (rest.length > 0) {
        const sending = rest.slice(0, size);
        let answered: Awaited<ReturnType<typeof bridge.cli>>;
        try {
          answered = await bridge.cli({ kind: 'approvalSetAnswer', answers: sending.map(answerOf) });
        } catch (error) {
          if (setupsAtTerminal()) {
            setTerminal([...atTerminal, ...rest]);
            await reload();
            return;
          }
          throw error;
        }
        if (answered.status === 'failed') {
          if (refusedAsUnattested(answered.code)) {
            setTerminal([...atTerminal, ...rest]);
            await reload();
            return;
          }
          // Not answered: nothing waits on in the tray, and the rest of the draft stays.
          revoke([...atTerminal, ...rest]);
          await refused(null, answered.message, answered.hint);
          return;
        }
        const said = answered.status === 'ok' ? readSetAnswered(answered.data) : null;
        if (said === null) {
          revoke([...atTerminal, ...rest]);
          await refused(null, 'its answer could not be read', null);
          return;
        }
        if (said.failed?.code === 'APP_SET_TOO_LONG' && said.answered === 0) {
          if (said.fits > 0 && said.fits < sending.length) {
            size = said.fits;
          } else {
            atTerminal.push(rest[0] as Waiting);
            rest = rest.slice(1);
            size = rest.length;
          }
          continue;
        }
        if (said.failed !== null) {
          const stopped = sending[said.failed.index];
          const left = rest.slice(said.failed.index);
          if (refusedAsUnattested(said.failed.code)) {
            setTerminal([...atTerminal, ...left]);
            await reload();
            return;
          }
          revoke([...atTerminal, ...left]);
          await refused(stopped?.op ?? null, said.failed.message, said.failed.hint);
          return;
        }
        rest = rest.slice(sending.length);
        size = rest.length;
      }
      if (atTerminal.length > 0) {
        setTerminal(atTerminal);
        await reload();
        return;
      }
      await done(set);
    } catch (error) {
      revoke(waiting);
      setProblem({ text: DRAFT_COPY.notApproved(errorMessage(error)), failed: null });
    } finally {
      setBusy(false);
    }
  };

  const inTerminal = async () => {
    const first = terminal?.[0];
    if (first === undefined || first.op.prepare === undefined) return;
    setBusy(true);
    try {
      setOpened(await bridge.openInTerminal({ kind: 'change', call: first.op.prepare, revoke: first.approvalId }));
      setTerminal((now) => (now === null ? null : now.slice(1)));
    } catch (error) {
      setProblem({ text: errorMessage(error), failed: null });
    } finally {
      setBusy(false);
    }
  };

  const groups: { group: string; title: string; items: { row: DraftRow; op: DraftOp; at: number }[] }[] = [];
  for (const op of ops) {
    op.rows.forEach((row, at) => {
      let group = groups.find((one) => one.group === row.group);
      if (group === undefined) {
        group = { group: row.group, title: row.groupTitle, items: [] };
        groups.push(group);
      }
      group.items.push({ row, op, at });
    });
  }
  const waits = (op: DraftOp, at: number, row: DraftRow) => {
    const read = dry[op.id];
    return read === undefined ? row.waits === true : read.waits[at] === true;
  };
  const exactLines = ops.flatMap((op) => {
    if (op.dryRun === undefined) return [];
    const read = dry[op.id];
    return [read === undefined ? DRAFT_COPY.reading : read.exact];
  });
  const exact = exactLines.length === 0 ? undefined : exactLines.join('\n\n');
  const left = terminal?.length ?? 0;
  // Approve waits until core's words for every op that has a dry run are read.
  const reading = dryCalls.some(({ op }) => dry[op.id] === undefined);

  return (
    <Dialog.Root
      open
      onOpenChange={(next: boolean) => {
        if (!next && !busy) onClose();
      }}
    >
      <Dialog.Content width="md" closeLabel={DRAFT_COPY.close} data-slot="draft-review">
        <Dialog.Title>{DRAFT_COPY.reviewTitle}</Dialog.Title>
        <ApproveCard
          what={what}
          body={
            <div className="flex flex-col gap-(--cue-space-4)">
              {groups.map((group) => (
                <section
                  key={group.group}
                  data-slot="review-group"
                  data-scope={group.group}
                  className="flex min-w-0 flex-col gap-(--cue-space-2)"
                >
                  <h4 className="m-0 font-semibold text-(length:--cue-text-ui) text-fg-subtle">
                    <UntrustedText text={group.title} />
                  </h4>
                  <ul className="m-0 flex list-none flex-col gap-(--cue-space-2) p-0">
                    {group.items.map(({ row, op, at }) => (
                      <li
                        key={row.id}
                        data-slot="review-change"
                        data-change={row.id}
                        data-waits={waits(op, at, row) ? '' : undefined}
                        data-failed={problem?.failed === row.id ? '' : undefined}
                        className="flex min-w-0 flex-col gap-(--cue-space-1) rounded-control border border-border bg-bg px-(--cue-space-3) py-(--cue-space-2)"
                      >
                        <span className="flex min-w-0 flex-wrap items-center gap-(--cue-space-2)">
                          <span data-slot="review-title" className="min-w-0 break-words font-medium text-fg">
                            <UntrustedText text={row.title} />
                          </span>
                          {waits(op, at, row) ? (
                            <Chip tone="warn" variant="tinted" data-slot="review-needs">
                              {DRAFT_COPY.needsApproval}
                            </Chip>
                          ) : null}
                          {problem?.failed === row.id ? (
                            <Chip tone="danger" variant="tinted" data-slot="review-failed">
                              {DRAFT_COPY.failed}
                            </Chip>
                          ) : null}
                        </span>
                        {row.line === undefined ? null : (
                          <span className={`text-(length:--cue-text-ui) ${row.warn ? 'text-warn' : 'text-fg-muted'}`}>
                            {row.line}
                          </span>
                        )}
                        <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-(--cue-space-3) text-(length:--cue-text-ui)">
                          <dt className="text-fg-subtle">{APPROVE_CARD_COPY.now}</dt>
                          <dd data-slot="review-now" className="m-0 min-w-0 break-words text-fg">
                            <UntrustedText text={row.now} />
                          </dd>
                          <dt className="text-fg-subtle">{APPROVE_CARD_COPY.after}</dt>
                          <dd data-slot="review-after" className="m-0 min-w-0 break-words text-fg">
                            <UntrustedText text={row.after} />
                          </dd>
                        </dl>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          }
          exact={exact === undefined ? undefined : <UntrustedText text={exact} />}
          onCancel={onClose}
          onApprove={terminal === null ? () => void approve() : left > 0 ? () => void inTerminal() : undefined}
          approveLabel={terminal === null ? APPROVE_CARD_COPY.approve : DRAFT_COPY.approveInTerminal}
          busy={busy ? 'approve' : null}
          disabled={reading && terminal === null}
          result={
            busy || problem !== null || opened !== null ? (
              <>
                {busy && terminal === null ? <OwnerConfirming /> : null}
                {opened === null ? null : <TerminalResult outcome={opened} />}
                {problem === null ? null : (
                  <p role="alert" data-slot="review-problem" className="m-0 text-danger">
                    <UntrustedText text={problem.text} />
                  </p>
                )}
              </>
            ) : undefined
          }
        />
      </Dialog.Content>
    </Dialog.Root>
  );
}
