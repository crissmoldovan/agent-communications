/**
 * Move to… for an account already in a workspace (workspaces design WS3 as the owner changed it on 2026-11-28, WS23;
 * screens rework design §4a; board `move-account.html`): the account page's ⋯, above Disconnect…. The sheet is the project
 * move's (`MoveProjectSheet`): where to, its new name for agents, what goes with it and the workflows that stop — every
 * active one that watches it (`workflowsOnAccount`), to be approved again there. Then the approve card (J2), answered in the
 * app, where macOS asks it's you, or in Terminal. Once moved, the switcher moves to its new workspace and opens it there with
 * one line naming what stopped. What would stop that can't be read changes nothing, and Move it is off. An account signed in
 * through an organisation's app stays where it is, with one line saying so.
 */
import { Button, Chip, Sheet } from '@cueplusplus/ui';
import { type ReactNode, useEffect, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import { ChangeApproveCard, type Waiting } from '../../components/ChangePreview.tsx';
import { InfoPopover } from '../../components/InfoPopover.tsx';
import type { RowMenuItem } from '../../components/RowMenu.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { COPY } from '../../copy.ts';
import { useAppData } from '../../data.tsx';
import { useChange } from '../../hooks/use-change.ts';
import { askFor } from '../../navigation.tsx';
import type { TenantViewV1 } from '../../tenants.ts';
import { MOVE_PROJECT_COPY } from '../tenant/MoveProjectSheet.tsx';
import { TAKE_OUT_COPY } from '../tenant/TakeOutSheet.tsx';
import { useTenantView } from '../tenant/TenantProvider.tsx';
import { workflowsOnAccount } from './disconnect.tsx';

export const MOVE_ACCOUNT_COPY = {
  action: 'Move to…',
  title: (name: string) => `Move ${name} to another workspace?`,
  titleStays: (name: string) => `Move ${name}?`,
  to: 'Move it to',
  name: 'Name',
  nameTerm: 'Name for agents',
  nameInfo: ['A name’s first word is its workspace, so it changes.', 'The old name tells agents the new one.'],
  goes: 'Goes with it',
  goesInfo: (to: string, from: string) => [
    `${to}’s workflows, projects and agents may use it.`,
    `${from}’s no longer may.`,
  ],
  goesWord: 'Goes',
  settings: 'Its settings',
  settingsSub: (slack: boolean) =>
    slack ? 'What agents may do, Taking, Look, replies approved in advance' : 'What agents may do, Taking',
  signIn: 'Its sign-in',
  signInSub: 'Nothing to sign in again',
  messages: 'Its messages',
  messagesSub: (to: string) => `In ${to}’s Messages and Search`,
  stopsInfo: (to: string) => [
    'A workflow is approved for its workspace.',
    `Each one that watches this account stops, and you approve it again in ${to}.`,
  ],
  line: 'It watches this account.',
  keep: (from: string) => `Keep it in ${from}`,
  move: MOVE_PROJECT_COPY.move,
  moveStop: MOVE_PROJECT_COPY.moveStop,
  /** An account on an organisation's app (the owner, 28 Nov): one line, and why behind its ⓘ. */
  orgApp: (app: string, from: string) => `It signs in through ${app}, so it stays in ${from}.`,
  slackApp: (organisation: string) => `${organisation}’s Slack app`,
  googleClient: (organisation: string) => `${organisation}’s Google client`,
  orgAppTerm: 'An organisation’s app',
  orgAppInfo: ['Moved, it would still sign in as theirs.', 'To have it in another workspace, connect it again there.'],
  close: 'Close',
  approveWhat: (name: string, to: string) => `move ${name} to ${to}`,
  workspace: 'Workspace',
  stopsTerm: 'Stops',
  stopsCount: (count: number) => (count === 1 ? '1 workflow' : `${count} workflows`),
  approve: 'Approve',
  notMoved: (message: string) => `Nothing was moved: ${message}`,
  moved: MOVE_PROJECT_COPY.moved,
  movedStopped: MOVE_PROJECT_COPY.movedStopped,
} as const;

/**
 * Its name for agents in the workspace `word`, as core gives it: the word, its platform, and the next free number when
 * that is taken, as Add an account names one. A plain name, or one with the word already, keeps it. Core's preview, under
 * Exact change, is what is approved: a former name in the way, which the app can't see, takes the next number there.
 */
export function nameAfterMove(account: string, word: string, taken: ReadonlySet<string>): string {
  const slash = account.indexOf('/');
  if (slash < 0 || account.slice(0, slash) === word) return account;
  const platform = account.slice(slash + 1).split('-')[0] ?? '';
  const plain = `${word}/${platform}`;
  if (!taken.has(plain)) return plain;
  let count = 2;
  while (taken.has(`${plain}-${count}`)) count += 1;
  return `${plain}-${count}`;
}

/** What core's move answered: its name now and what stopped, read as far as it can be; null for an answer it can't read. */
function movedOf(data: unknown): { name: string; label: string; stopped: readonly string[] } | null {
  if (typeof data !== 'object' || data === null) return null;
  const { name, label, stopped } = data as { name?: unknown; label?: unknown; stopped?: unknown };
  if (typeof name !== 'string' || typeof label !== 'string') return null;
  const flows = Array.isArray(stopped) ? stopped.filter((each): each is string => typeof each === 'string') : [];
  return { name, label, stopped: flows };
}

type Uses = { state: 'loading' } | { state: 'error' } | { state: 'ready'; workflows: readonly string[] };

/** One thing the sheet lists: its chip, its name, and a quieter line under it. */
function Item({
  tone,
  chip,
  name,
  line,
  flow,
}: {
  tone: 'ok' | 'warn';
  chip: string;
  name: string;
  line: string;
  flow?: string;
}) {
  return (
    <li className="flex items-start gap-(--cue-space-2)" {...(flow === undefined ? {} : { 'data-stopping': flow })}>
      <Chip tone={tone} variant="tinted">
        {chip}
      </Chip>
      <span className="flex min-w-0 flex-col">
        <span className="font-medium text-fg">
          <UntrustedText text={name} />
        </span>
        <span className="text-(length:--cue-text-label) text-fg-muted">
          <UntrustedText text={line} />
        </span>
      </span>
    </li>
  );
}

/** A heading of the sheet, with its ⓘ. */
function Heading({ text, info }: { text: string; info: readonly string[] }) {
  return (
    <h3 className="m-0 flex items-center gap-(--cue-space-2) font-semibold text-fg">
      {text}
      <InfoPopover term={text} sentences={info} />
    </h3>
  );
}

export function MoveAccountSheet({
  channel,
  account,
  who,
  organisation,
  onClose,
}: {
  channel: string;
  /** Its name for agents. */
  account: string;
  /** Who it is, as its page's head says it. */
  who: string;
  /** The organisation whose app it signs in through, where it does. */
  organisation?: string | undefined;
  onClose: () => void;
}) {
  const bridge = useBridge();
  const change = useChange();
  const { tenants, reload } = useTenantView();
  const { installation } = useAppData();
  const hasEvents = installation.state === 'ready' && installation.value.present.includes('events-daemon');
  const home = tenants.find((tenant) => tenant.accounts.some((each) => each.name === account)) ?? null;
  const accountId = home?.accounts.find((each) => each.name === account)?.id ?? null;
  const fromLabel = home?.label ?? '';
  const others = tenants.filter((tenant) => tenant.word !== home?.word);
  const [chosen, setChosen] = useState<string | null>(null);
  const to: TenantViewV1 | null = others.find((each) => each.word === chosen) ?? others[0] ?? null;
  const taken = new Set(tenants.flatMap((tenant) => tenant.accounts.map((each) => each.name)));
  const name = to === null ? account : nameAfterMove(account, to.word, taken);
  const [uses, setUses] = useState<Uses>(hasEvents ? { state: 'loading' } : { state: 'ready', workflows: [] });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [waiting, setWaiting] = useState<Waiting | null>(null);
  const orgApp = organisation === undefined || organisation === '' ? null : organisation;
  const C = MOVE_ACCOUNT_COPY;

  useEffect(() => {
    if (!hasEvents || orgApp !== null) return;
    if (accountId === null) {
      setUses({ state: 'error' });
      return;
    }
    let live = true;
    void bridge
      .cli({ kind: 'eventsRules' })
      .then((result) => {
        if (!live) return;
        const names = result.status === 'ok' ? workflowsOnAccount(result.data, accountId) : null;
        setUses(names === null ? { state: 'error' } : { state: 'ready', workflows: names });
      })
      .catch(() => {
        if (live) setUses({ state: 'error' });
      });
    return () => {
      live = false;
    };
  }, [bridge, hasEvents, accountId, orgApp]);

  const flows = uses.state === 'ready' ? uses.workflows : [];

  /** Moved: the workspaces and the lists are read again, then its new workspace opens it, with what stopped said. */
  const finish = async (data: unknown) => {
    const moved = movedOf(data);
    const now = moved?.name ?? name;
    const where = moved?.label ?? to?.label ?? '';
    const stopped = moved?.stopped ?? flows;
    const said = stopped.length === 0 ? C.moved(who, where) : C.movedStopped(who, where, stopped);
    onClose();
    await reload();
    await readAccountsAgain();
    askFor({ screen: 'workspace', account: now, said });
  };

  const prepare = async () => {
    if (to === null || uses.state !== 'ready') return;
    setBusy(true);
    setProblem(null);
    const outcome = await change.run({ kind: 'tenantMove', account, word: to.word });
    setBusy(false);
    if (outcome.state === 'needsTerminal') setWaiting(outcome);
    else if (outcome.state === 'failed') setProblem(C.notMoved(outcome.message));
    else await finish(outcome.data);
  };

  const title = orgApp === null ? C.title(who) : C.titleStays(who);
  const appWords =
    orgApp === null
      ? ''
      : (channel === 'gmail' ? C.googleClient : C.slackApp)(
          tenants.find((tenant) => tenant.word === orgApp)?.label ?? orgApp,
        );
  let body: ReactNode;
  let footer: ReactNode = null;
  if (orgApp !== null) {
    body = (
      <p
        data-slot="move-refused"
        className="m-0 flex items-start gap-(--cue-space-2) rounded-control bg-warn/10 px-(--cue-space-3) py-(--cue-space-2) text-fg"
      >
        <span className="min-w-0">
          <UntrustedText text={C.orgApp(appWords, fromLabel)} />
        </span>
        <InfoPopover term={C.orgAppTerm} sentences={C.orgAppInfo} />
      </p>
    );
    footer = (
      <Button variant="primary" onClick={onClose}>
        {C.close}
      </Button>
    );
  } else if (waiting !== null && to !== null) {
    body = (
      <ChangeApproveCard
        key={waiting.approvalId}
        change={waiting}
        what={C.approveWhat(who, to.label)}
        lines={[
          { term: C.workspace, value: <UntrustedText text={fromLabel} />, after: <UntrustedText text={to.label} /> },
          ...(name === account
            ? []
            : [
                {
                  term: C.name,
                  value: (
                    <span className="font-mono">
                      <UntrustedText text={account} />
                    </span>
                  ),
                  after: (
                    <span className="font-mono">
                      <UntrustedText text={name} />
                    </span>
                  ),
                },
              ]),
          ...(flows.length === 0 ? [] : [{ term: C.stopsTerm, value: C.stopsCount(flows.length) }]),
        ]}
        onDone={(result) => {
          if (result === 'cancelled') setWaiting(null);
        }}
        inApp={{
          title: C.approveWhat(who, to.label),
          approve: C.approve,
          call: { kind: 'tenantMove', account, word: to.word, appApproval: waiting.approvalId },
          failed: C.notMoved,
          onApproved: (result) => void finish(result.data),
          onVoid: () => {
            setWaiting(null);
            void prepare();
          },
        }}
      />
    );
  } else {
    body = (
      <>
        {/* With one other workspace there is nothing to choose: it says where, as a fact (N14). */}
        {others.length < 2 ? (
          <p className="m-0 text-fg">
            <span className="font-medium">{C.to}</span> <UntrustedText text={to?.label ?? ''} />
          </p>
        ) : (
          <div className="flex flex-col gap-(--cue-space-2)">
            <span id="move-account-to" className="font-medium text-fg">
              {C.to}
            </span>
            <div role="radiogroup" aria-labelledby="move-account-to" className="flex flex-wrap gap-(--cue-space-2)">
              {others.map((each) => (
                <Button
                  key={each.word}
                  role="radio"
                  aria-checked={to?.word === each.word}
                  variant={to?.word === each.word ? 'primary' : 'secondary'}
                  size="sm"
                  onClick={() => {
                    setChosen(each.word);
                    setProblem(null);
                  }}
                >
                  <UntrustedText text={each.label} />
                </Button>
              ))}
            </div>
          </div>
        )}
        {name === account ? null : (
          <p data-slot="move-name" className="m-0 flex flex-wrap items-center gap-(--cue-space-2) text-fg">
            <span className="text-fg-muted">{C.name}</span>
            <span className="font-mono">
              <UntrustedText text={account} />
            </span>
            <span aria-hidden="true" className="text-fg-subtle">
              →
            </span>
            <span className="sr-only"> becomes </span>
            <span className="font-mono">
              <UntrustedText text={name} />
            </span>
            <InfoPopover term={C.nameTerm} sentences={C.nameInfo} />
          </p>
        )}
        <Heading text={C.goes} info={C.goesInfo(to?.label ?? '', fromLabel)} />
        <ul aria-label={C.goes} className="m-0 flex list-none flex-col gap-(--cue-space-3) p-0">
          {channel === 'whatsapp' ? null : (
            <Item tone="ok" chip={C.goesWord} name={C.settings} line={C.settingsSub(channel === 'slack')} />
          )}
          {channel === 'whatsapp' ? null : <Item tone="ok" chip={C.goesWord} name={C.signIn} line={C.signInSub} />}
          <Item tone="ok" chip={C.goesWord} name={C.messages} line={C.messagesSub(to?.label ?? '')} />
        </ul>
        <Heading text={TAKE_OUT_COPY.stop} info={C.stopsInfo(to?.label ?? '')} />
        {uses.state === 'loading' ? null : uses.state === 'error' ? (
          <p role="alert" className="m-0 text-danger">
            {TAKE_OUT_COPY.couldNotList}
          </p>
        ) : flows.length === 0 ? (
          <p className="m-0 text-fg-muted">{TAKE_OUT_COPY.nothingStops}</p>
        ) : (
          <ul aria-label={TAKE_OUT_COPY.stop} className="m-0 flex list-none flex-col gap-(--cue-space-3) p-0">
            {flows.map((flow) => (
              <Item key={flow} tone="warn" chip={TAKE_OUT_COPY.stops} name={flow} line={C.line} flow={flow} />
            ))}
          </ul>
        )}
        {problem === null ? null : (
          <p role="alert" className="m-0 text-danger">
            <UntrustedText text={problem} />
          </p>
        )}
      </>
    );
    footer = (
      <>
        <Button variant="ghost" disabled={busy} onClick={onClose}>
          <UntrustedText text={C.keep(fromLabel)} />
        </Button>
        <Button
          variant="primary"
          loading={busy}
          disabled={to === null || uses.state !== 'ready' || problem !== null}
          onClick={() => void prepare()}
        >
          {flows.length === 0 ? C.move : C.moveStop(flows.length)}
        </Button>
      </>
    );
  }

  return (
    <Sheet.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Sheet.Content side="right" closeLabel={COPY.cancel}>
        <Sheet.Title>
          <UntrustedText text={title} />
        </Sheet.Title>
        {body}
        {footer === null ? null : <Sheet.Footer>{footer}</Sheet.Footer>}
      </Sheet.Content>
    </Sheet.Root>
  );
}

/**
 * Move to… in an account's ⋯, and the sheet it opens: where workspaces are, and another one is there to go to. An account in
 * no workspace has its own Move to…, beside its row in All's Not in a workspace (screens rework §4a), and none here.
 */
export function useMoveAccount({
  channel,
  account,
  who,
  organisation,
}: {
  channel: string;
  account: string;
  who: string;
  organisation?: string | undefined;
}): { item: RowMenuItem | null; sheet: ReactNode } {
  const { supported, tenants } = useTenantView();
  const [open, setOpen] = useState(false);
  const mine = tenants.flatMap((tenant) => tenant.accounts).find((each) => each.name === account);
  const offered = supported && mine !== undefined && mine.unplaced !== true && tenants.length > 1;
  if (!offered) return { item: null, sheet: null };
  return {
    item: { label: MOVE_ACCOUNT_COPY.action, onSelect: () => setOpen(true) },
    sheet: open ? (
      <MoveAccountSheet
        channel={channel}
        account={account}
        who={who}
        organisation={organisation}
        onClose={() => setOpen(false)}
      />
    ) : null,
  };
}

/**
 * Every account list a screen shows, read again: a move renames an account, and its new workspace's list opens it by its
 * new name (`readAccountsAgain`). Each list hook adds its reload while it is shown.
 */
const ACCOUNT_LISTS = new Set<() => Promise<void>>();

export function keepAccountList(reload: () => Promise<void>): () => void {
  ACCOUNT_LISTS.add(reload);
  return () => {
    ACCOUNT_LISTS.delete(reload);
  };
}

export async function readAccountsAgain(): Promise<void> {
  await Promise.all([...ACCOUNT_LISTS].map((reload) => reload().catch(() => undefined)));
}
