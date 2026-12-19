/**
 * AI accounts (design 2026-11-06-workspaces WS4, WS8 to WS12, §9; board `AiAccounts`; sub-navigation design N14): everything
 * AI that belongs to this Mac, its one home. It took over Settings → AI providers. A row is its name, how it stands and
 * what to do with it: sign in, a key, removing it. Where each may be used is each workspace's to choose, in its AI part;
 * here it is only the state's hover.
 *
 * A press is the person's own act, with no approval record: the CLI is the app's, attested as judge setup is, and an agent
 * has no tool for it (WS11). Where nothing attests the app the same change goes to a terminal. Taking one out of a
 * workspace lists the workflows that stop first, and then applies at once (WS12); Remove key lists the same, across every
 * workspace.
 *
 * A key is typed into a password field React never holds: it is read once, handed to Rust's `provider_key_set`, which gives
 * it to the CLI on stdin, and the field is emptied at once. A row says only whether there is one.
 */
import { Button, Field, FieldLabel, Panel, PasswordInput } from '@cueplusplus/ui';
import { Plus, RefreshCw } from 'lucide-react';
import { type ReactNode, useRef, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import { DoInTerminal, refusedAsUnattested, setupsAtTerminal } from '../../components/DoInTerminal.tsx';
import { keyLabel, keyPlaceholder, localStatusWords, PROVIDERS_COPY } from '../../components/judges/copy.ts';
import { LocalModelStatusLine } from '../../components/judges/LocalModelStatus.tsx';
import { ListDetail } from '../../components/ListDetail.tsx';
import { ListIconButton } from '../../components/ListHeader.tsx';
import { DetailHeader, ListItem, ListItems, NothingOpen, RowLines, StatusMark } from '../../components/ListItems.tsx';
import { LoadingRows } from '../../components/Loading.tsx';
import { NeedsNewerCli } from '../../components/NeedsNewerCli.tsx';
import type { PageHelpContent } from '../../components/PageHelp.tsx';
import { PageError, RowsSkeleton } from '../../components/PageStates.tsx';
import { RowMenu, type RowMenuItem } from '../../components/RowMenu.tsx';
import { ScreenState } from '../../components/ScreenState.tsx';
import { BANNER_COPY } from '../../components/ServiceBanner.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { useListSlot } from '../../components/Workspace.tsx';
import type { Screen } from '../../copy.ts';
import { useAppData, useEventsVersion } from '../../data.tsx';
import { supports } from '../../gates.ts';
import { useCall } from '../../hooks/use-call.ts';
import { useChange } from '../../hooks/use-change.ts';
import { useReadAt } from '../../hooks/use-read-at.ts';
import {
  type AiAccountId,
  type AiProvider,
  type AiWhere,
  type Call,
  errorMessage,
  type SubscriptionId,
  type TerminalCommand,
} from '../../ipc.ts';
import { NavigationProvider } from '../../navigation.tsx';
import {
  type JudgeRouteRow,
  type LocalModelStatus,
  providerInUse,
  readJudgeRoutes,
  readListedJudges,
  readLocalModelStatus,
} from '../../providers.ts';
import {
  type AiAccountView,
  aiEnabledIn,
  readStopping,
  type StoppingWorkflow,
  type TenantViewV1,
} from '../../tenants.ts';
import { useAccountDetails } from '../accounts/AccountDetails.tsx';
import { AccountNamesScope, useAccountNames } from '../accounts/account-names.tsx';
import { shownName } from '../accounts/shown-name.ts';
import { AiSignInHereView, useAiSignInHere } from '../accounts/sign-in-here.tsx';
import { LAYA_COPY, LayaPage, layaStanding, useLayaKind } from '../Judges.tsx';
import { ScreenFrame } from '../Screen.tsx';
import { AddAiAccountJourney } from './AddAiAccount.tsx';
import { AI_PART_COPY } from './AiPart.tsx';
import { AI_ACCOUNT_WORDS, usesLine } from './ai-account-words.ts';
import { joinWords, type StoppingLine, StopsSheet, TAKE_OUT_COPY } from './TakeOutSheet.tsx';
import { useOpenWorkspacePart, useTenantView } from './TenantProvider.tsx';
import { TenantTile } from './TenantRow.tsx';
import { useAiAccountList, useCheckUntilSignedIn } from './use-ai-accounts.ts';

export const AI_ACCOUNTS_COPY = {
  title: 'AI accounts',
  checkAgain: 'Check this Mac again',
  checked: 'Checked this Mac just now.',
  more: (name: string) => `More for ${name}`,
  signedIn: 'Signed in',
  /** A subscription signed in with its program's own sign-in, the one Terminal uses (A7). */
  signedInHere: 'Signed in on this Mac',
  waitingSignIn: 'Sign in in Terminal. This updates by itself when you’re done.',
  findingOut: 'Finding out which account it is.',
  codexWhich: 'Codex doesn’t say which account, so rename it if you like.',
  details: 'Details',
  rename: 'Rename…',
  notSignedIn: 'Not signed in',
  checking: 'Checking…',
  couldNotCheck: 'Couldn’t check',
  couldNotAsk:
    'It couldn’t be asked just now, so this doesn’t say whether it’s ready to use. Check again to ask it again.',
  couldNotCheckNow: 'Couldn’t check this Mac just now, so nothing here has changed.',
  checkOne: 'Check again',
  signInFirst: 'It isn’t signed in, or isn’t on this Mac, so nothing can use it. Sign in, then check again.',
  signIn: 'Sign in…',
  signInThere: 'When you’ve signed in there, check again.',
  keyAdded: 'Key added',
  noKey: 'No key',
  addKey: 'Add key…',
  replace: 'Replace…',
  removeKey: 'Remove key…',
  saveKey: 'Save key',
  cancel: 'Cancel',
  saved: (name: string) => `${name} key saved in this Mac’s keychain. It won’t be shown again.`,
  removed: (name: string) => `${name} key removed from this Mac.`,
  noKeyYet: (name: string) => `Nothing can use ${name} until you add a key.`,
  ready: 'Ready',
  notRunning: 'Not running',
  notRecognised: 'Not recognised',
  needsUpdate: 'Needs updating',
  modelMissing: 'Model not downloaded',
  seeUses: 'See what uses it',
  usesTitle: (name: string) => `What uses ${name}`,
  usesNothing: 'No workflow uses it.',
  close: 'Close',
  enabled: (name: string, where: string) => `${name} can now be used in ${where}.`,
  enabledAll: (name: string) => `${name} can now be used in every workspace, and any you add later.`,
  removeTitle: (name: string) => `Remove the ${name} key?`,
  removeWhy:
    'Once it is removed, it is enabled nowhere. A key added later starts enabled nowhere, and you choose where.',
  keepKey: 'Keep the key',
  removeButton: (count: number) =>
    count === 0 ? 'Remove key' : `Remove key, and stop ${count === 1 ? '1 workflow' : `${count} workflows`}`,
  unreadable: 'The AI accounts could not be read.',
  usedIn: 'Used in',
  usedNowhere: 'Nothing uses it yet',
  allowed: 'Allowed',
  open: 'Open ›',
  reaches: 'Reaches',
  modelHere: 'Model here',
  /** The list head's + icon's name, on hover and to a screen reader (the owner, 2026-11-23: no filled button on a head). */
  addLabel: 'Add an AI account…',
  list: 'AI accounts',
  choose: 'Choose an AI account',
  keyKind: 'Key',
  usedInWhere: (where: string) => `used in ${where}`,
  notInstalled: 'AI accounts need the event service, which isn’t on this Mac.',
} as const;

export const AI_ACCOUNTS_HELP: PageHelpContent = {
  what: [
    'Everything AI that belongs to this Mac: subscriptions you are signed in to, keys you have added, and models that run here. There is one of each. Add them here.',
    'Where each may be used, and what each job runs on, is each workspace’s choice: the workspace’s settings → AI. It used to be chosen here too, so it is now in one place.',
    'Claude and Codex use this Mac’s own sign-in, the one Terminal uses, and are named by who they are signed in as. Agent Comms keeps no copy: sign out or switch accounts there, and it changes here too. A key is named after its provider until you rename it.',
    'A key is kept in this Mac’s keychain. Once it is saved it is never shown again: you can replace it or remove it.',
    `${LAYA_COPY.help} It is turned on in Terminal, where its approval is, and turned off here at once.`,
  ],
  steps: [
    '+ Add adds a subscription or a key. Sign in, or check Ollama again, from an account’s page. After Sign in…, it updates by itself when you’re done.',
    'Click a name to see who it is signed in as, and to rename it.',
    'Used in lists the workspaces that may use it, and the jobs it runs there. Open › goes to that workspace’s AI part.',
    'In a workspace’s AI part, choose what each job runs on: everything on this Mac that can do it is offered, and choosing one allows it there. Stop using here takes it out of that workspace; it lists the workflows that would stop first.',
  ],
};

const JUDGES: Call = { kind: 'judgesList' };

const SUBSCRIPTIONS: readonly AiAccountId[] = ['claude', 'codex'];
const KEYS: readonly Extract<AiAccountId, 'openrouter' | 'openai' | 'vercel' | 'typesafe' | 'anthropic'>[] = [
  'openrouter',
  'openai',
  'vercel',
  'typesafe',
  'anthropic',
];

/** Where a local model server answers unless it has been moved, and the model looked for: the CLI's own defaults. */
export const OLLAMA_STATUS: Call = { kind: 'judgeLocalStatus', url: 'http://127.0.0.1:11434', model: 'nimble' };

/** What's known of a change that went nowhere: words to show. */
function failureWords(outcome: { message: string; hint: string | null }): string {
  return [outcome.message, outcome.hint].filter(Boolean).join(' ');
}

/** A workspace's name, and the words for a list of them. */
function labelOf(word: string, tenants: readonly TenantViewV1[]): string {
  return tenants.find((tenant) => tenant.word === word)?.label ?? word;
}

/** What taking out or enabling comes to for the screen around it. */
export interface AiChangesOptions {
  /** Reads the accounts again, after a change. */
  reload: () => Promise<void>;
  /** A line for the page's status. */
  say: (words: string) => void;
  /** A change that went to a terminal is done there: what was waiting on it goes on. */
  onTerminalDone?: (() => void) | undefined;
}

/** What one change came to: done, waiting at a terminal, or not done (its problem says why). */
export type AiChangeCame = 'done' | 'at-terminal' | 'not-done';

/**
 * The person's changes to where an AI account may be used, with what they need: what stops, first; the sheet saying so; and
 * Do it in Terminal where the app can't attest them. A workspace's AI part uses it, for its jobs and its switches.
 */
export function useAiChanges({ reload, say, onTerminalDone }: AiChangesOptions) {
  const bridge = useBridge();
  const { run } = useChange();
  const { tenants } = useTenantView();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [asking, setAsking] = useState<{
    account: AiAccountView;
    word: string;
    flows: readonly StoppingWorkflow[];
  } | null>(null);
  const [terminal, setTerminal] = useState<TerminalCommand | null>(null);

  /** Runs one change; where the app can't attest the person it goes to a terminal, as judge setup does. */
  const change = async (call: Extract<Call, { kind: 'eventsAiEnable' | 'eventsAiDisable' }>): Promise<AiChangeCame> => {
    if (setupsAtTerminal()) {
      setTerminal({ kind: 'atTerminal', call });
      return 'at-terminal';
    }
    const outcome = await run(call);
    if (outcome.state === 'applied') {
      await reload();
      return 'done';
    }
    if (outcome.state === 'failed') {
      setProblem(failureWords(outcome));
      if (refusedAsUnattested(outcome.code)) {
        setTerminal({ kind: 'atTerminal', call });
        await reload();
        return 'at-terminal';
      }
    }
    await reload();
    return 'not-done';
  };

  const enable = async (account: AiAccountView, tenantsTo: AiWhere): Promise<AiChangeCame> => {
    setBusy(true);
    setProblem(null);
    const { name } = AI_ACCOUNT_WORDS[account.id];
    const came = await change({ kind: 'eventsAiEnable', account: account.id, tenants: tenantsTo });
    if (came === 'done') {
      say(
        tenantsTo === 'all'
          ? AI_ACCOUNTS_COPY.enabledAll(name)
          : AI_ACCOUNTS_COPY.enabled(name, joinWords(tenantsTo.map((word) => labelOf(word, tenants)))),
      );
    }
    setBusy(false);
    return came;
  };

  const takeOutNow = async (account: AiAccountView, word: string, flows: readonly StoppingWorkflow[]) => {
    const { name } = AI_ACCOUNT_WORDS[account.id];
    const where = labelOf(word, tenants);
    setBusy(true);
    setProblem(null);
    const came = await change({ kind: 'eventsAiDisable', account: account.id, tenants: [word] });
    setBusy(false);
    if (came !== 'not-done') setAsking(null);
    if (came !== 'done') return;
    say(
      flows.length === 0
        ? TAKE_OUT_COPY.takenOut(name, where)
        : TAKE_OUT_COPY.takenOutStopped(
            name,
            where,
            flows.map((flow) => flow.ruleId),
          ),
    );
  };

  /** Lists what stops, then asks; with nothing to stop, it applies at once (WS12). */
  const takeOut = async (account: AiAccountView, word: string) => {
    setBusy(true);
    setProblem(null);
    let flows: readonly StoppingWorkflow[] | null = null;
    try {
      const result = await bridge.cli({ kind: 'eventsAiUses', account: account.id, tenant: word });
      if (result.status === 'failed') setProblem(failureWords(result));
      else if (result.status === 'ok') {
        flows = readStopping(result.data);
        if (flows === null) setProblem(TAKE_OUT_COPY.couldNotList);
      } else setProblem(TAKE_OUT_COPY.couldNotList);
    } catch (error) {
      setProblem(errorMessage(error));
    }
    setBusy(false);
    if (flows === null) return;
    if (flows.length === 0) await takeOutNow(account, word, flows);
    else setAsking({ account, word, flows });
  };

  const sheet =
    asking === null ? null : (
      <TakeOutSheet
        account={asking.account}
        where={labelOf(asking.word, tenants)}
        flows={asking.flows}
        busy={busy}
        problem={problem}
        onClose={() => {
          setAsking(null);
          setProblem(null);
        }}
        onConfirm={() => void takeOutNow(asking.account, asking.word, asking.flows)}
      />
    );
  const atTerminal =
    terminal === null ? null : (
      <DoInTerminal
        command={terminal}
        onCancel={() => setTerminal(null)}
        onDone={() => {
          setTerminal(null);
          void reload();
          onTerminalDone?.();
        }}
      />
    );
  return { busy, problem, enable, takeOut, sheet, atTerminal };
}

/** Taking an AI account out of a workspace, with the workflows that stop (board `WorkspaceTakeOut`). */
function TakeOutSheet({
  account,
  where,
  flows,
  busy,
  problem,
  onConfirm,
  onClose,
}: {
  account: AiAccountView;
  where: string;
  flows: readonly StoppingWorkflow[];
  busy: boolean;
  problem: string | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const { name } = AI_ACCOUNT_WORDS[account.id];
  return (
    <StopsSheet
      title={TAKE_OUT_COPY.takeTitle(name, where)}
      flows={flows.map((flow) => ({ name: flow.ruleId, line: usesLine(flow, name) }))}
      why={TAKE_OUT_COPY.takeWhy(name)}
      note={account.in === 'all' ? TAKE_OUT_COPY.fromAll(name, where) : undefined}
      keep={TAKE_OUT_COPY.keep(where)}
      confirm={TAKE_OUT_COPY.takeButton(flows.length)}
      busy={busy}
      problem={problem}
      onConfirm={onConfirm}
      onClose={onClose}
    />
  );
}

/**
 * One AI account's page, beside the list (screens rework design L1, L3; board `ai-accounts.html`): its tile and name, a
 * quiet line of what it is and how it stands, its action and ⋯ on the name's row; then where it is used, and its own
 * sections. What its state means, where it stops the person, is one line under the head (screen text T6).
 */
function AccountRow({
  account,
  chip,
  say,
  sub,
  actions,
  menu,
  below,
  details,
  sections,
}: {
  account: AiAccountView;
  chip: { words: string; tone: 'ok' | 'warn' | 'neutral' };
  say: string;
  sub?: string | undefined;
  actions: ReactNode;
  menu: readonly RowMenuItem[];
  below?: ReactNode;
  /** Its shown name and details (design 2026-11-10-account-names): every row's but Ollama's, which stays as it is. */
  details?: ReturnType<typeof useAccountDetails> | undefined;
  /** Its own sections, after Used in: a key's Reaches, a subscription's details. */
  sections?: ReactNode;
}) {
  const words = AI_ACCOUNT_WORDS[account.id];
  const name = details?.shown.name ?? words.name;
  return (
    <section aria-label={name} data-tenant-row={account.id} className="flex min-w-0 flex-col gap-(--cue-space-5)">
      <DetailHeader
        mark={<TenantTile>{words.tile}</TenantTile>}
        title={details?.nameButton ?? <UntrustedText text={name} />}
        meta={<UntrustedText text={sub ?? details?.shown.sub ?? words.sub} />}
        state={{ tone: chip.tone, words: chip.words }}
        actions={
          <>
            {actions}
            <RowMenu always label={AI_ACCOUNTS_COPY.more(name)} items={[...(details?.menu ?? []), ...menu]} />
          </>
        }
      />
      {say === '' ? null : (
        <p data-slot="row-say" className="m-0 text-fg-muted">
          <UntrustedText text={say} />
        </p>
      )}
      {below}
      <UsedIn account={account} />
      {sections}
      {details?.sheet}
    </section>
  );
}

/** The jobs a workspace runs on `account`, by their names: Judging, Describe it, Analyse. */
function jobsOn(tenant: TenantViewV1, account: AiAccountId, routes: readonly JudgeRouteRow[]): string[] {
  const jobs: string[] = [];
  const judging = tenant.jobs.judging;
  if (judging !== undefined) {
    const route = routes.find((each) => each.id === judging);
    const on =
      route === undefined ? (judging === 'this-mac-ollama' ? 'ollama' : null) : (route.aiAccount ?? route.provider);
    if (on === account) jobs.push(AI_PART_COPY.jobs.judging);
  }
  if (tenant.jobs.describe === account) jobs.push(AI_PART_COPY.jobs.describe);
  if (tenant.jobs.analyse === account) jobs.push(AI_PART_COPY.jobs.analyse);
  return jobs;
}

/**
 * Used in (board `ai-accounts.html`): each workspace that may use it, with the jobs it runs there, and Open ›, its AI
 * part. Choosing what a job runs on stays there (S2).
 */
function UsedIn({ account }: { account: AiAccountView }) {
  const { tenants, status } = useTenantView();
  const openPart = useOpenWorkspacePart();
  const routesRead = useCall<unknown>({ kind: 'judgeRoutes' }).result;
  const routes = routesRead.state === 'ready' ? (readJudgeRoutes(routesRead.value) ?? []) : [];
  const here = tenants.filter((tenant) => aiEnabledIn(account, tenant.word));
  return (
    <section aria-label={AI_ACCOUNTS_COPY.usedIn} className="flex flex-col gap-(--cue-space-2)">
      <h3 className="m-0 font-semibold text-(length:--cue-text-ui) text-fg">{AI_ACCOUNTS_COPY.usedIn}</h3>
      {/* Until the workspaces are read, nothing says it is used nowhere. */}
      {status === 'loading' ? (
        <LoadingRows rows={1} />
      ) : here.length === 0 ? (
        <p className="m-0 text-fg-muted">{AI_ACCOUNTS_COPY.usedNowhere}</p>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0">
          {here.map((tenant) => {
            const jobs = jobsOn(tenant, account.id, routes);
            return (
              <li
                key={tenant.word}
                data-used-in={tenant.word}
                className="flex min-w-0 items-center gap-(--cue-space-3) border-border border-t py-(--cue-space-2) first:border-t-0"
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="min-w-0 truncate text-fg">
                    <UntrustedText text={tenant.label} />
                  </span>
                  <span className="min-w-0 truncate text-(length:--cue-text-ui) text-fg-muted">
                    {jobs.length === 0 ? AI_ACCOUNTS_COPY.allowed : jobs.join(' · ')}
                  </span>
                </span>
                {openPart === null ? null : (
                  <Button size="sm" variant="ghost" onClick={() => openPart('ai', tenant.word)}>
                    {AI_ACCOUNTS_COPY.open}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** Reaches (board `ai-accounts.html`): the models judging may pick through a key, from the judges' routes. */
function Reaches({ account }: { account: AiAccountId }) {
  const routesRead = useCall<unknown>({ kind: 'judgeRoutes' }).result;
  const routes = routesRead.state === 'ready' ? (readJudgeRoutes(routesRead.value) ?? []) : [];
  const models = [
    ...new Set(
      routes.filter((route) => (route.aiAccount ?? route.provider) === account).map((route) => route.modelName),
    ),
  ];
  if (models.length === 0) return null;
  return (
    <section aria-label={AI_ACCOUNTS_COPY.reaches} className="flex flex-col gap-(--cue-space-2)">
      <h3 className="m-0 font-semibold text-(length:--cue-text-ui) text-fg">{AI_ACCOUNTS_COPY.reaches}</h3>
      <ul className="m-0 flex list-none flex-col p-0">
        {models.map((model) => (
          <li key={model} className="border-border border-t py-(--cue-space-2) text-fg first:border-t-0">
            <UntrustedText text={model} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** See what uses it: the workflows, and nothing to press but Close. */
function useSeeUses(account: AiAccountView, say: (words: string) => void) {
  const bridge = useBridge();
  const { name } = AI_ACCOUNT_WORDS[account.id];
  const [flows, setFlows] = useState<readonly StoppingLine[] | null>(null);
  const see = async () => {
    try {
      const result = await bridge.cli({ kind: 'eventsAiUses', account: account.id });
      const read = result.status === 'ok' ? readStopping(result.data) : null;
      if (read === null) {
        say(result.status === 'failed' ? failureWords(result) : TAKE_OUT_COPY.couldNotList);
        return;
      }
      setFlows(read.map((flow) => ({ name: flow.ruleId, line: usesLine(flow, name) })));
    } catch (error) {
      say(errorMessage(error));
    }
  };
  const sheet =
    flows === null ? null : (
      <StopsSheet
        title={AI_ACCOUNTS_COPY.usesTitle(name)}
        flows={flows}
        nothing={AI_ACCOUNTS_COPY.usesNothing}
        keep={AI_ACCOUNTS_COPY.close}
        onClose={() => setFlows(null)}
      />
    );
  return { see, sheet };
}

/** The subscriptions that sign in with their own program, by their id: Claude's and Codex's. */
const subscriptionOf = (id: AiAccountId): SubscriptionId | null => (id === 'claude' || id === 'codex' ? id : null);

/** The program a subscription signs in with, as its native line names it. */
function SubscriptionRow({
  account,
  checking,
  checkAgain,
  askQuietly,
  checkedAt,
  say,
}: {
  account: AiAccountView;
  /** Whether each program is being asked: with no answer once it's over, this one couldn't be asked. */
  checking: boolean;
  checkAgain: () => Promise<void>;
  /** Asks each program again, saying nothing: what the row's own checks after Sign in… use. */
  askQuietly: () => Promise<unknown>;
  /** When a program last answered: its details say when it was checked. */
  checkedAt: Date | null;
  say: (words: string) => void;
}) {
  const names = useAccountNames();
  const { see, sheet } = useSeeUses(account, say);
  const words = AI_ACCOUNT_WORDS[account.id];
  const subscription = subscriptionOf(account.id);
  // Sign in… runs the program's own sign-in from the app on a Mac (DA17), then asks the program again; off macOS it
  // opens in Terminal, and the page asks again by itself until the program says it is signed in (A5).
  const [openedAt, setOpenedAt] = useState<number | null>(null);
  const signing = useAiSignInHere({
    name: words.short,
    onSignedIn: askQuietly,
    onTerminal: () => setOpenedAt(Date.now()),
  });
  const running = signing.here.at === 'running' || signing.here.at === 'checking';
  const details = useAccountDetails({
    facts: { kind: 'ai', id: account.id, identity: account.identity ?? null },
    tile: words.tile,
    agentName: account.id,
    checkedAt,
  });
  const signedIn = account.hasCredential === true;
  // Sign in… only where the program said no: a row nobody could ask may be signed in already.
  const signInOffered = account.hasCredential === false && subscription !== null;
  const opened = signInOffered && signing.here.at === 'terminal' ? signing.here.opened : null;
  const waiting = useCheckUntilSignedIn(openedAt, signedIn, askQuietly);
  // Codex says only how it is signed in, never which account: its row invites a name of the person's own.
  const invitesName = account.id === 'codex' && names.canRename && !details.shown.renamed;
  const checkButton = (
    <Button size="sm" variant={opened === null ? 'secondary' : 'primary'} onClick={() => void checkAgain()}>
      {AI_ACCOUNTS_COPY.checkOne}
    </Button>
  );
  return (
    <AccountRow
      account={account}
      details={details}
      chip={
        account.hasCredential === null
          ? { words: checking ? AI_ACCOUNTS_COPY.checking : AI_ACCOUNTS_COPY.couldNotCheck, tone: 'neutral' }
          : signedIn
            ? { words: AI_ACCOUNTS_COPY.signedInHere, tone: 'ok' }
            : waiting.checking
              ? { words: AI_ACCOUNTS_COPY.checking, tone: 'neutral' }
              : { words: AI_ACCOUNTS_COPY.notSignedIn, tone: 'warn' }
      }
      say={
        signedIn
          ? invitesName
            ? AI_ACCOUNTS_COPY.codexWhich
            : ''
          : signInOffered && (running || signing.here.at === 'failed')
            ? ''
            : account.hasCredential === null
              ? checking
                ? ''
                : AI_ACCOUNTS_COPY.couldNotAsk
              : opened === null
                ? AI_ACCOUNTS_COPY.signInFirst
                : waiting.checking
                  ? AI_ACCOUNTS_COPY.findingOut
                  : waiting.watching
                    ? AI_ACCOUNTS_COPY.waitingSignIn
                    : AI_ACCOUNTS_COPY.signInThere
      }
      actions={
        signInOffered ? (
          running ? null : (
            <>
              <Button
                size="sm"
                variant={opened === null || waiting.watching ? 'primary' : 'secondary'}
                disabled={waiting.watching}
                onClick={() => {
                  if (subscription !== null) void signing.start(subscription);
                }}
              >
                {AI_ACCOUNTS_COPY.signIn}
              </Button>
              {opened === null || waiting.watching ? null : checkButton}
            </>
          )
        ) : signedIn ? (
          <Button size="sm" variant="secondary" onClick={() => details.open(invitesName)}>
            {invitesName ? AI_ACCOUNTS_COPY.rename : AI_ACCOUNTS_COPY.details}
          </Button>
        ) : (
          checkButton
        )
      }
      menu={[{ label: AI_ACCOUNTS_COPY.seeUses, onSelect: () => void see() }]}
      below={
        <>
          {signInOffered ? <AiSignInHereView sign={signing} name={words.short} /> : null}
          {sheet}
        </>
      }
    />
  );
}

function KeyRow({
  account,
  provider,
  usedByJudge,
  reload,
  say,
  checkedAt,
}: {
  account: AiAccountView;
  provider: (typeof KEYS)[number];
  /** Whether a live judge reaches its model with this key: removing it turns that judge off. */
  usedByJudge: boolean;
  reload: () => Promise<void>;
  say: (words: string) => void;
  /** When the list was last read: its details say when it was checked. */
  checkedAt: Date | null;
}) {
  const bridge = useBridge();
  const { run } = useChange();
  const { tenants } = useTenantView();
  const words = AI_ACCOUNT_WORDS[account.id];
  const { name } = words;
  // A key says nobody's account: it is named after its provider until the person renames it (§3).
  const details = useAccountDetails({
    facts: { kind: 'ai', id: account.id, identity: null },
    tile: words.tile,
    agentName: account.id,
    checkedAt,
  });
  const { getKey, keys, where } = PROVIDERS_COPY.providers[provider];
  const hasKey = account.hasCredential === true;
  const [form, setForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [removing, setRemoving] = useState<readonly StoppingWorkflow[] | null>(null);
  const [refused, setRefused] = useState(false);
  const [terminal, setTerminal] = useState<TerminalCommand | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const atTerminal = setupsAtTerminal() || refused;
  const setAtTerminal: TerminalCommand = { kind: 'providerKeySet', provider };
  const removeAtTerminal: TerminalCommand = {
    kind: 'atTerminal',
    call: { kind: 'providerKeyRemove', provider },
  };
  const empty = () => {
    if (field.current !== null) field.current.value = '';
  };

  const save = async () => {
    const value = field.current?.value.trim() ?? '';
    // Read once, then gone from the window: the field is emptied before the key is even sent.
    empty();
    if (value === '') return;
    setBusy(true);
    setProblem(null);
    try {
      const result = await bridge.providerKeySet(provider, value);
      if (result.status === 'failed') {
        setProblem(failureWords(result));
        if (refusedAsUnattested(result.code)) {
          setRefused(true);
          setForm(false);
          setTerminal(setAtTerminal);
        }
      } else {
        setForm(false);
        say(AI_ACCOUNTS_COPY.saved(name));
      }
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
    await reload();
  };

  /** Remove key…: what stops first, across every workspace (WS12, §9), then the sheet asks. Nothing is removed until then. */
  const askToRemove = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const result = await bridge.cli({ kind: 'eventsAiUses', account: account.id });
      if (result.status === 'failed') setProblem(failureWords(result));
      else {
        const flows = result.status === 'ok' ? readStopping(result.data) : null;
        if (flows === null) setProblem(TAKE_OUT_COPY.couldNotList);
        else setRemoving(flows);
      }
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (atTerminal) {
      setRemoving(null);
      setTerminal(removeAtTerminal);
      return;
    }
    setBusy(true);
    setProblem(null);
    const outcome = await run({ kind: 'providerKeyRemove', provider });
    if (outcome.state === 'failed') {
      setProblem(failureWords(outcome));
      if (refusedAsUnattested(outcome.code)) {
        setRefused(true);
        setTerminal(removeAtTerminal);
      }
    } else say(AI_ACCOUNTS_COPY.removed(name));
    setRemoving(null);
    await reload();
    setBusy(false);
  };

  const menu: RowMenuItem[] = [
    ...(keys === null || getKey === null
      ? []
      : [
          {
            label: getKey,
            onSelect: () => {
              bridge.openLink(keys).catch((error: unknown) => setProblem(errorMessage(error)));
            },
          },
        ]),
    ...(atTerminal || terminal !== null
      ? []
      : [{ label: PROVIDERS_COPY.atTerminal, disabled: busy, onSelect: () => setTerminal(setAtTerminal) }]),
    ...(hasKey
      ? [{ label: AI_ACCOUNTS_COPY.removeKey, danger: true, disabled: busy, onSelect: () => void askToRemove() }]
      : []),
  ];

  return (
    <AccountRow
      account={account}
      details={details}
      sub={AI_ACCOUNTS_COPY.keyKind}
      sections={<Reaches account={account.id} />}
      chip={hasKey ? { words: AI_ACCOUNTS_COPY.ready, tone: 'ok' } : { words: AI_ACCOUNTS_COPY.noKey, tone: 'neutral' }}
      say={hasKey ? '' : AI_ACCOUNTS_COPY.noKeyYet(name)}
      actions={
        form || terminal !== null ? null : (
          <Button
            size="sm"
            variant={hasKey ? 'secondary' : 'primary'}
            disabled={busy}
            onClick={() => {
              setProblem(null);
              if (atTerminal) setTerminal(setAtTerminal);
              else setForm(true);
            }}
          >
            {hasKey ? AI_ACCOUNTS_COPY.replace : AI_ACCOUNTS_COPY.addKey}
          </Button>
        )
      }
      menu={menu}
      below={
        <>
          {form ? (
            <form
              className="flex flex-wrap items-end gap-(--cue-space-2)"
              onSubmit={(event) => {
                event.preventDefault();
                void save();
              }}
            >
              <Field name={`${provider}-key`} className="min-w-64 flex-1">
                <FieldLabel>{keyLabel(name, hasKey)}</FieldLabel>
                <PasswordInput
                  ref={field}
                  showReveal={false}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={keyPlaceholder(name)}
                />
              </Field>
              <Button type="submit" variant="primary" loading={busy}>
                {AI_ACCOUNTS_COPY.saveKey}
              </Button>
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  empty();
                  setForm(false);
                }}
              >
                {AI_ACCOUNTS_COPY.cancel}
              </Button>
              <p className="w-full text-(length:--cue-text-label) text-fg-muted">{where}</p>
            </form>
          ) : null}
          {problem === null || removing !== null ? null : (
            <p role="alert" className="text-danger">
              <UntrustedText text={problem} />
            </p>
          )}
          {terminal === null ? null : (
            <DoInTerminal
              command={terminal}
              asksForKey={terminal.kind === 'providerKeySet'}
              onCancel={() => setTerminal(null)}
              onDone={() => {
                setTerminal(null);
                void reload();
              }}
            />
          )}
          {removing === null ? null : (
            <StopsSheet
              title={AI_ACCOUNTS_COPY.removeTitle(name)}
              flows={removing.map((flow) => ({
                name: flow.ruleId,
                line:
                  flow.tenant === null
                    ? usesLine(flow, name)
                    : `In ${labelOf(flow.tenant, tenants)}. ${usesLine(flow, name)}`,
              }))}
              why={AI_ACCOUNTS_COPY.removeWhy}
              note={usedByJudge ? PROVIDERS_COPY.removeBodyUsed(name) : undefined}
              keep={AI_ACCOUNTS_COPY.keepKey}
              confirm={AI_ACCOUNTS_COPY.removeButton(removing.length)}
              busy={busy}
              problem={problem}
              onConfirm={() => void remove()}
              onClose={() => {
                setRemoving(null);
                setProblem(null);
              }}
            />
          )}
        </>
      }
    />
  );
}

/** How a local model server stands, as a chip: here, and on a workspace's page where Judging runs on this Mac. */
export function localChip(
  status: LocalModelStatus | null,
  reading: boolean,
): { words: string; tone: 'ok' | 'warn' | 'neutral' } {
  switch (status?.state) {
    case undefined:
      return { words: reading ? AI_ACCOUNTS_COPY.checking : AI_ACCOUNTS_COPY.couldNotCheck, tone: 'neutral' };
    case 'ready':
      return { words: AI_ACCOUNTS_COPY.ready, tone: 'ok' };
    case 'nothing-answering':
      return { words: AI_ACCOUNTS_COPY.notRunning, tone: 'warn' };
    case 'too-old':
      return { words: AI_ACCOUNTS_COPY.needsUpdate, tone: 'warn' };
    case 'model-missing':
    case 'model-remote':
      return { words: AI_ACCOUNTS_COPY.modelMissing, tone: 'warn' };
    case 'unrecognised':
      return { words: AI_ACCOUNTS_COPY.notRecognised, tone: 'warn' };
  }
}

function OllamaRow({
  account,
  checkAgain,
  say,
}: {
  account: AiAccountView;
  checkAgain: () => Promise<void>;
  say: (words: string) => void;
}) {
  const { see, sheet } = useSeeUses(account, say);
  const statusRead = useCall<unknown>(OLLAMA_STATUS);
  const status = statusRead.result.state === 'ready' ? readLocalModelStatus(statusRead.result.value) : null;
  const reading = statusRead.result.state === 'loading';
  const words = status === null ? null : localStatusWords(status, 'row');
  return (
    <AccountRow
      account={account}
      sections={
        status === null ? null : (
          <section aria-label={AI_ACCOUNTS_COPY.modelHere} className="flex flex-col gap-(--cue-space-2)">
            <h3 className="m-0 font-semibold text-(length:--cue-text-ui) text-fg">{AI_ACCOUNTS_COPY.modelHere}</h3>
            <p className="m-0 text-fg">
              <UntrustedText text={status.model} />
            </p>
          </section>
        )
      }
      chip={localChip(status, reading)}
      sub={status === null ? undefined : `${status.model}, at ${status.address}`}
      say={words !== null && !words.ok ? words.says : status === null && !reading ? AI_ACCOUNTS_COPY.couldNotAsk : ''}
      actions={
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            void statusRead.reload();
            void checkAgain();
          }}
        >
          {AI_ACCOUNTS_COPY.checkOne}
        </Button>
      }
      menu={[{ label: AI_ACCOUNTS_COPY.seeUses, onSelect: () => void see() }]}
      below={
        <>
          {words !== null && !words.ok ? (
            <LocalModelStatusLine
              where="row"
              status={status}
              loading={false}
              unavailable={false}
              checkAgain={statusRead.reload}
            />
          ) : null}
          {sheet}
        </>
      }
    />
  );
}

/** How an AI account stands, in the list's words: a subscription's sign-in, a key, this Mac's model server. */
function standing(
  account: AiAccountView,
  checking: boolean,
  ollama: { status: LocalModelStatus | null; reading: boolean },
): { words: string; tone: 'ok' | 'warn' | 'neutral' } {
  if (account.id === 'ollama') return localChip(ollama.status, ollama.reading);
  if (account.kind === 'key')
    return account.hasCredential === true
      ? { words: AI_ACCOUNTS_COPY.ready, tone: 'ok' }
      : { words: AI_ACCOUNTS_COPY.noKey, tone: 'neutral' };
  if (account.hasCredential === null)
    return { words: checking ? AI_ACCOUNTS_COPY.checking : AI_ACCOUNTS_COPY.couldNotCheck, tone: 'neutral' };
  return account.hasCredential
    ? { words: AI_ACCOUNTS_COPY.signedIn, tone: 'ok' }
    : { words: AI_ACCOUNTS_COPY.notSignedIn, tone: 'warn' };
}

/** One AI account in the list (L4): its tile, who or what it is, what kind and how it stands. */
function AiListRow({
  account,
  open,
  onOpen,
  state,
  sub,
}: {
  account: AiAccountView;
  open: boolean;
  onOpen: () => void;
  state: { words: string; tone: 'ok' | 'warn' | 'neutral' };
  sub?: string | undefined;
}) {
  const names = useAccountNames();
  const words = AI_ACCOUNT_WORDS[account.id];
  const shown =
    account.id === 'ollama' || account.kind === 'key'
      ? { name: words.name, sub: words.sub }
      : shownName({ kind: 'ai', id: account.id, identity: account.identity ?? null }, names.entries);
  return (
    <ListItem current={open} onOpen={onOpen} item={{ 'data-ai-row': account.id }}>
      <span className="flex min-w-0 items-center gap-(--cue-space-3)">
        <TenantTile>{words.tile}</TenantTile>
        <span className="min-w-0 flex-1">
          <RowLines
            title={<UntrustedText text={shown.name} />}
            meta={<UntrustedText text={sub ?? shown.sub} />}
            status={<StatusMark tone={state.tone}>{state.words}</StatusMark>}
          />
        </span>
      </span>
    </ListItem>
  );
}

function Page() {
  const {
    accounts,
    result,
    reload,
    checking: asking,
    checkAgain,
    askQuietly,
    answeredAt,
  } = useAiAccountList({ check: 'each-open' });
  const listedAt = useReadAt(result);
  const judges = useCall<unknown>(JUDGES);
  const listedJudges = judges.result.state === 'ready' ? readListedJudges(judges.result.value) : null;
  const ollamaRead = useCall<unknown>(OLLAMA_STATUS);
  const ollamaStatus = ollamaRead.result.state === 'ready' ? readLocalModelStatus(ollamaRead.result.value) : null;
  const { tenants } = useTenantView();
  const [said, say] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [chosen, setChosen] = useState<AiAccountId | 'laya' | null>(null);
  // Laya, beside Ollama: This Mac's own judge, offered once the event service has judges.
  const laya = useLayaKind();
  const layaShown = laya.version.state === 'ready' && supports(laya.version.value, 'judges');
  const [adding, setAdding] = useState<AiAccountId | 'pick' | null>(null);
  const sideBySide = useListSlot() !== undefined;
  const recheck = async () => {
    setChecking(true);
    const answered = await checkAgain();
    setChecking(false);
    say(answered ? AI_ACCOUNTS_COPY.checked : AI_ACCOUNTS_COPY.couldNotCheckNow);
  };
  const byId = (id: AiAccountId) => accounts?.find((account) => account.id === id);
  // The list (board `ai-accounts.html`): the subscriptions, each key added, and this Mac's model server.
  const listed: AiAccountView[] = [
    ...SUBSCRIPTIONS.flatMap((id) => byId(id) ?? []),
    ...KEYS.flatMap((id) => {
      const account = byId(id);
      return account?.hasCredential === true ? [account] : [];
    }),
    ...(byId('ollama') === undefined ? [] : [byId('ollama') as AiAccountView]),
  ];
  // Beside the list, the first is open until another is picked; one at a time, the list until one is.
  const layaOpen = layaShown && (chosen === 'laya' || (chosen === null && sideBySide && listed.length === 0));
  const open = layaOpen
    ? null
    : (listed.find((account) => account.id === chosen) ?? (sideBySide ? listed[0] : undefined) ?? null);
  const usedWhere = (account: AiAccountView) => {
    const on = tenants.filter((tenant) => aiEnabledIn(account, tenant.word)).map((tenant) => tenant.label);
    return on.length === 0
      ? AI_ACCOUNTS_COPY.keyKind
      : `${AI_ACCOUNTS_COPY.keyKind} · ${AI_ACCOUNTS_COPY.usedInWhere(joinWords(on))}`;
  };
  const detailOf = (account: AiAccountView): ReactNode => {
    if (account.id === 'ollama') return <OllamaRow key="ollama" account={account} checkAgain={recheck} say={say} />;
    if (account.kind === 'key' && (KEYS as readonly string[]).includes(account.id))
      return (
        <KeyRow
          key={account.id}
          account={account}
          provider={account.id as (typeof KEYS)[number]}
          usedByJudge={account.id !== 'anthropic' && providerInUse(listedJudges, account.id as AiProvider)}
          reload={async () => {
            await Promise.all([reload(), judges.reload()]);
          }}
          say={say}
          checkedAt={listedAt}
        />
      );
    return (
      <SubscriptionRow
        key={account.id}
        account={account}
        checking={asking}
        checkAgain={recheck}
        askQuietly={askQuietly}
        checkedAt={answeredAt}
        say={say}
      />
    );
  };
  return (
    <ScreenFrame
      workspaces
      title={AI_ACCOUNTS_COPY.title}
      help={AI_ACCOUNTS_HELP}
      service={BANNER_COPY.consequences.aiAccounts}
    >
      <AccountNamesScope>
        {said === null ? null : (
          <p role="status" className={said === AI_ACCOUNTS_COPY.checked ? 'sr-only' : 'text-fg-muted'}>
            <UntrustedText text={said} />
          </p>
        )}
        {accounts === null && result.state === 'loading' ? (
          <RowsSkeleton rows={4} />
        ) : accounts === null ? (
          result.state === 'ready' ? (
            <PageError title={AI_ACCOUNTS_COPY.unreadable} onRetry={() => void reload()} />
          ) : (
            <ScreenState value={result}>{() => null}</ScreenState>
          )
        ) : (
          <ListDetail
            label={AI_ACCOUNTS_COPY.list}
            titleActions={
              <span className="flex items-center gap-(--cue-space-2)">
                <ListIconButton
                  label={AI_ACCOUNTS_COPY.checkAgain}
                  icon={RefreshCw}
                  disabled={checking}
                  onClick={() => void recheck()}
                />
                {/* A + icon as Discover's, its name on hover (the owner, 2026-11-23: no filled button on a head). */}
                <ListIconButton label={AI_ACCOUNTS_COPY.addLabel} icon={Plus} onClick={() => setAdding('pick')} />
              </span>
            }
            onBack={() => setChosen(null)}
            placeholder={<NothingOpen title={AI_ACCOUNTS_COPY.choose} />}
            detail={layaOpen ? <LayaPage laya={laya} /> : open === null ? null : detailOf(open)}
          >
            <ListItems label={AI_ACCOUNTS_COPY.list}>
              {listed.map((account) => (
                <AiListRow
                  key={account.id}
                  account={account}
                  open={open?.id === account.id}
                  onOpen={() => setChosen(account.id)}
                  state={standing(account, asking, {
                    status: ollamaStatus,
                    reading: ollamaRead.result.state === 'loading',
                  })}
                  sub={
                    account.kind === 'key'
                      ? usedWhere(account)
                      : account.id === 'ollama' && ollamaStatus !== null
                        ? ollamaStatus.model
                        : undefined
                  }
                />
              ))}
              {layaShown ? (
                <ListItem current={layaOpen} onOpen={() => setChosen('laya')} item={{ 'data-ai-row': 'laya' }}>
                  <span className="flex min-w-0 items-center gap-(--cue-space-3)">
                    <TenantTile>{LAYA_COPY.tile}</TenantTile>
                    <span className="min-w-0 flex-1">
                      <RowLines
                        title={LAYA_COPY.name}
                        meta={LAYA_COPY.sub}
                        status={<StatusMark tone={layaStanding(laya).tone}>{layaStanding(laya).words}</StatusMark>}
                      />
                    </span>
                  </span>
                </ListItem>
              ) : null}
            </ListItems>
          </ListDetail>
        )}
        {adding === null || accounts === null ? null : (
          <AddAiAccountJourney
            accounts={accounts}
            start={adding === 'pick' ? null : adding}
            askQuietly={askQuietly}
            reload={async () => {
              await Promise.all([reload(), judges.reload()]);
            }}
            onClose={() => setAdding(null)}
            onDone={(id) => {
              setAdding(null);
              setChosen(id);
              if ((KEYS as readonly string[]).includes(id)) say(AI_ACCOUNTS_COPY.saved(AI_ACCOUNT_WORDS[id].name));
            }}
          />
        )}
      </AccountNamesScope>
    </ScreenFrame>
  );
}

/**
 * Laya on an event service from before AI accounts: its own row still, as its calls have a gate of their own (E2, from
 * 0.25.0), under what AI accounts need first.
 */
function LayaOnItsOwn() {
  const laya = useLayaKind();
  if (!(laya.version.state === 'ready' && supports(laya.version.value, 'judges'))) return null;
  return (
    <div className="pt-(--cue-space-5)">
      <LayaPage laya={laya} />
    </div>
  );
}

/** The screen: the page, once the event service is one with AI accounts; otherwise what it needs first. */
export function AiAccountsScreen({ onScreen }: { onScreen: (screen: Screen) => void }) {
  const { installation } = useAppData();
  const present = installation.state === 'ready' && installation.value.present.includes('events-daemon');
  const { result: version, reload: readVersionAgain } = useEventsVersion(present);
  if (!present)
    return (
      <ScreenFrame title={AI_ACCOUNTS_COPY.title} help={AI_ACCOUNTS_HELP}>
        <Panel className="p-(--cue-space-4)">
          <p className="text-fg">{AI_ACCOUNTS_COPY.notInstalled}</p>
        </Panel>
      </ScreenFrame>
    );
  if (version.state === 'loading')
    return (
      <ScreenFrame title={AI_ACCOUNTS_COPY.title} help={AI_ACCOUNTS_HELP}>
        <LoadingRows />
      </ScreenFrame>
    );
  if (!(version.state === 'ready' && supports(version.value, 'tenants')))
    return (
      <ScreenFrame title={AI_ACCOUNTS_COPY.title} help={AI_ACCOUNTS_HELP}>
        <NeedsNewerCli
          feature="tenants"
          installed={version.state === 'ready' ? version.value : null}
          onRetry={readVersionAgain}
        />
        <LayaOnItsOwn />
      </ScreenFrame>
    );
  return (
    <NavigationProvider onScreen={onScreen}>
      <Page />
    </NavigationProvider>
  );
}
