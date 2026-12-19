/**
 * Turning Laya on, in the app (screens rework design 2026-11-16, §8; events design D2's note of 2026-11-16): the local
 * judge, which runs on this Mac and which macOS keeps off the network. Self-contained, so a screen opens it and is told
 * when Laya is on: phase 5b wires it into the workspace's AI journey (Judging).
 *
 * The approve card (J2) says what changes; Turn on has Rust ask macOS for the device's owner (Touch ID or the login
 * password; desktop design DA18 part 2), and only on its yes run the event service's `judge setup laya`, which approves
 * Laya's enablement as the person's act, through judge setup's path. While macOS asks, the sheet says so; a cancelled
 * prompt turns nothing on, in one line. Then its runtime and model are downloaded, which `judge model status` reports. Where the app cannot be
 * attested — Windows and Linux, which offer no Laya anyway, or a refusal as unattested — Do it in Terminal opens
 * `judge kind enable laya`, whose preview and approval happen there. An events service before 0.37.0 keeps that terminal.
 */
import { Button, Dialog } from '@cueplusplus/ui';
import { type ReactNode, useState } from 'react';
import { useBridge } from '../bridge-context.tsx';
import { COPY } from '../copy.ts';
import { useAppData } from '../data.tsx';
import { atLeast } from '../gates.ts';
import { errorMessage } from '../ipc.ts';
import { ApproveCard } from './ApproveCard.tsx';
import { DoInTerminal, refusedAsUnattested, setupsAtTerminal } from './DoInTerminal.tsx';
import { OwnerConfirming } from './OwnerConfirming.tsx';
import { UntrustedText } from './UntrustedText.tsx';

/** The first events service whose `judge setup laya` turns Laya on from the attested app (`allowlist.rs`). */
export const LAYA_SETUP_VERSION = '0.37.0';

/** The sheet's words, a few each; what Laya is and how it is kept off the network are the info popover's. */
export const LAYA_ENABLE_COPY = {
  title: 'Laya, on this Mac',
  what: 'turn Laya on',
  now: 'Laya is off',
  after: 'Workflows you approve can ask Laya, on this Mac',
  note: 'Its runtime and model are downloaded once. macOS keeps it off the network.',
  turnOn: 'Turn on',
  on: 'Laya is on. Its model is downloading.',
  onAlready: 'Laya is on.',
  done: 'Done',
  unreadable: 'That answer could not be read.',
} as const;

export function LayaEnableSheet({
  open,
  onClose,
  onEnabled,
}: {
  open: boolean;
  onClose: () => void;
  /** Once Laya is on: the journey reads its state again (`judge model status`). */
  onEnabled?: (() => void) | undefined;
}) {
  const bridge = useBridge();
  const { eventsVersion } = useAppData();
  const installed = eventsVersion !== 'absent' && eventsVersion.state === 'ready' ? eventsVersion.value : null;
  const inApp = !setupsAtTerminal() && installed !== null && atLeast(installed, LAYA_SETUP_VERSION);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<'now' | 'already' | null>(null);
  const [atTerminal, setAtTerminal] = useState(false);

  const close = () => {
    setDone(null);
    setProblem(null);
    setAtTerminal(false);
    onClose();
  };

  const turnOn = async () => {
    if (!inApp) {
      setAtTerminal(true);
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      const result = await bridge.layaSetup();
      if (result.status === 'ok') {
        const now = (result.data as { readonly enabledNow?: unknown } | null)?.enabledNow;
        setDone(now === false ? 'already' : 'now');
        onEnabled?.();
      } else if (result.status === 'failed' && refusedAsUnattested(result.code)) setAtTerminal(true);
      else setProblem(result.status === 'failed' ? result.message : LAYA_ENABLE_COPY.unreadable);
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  let body: ReactNode;
  if (atTerminal) body = <DoInTerminal command={{ kind: 'eventsJudgeKindEnable' }} onDone={close} onCancel={close} />;
  else if (done !== null)
    body = (
      <div className="flex flex-col gap-(--cue-space-3)" data-slot="laya-on">
        <p className="m-0 text-fg">{done === 'now' ? LAYA_ENABLE_COPY.on : LAYA_ENABLE_COPY.onAlready}</p>
        <div className="flex justify-end">
          <Button variant="primary" size="sm" onClick={close}>
            {LAYA_ENABLE_COPY.done}
          </Button>
        </div>
      </div>
    );
  else
    body = (
      <ApproveCard
        what={LAYA_ENABLE_COPY.what}
        now={LAYA_ENABLE_COPY.now}
        after={LAYA_ENABLE_COPY.after}
        note={LAYA_ENABLE_COPY.note}
        exact={inApp ? 'judge setup laya' : 'judge kind enable laya'}
        onCancel={close}
        onApprove={() => void turnOn()}
        approveLabel={inApp ? LAYA_ENABLE_COPY.turnOn : COPY.approveInTerminal}
        busy={busy ? 'approve' : null}
        confirm={busy && inApp ? <OwnerConfirming /> : undefined}
      />
    );

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next: boolean) => {
        if (!next) close();
      }}
    >
      <Dialog.Content width="md" closeLabel={COPY.cancel} data-slot="laya-enable">
        <Dialog.Title>{LAYA_ENABLE_COPY.title}</Dialog.Title>
        <div className="flex flex-col gap-(--cue-space-3)">
          {body}
          {problem === null ? null : (
            <p role="alert" className="m-0 text-danger">
              <UntrustedText text={problem} />
            </p>
          )}
        </div>
      </Dialog.Content>
    </Dialog.Root>
  );
}
