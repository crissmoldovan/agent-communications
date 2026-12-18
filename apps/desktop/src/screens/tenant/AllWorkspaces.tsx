/**
 * Workspaces, the cog's page with All chosen (screens rework design 2026-11-16, S1, §4; board `workspaces.html`): a rail
 * of its parts. Workspaces: each one, how it stands and Settings ›, which opens its settings; Add workspace… at the
 * top, a journey. Not in a workspace: each account no workspace holds, opened beside the list; one core says nothing
 * places (screens rework §4a) has Move to… with the workspaces, whose change waits beside the list on the approve card
 * (J2) and is approved in the app, or in Terminal where nothing attests it. Event subscribers: every workspace's, under
 * the workspace it belongs to.
 *
 * How a workspace stands is what is left to set up, by its page's own rule (`set-up.ts`); else how many need you, its
 * profile when its file has changed; else that all of it works. Settings opens on Set up while something is left, and on
 * Accounts otherwise. An account asked for from elsewhere opens in its own workspace, or here when it is in none.
 */
import { Button } from '@cueplusplus/ui';
import { Inbox, Plus } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import { ChangeApproveCard } from '../../components/ChangePreview.tsx';
import { ListIconButton } from '../../components/ListHeader.tsx';
import { StatusMark } from '../../components/ListItems.tsx';
import { LoadingLine } from '../../components/Loading.tsx';
import { MenuButton } from '../../components/MenuButton.tsx';
import type { PageHelpContent } from '../../components/PageHelp.tsx';
import { PageEmpty } from '../../components/PageStates.tsx';
import { ScreenParts, useScreenPart } from '../../components/ScreenParts.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { useAppData } from '../../data.tsx';
import { type ChangeOutcome, useChange } from '../../hooks/use-change.ts';
import { askFor, SUBSCRIBERS_PART } from '../../navigation.tsx';
import { readOrgCheck, type TenantViewV1 } from '../../tenants.ts';
import {
  AccountsPart,
  type AskedAccount,
  channelsHere,
  listProblems,
  ORDER,
  placedRows,
  useChannelLists,
  useOpenedAccount,
} from '../Accounts.tsx';
import { AccountNamesScope } from '../accounts/account-names.tsx';
import { SUBSCRIBERS_COPY, SubscribersHere } from '../events/SubscribersTab.tsx';
import { ScreenFrame } from '../Screen.tsx';
import { ADD_WORKSPACE_HELP } from './AddWorkspace.tsx';
import { TenantChoice, TenantMark } from './Switcher.tsx';
import { leftToSetUp, profileChanged } from './set-up.ts';
import { useTenantView } from './TenantProvider.tsx';
import { useAiAccountList } from './use-ai-accounts.ts';
import { useSetUpHere } from './use-set-up.ts';

export const ALL_WORKSPACES_COPY = {
  title: 'All workspaces',
  rail: 'Parts of All workspaces',
  workspaces: 'Workspaces',
  nowhere: 'Not in a workspace',
  nowhereNone: 'Every account is in a workspace',
  add: 'Add workspace…',
  settings: 'Settings ›',
  settingsFor: (label: string) => `${label} settings`,
  /** How a workspace stands: three words at most (screen text design T2). */
  working: 'All working',
  left: (count: number) => `${count} to set up`,
  needs: (count: number) => (count === 1 ? '1 needs you' : `${count} need you`),
  accounts: (count: number) => (count === 1 ? '1 account' : `${count} accounts`),
  noAccounts: 'No accounts yet',
  fromProfile: 'from a profile',
  madeHere: 'made here',
  moveTo: 'Move to…',
  moveToFor: (account: string) => `Move ${account} to a workspace`,
  moveWhat: (account: string, where: string) => `put ${account} in ${where}`,
  account: 'Account',
  workspace: 'Workspace',
  approve: 'Approve',
  notMoved: (message: string) => `Nothing was moved: ${message}`,
} as const;

