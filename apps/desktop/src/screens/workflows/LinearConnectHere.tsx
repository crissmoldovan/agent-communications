/**
 * Connect Linear in place, wherever Linear is needed (Linear app connect design G5, D8): beside a Create a Linear issue
 * step in the Discover pane's finding and on a kept finding's page, when the finding's workspace has no Linear
 * connection; and from the editor's canvas link. Each opens the one connect sheet (`ConnectLinearDialog`) over where the
 * person is, for the workflow's own workspace, and nothing is navigated away. Where the app can't say the workspace, or
 * the event service has no connections, nothing is drawn.
 */
import { Button } from '@cueplusplus/ui';
import { type ReactNode, useCallback, useState } from 'react';
import { ConnectLinearDialog, useLinearConnections } from '../tenant/LinearPage.tsx';
import { useTenantView } from '../tenant/TenantProvider.tsx';

export const LINEAR_HERE_COPY = {
  none: 'Linear isn’t connected',
  connect: 'Connect Linear…',
} as const;

/**
 * The connect sheet for `tenant`, opened in place: `open` is null where the app can't say the workspace. `onConnected`
 * is told once one is connected, so what read Linear before reads it again.
 */
export function useConnectLinearHere(
  tenant: string | null,
  onConnected?: () => void,
): { open: (() => void) | null; sheet: ReactNode } {
  const { tenants, supported } = useTenantView();
  const here = supported && tenant !== null ? (tenants.find((each) => each.word === tenant) ?? null) : null;
  const [connecting, setConnecting] = useState(false);
  // The same function from render to render, so a memo that holds it keeps.
  const open = useCallback(() => setConnecting(true), []);
  return {
    open: here === null ? null : open,
    sheet:
      connecting && here !== null ? (
        <ConnectLinearDialog
          tenants={tenants}
          into={here.word}
          fixed
          onClose={() => setConnecting(false)}
          onConnected={() => {
            setConnecting(false);
            onConnected?.();
          }}
        />
      ) : null,
  };
}

/** "Linear isn’t connected · Connect Linear…", beside a step that adds a Linear issue, while `tenant` has none. */
export function LinearConnectHere({ tenant }: { tenant: string | null }) {
  const { tenants, supported } = useTenantView();
  const here = supported && tenant !== null ? (tenants.find((each) => each.word === tenant) ?? null) : null;
  const { connections, reload } = useLinearConnections({ off: here === null });
  const { open, sheet } = useConnectLinearHere(here?.word ?? null, () => void reload());
  const none = here !== null && connections !== null && !connections.some((each) => each.tenant === here.word);
  return (
    <>
      {none && open !== null ? (
        <span
          data-slot="linear-connect-here"
          className="flex flex-wrap items-center gap-x-(--cue-space-1) text-(length:--cue-text-label) text-fg-muted"
        >
          <span>{LINEAR_HERE_COPY.none}</span>
          <span aria-hidden="true">·</span>
          <Button size="sm" variant="ghost" className="text-accent" onClick={open}>
            {LINEAR_HERE_COPY.connect}
          </Button>
        </span>
      ) : null}
      {sheet}
    </>
  );
}
