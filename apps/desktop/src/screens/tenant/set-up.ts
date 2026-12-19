/**
 * What is left to set up in a workspace (screens rework design §6; board `workspace-settings.html` Set up): its page's
 * Set up part draws it, and the cog's dot, All workspaces' rows and Overview's strip count it ("n to set up"). One rule
 * for all of them: an account — a profile's sign-ins, or one added by hand — then those that need signing in again, then
 * Judging, then Linear, which the person may say is not used — each only once the reads that decide it have answered,
 * so a read still out, or Linear on an event service from before it, adds nothing.
 *
 * Judging is done once it is picked (`judgingPicked`), as the workspace's AI part says it: that something here could
 * judge is not enough, for a job with nothing chosen is still to do there, and is marked on its rail.
 */
import { useMemo, useSyncExternalStore } from 'react';
import type { Loadable } from '../../data.tsx';
import type { Call } from '../../ipc.ts';
import { type JudgeRouteRow, type LocalJudgeRouteRow, readJudgeRoutes, readLocalJudgeRoute } from '../../providers.ts';
import type { AiAccountView, LinearConnectionView, OrgCheckV1, OrgViewV1, TenantViewV1 } from '../../tenants.ts';
import { connectItems } from './AddWorkspace.tsx';

/** `judge routes`: what Judging may run on, which a workspace's page and All workspaces read alike. */
export const JUDGE_ROUTES: Call = { kind: 'judgeRoutes' };

/** Set up's words, which the workspace page's other parts share (`WORKSPACE_COPY`). */
export const SET_UP_COPY = {
  addAccount: 'Add an account',
  addAccountSub: 'Gmail, Slack or Resend',
  addAccountAct: 'Add an account…',
  accountsAdded: (count: number) => (count === 1 ? '1 account added' : `${count} accounts added`),
  signInGoogle: 'Sign in with Google',
  signInSlack: 'Sign in to Slack',
  signInAgain: 'Sign in again',
  signInAct: 'Sign in…',
  signedIn: (what: string) => `${what} signed in`,
  added: (what: string) => `${what} added`,
  gmail: 'Gmail',
  slack: 'Slack',
  pickJudge: 'Choose what judges messages',
  judging: 'Judging',
  judgingAct: 'Set up',
  judgingOn: (on: string) => `Judging on ${on}`,
  connectLinearItem: 'Connect Linear',
  optional: 'Optional',
  connectLinear: 'Connect…',
  noLinear: 'Not using Linear',
  linearOn: (names: string) => `Linear: ${names}`,
} as const;

/** What does a step still to do: Add an account, a sign-in (at a terminal for now), Judging's journey, Linear's. */
export type SetUpAct =
  | { readonly kind: 'addAccount'; readonly word: string }
  | {
      readonly kind: 'signIn';
      readonly word: string;
      readonly product: 'gmail' | 'slack';
      readonly account: string;
      readonly again: boolean;
    }
  | { readonly kind: 'judging'; readonly word: string }
  | { readonly kind: 'linear'; readonly word: string };

/**
 * One step of Set up (board `workspace-settings.html` Set up): what to do and a fact under it while it is still to do
 * (an account's address, Optional); once done, what it came to, in a few words, for the done line.
 */
export interface SetUpItem {
  key: string;
  name: string;
  sub?: string | undefined;
  done: boolean;
  /** Done: what it came to ("ana@acme.example signed in", "Not using Linear"). */
  doneSay?: string | undefined;
  /** It may be left: Linear. */
  optional?: boolean | undefined;
  act?: SetUpAct | undefined;
}

/** An account here that needs signing in again: its name for agents, its channel, and who it is. */
export interface SignInAgain {
  readonly account: string;
  readonly product: 'gmail' | 'slack';
  readonly shown: string;
}