export const ALL_WORKSPACES_HELP: PageHelpContent = {
  what: [
    'Every workspace on this Mac, each with how it stands. Nothing done here reaches into a workspace, and a workflow never reaches across them.',
  ],
  parts: [
    'Workspaces: each workspace, how it stands, and its settings.',
    'Not in a workspace: each account no workspace holds. Open one to see it beside the list.',
    'Event subscribers: every workspace’s, under the workspace it belongs to.',
  ],
  steps: [
    'Settings opens a workspace’s settings, and shows only that workspace, here and everywhere else in the app.',
    'Add workspace makes one from a profile your organisation gave you, or an empty one, which needs only a name.',
    ...ADD_WORKSPACE_HELP.steps,
  ],
  sections: [
    { heading: ADD_WORKSPACE_HELP.title ?? 'Add workspace', lines: ADD_WORKSPACE_HELP.what },
    {
      heading: 'On this Mac',
      lines: [
        'AI accounts are in no single workspace: they live on this Mac, under This Mac → AI accounts. Each workspace chooses which it may use, in its AI part.',
      ],
    },
  ],
};

/**
 * Which workspaces' profiles have changed (`org check`, as each one's Profile part reads it), for every workspace made
 * from one, all at once. Null while any check is out; a check that can't be made counts nothing.
 */
function useProfilesChanged(tenants: readonly TenantViewV1[]): ReadonlySet<string> | null {
  const bridge = useBridge();
  const words = tenants.flatMap((tenant) => (tenant.hasProfile ? [tenant.word] : [])).join('\n');
  const [changed, setChanged] = useState<ReadonlySet<string> | null>(null);
  useEffect(() => {
    let current = true;
    setChanged(null);
    void Promise.all(
      (words === '' ? [] : words.split('\n')).map(async (word) => {
        try {
          const result = await bridge.cli({ kind: 'orgCheck', organisation: word });
          return profileChanged(result.status === 'ok' ? readOrgCheck(result.data) : null) ? [word] : [];
        } catch {
          return [];
        }
      }),
    ).then((found) => {
      if (current) setChanged(new Set(found.flat()));
    });
    return () => {
      current = false;
    };
  }, [bridge, words]);
  return changed;
}

/** How many accounts a workspace has, and where it came from, as its row's quiet line says it (board `workspaces.html`). */
function subOf(tenant: TenantViewV1): string {
  const count = tenant.accounts.length;
  const accounts = count === 0 ? ALL_WORKSPACES_COPY.noAccounts : ALL_WORKSPACES_COPY.accounts(count);
  const origin = tenant.hasProfile
    ? ALL_WORKSPACES_COPY.fromProfile
    : tenant.implied
      ? null
      : ALL_WORKSPACES_COPY.madeHere;
  return origin === null ? accounts : `${accounts} · ${origin}`;
}

