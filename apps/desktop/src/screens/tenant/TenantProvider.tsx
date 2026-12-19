/**
 * One filter (design 2026-11-06-workspaces §12): the shell holds the current workspace or All, and a screen filters its
 * rows by that workspace's account ids. A row that names no account shows only in All, so the filter fails closed. It is
 * a view, and nothing depends on it (WS1): a workflow's wall is the event service's, and never this.
 *
 * The choice is kept, as the sidebar's rail is. A chosen workspace that has gone falls back to All. An older core has no
 * workspaces: nothing is asked, the view is All, and the switcher draws nothing.
 *
 * A read that fails changes neither the view nor the list (2026-11-17: an older core answered `workspaces list` with a
 * usage error, and the switcher vanished and the view turned to All). The last list read well is kept for this run of the
 * app; only a read that succeeds and lacks the chosen workspace turns the view to All.
 */
import { type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import { useAppData } from '../../data.tsx';
import { supports } from '../../gates.ts';
import { useCall } from '../../hooks/use-call.ts';
import { useReloadOnReturn } from '../../hooks/use-reload-on-return.ts';
import type { Bridge } from '../../ipc.ts';
import { keptContext } from '../../kept-context.ts';
import { useNavigate } from '../../navigation.tsx';
import {
  ALL_TENANTS,
  keepView,
  readKeptView,
  readTenants,
  type TenantAccountV1,
  type TenantView,
  type TenantViewV1,
} from '../../tenants.ts';

/**
 * What the Workspace section is asked to show: the workspace or All, adding one, or — as the chosen workspace's parts
 * (sub-navigation design, board `Workspace`) — its profile, or Linear, which in All is the Linear page of every one.
 */
export type WorkspaceSection =
  | { kind: 'main' }
  | { kind: 'add'; forWord?: string }
  | { kind: 'profile'; word: string }
  | { kind: 'linear' };

export interface TenantViewValue {
  view: TenantView;
  choose(view: TenantView): void;
  tenants: readonly TenantViewV1[];
  /** Whether a row naming this account id shows: in All, every row; in one, only that workspace's accounts. */
  showsAccount(accountId: string | null): boolean;
  /** The same, for a row that names an account by its name rather than its id. */
  showsAccountName(name: string | null): boolean;
  /** The accounts the view holds: null in All, where a screen asks for everything. */
  accountsInView: readonly TenantAccountV1[] | null;
  /** The workspace chosen, once it is read. */
  current: TenantViewV1 | null;
  /** Whether this core has workspaces. */
  supported: boolean;
  /** Where the list stands: a screen with no list yet shows it is loading, and with none to read, what it can. */
  status: 'loading' | 'ready' | 'unreadable';
  /** Reads the workspaces again: after a change, or an adoption. */
  reload(): Promise<void>;
  /** The Workspace section's page, which the switcher can ask for from anywhere. */
  section: WorkspaceSection;
  openSection(section: WorkspaceSection): void;
}

/** Outside the shell nothing narrows: a screen drawn on its own, as a test draws one, shows everything. */
const EVERYTHING: TenantViewValue = {
  view: ALL_TENANTS,
  choose: () => undefined,
  tenants: [],
  showsAccount: () => true,
  showsAccountName: () => true,
  accountsInView: null,
  current: null,
  supported: false,
  status: 'unreadable',
  reload: async () => undefined,
  section: { kind: 'main' },
  openSection: () => undefined,
};

const TenantContext = keptContext<TenantViewValue>('TenantView', EVERYTHING);

/** The last list read well, a bridge's: what stays shown while a later read fails, for this run of the app. */
const LAST_GOOD = new WeakMap<Bridge, readonly TenantViewV1[]>();

/** The shell's workspace view. */
export function useTenantView(): TenantViewValue {
  return useContext(TenantContext);
}

/** Reads the workspaces once core has them, and holds the view for what is under it. */
export function TenantProvider({ children }: { children: ReactNode }) {
  const bridge = useBridge();
  const { installation } = useAppData();
  const version = installation.state === 'ready' ? installation.value.version : null;
  const supported = supports(version, 'tenants');
  const { result, reload } = useCall<unknown>(supported ? { kind: 'tenantsList' } : null);
  // An account added at a terminal is in the list when the person comes back.
  useReloadOnReturn(reload);
  const [kept, setKept] = useState<TenantView>(readKeptView);
  const [section, openSection] = useState<WorkspaceSection>({ kind: 'main' });
  const listed = useMemo(() => (result.state === 'ready' ? readTenants(result.value) : null), [result]);
  const [lastGood, setLastGood] = useState<readonly TenantViewV1[] | null>(() => LAST_GOOD.get(bridge) ?? null);
  useEffect(() => {
    if (listed === null) return;
    LAST_GOOD.set(bridge, listed);
    setLastGood(listed);
  }, [bridge, listed]);
  const held = supported ? (listed ?? lastGood) : null;
  const tenants = useMemo(() => held ?? [], [held]);
  // Only a read that succeeded says the chosen workspace is gone.
  const gone = kept.kind === 'one' && listed !== null && !listed.some((tenant) => tenant.word === kept.word);
  const failed = result.state === 'error' || (result.state === 'ready' && listed === null);
  // Until the installation is read, nothing says whether workspaces are there: loading, and the kept choice stands.
  const starting = installation.state === 'loading';
  const view = starting ? kept : !supported || gone ? ALL_TENANTS : kept;
  const status = starting
    ? 'loading'
    : !supported
      ? 'unreadable'
      : held !== null
        ? 'ready'
        : failed
          ? 'unreadable'
          : 'loading';

  useEffect(() => {
    // Gone for good, it is not chosen again should a word like it come back later. A read that failed forgets nothing.
    if (gone) {
      setKept(ALL_TENANTS);
      keepView(ALL_TENANTS);
    }
  }, [gone]);

  const choose = useCallback((next: TenantView) => {
    setKept(next);
    keepView(next);
    openSection({ kind: 'main' });
  }, []);

  const value = useMemo<TenantViewValue>(() => {
    const current = view.kind === 'one' ? (tenants.find((tenant) => tenant.word === view.word) ?? null) : null;
    const ids = new Set(current?.accounts.map((account) => account.id) ?? []);
    const names = new Set(current?.accounts.map((account) => account.name) ?? []);
    const all = view.kind === 'all';
    return {
      view,
      choose,
      tenants,
      showsAccount: (accountId) => all || (accountId !== null && ids.has(accountId)),
      showsAccountName: (name) => all || (name !== null && names.has(name)),
      accountsInView: all ? null : (current?.accounts ?? []),
      current,
      supported,
      status,
      reload,
      section,
      openSection,
    };
  }, [view, choose, tenants, supported, status, reload, section]);
  return <TenantContext.Provider value={value}>{children}</TenantContext.Provider>;
}

/**
 * Opens one part of a workspace's page (N14), as a link from another screen does: the workspace `word` names, the switcher
 * moved there first, as a link to an account moves it; else the one shown; else, in All, the only one there is. Where the
 * switcher stays on All the page lists every workspace, and the part opens with the first one chosen. Null where the
 * screen was drawn without a way to open another.
 */
export function useOpenWorkspacePart(): ((part: string, word?: string | null) => void) | null {
  const navigate = useNavigate();
  const { view, choose, tenants } = useTenantView();
  if (navigate === null) return null;
  return (part, word) => {
    const named = word == null ? undefined : tenants.find((tenant) => tenant.word === word);
    const only = view.kind === 'all' && tenants.length === 1 ? tenants[0] : undefined;
    const to = named ?? only;
    if (to !== undefined && !(view.kind === 'one' && view.word === to.word)) choose({ kind: 'one', word: to.word });
    navigate({ screen: 'workspace', part });
  };
}
