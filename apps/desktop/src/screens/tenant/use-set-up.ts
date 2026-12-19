/**
 * What decides each workspace's Set up, read once for all of them (All workspaces' chips, the cog's dot beside the
 * switcher): the reads a workspace's page makes, shared through the readings the screens keep.
 */
import { useMemo } from 'react';
import { type Loadable, useAppData } from '../../data.tsx';
import { supports } from '../../gates.ts';
import { useCall } from '../../hooks/use-call.ts';
import type { Product } from '../../ipc.ts';
import { ORG_LIST } from '../../screen-reads.ts';
import { type OrgViewV1, readOrgView, type TenantViewV1 } from '../../tenants.ts';
import { type AccountRow, type Channel, useChannelLists } from '../Accounts.tsx';
import { useLinearConnections } from './LinearPage.tsx';
import {
  JUDGE_ROUTES,
  judgeRoutesOf,
  judgingPicked,
  leftToSetUp,
  type SetUpReads,
  type SignInAgain,
  useNoLinear,
} from './set-up.ts';
import { useAiAccountList } from './use-ai-accounts.ts';

/** What a workspace's Set up is decided by, and whether a read that could add to it is still out. */
export interface SetUpHere {
  reads: SetUpReads;
  out: boolean;
}

/** The accounts of `tenant` that need signing in again, as the channels' lists say; null while one of them is read. */
export function signInsOf(
  tenant: TenantViewV1,
  lists: Record<Channel, Loadable<AccountRow[]>>,
): readonly SignInAgain[] | null {
  const signIns: SignInAgain[] = [];
  for (const product of ['gmail', 'slack'] as const) {
    const here = tenant.accounts.filter((account) => account.platform === product);
    if (here.length === 0) continue;
    const list = lists[product];
    if (list.state === 'loading') return null;
    if (list.state === 'error') continue;
    for (const row of list.value) {
      if (!row.warning || !here.some((account) => account.name === row.account)) continue;
      signIns.push({ account: row.account, product, shown: row.detail ?? row.account });
    }
  }
  return signIns;
}

/**
 * What decides each workspace's Set up, read once for all of them rather than once each: every profile (`org list`); the
 * channels' lists, for an account that needs signing in again; the AI accounts and the judges' routes, for Judging; the
 * Linear connections; and which workspaces use no Linear.
 */
export function useSetUpHere(
  tenants: readonly TenantViewV1[],
  present: readonly string[],
  ai: ReturnType<typeof useAiAccountList>,
): (tenant: TenantViewV1) => SetUpHere {
  const { eventsVersion } = useAppData();
  const eventsOn = present.includes('events-daemon') && tenants.length > 0;
  const orgsRead = useCall<unknown>(tenants.some((tenant) => tenant.hasProfile) ? ORG_LIST : null).result;
  const routesRead = useCall<unknown>(eventsOn ? JUDGE_ROUTES : null).result;
  const versionOut = eventsVersion !== 'absent' && eventsVersion.state === 'loading';
  const linearOn =
    eventsVersion !== 'absent' && eventsVersion.state === 'ready' && supports(eventsVersion.value, 'tenants');
  const linear = useLinearConnections({ off: !(eventsOn && linearOn) });
  // Only the channels a sign-in is for, and only where a workspace holds an account of it: reading the others here would
  // ask their doctors again (WhatsApp's), and with none to sign in again there is nothing to read.
  const lists = useChannelLists(
    (present as Product[]).filter(
      (product) =>
        (product === 'gmail' || product === 'slack') &&
        tenants.some((tenant) => tenant.accounts.some((account) => account.platform === product)),
    ),
  );
  const noLinear = useNoLinear();
  const orgs = useMemo(() => {
    const value = orgsRead.state === 'ready' ? orgsRead.value : null;
    const views = Array.isArray(value) ? value.flatMap((each) => readOrgView(each) ?? []) : [];
    return new Map<string, OrgViewV1>(views.map((view) => [view.organisation, view]));
  }, [orgsRead]);
  const { routes, local } = judgeRoutesOf(routesRead);
  const routesOut = routesRead.state === 'loading';
  const accounts = ai.accounts;
  // Whether Judging is picked in a workspace, as its page and its AI part decide it; undefined while either read is out.
  const judgingIn = (tenant: TenantViewV1): boolean | undefined => {
    if (!eventsOn || accounts === null || routesOut) return undefined;
    return judgingPicked(tenant.jobs.judging, routes, local, accounts);
  };
  return (tenant) => {
    const signIns = signInsOf(tenant, lists);
    const reads: SetUpReads = {
      org: tenant.hasProfile ? (orgs.get(tenant.word) ?? null) : null,
      signIns,
      judging: judgingIn(tenant),
      linear:
        eventsOn && linearOn && linear.connections !== null
          ? linear.connections.filter((connection) => connection.tenant === tenant.word)
          : null,
      noLinear: noLinear.has(tenant.word),
    };
    const out =
      (tenant.hasProfile && orgsRead.state === 'loading') ||
      signIns === null ||
      (eventsOn &&
        (ai.result.state === 'loading' || routesOut || versionOut || (linearOn && linear.result.state === 'loading')));
    return { reads, out };
  };
}

/**
 * How many things are left to set up across `tenants`, by each one's page's rule: the cog's dot. Null while a read that
 * could add to it is out, or with nothing to look at.
 */
export function useSetUpLeft(tenants: readonly TenantViewV1[], present: readonly string[]): number | null {
  const ai = useAiAccountList({ off: tenants.length === 0 || !present.includes('events-daemon') });
  const setUpOf = useSetUpHere(tenants, present, ai);
  if (tenants.length === 0) return null;
  let left = 0;
  for (const tenant of tenants) {
    const setUp = setUpOf(tenant);
    if (setUp.out) return null;
    left += leftToSetUp(tenant, setUp.reads);
  }
  return left;
}