export function AllWorkspaces({
  asked,
  done,
  elsewhere,
}: {
  asked: AskedAccount | null;
  done: () => void;
  /** An account another workspace holds: the switcher moves to that workspace, which opens it. */
  elsewhere?: ((account: string) => void) | undefined;
}) {
  const { installation } = useAppData();
  const present = installation.state === 'ready' ? installation.value.present : [];
  const { tenants, choose, openSection } = useTenantView();
  const lists = useChannelLists(present);
  const channels = channelsHere(present);
  // Held by a workspace: what core lists under one, less what it says nothing places (§4a), which is in none of its own.
  const unplaced = useMemo(
    () =>
      new Set(
        tenants.flatMap((tenant) =>
          tenant.accounts.flatMap((account) => (account.unplaced === true ? [account.name] : [])),
        ),
      ),
    [tenants],
  );
  const listed = useMemo(
    () =>
      new Set(
        tenants.flatMap((tenant) =>
          tenant.accounts.flatMap((account) => (account.unplaced === true ? [] : [account.name])),
        ),
      ),
    [tenants],
  );
  // Only an account in no workspace opens here: one a workspace holds opens on that workspace's page.
  const nowhere = useCallback((account: string) => !listed.has(account), [listed]);
  const askedHere = asked !== null && listed.has(asked.account) ? null : asked;
  useEffect(() => {
    if (asked !== null && listed.has(asked.account) && elsewhere !== undefined) elsewhere(asked.account);
  }, [asked, listed, elsewhere]);
  const opener = useOpenedAccount({ channels, lists, here: nowhere, asked: askedHere, done });
  const ai = useAiAccountList({ off: !present.includes('events-daemon') });
  const setUpOf = useSetUpHere(tenants, present, ai);
  const profilesChanged = useProfilesChanged(tenants);
  // A list still out may hold an account that needs a look: until all answer, how a workspace stands isn't said.
  const listsOut = ORDER.some((channel) => present.includes(channel) && lists[channel].state === 'loading');
  const loose = placedRows(channels, lists).filter(({ row }) => !listed.has(row.account));
  const move = useMoveTo(tenants);
  const parts = [
    { id: 'workspaces', name: ALL_WORKSPACES_COPY.workspaces, count: tenants.length },
    { id: 'nowhere', name: ALL_WORKSPACES_COPY.nowhere, count: listsOut ? undefined : loose.length },
    // Every workspace's event subscribers, and any in none (they were Deliveries' Who gets events).
    ...(present.includes('events-daemon') ? [{ id: SUBSCRIBERS_PART, name: SUBSCRIBERS_COPY.title }] : []),
  ];
  const { part, pick } = useScreenPart({
    key: 'workspaces',
    parts: parts.map((each) => each.id),
    fallback: 'workspaces',
    initial: askedHere === null ? undefined : 'nowhere',
    // A link to the event subscribers (Deliveries' Who gets events, as links named it) lands here in All. A workspace's
    // own parts are left for its page, which Settings moves to.
    screen: 'workspace',
    match: (destination) => destination.part === SUBSCRIBERS_PART,
  });
  // An account in no workspace asked for from elsewhere opens in Not in a workspace.
  useEffect(() => {
    if (askedHere !== null) pick('nowhere');
  }, [askedHere, pick]);
  return (
    <ScreenFrame
      title={ALL_WORKSPACES_COPY.title}
      help={ALL_WORKSPACES_HELP}
      actions={
        part === 'workspaces' ? (
          // A + icon as Discover's, its name on hover (the owner, 2026-11-23: no filled button on a head).
          <ListIconButton label={ALL_WORKSPACES_COPY.add} icon={Plus} onClick={() => openSection({ kind: 'add' })} />
        ) : undefined
      }
    >
      <AccountNamesScope>
        <ScreenParts label={ALL_WORKSPACES_COPY.rail} groups={[{ parts }]} current={part} onPick={pick} quietCounts>
          {part === 'workspaces' ? (
            <section aria-label={ALL_WORKSPACES_COPY.workspaces} className="flex flex-col gap-(--cue-space-3)">
              <ul aria-label={ALL_WORKSPACES_COPY.workspaces} className="m-0 flex list-none flex-col p-0">
                {tenants.map((tenant) => {
                  // An account to sign in again is a Set up step now: what needs you besides is a profile that changed.
                  const needs = profilesChanged?.has(tenant.word) === true ? 1 : 0;
                  const setUp = setUpOf(tenant);
                  const left = leftToSetUp(tenant, setUp.reads);
                  const reading =
                    (listsOut && tenant.accounts.length > 0) ||
                    setUp.out ||
                    (tenant.hasProfile && profilesChanged === null);
                  return (
                    <li
                      key={tenant.word}
                      data-tenant-row={tenant.word}
                      className="flex min-w-0 items-center gap-(--cue-space-3) border-border border-t py-(--cue-space-2) first:border-t-0"
                    >
                      <TenantMark tenant={tenant} large />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="min-w-0 truncate font-medium text-fg">
                          {/* Its word beside the name only where another workspace has the same name. */}
                          {tenants.some((other) => other !== tenant && other.label === tenant.label) ? (
                            <TenantChoice tenant={tenant} />
                          ) : (
                            <UntrustedText text={tenant.label} />
                          )}
                        </span>
                        <span
                          data-slot="row-say"
                          className="min-w-0 truncate text-(length:--cue-text-ui) text-fg-muted"
                        >
                          {subOf(tenant)}
                        </span>
                      </span>
                      {reading ? (
                        <LoadingLine />
                      ) : (
                        <StatusMark tone={left > 0 || needs > 0 ? 'warn' : 'ok'}>
                          {left > 0
                            ? ALL_WORKSPACES_COPY.left(left)
                            : needs === 0
                              ? ALL_WORKSPACES_COPY.working
                              : ALL_WORKSPACES_COPY.needs(needs)}
                        </StatusMark>
                      )}
                      <Button
                        size="sm"
                        variant="secondary"
                        aria-label={ALL_WORKSPACES_COPY.settingsFor(tenant.label)}
                        onClick={() => {
                          // Its settings open on Set up while something is left, and on Accounts otherwise.
                          askFor({ screen: 'workspace', part: left > 0 ? 'setup' : 'accounts' });
                          choose({ kind: 'one', word: tenant.word });
                        }}
                      >
                        {ALL_WORKSPACES_COPY.settings}
                      </Button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : part === SUBSCRIBERS_PART ? (
            <SubscribersHere />
          ) : listsOut || loose.length > 0 ? (
            // Accounts in no workspace (S1): each opens beside the list. Moving one into a workspace needs a call core
            // doesn't have yet.
            <AccountsPart
              flat
              profileRow={false}
              title={ALL_WORKSPACES_COPY.nowhere}
              groups={[
                { key: 'nowhere', title: ALL_WORKSPACES_COPY.nowhere, label: ALL_WORKSPACES_COPY.nowhere, rows: loose },
              ]}
              problems={listProblems(channels, lists)}
              loading={listsOut}
              lists={lists}
              opened={opener.opened}
              onOpen={opener.open}
              onClose={opener.close}
              rowAside={({ row }) =>
                unplaced.has(row.account) ? (
                  <MenuButton
                    label={ALL_WORKSPACES_COPY.moveTo}
                    ariaLabel={ALL_WORKSPACES_COPY.moveToFor(row.account)}
                    align="end"
                    groups={[
                      {
                        items: tenants.map((tenant) => ({ id: tenant.word, label: tenant.label, action: true })),
                      },
                    ]}
                    onPick={(word) => void move.prepare(row.account, word)}
                  />
                ) : null
              }
              detailInstead={move.card}
            />
          ) : (
            <PageEmpty icon={Inbox} title={ALL_WORKSPACES_COPY.nowhereNone} />
          )}
        </ScreenParts>
      </AccountNamesScope>
    </ScreenFrame>
  );
}

type Waiting = Extract<ChangeOutcome, { state: 'needsTerminal' }>;

/**
 * Move to… (screens rework §4a): an account in no workspace put into the one picked. Core's `workspace move` always comes
 * back waiting; its approve card (J2) stands beside the list in the account's place — Now: not in a workspace; After: the
 * workspace — with core's preview folded, and Approve answers it in the app (`appApproval`), or opens Terminal where
 * nothing attests the app. Once moved, the workspaces are read again, and it leaves this list. A label is a workspace's own
 * text, drawn as text.
 */
function useMoveTo(tenants: readonly TenantViewV1[]): {
  prepare(account: string, word: string): Promise<void>;
  card: ReactNode;
} {
  const change = useChange();
  const { reload } = useTenantView();
  const [waiting, setWaiting] = useState<{ outcome: Waiting; account: string; word: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const prepare = useCallback(
    async (account: string, word: string) => {
      setProblem(null);
      setWaiting(null);
      const outcome = await change.run({ kind: 'tenantMove', account, word });
      if (outcome.state === 'needsTerminal') setWaiting({ outcome, account, word });
      else if (outcome.state === 'failed') setProblem(ALL_WORKSPACES_COPY.notMoved(outcome.message));
      else await reload();
    },
    [change, reload],
  );
  const labelOf = (word: string) => tenants.find((tenant) => tenant.word === word)?.label ?? word;
  const card =
    waiting !== null ? (
      <div className="flex w-full max-w-(--cue-measure-wide) flex-col" data-slot="move-to">
        <ChangeApproveCard
          key={waiting.outcome.approvalId}
          change={waiting.outcome}
          what={ALL_WORKSPACES_COPY.moveWhat(waiting.account, labelOf(waiting.word))}
          lines={[
            { term: ALL_WORKSPACES_COPY.account, value: <UntrustedText text={waiting.account} /> },
            {
              term: ALL_WORKSPACES_COPY.workspace,
              value: ALL_WORKSPACES_COPY.nowhere,
              after: <UntrustedText text={labelOf(waiting.word)} />,
            },
          ]}
          onDone={(result) => {
            if (result === 'cancelled') setWaiting(null);
          }}
          inApp={{
            title: ALL_WORKSPACES_COPY.moveWhat(waiting.account, labelOf(waiting.word)),
            approve: ALL_WORKSPACES_COPY.approve,
            call: {
              kind: 'tenantMove',
              account: waiting.account,
              word: waiting.word,
              appApproval: waiting.outcome.approvalId,
            },
            failed: ALL_WORKSPACES_COPY.notMoved,
            onApproved: () => {
              setWaiting(null);
              void reload();
            },
            onVoid: () => void prepare(waiting.account, waiting.word),
          }}
        />
      </div>
    ) : problem !== null ? (
      <p role="alert" className="m-0 text-danger">
        <UntrustedText text={problem} />
      </p>
    ) : null;
  return { prepare, card };
}
