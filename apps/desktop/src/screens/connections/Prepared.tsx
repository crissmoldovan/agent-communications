/**
 * A change Tools for agents prepares and the person approves, drawn as the one approve card (J2) — the paths the app
 * already uses for connections, unchanged: core prepares the change (`approvalPending` with its preview); on a Mac the
 * card's Approve answers that one approval in the app (`--app-approval`, `connections::run_app_approval`), elsewhere it
 * opens Terminal; Cancel revokes it, and so does leaving it; an approval core calls void is prepared again. A change
 * core applies at once, with nothing to approve, is done as soon as it is prepared.
 */
import { Button, Dialog, Spinner } from '@cueplusplus/ui';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { ChangeApproveCard } from '../../components/ChangePreview.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { type ChangeOutcome, useChange } from '../../hooks/use-change.ts';
import type { Call } from '../../ipc.ts';
import { SaidLine } from '../agents-parts.tsx';
import { MCP_COPY } from './copy.ts';

type Waiting = Extract<ChangeOutcome, { state: 'needsTerminal' }>;

/** What the card says of the change, beside core's exact text. */
export interface CardWords {
  /** What changes, after "Approve: ". */
  readonly what: string;
  readonly now?: ReactNode;
  readonly after?: ReactNode;
  readonly note?: ReactNode;
  /** What agents could then do, as its lead and its lines ("Agents in Work could then:"). */
  readonly could?: { readonly lead: string; readonly lines: readonly string[] } | undefined;
  readonly approveLabel?: string | undefined;
}

/** "Agents in Work could then:", and what they could, one plain line each. */
export function CouldThen({ lead, lines }: { lead: string; lines: readonly string[] }) {
  return (
    <div data-slot="approve-could" className="flex flex-col gap-(--cue-space-2)">
      <p className="m-0 text-fg">{lead}</p>
      <ul className="m-0 flex list-disc flex-col gap-(--cue-space-1) ps-(--cue-space-5) text-fg">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </div>
  );
}

/** One prepared change's card: the same change answered here, in Terminal, or cancelled. */
export function WaitingCard({
  waiting,
  words,
  approveHere,
  approveCall,
  failed,
  onApproved,
  onVoid,
  onCancelled,
  onTerminal,
  onRefused,
}: {
  waiting: Waiting;
  words: CardWords;
  approveHere: boolean;
  /** The call that answers this approval in the app. */
  approveCall: (approvalId: string) => Call;
  failed: (message: string) => string;
  onApproved: (data: unknown) => void;
  /** Core voided it: prepare it again. */
  onVoid: () => void;
  onCancelled: () => void;
  /** It went to Terminal to be confirmed there. */
  onTerminal: () => void;
  onRefused?: (() => void) | undefined;
}) {
  return (
    <ChangeApproveCard
      key={waiting.approvalId}
      change={waiting}
      what={words.what}
      now={words.now}
      after={words.after}
      note={words.note}
      body={words.could === undefined ? undefined : <CouldThen lead={words.could.lead} lines={words.could.lines} />}
      approveLabel={words.approveLabel}
      onDone={(result) => (result === 'cancelled' ? onCancelled() : onTerminal())}
      inApp={
        approveHere
          ? {
              title: words.what,
              approve: words.approveLabel ?? MCP_COPY.approve,
              call: approveCall(waiting.approvalId),
              failed,
              onApproved: (result) => onApproved(result.data),
              onVoid,
              ...(onRefused === undefined ? {} : { onRefused }),
            }
          : undefined
      }
    />
  );
}

/**
 * A change prepared as it opens, then its card: `prepare` is asked once (and again when core voids the approval), and
 * what came of it goes to `onApproved` (applied at once, or approved), `onCancelled`, or `onTerminal`.
 */
export function PreparedChange({
  prepare,
  approve,
  words,
  approveHere,
  failed,
  onApproved,
  onCancelled,
  onTerminal,
}: {
  prepare: Call;
  approve: (approvalId: string) => Call;
  words: CardWords;
  approveHere: boolean;
  failed: (message: string) => string;
  /** What it came to: `atOnce` when core applied it as it was prepared, with nothing to approve. */
  onApproved: (data: unknown, atOnce: boolean) => void;
  onCancelled: () => void;
  onTerminal: () => void;
}) {
  const change = useChange();
  const [waiting, setWaiting] = useState<Waiting | null>(null);
  const [said, setSaid] = useState<{ ok: boolean; text: ReactNode } | null>(null);
  const [busy, setBusy] = useState(true);
  const asked = useRef(false);
  const latest = useRef({ prepare, onApproved });
  latest.current = { prepare, onApproved };
  const run = useCallback(
    async (again: boolean) => {
      setBusy(true);
      const outcome = await change.run(latest.current.prepare);
      setBusy(false);
      if (outcome.state === 'needsTerminal') {
        setWaiting(outcome);
        setSaid(again ? { ok: true, text: MCP_COPY.prepareAgain } : null);
      } else if (outcome.state === 'applied') {
        setWaiting(null);
        latest.current.onApproved(outcome.data, true);
      } else {
        setWaiting(null);
        setSaid({
          ok: false,
          text: <UntrustedText text={[failed(outcome.message), outcome.hint].filter(Boolean).join(' ')} />,
        });
      }
    },
    [change, failed],
  );
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    void run(false);
  }, [run]);
  return (
    <div className="flex min-w-0 flex-col gap-(--cue-space-3)">
      {busy && waiting === null ? (
        <span role="status" className="flex items-center gap-(--cue-space-2) text-fg-muted">
          <Spinner size="sm" label={MCP_COPY.preparing} />
          {MCP_COPY.preparing}
        </span>
      ) : null}
      <SaidLine said={said} />
      {waiting === null ? null : (
        <WaitingCard
          waiting={waiting}
          words={words}
          approveHere={approveHere}
          approveCall={approve}
          failed={failed}
          onApproved={(data) => onApproved(data, false)}
          onVoid={() => {
            setWaiting(null);
            void run(true);
          }}
          onCancelled={onCancelled}
          onTerminal={onTerminal}
        />
      )}
    </div>
  );
}

/** A prepared change in a dialog of its own: its title, then the card; Done once it went to Terminal. */
export function PreparedDialog({
  title,
  onClose,
  ...prepared
}: Omit<Parameters<typeof PreparedChange>[0], 'onCancelled' | 'onTerminal'> & {
  title: string;
  onClose: () => void;
}) {
  const [inTerminal, setInTerminal] = useState(false);
  return (
    <Dialog.Root open onOpenChange={(open: boolean) => (open ? undefined : onClose())}>
      <Dialog.Content width="md" closeLabel={MCP_COPY.close}>
        <Dialog.Title>{title}</Dialog.Title>
        {inTerminal ? (
          <div className="flex flex-col gap-(--cue-space-3)">
            <p className="m-0 text-fg-muted">{MCP_COPY.inTerminal}</p>
            <div className="flex justify-end">
              <Button variant="primary" onClick={onClose}>
                {MCP_COPY.done}
              </Button>
            </div>
          </div>
        ) : (
          <PreparedChange {...prepared} onCancelled={onClose} onTerminal={() => setInTerminal(true)} />
        )}
      </Dialog.Content>
    </Dialog.Root>
  );
}
