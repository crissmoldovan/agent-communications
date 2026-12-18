/**
 * Disconnect… on an account's row (boards `Accounts`, `WorkspaceAddAccount`): first the workflows that would stop, from the
 * rules list's `accountIds`, then the channel's own remove, which the app only prepares. The channel's preview says what it
 * does, and the person approves it in Terminal, where its token or key is deleted: the channel CLIs take no `--app-approval`.
 * Leaving the preview takes the approval back (`ChangePreview`). WhatsApp has nothing to disconnect: it only reads the chats
 * WhatsApp for Mac keeps.
 */
import { Dialog } from '@cueplusplus/ui';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import { ChangePreview } from '../../components/ChangePreview.tsx';
import type { RowMenuItem } from '../../components/RowMenu.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { useAppData } from '../../data.tsx';
import { type ChangeOutcome, useChange } from '../../hooks/use-change.ts';
import { errorMessage } from '../../ipc.ts';
import type { Channel } from '../Accounts.tsx';
import { type StoppingLine, StopsSheet } from '../tenant/TakeOutSheet.tsx';
import { useTenantView } from '../tenant/TenantProvider.tsx';

export const DISCONNECT_COPY = {
  action: 'Disconnect…',
  title: (account: string) => `Disconnect ${account}`,
  notDone: (message: string) => `It wasn’t disconnected: ${message}`,
  asks: (account: string) => `Disconnect ${account}?`,
  why: 'A workflow can only run on an account that is connected. To use it again, connect it again.',
  line: 'It watches this account.',
  keep: 'Keep it connected',
  go: (count: number) => (count === 1 ? 'Go on, and stop 1 workflow' : `Go on, and stop ${count} workflows`),
  goAnyway: 'Go on anyway',
  unread:
    'What would stop could not be read. Any workflow that watches this account stops when it is disconnected, so look in Workflows if you aren’t sure.',
} as const;

type Waiting = Extract<ChangeOutcome, { state: 'needsTerminal' }>;

/** The sheet of what stops: still finding out (`loading`), or the workflows found, or that they could not be read. */
interface Asking {
  flows: readonly StoppingLine[];
  unread: boolean;
  loading: boolean;
}

/** The active workflows a rules list says watch this account, each once; null when the answer is no list. */
export function workflowsOnAccount(value: unknown, accountId: string): readonly string[] | null {
  if (!Array.isArray(value)) return null;
  const names = value.flatMap((row): string[] => {
    if (typeof row !== 'object' || row === null) return [];
    const { rule_id: id, state, accountIds } = row as { rule_id?: unknown; state?: unknown; accountIds?: unknown };
    return typeof id === 'string' && state === 'active' && Array.isArray(accountIds) && accountIds.includes(accountId)
      ? [id]
      : [];
  });
  return [...new Set(names)].sort();
}

export function useDisconnect(channel: Channel, account: string): { item: RowMenuItem | null; dialog: ReactNode } {
  const bridge = useBridge();
  const change = useChange();
  const { installation } = useAppData();
  const { tenants, status, supported } = useTenantView();
  const [waiting, setWaiting] = useState<Waiting | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [busy, setBusy] = useState(false);
  // Each press, and each close, starts over: a look at what stops that answers after the sheet closed does nothing. A
  // press is looked at once.
  const press = useRef(0);
  const lookedAt = useRef(0);
  const accountId = tenants.flatMap((tenant) => tenant.accounts).find((each) => each.name === account)?.id ?? null;
  const hasEvents = installation.state === 'ready' && installation.value.present.includes('events-daemon');
  // What decides what stops is still being read: the installation, or the workspaces that hold the account's id. A
  // press meanwhile opens the sheet saying so, and waits; it never goes on as if nothing stopped.
  const reading = installation.state === 'loading' || (supported && status === 'loading');
  const waitingToLook = asking?.loading === true;
  const look = useRef<() => Promise<void>>(async () => undefined);
  useEffect(() => {
    if (!waitingToLook || reading || lookedAt.current === press.current) return;
    lookedAt.current = press.current;
    void look.current();
  }, [waitingToLook, reading]);
  if (channel === 'whatsapp') return { item: null, dialog: null };

  const prepare = async () => {
    setProblem(null);
    setBusy(true);
    const outcome = await change.run({ kind: 'accountRemove', product: channel, account });
    setBusy(false);
    setAsking(null);
    if (outcome.state === 'needsTerminal') setWaiting(outcome);
    if (outcome.state === 'failed') {
      setProblem(DISCONNECT_COPY.notDone([outcome.message, outcome.hint].filter(Boolean).join(' ')));
    }
  };

  /**
   * What stops first (WS12's rule, as the boards draw it for an account). With no event service nothing can stop, and with
   * the workflows read and none on it, on to the preview. An account whose id the workspaces don't give can't be looked
   * up: the sheet says what would stop could not be read, and the person decides.
   */
  look.current = async () => {
    const asked = press.current;
    if (!hasEvents) {
      setAsking(null);
      await prepare();
      return;
    }
    if (accountId === null) {
      setAsking({ flows: [], unread: true, loading: false });
      return;
    }
    setBusy(true);
    let names: readonly string[] | null = null;
    try {
      const result = await bridge.cli({ kind: 'eventsRules' });
      names = result.status === 'ok' ? workflowsOnAccount(result.data, accountId) : null;
    } catch (error) {
      // The sheet below says what could not be read: the person still decides.
      void errorMessage(error);
    }
    setBusy(false);
    // Closed meanwhile, the person kept it connected: nothing more is done.
    if (asked !== press.current) return;
    if (names !== null && names.length === 0) {
      await prepare();
      return;
    }
    setAsking({
      flows: (names ?? []).map((name) => ({ name, line: DISCONNECT_COPY.line })),
      unread: names === null,
      loading: false,
    });
  };

  const start = async () => {
    press.current += 1;
    setProblem(null);
    if (reading) {
      setAsking({ flows: [], unread: false, loading: true });
      return;
    }
    lookedAt.current = press.current;
    await look.current();
  };

  const keep = () => {
    press.current += 1;
    setAsking(null);
  };

  const close = () => {
    setWaiting(null);
    setProblem(null);
  };
  return {
    item: { label: DISCONNECT_COPY.action, danger: true, disabled: busy, onSelect: () => void start() },
    dialog: (
      <>
        {asking === null ? null : (
          <StopsSheet
            title={DISCONNECT_COPY.asks(account)}
            flows={asking.flows}
            nothing={DISCONNECT_COPY.unread}
            why={DISCONNECT_COPY.why}
            keep={DISCONNECT_COPY.keep}
            confirm={asking.unread ? DISCONNECT_COPY.goAnyway : DISCONNECT_COPY.go(asking.flows.length)}
            busy={busy}
            loading={asking.loading}
            onConfirm={() => void prepare()}
            onClose={keep}
          />
        )}
        <Dialog.Root
          open={waiting !== null || problem !== null}
          onOpenChange={(next) => {
            if (!next) close();
          }}
        >
          <Dialog.Content width="md">
            <Dialog.Title>{DISCONNECT_COPY.title(account)}</Dialog.Title>
            {problem === null ? null : (
              <p role="alert" className="text-danger">
                <UntrustedText text={problem} />
              </p>
            )}
            {waiting === null ? null : (
              <ChangePreview
                key={waiting.approvalId}
                change={waiting}
                onDone={(done) => {
                  if (done === 'cancelled') close();
                }}
              />
            )}
          </Dialog.Content>
        </Dialog.Root>
      </>
    ),
  };
}
