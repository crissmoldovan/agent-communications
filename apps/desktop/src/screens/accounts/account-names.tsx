/**
 * The names the person gave accounts (design 2026-11-10-account-names §4): core's `account names`, read once for a
 * screen and shared by every row on it, and read again when the person comes back. A core from before it has no such
 * command: its usage error means renaming isn't there yet, and every account shows who it is, as by default.
 */
import { type ReactNode, useContext, useMemo } from 'react';
import { useCall } from '../../hooks/use-call.ts';
import { useReloadOnReturn } from '../../hooks/use-reload-on-return.ts';
import { keptContext } from '../../kept-context.ts';
import { ACCOUNT_NAMES as NAMES } from '../../screen-reads.ts';
import { useTenantView } from '../tenant/TenantProvider.tsx';
import { type AccountNameEntry, readAccountNames } from './shown-name.ts';

export interface AccountNamesValue {
  entries: readonly AccountNameEntry[];
  /** Whether names can be given here: core said what it keeps. */
  canRename: boolean;
  /** Core is from before names: renaming comes with an update. */
  needsUpdate: boolean;
  reload(): Promise<void>;
  /** Whether a screen reads them: a scope inside another reads nothing of its own. */
  scoped: boolean;
}

const NONE: AccountNamesValue = {
  entries: [],
  canRename: false,
  needsUpdate: false,
  reload: async () => undefined,
  scoped: false,
};

const AccountNamesContext = keptContext<AccountNamesValue>('AccountNames', NONE);

/** What the rows below share: the names, read here unless a scope around it already reads them. */
export function AccountNamesScope({ children }: { children: ReactNode }) {
  const outer = useContext(AccountNamesContext);
  if (outer.scoped) return <>{children}</>;
  return <NamesReader>{children}</NamesReader>;
}

function NamesReader({ children }: { children: ReactNode }) {
  const { supported } = useTenantView();
  const { result, reload } = useCall<unknown>(supported ? NAMES : null);
  useReloadOnReturn(reload);
  const value = useMemo<AccountNamesValue>(() => {
    const entries = result.state === 'ready' ? readAccountNames(result.value) : null;
    return {
      entries: entries ?? [],
      canRename: entries !== null,
      // An older core answers `account` with its usage error: nothing is broken, it just has no names yet.
      needsUpdate: result.state === 'error' && result.code === 'USAGE',
      reload,
      scoped: true,
    };
  }, [result, reload]);
  return <AccountNamesContext.Provider value={value}>{children}</AccountNamesContext.Provider>;
}

/** The names in this screen's scope; outside one, none, and no renaming. */
export function useAccountNames(): AccountNamesValue {
  return useContext(AccountNamesContext);
}