/** What decides a workspace's Set up, as the reads have answered. */
export interface SetUpReads {
  /** What its profile brought, for one from a profile; null while it is read, or where it could not be. */
  readonly org: OrgViewV1 | null;
  /** Its accounts that need signing in again; null while a list that holds one of them is read. */
  readonly signIns: readonly SignInAgain[] | null;
  /**
   * Whether what Judging runs on is picked here and can run (`judgingPicked`); undefined while the AI accounts, or the
   * judges' routes, are read.
   */
  readonly judging: boolean | undefined;
  /** What Judging runs on, in words, where it is picked. */
  readonly judgingOn?: string | null | undefined;
  /** Its Linear connections; null while they are read, or where the event service has no Linear. */
  readonly linear: readonly LinearConnectionView[] | null;
  /** The person said this workspace uses no Linear (`useNoLinear`). */
  readonly noLinear: boolean;
}

/**
 * Each step of `tenant`'s Set up, done or still to do, in the checklist's order (screens rework design §6): an account
 * (a profile's sign-ins, or one added by hand), the accounts that need signing in again, Judging, then Linear, which
 * may be left. Each comes only once the reads that decide it have answered, so a read still out adds nothing.
 */
export function setUpItems(tenant: TenantViewV1, reads: SetUpReads): SetUpItem[] {
  const copy = SET_UP_COPY;
  const items: SetUpItem[] = [];
  // A profile not read yet, or that could not be, brings nothing here yet: what else is left still counts.
  const profile = tenant.hasProfile ? reads.org : null;
  const brought = profile === null ? [] : connectItems(profile, tenant).filter((item) => item.step);
  const signsIn = brought.some((item) => item.key === 'gmail' || item.key === 'slack');
  for (const item of brought) {
    const product = item.key === 'slack' || item.key === 'apps' ? 'slack' : 'gmail';
    const channel = product === 'gmail' ? copy.gmail : copy.slack;
    if (item.signIn === undefined) {
      items.push({
        key: item.key,
        name: item.name,
        done: true,
        doneSay: item.key === 'gmail' || item.key === 'slack' ? copy.signedIn(channel) : copy.added(item.name),
      });
    } else {
      items.push({
        key: item.key,
        name: product === 'gmail' ? copy.signInGoogle : copy.signInSlack,
        sub: channel,
        done: false,
        act: { kind: 'signIn', word: copy.signInAct, product, account: item.name, again: false },
      });
    }
  }
  if (!signsIn) {
    const count = tenant.accounts.length;
    items.push(
      count === 0
        ? {
            key: 'account',
            name: copy.addAccount,
            sub: copy.addAccountSub,
            done: false,
            act: { kind: 'addAccount', word: copy.addAccountAct },
          }
        : { key: 'account', name: copy.addAccount, done: true, doneSay: copy.accountsAdded(count) },
    );
  }
  for (const again of reads.signIns ?? []) {
    items.push({
      key: `again-${again.account}`,
      name: copy.signInAgain,
      sub: `${again.shown} · ${again.product === 'gmail' ? copy.gmail : copy.slack}`,
      done: false,
      act: { kind: 'signIn', word: copy.signInAct, product: again.product, account: again.account, again: true },
    });
  }
  if (reads.judging !== undefined) {
    items.push(
      reads.judging
        ? {
            key: 'judge',
            name: copy.pickJudge,
            done: true,
            doneSay: reads.judgingOn == null ? copy.judging : copy.judgingOn(reads.judgingOn),
          }
        : {
            key: 'judge',
            name: copy.pickJudge,
            sub: copy.judging,
            done: false,
            act: { kind: 'judging', word: copy.judgingAct },
          },
    );
  }
  if (reads.linear !== null) {
    items.push(
      reads.linear.length > 0
        ? {
            key: 'linear',
            name: copy.connectLinearItem,
            done: true,
            optional: true,
            doneSay: copy.linearOn(reads.linear.map((connection) => connection.name).join(', ')),
          }
        : reads.noLinear
          ? { key: 'linear', name: copy.connectLinearItem, done: true, optional: true, doneSay: copy.noLinear }
          : {
              key: 'linear',
              name: copy.connectLinearItem,
              sub: copy.optional,
              done: false,
              optional: true,
              act: { kind: 'linear', word: copy.connectLinear },
            },
    );
  }
  return items;
}

