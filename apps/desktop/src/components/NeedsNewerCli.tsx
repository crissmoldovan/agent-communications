import { Button, Panel } from '@cueplusplus/ui';
import type { ReactNode } from 'react';
import { COPY, needsLine } from '../copy.ts';
import { useAppData } from '../data.tsx';
import { type Feature, GATES, supports } from '../gates.ts';
import { LoadingRows } from './Loading.tsx';

/**
 * What a section says when the CLI is older than the feature it needs (DA12): the update line, then the versions.
 *
 * Only a version that was read and is older says "update". With none (`installed` null), the section shows placeholder
 * rows while the installation is still being read, and after that says the version could not be read, with Try again
 * (the owner, 2026-11-15: on a busy Mac the read took 53 seconds, and every screen, Updates too, said to update an
 * install that was current). `onRetry` reads the version this section gates on again; without it, the shared reads are.
 */
export function NeedsNewerCli({
  feature,
  installed,
  onRetry,
}: {
  feature: Feature;
  installed: string | null;
  onRetry?: (() => Promise<void>) | undefined;
}) {
  if (installed === null) return <VersionUnread onRetry={onRetry} />;
  return (
    <Panel className="flex flex-col gap-(--cue-space-2) p-(--cue-space-4)">
      <p className="text-fg">{COPY.updateToUse}</p>
      <p className="text-fg-muted">{needsLine(GATES[feature], installed)}</p>
    </Panel>
  );
}

/** No version to compare: still being read, or one that could not be read, with a way to read it again. */
function VersionUnread({ onRetry }: { onRetry?: (() => Promise<void>) | undefined }) {
  const { installation, refresh } = useAppData();
  if (installation.state === 'loading') return <LoadingRows rows={2} />;
  const again = onRetry ?? (() => refresh('installation'));
  return (
    <Panel className="flex flex-wrap items-center justify-between gap-(--cue-space-3) p-(--cue-space-4)">
      <p className="text-fg">{COPY.versionUnread}</p>
      <Button size="sm" variant="secondary" onClick={() => void again()}>
        {COPY.tryAgain}
      </Button>
    </Panel>
  );
}

/** Its children when the installed CLI has `feature`; otherwise `NeedsNewerCli`, and nothing inside runs. */
export function Gated({ feature, children }: { feature: Feature; children: ReactNode }) {
  const { installation } = useAppData();
  const installed = installation.state === 'ready' ? installation.value.version : null;
  return supports(installed, feature) ? children : <NeedsNewerCli feature={feature} installed={installed} />;
}
