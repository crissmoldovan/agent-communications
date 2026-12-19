import { Button, Spinner } from '@cueplusplus/ui';
import type { LocalModelStatus } from '../../providers.ts';
import { CopyButton } from '../CopyButton.tsx';
import { TipChip } from '../TipChip.tsx';
import { UntrustedText } from '../UntrustedText.tsx';
import { LOCAL_STATUS_COPY, localStatusWords } from './copy.ts';

/**
 * What the app found at a local model server's address (0.37): what it means, what to do, the command when there is one,
 * and Check again. Shared by the dialog, for the address typed, and the Judges row, for a judge that is on. A server
 * that is ready is a chip, what it found its hover (screen text design 2026-11-13, T2); anything else stops the person,
 * so it says what it found and how to fix it.
 */
export function LocalModelStatusLine({
  where,
  status,
  loading,
  unavailable,
  checkAgain,
}: {
  where: 'dialog' | 'row';
  status: LocalModelStatus | null;
  loading: boolean;
  unavailable: boolean;
  checkAgain: () => Promise<void>;
}) {
  if (loading)
    return (
      <p className="flex items-center gap-(--cue-space-2) text-fg-muted" role="status">
        <Spinner size="sm" />
        {LOCAL_STATUS_COPY.checking}
      </p>
    );
  if (status === null) return unavailable ? <p className="text-fg-muted">{LOCAL_STATUS_COPY.unreadable}</p> : null;
  const words = localStatusWords(status, where);
  if (words.ok)
    return (
      <div role="status">
        <TipChip tone="ok" variant="tinted" data-slot="local-ready" tip={words.says}>
          {LOCAL_STATUS_COPY.ready}
        </TipChip>
      </div>
    );
  return (
    <div role="status" className="flex flex-col gap-(--cue-space-1)">
      <p className="text-warn">
        <UntrustedText text={words.says} />
      </p>
      {words.todo === null ? null : <p className="text-fg-muted">{words.todo}</p>}
      {words.command === null ? null : (
        <div className="flex flex-wrap items-center gap-(--cue-space-2)">
          <code className="rounded-control bg-surface-2 px-(--cue-space-2) py-(--cue-space-1) font-mono">
            <UntrustedText text={words.command} />
          </code>
          <CopyButton text={words.command} />
        </div>
      )}
      <div>
        <Button size="sm" variant="secondary" onClick={() => void checkAgain()}>
          {LOCAL_STATUS_COPY.checkAgain}
        </Button>
      </div>
    </div>
  );
}