/** The workspaces whose Set up the person said uses no Linear, kept on this Mac in the app's own storage. */
export const NO_LINEAR_KEY = 'agent-comms.no-linear';

const noLinearListeners = new Set<() => void>();

function readNoLinear(): string {
  try {
    return localStorage.getItem(NO_LINEAR_KEY) ?? '[]';
  } catch {
    return '[]';
  }
}

function noLinearWords(): readonly string[] {
  try {
    const kept: unknown = JSON.parse(readNoLinear());
    return Array.isArray(kept) ? kept.filter((word): word is string => typeof word === 'string') : [];
  } catch {
    return [];
  }
}

/** Says a workspace uses no Linear, or uses it again: every Set up, and the cog's count, follow at once. */
export function setNoLinear(word: string, none: boolean): void {
  const words = new Set(noLinearWords());
  if (none) words.add(word);
  else words.delete(word);
  try {
    localStorage.setItem(NO_LINEAR_KEY, JSON.stringify([...words].sort()));
  } catch {
    // Kept nowhere: Set up asks again next time.
  }
  for (const listener of noLinearListeners) listener();
}

/** The workspaces that use no Linear, as Set up and its counts read them. */
export function useNoLinear(): ReadonlySet<string> {
  const kept = useSyncExternalStore((listener) => {
    noLinearListeners.add(listener);
    return () => noLinearListeners.delete(listener);
  }, readNoLinear);
  return useMemo(() => {
    void kept;
    return new Set(noLinearWords());
  }, [kept]);
}

/** How many lines of `tenant`'s Set up are still to do. */
export function leftToSetUp(tenant: TenantViewV1, reads: SetUpReads): number {
  return setUpItems(tenant, reads).filter((item) => !item.done).length;
}

/** Whether an AI account, by its id, may run a job among `here`: it is one of them, and not known to be signed out. */
export function canRunAmong(here: readonly AiAccountView[]): (id: string) => boolean {
  return (id) => here.some((account) => account.id === id && account.hasCredential !== false);
}

/**
 * Whether Judging is picked in a workspace, by the route its job names (`chosen`): one of the routes an AI account on this
 * Mac can run, allowed there or not, as its AI part offers them (choosing one allows it there). Nothing chosen, or a
 * choice nothing here can run any more, is still to do.
 */
export function judgingPicked(
  chosen: string | undefined,
  routes: readonly JudgeRouteRow[],
  local: LocalJudgeRouteRow | null,
  accounts: readonly AiAccountView[],
): boolean {
  if (chosen === undefined) return false;
  const can = judgeRoutesHere(routes, local, canRunAmong(accounts));
  return can.hosted.some((route) => route.id === chosen) || can.local?.id === chosen;
}

/**
 * What Judging may run on where `canRun` says: each hosted route whose AI account may run there, and this Mac's route,
 * where Ollama may.
 */
export function judgeRoutesHere(
  routes: readonly JudgeRouteRow[],
  local: LocalJudgeRouteRow | null,
  canRun: (id: string) => boolean,
): { hosted: JudgeRouteRow[]; local: LocalJudgeRouteRow | null } {
  return {
    hosted: routes.filter((route) => canRun(route.aiAccount ?? route.provider)),
    local: local !== null && canRun(local.aiAccount) ? local : null,
  };
}

/** The judges' routes, as `judge routes` answered them: none until it has, or where it could not be read. */
export function judgeRoutesOf(read: Loadable<unknown>): {
  routes: readonly JudgeRouteRow[];
  local: LocalJudgeRouteRow | null;
} {
  if (read.state !== 'ready') return { routes: [], local: null };
  return { routes: readJudgeRoutes(read.value) ?? [], local: readLocalJudgeRoute(read.value) };
}

/**
 * Whether a workspace's profile needs the person, as its Profile part says Changed (board `Workspace`): something it set
 * was changed since, or its file was. All workspaces counts it as one thing that needs you.
 */
export function profileChanged(check: OrgCheckV1 | null): boolean {
  return check !== null && (check.drift.length > 0 || check.state === 'file-changed');
}
