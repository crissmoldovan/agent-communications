/**
 * Add an account, in a workspace (screens rework design 2026-11-16, J1; board `add-account.html`): never which
 * workspace — it is the one whose settings are open. What kind, as tiles; then its sign-in, which waits by itself and
 * goes on once the account is there; then done, with the defaults it landed with, each with Change, which opens the
 * account at that part. Linear is its own connect journey.
 *
 * On a Mac, Gmail and Slack sign in from the app (DA17, `sign-in-here.tsx`): the sign-in page opens in the browser and
 * the journey goes on once the channel has the account. On a Mac with a 0.37.0 Resend, its key is typed here (board
 * `add-account.html`, Resend · its key; DA18): `SecretField`, a bare password input React never holds, hands it to
 * Rust's `channel_secret_call`, which gives it to `account add --key-stdin` on stdin; adding it is a change, approved
 * here. The key is asked once: Rust holds it for that approval (ten minutes at most), so Approve sends none; only if
 * Rust no longer holds it is it asked again. Off macOS, and before 0.37.0, Resend's key opens at a terminal, and the journey
 * notices by itself, reading the channel's accounts again every few seconds and whenever the window has the focus again,
 * until the new account is there.
 *
 * On a Mac with a 0.37.0 core, every account channel is offered, here or not (board `add-account.html`, `#kind-missing`):
 * one whose launcher is not on this Mac says Not on this Mac, and choosing it adds a step. Core's `channel install`
 * comes back with its preview, the release verified first; the approve card's Approve and install answers it in the app,
 * where Rust asks macOS for the device's owner before anything runs (`channel_install.rs`); Installing <channel>… while
 * it fetches; then the installation is read again, the step is ticked, Installed on this Mac · <version>, and the
 * channel's usual steps follow. Where core refuses the app as unattested, the card opens Terminal instead, and the
 * journey reads the installation again until the channel is there. Cancel, Back and leaving revoke what waits.
 */
import { Button } from '@cueplusplus/ui';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import type { BehaviourReport, InboxView, ResendAccountView, WorkspaceView } from '../../cli-types.ts';
import { ApproveCard } from '../../components/ApproveCard.tsx';
import { useApprovesInApp } from '../../components/ApproveInApp.tsx';
import { refusedAsUnattested } from '../../components/DoInTerminal.tsx';
import { type JourneyDone, JourneyShell } from '../../components/Journey.tsx';
import { JourneyChoices, JourneyQuestion, JourneyTicked, JourneyWaiting } from '../../components/JourneyParts.tsx';
import { SecretField } from '../../components/SecretField.tsx';
import { TerminalResult } from '../../components/TerminalResult.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { COPY } from '../../copy.ts';
import { type Loadable, useAppData } from '../../data.tsx';
import { supports } from '../../gates.ts';
import { isAccountName } from '../../grammar.ts';
import { useCall } from '../../hooks/use-call.ts';
import { type AccountsProduct, errorMessage, type Product, type TerminalOutcome } from '../../ipc.ts';
import { isMac } from '../../platform.ts';
import type { TenantViewV1 } from '../../tenants.ts';
import { useTenantView } from '../tenant/TenantProvider.tsx';
import { TenantTile } from '../tenant/TenantRow.tsx';
import { SIGN_IN_CHECK_EVERY_MS, SIGN_IN_CHECK_FOR_MS } from '../tenant/use-ai-accounts.ts';
import { ACTS, allowedActs, isActing } from './acts.ts';
import { SignInHereView, signingIn, useSignInHere } from './sign-in-here.tsx';

export const ADD_ACCOUNT_COPY = {
  title: (where: string) => `Add an account · ${where}`,
  what: 'What are you adding?',
  kinds: {
    gmail: { name: 'Gmail', sub: 'A mailbox' },
    slack: { name: 'Slack', sub: 'A Slack team' },
    resend: { name: 'Resend', sub: 'Sending from your domain' },
    linear: { name: 'Linear', sub: 'Issues agents may add' },
  },
  kind: 'Kind',
  signInGoogle: 'Sign in with Google',
  signInSlack: 'Sign in to Slack',
  resendKey: 'Add its Resend key',
  resendKeyLabel: 'Resend key',
  resendKeyPlaceholder: 're_…',
  checkKey: 'Check key',
  addResend: (account: string) => `add the Resend account ${account}`,
  keyAgain: 'Its key, again',
  approve: 'Approve',
  signIn: 'Sign in…',
  addKey: 'Add it in Terminal…',
  openAgain: 'Open it again',
  waiting: 'Waiting for you…',
  waitingWhere: 'In Terminal. This goes on by itself when you’re done.',
  stoppedWaiting: 'Still not there. Open it again, or close this and check later.',
  signedIn: 'Signed in',
  signedInAs: (who: string) => `Signed in as ${who}`,
  isIn: (who: string, where: string) => `${who} is in ${where}`,
  agentsMay: 'Agents may',
  nothingYet: 'Nothing yet',
  sends: 'Sends',
  mode: 'Mode',
  readsOnly: 'Reads only',
  postsToo: 'Reads and posts',
  taking: 'Taking',
  mustTake: 'Must take a message first',
  needNotTake: 'Not required',
  change: 'Change',
  next: 'Next',
  back: 'Back',
  cancel: 'Cancel',
  another: 'Add another',
  openIt: 'Open it',
  unsafe: "This account's name cannot be passed on safely.",
  notHere: 'Not on this Mac',
  installWhat: (channel: string) => `install ${channel} on this Mac`,
  installAfter: (channel: string, version: string | null) =>
    version === null ? `${channel}, its release checked` : `${channel} ${version}, its release checked`,
  approveInstall: 'Approve and install',
  checking: (channel: string) => `Checking ${channel}…`,
  installing: (channel: string) => `Installing ${channel}…`,
  installed: (version: string | null) =>
    version === null ? 'Installed on this Mac' : `Installed on this Mac · ${version}`,
  notInstalled: (message: string) => `Not installed: ${message}`,
  sendWords: {
    chat: 'After you approve in chat',
    confirm: 'After you approve at your terminal',
    never: 'Never',
  },
} as const;

type Kind = AccountsProduct | 'linear';

/** Every account channel, in the order step 1 lists them. */
const CHANNELS: readonly AccountsProduct[] = ['gmail', 'slack', 'resend'];

/**
 * Whether Add an account offers, and installs, a channel that is not on this Mac: on a Mac, with a core that has
 * `channel install` (0.37.0). Elsewhere it offers only the channels here, as before.
 */
export function useInstallsChannels(): boolean {
  const { installation } = useAppData();
  const version = installation.state === 'ready' ? installation.value.version : null;
  return isMac() && supports(version, 'channelInstall');
}

/**
 * Where a channel's install stands: being prepared (its release checked); waiting on the approve card, answered in the
 * app or, once core refused the app as unattested, in Terminal; installing; or opened in Terminal, read again until it
 * is here.
 */
type Install =
  | { readonly at: 'checking' }
  | { readonly at: 'approve'; readonly approvalId: string; readonly preview: string; readonly terminal: boolean }
  | { readonly at: 'installing' }
  | { readonly at: 'opened'; readonly outcome: TerminalOutcome; readonly since: number };

/** The name a new account of `product` takes here: its plain name, or the next number when that is taken. */
function nameHere(word: string, product: AccountsProduct, taken: ReadonlySet<string>): string {
  const plain = `${word}/${product}`;
  if (!taken.has(plain)) return plain;
  let count = 2;
  while (taken.has(`${plain}-${count}`)) count += 1;
  return `${plain}-${count}`;
}

/** Who a new account is, as its channel's list says it: Gmail's address, Slack's team. Null until it is there. */
function whoIs(product: AccountsProduct, value: unknown, account: string): string | null {
  if (product === 'gmail' && Array.isArray(value)) {
    const found = (value as InboxView[]).find((inbox) => inbox.alias === account);
    return found === undefined ? null : (found.email ?? account);
  }
  if (product === 'slack' && Array.isArray(value)) {
    const found = (value as WorkspaceView[]).find((workspace) => workspace.alias === account);
    return found === undefined ? null : (found.workspaceName ?? account);
  }
  if (product === 'resend') {
    const accounts = (value as { accounts?: unknown } | null)?.accounts;
    if (!Array.isArray(accounts)) return null;
    const found = (accounts as ResendAccountView[]).find((each) => each.name === account);
    return found === undefined ? null : (found.domains?.[0] ?? account);
  }
  return null;
}

/**
 * The journey. `taken` is every account name on this Mac, so a second Gmail here is named `acme/gmail-2`. `onOpen`
 * opens the new account at a part of its page: About, Agents or Taking.
 */
export function AddAccountJourney({
  into,
  present,
  taken,
  hasLinear,
  onClose,
  onLinear,
  onOpen,
}: {
  into: TenantViewV1;
  present: readonly Product[];
  taken: ReadonlySet<string>;
  hasLinear: boolean;
  onClose: () => void;
  onLinear: () => void;
  onOpen: (product: AccountsProduct, account: string, part?: string) => void;
}) {
  const bridge = useBridge();
  // On a Mac with a 0.37.0 Resend, its key is typed here (DA18); elsewhere at a terminal.
  const keyHere = useApprovesInApp();
  // On a Mac with a 0.37.0 core, a channel not on this Mac is offered too, and installed first.
  const installs = useInstallsChannels();
  const { installation, refresh } = useAppData();
  const version = installation.state === 'ready' ? installation.value.version : null;
  const kinds: Kind[] = [
    ...CHANNELS.filter((kind) => installs || present.includes(kind)),
    ...(hasLinear ? (['linear'] as const) : []),
  ];
  const [draft, setDraft] = useState<Kind | null>(kinds.length === 1 ? (kinds[0] ?? null) : null);
  const [kind, setKind] = useState<AccountsProduct | null>(null);
  const [opened, setOpened] = useState<TerminalOutcome | null>(null);
  const [openedAt, setOpenedAt] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // Resend's add, prepared and waiting for the person's approval here: its id and core's preview, never the key. `again`:
  // Rust no longer holds the key for it, so Approve asks for it.
  const [pending, setPending] = useState<{
    readonly approvalId: string;
    readonly preview: string;
    readonly again?: boolean;
  } | null>(null);
  const [keyBusy, setKeyBusy] = useState(false);
  // Named once its kind is chosen: what it will be called, past every name taken already.
  const [name, setName] = useState<string | null>(null);
  // A chosen channel not on this Mac: its install, and once installed the version it was installed at, ticked.
  const [install, setInstall] = useState<Install | null>(null);
  const [installed, setInstalled] = useState<{ readonly version: string | null } | null>(null);
  // The install's approval while it waits, so Cancel, Back and leaving revoke it.
  const waitingInstall = useRef<string | null>(null);
  const here = kind !== null && present.includes(kind);
  const list = useCall<unknown>(kind === null || !here ? null : { kind: 'accounts', product: kind });
  const who =
    kind === null || name === null || list.result.state !== 'ready' ? null : whoIs(kind, list.result.value, name);
  const watching = useWatch(openedAt, who !== null, list.reload);
  // Signed in from the app: the channel has it, so its list is read again at once.
  const sign = useSignInHere({ onSignedIn: () => void list.reload(), onTerminal: () => setOpenedAt(Date.now()) });
  // Once it is there, the workspace's own list is read again, so the account shows among its accounts.
  const { reload: reloadTenants } = useTenantView();
  const arrived = who !== null;
  useEffect(() => {
    if (arrived) void reloadTenants();
  }, [arrived, reloadTenants]);
  const behaviour = useCall<BehaviourReport>(who === null ? null : { kind: 'behaviour' });
  const taking = useCall<{ accounts: { account: string; required: boolean }[] }>(
    who === null ? null : { kind: 'taking' },
  );

  // Opened in Terminal: the installation is read again until the channel's launcher is here.
  const installOpenedAt = install?.at === 'opened' ? install.since : null;
  const reloadInstallation = useCallback(() => refresh('installation'), [refresh]);
  const installWatched = useWatch(installOpenedAt, here, reloadInstallation);
  useEffect(() => {
    if (installOpenedAt !== null && here) {
      setInstalled({ version });
      setInstall(null);
    }
  }, [installOpenedAt, here, version]);
  // Leaving with an install waiting revokes its approval.
  useEffect(
    () => () => {
      const id = waitingInstall.current;
      waitingInstall.current = null;
      if (id !== null) void bridge.revokePreview(id).catch(() => undefined);
    },
    [bridge],
  );
  const dropInstall = () => {
    const id = waitingInstall.current;
    waitingInstall.current = null;
    if (id !== null) void bridge.revokePreview(id).catch(() => undefined);
  };

  const restart = () => {
    sign.stop();
    setDraft(null);
    setKind(null);
    setName(null);
    setOpened(null);
    setOpenedAt(null);
    setProblem(null);
    if (pending !== null) void bridge.revokePreview(pending.approvalId).catch(() => undefined);
    setPending(null);
    dropInstall();
    setInstall(null);
    setInstalled(null);
  };

  /** Core's `channel install`, prepared: it comes back with its preview, the release verified first. */
  const prepareInstall = async (channel: AccountsProduct) => {
    setProblem(null);
    setInstall({ at: 'checking' });
    try {
      const result = await bridge.cli({ kind: 'channelInstall', channel });
      if (result.status === 'approvalPending') {
        waitingInstall.current = result.approvalId;
        setInstall({ at: 'approve', approvalId: result.approvalId, preview: result.preview, terminal: false });
        return;
      }
      setInstall(null);
      if (result.status === 'ok') {
        setInstalled({ version });
        await refresh('installation');
      } else {
        setProblem(
          ADD_ACCOUNT_COPY.notInstalled(result.status === 'failed' ? result.message : 'core did not prepare it'),
        );
      }
    } catch (error) {
      setInstall(null);
      setProblem(ADD_ACCOUNT_COPY.notInstalled(errorMessage(error)));
    }
  };

  /**
   * Approve and install: the same call with the approval, which Rust runs only once macOS has confirmed the device's
   * owner. Installed, the installation is read again and the channel's steps follow. Refused as unattested, the card
   * opens Terminal instead; voided, the install is prepared again.
   */
  const approveInstall = async (channel: AccountsProduct, approvalId: string, preview: string) => {
    setProblem(null);
    setInstall({ at: 'installing' });
    try {
      const result = await bridge.cli({ kind: 'channelInstall', channel, appApproval: approvalId });
      if (result.status === 'ok') {
        waitingInstall.current = null;
        setInstalled({ version });
        setInstall(null);
        await refresh('installation');
        return;
      }
      if (result.status === 'failed' && result.code === 'APPROVAL_VOID') {
        waitingInstall.current = null;
        await prepareInstall(channel);
        return;
      }
      const terminal = result.status === 'failed' && refusedAsUnattested(result.code);
      setInstall({ at: 'approve', approvalId, preview, terminal });
      setProblem(
        ADD_ACCOUNT_COPY.notInstalled(result.status === 'failed' ? result.message : 'core did not install it'),
      );
    } catch (error) {
      setInstall({ at: 'approve', approvalId, preview, terminal: false });
      setProblem(ADD_ACCOUNT_COPY.notInstalled(errorMessage(error)));
    }
  };

  /** Approve in Terminal, where nothing attests the app: the app's own approval revoked, the install opened there. */
  const installInTerminal = async (channel: AccountsProduct, approvalId: string) => {
    setProblem(null);
    try {
      const outcome = await bridge.openInTerminal({
        kind: 'change',
        call: { kind: 'channelInstall', channel },
        revoke: approvalId,
      });
      waitingInstall.current = null;
      setInstall({ at: 'opened', outcome, since: Date.now() });
    } catch (error) {
      setProblem(ADD_ACCOUNT_COPY.notInstalled(errorMessage(error)));
    }
  };

  const choose = (next: Kind) => {
    if (next === 'linear') {
      onLinear();
      return;
    }
    setKind(next);
    setName(nameHere(into.word, next, taken));
    if (!present.includes(next)) void prepareInstall(next);
  };
  const signIn = async () => {
    if (kind === null || name === null) return;
    setProblem(null);
    if (!isAccountName(name)) {
      setProblem(ADD_ACCOUNT_COPY.unsafe);
      return;
    }
    // Resend's key is added at a terminal still; Gmail and Slack sign in here, or at a terminal off macOS.
    if (kind === 'resend') {
      try {
        setOpened(await bridge.openInTerminal({ kind: 'signIn', product: kind, account: name, again: false }));
        setOpenedAt(Date.now());
      } catch (error) {
        setProblem(errorMessage(error));
      }
      return;
    }
    await sign.start({ channel: kind, account: name, again: false });
  };

  /**
   * The Resend key, typed here and handed on at once (`SecretField` empties itself first): `account add --key-stdin`, on
   * stdin through Rust. A change comes back waiting with its preview, and Rust holds the key for it; Approve answers it
   * (`approvalId`) with no key (`null`), and Rust gives the one it holds. When Rust holds none any more, it refuses, and
   * the card asks for the key again. Once added, the channel's list is read again and the journey goes on.
   */
  const addKey = async (key: string | null, approvalId?: string) => {
    if (name === null) return;
    setProblem(null);
    if (!isAccountName(name)) {
      setProblem(ADD_ACCOUNT_COPY.unsafe);
      return;
    }
    setKeyBusy(true);
    try {
      const result = await bridge.channelSecretCall(
        { kind: 'resendAccountAdd', account: name, ...(approvalId === undefined ? {} : { appApproval: approvalId }) },
        key,
      );
      if (result.status === 'ok') {
        setPending(null);
        await list.reload();
      } else if (result.status === 'approvalPending')
        setPending({ approvalId: result.approvalId, preview: result.preview });
      else {
        setProblem(result.status === 'failed' ? result.message : errorMessage('the key was not taken'));
        // Answered, the key Rust held is gone: approving again means typing it again.
        if (approvalId !== undefined) setPending((now) => (now === null ? now : { ...now, again: true }));
      }
    } catch (error) {
      // An Approve with no key that Rust refused: it holds none for this approval any more. The card asks for it.
      if (key === null && approvalId !== undefined) setPending((now) => (now === null ? now : { ...now, again: true }));
      else setProblem(errorMessage(error));
    } finally {
      setKeyBusy(false);
    }
  };
  const cancelPending = async () => {
    const waiting = pending;
    setPending(null);
    if (waiting !== null) await bridge.revokePreview(waiting.approvalId).catch(() => undefined);
  };

  // A channel installed on the way has a step of its own, before its sign-in.
  const withInstall = kind !== null && (!here || installed !== null);
  const steps = withInstall ? 4 : 3;
  const at = kind === null ? 1 : !here ? 2 : (who === null ? 2 : 3) + (withInstall ? 1 : 0);
  const kindName = kind === null ? '' : ADD_ACCOUNT_COPY.kinds[kind].name;
  const done: JourneyDone[] = [
    ...(kind === null ? [] : [{ id: 'kind', label: ADD_ACCOUNT_COPY.kind, value: kindName, onChange: restart }]),
    ...(installed === null || !here
      ? []
      : [{ id: 'installed', label: '', value: ADD_ACCOUNT_COPY.installed(installed.version), bare: true }]),
    ...(who === null || kind === 'resend'
      ? []
      : [{ id: 'signed', label: ADD_ACCOUNT_COPY.signedIn, value: <UntrustedText text={who} /> }]),
  ];

  let question: ReactNode = null;
  let actions: ReactNode = null;
  if (kind === null) {
    question = (
      <JourneyQuestion title={ADD_ACCOUNT_COPY.what}>
        <JourneyChoices
          tiles
          label={ADD_ACCOUNT_COPY.what}
          value={draft}
          onPick={(value) => setDraft(value as Kind)}
          choices={kinds.map((each) => ({
            value: each,
            label:
              each === 'linear' || present.includes(each) ? (
                ADD_ACCOUNT_COPY.kinds[each].name
              ) : (
                <span className="flex min-w-0 items-center gap-(--cue-space-2)">
                  <span className="min-w-0 truncate">{ADD_ACCOUNT_COPY.kinds[each].name}</span>
                  <span
                    data-slot="not-here"
                    className="ml-auto shrink-0 font-normal text-(length:--cue-text-ui) text-fg-subtle"
                  >
                    {ADD_ACCOUNT_COPY.notHere}
                  </span>
                </span>
              ),
            sub: ADD_ACCOUNT_COPY.kinds[each].sub,
            tile: <TenantTile>{ADD_ACCOUNT_COPY.kinds[each].name.charAt(0)}</TenantTile>,
          }))}
        />
      </JourneyQuestion>
    );
    actions = (
      <>
        <Button variant="secondary" onClick={onClose}>
          {ADD_ACCOUNT_COPY.cancel}
        </Button>
        <Button variant="primary" disabled={draft === null} onClick={() => draft !== null && choose(draft)}>
          {ADD_ACCOUNT_COPY.next}
        </Button>
      </>
    );
  } else if (!here) {
    // Not on this Mac: its install, approved on the card, then Installing… until the installation is read again.
    const channel = kind;
    const failure =
      problem === null ? null : (
        <p role="alert" className="m-0 text-danger">
          <UntrustedText text={problem} />
        </p>
      );
    if (install?.at === 'approve') {
      const { approvalId, preview, terminal } = install;
      question = (
        <ApproveCard
          what={ADD_ACCOUNT_COPY.installWhat(kindName)}
          now={ADD_ACCOUNT_COPY.notHere}
          after={ADD_ACCOUNT_COPY.installAfter(kindName, version)}
          exact={<UntrustedText text={preview} />}
          approveLabel={terminal ? COPY.approveInTerminal : ADD_ACCOUNT_COPY.approveInstall}
          onApprove={() =>
            void (terminal ? installInTerminal(channel, approvalId) : approveInstall(channel, approvalId, preview))
          }
          onCancel={() => {
            dropInstall();
            onClose();
          }}
          result={failure ?? undefined}
        />
      );
    } else if (install?.at === 'opened') {
      question = (
        <JourneyQuestion title={ADD_ACCOUNT_COPY.installing(kindName)}>
          <JourneyWaiting
            title={installWatched ? ADD_ACCOUNT_COPY.waiting : ADD_ACCOUNT_COPY.stoppedWaiting}
            sub={installWatched ? ADD_ACCOUNT_COPY.waitingWhere : undefined}
          />
          <TerminalResult outcome={install.outcome} />
        </JourneyQuestion>
      );
      actions = (
        <Button variant="secondary" onClick={restart}>
          {ADD_ACCOUNT_COPY.back}
        </Button>
      );
    } else if (install === null && installed === null) {
      // Not prepared: what core said, and Back.
      question = failure;
      actions = (
        <Button variant="secondary" onClick={restart}>
          {ADD_ACCOUNT_COPY.back}
        </Button>
      );
    } else {
      question = (
        <JourneyWaiting
          title={
            install?.at === 'checking' ? ADD_ACCOUNT_COPY.checking(kindName) : ADD_ACCOUNT_COPY.installing(kindName)
          }
          sub={version ?? undefined}
        />
      );
    }
  } else if (who === null) {
    // A sign-in open in Terminal: watched for until the account is there, or Open it again.
    const terminalWait = (
      <JourneyWaiting
        title={watching ? ADD_ACCOUNT_COPY.waiting : ADD_ACCOUNT_COPY.stoppedWaiting}
        sub={watching ? ADD_ACCOUNT_COPY.waitingWhere : undefined}
      >
        <span>
          <Button size="sm" variant="ghost" onClick={() => void signIn()}>
            {ADD_ACCOUNT_COPY.openAgain}
          </Button>
        </span>
      </JourneyWaiting>
    );
    const title =
      kind === 'gmail'
        ? ADD_ACCOUNT_COPY.signInGoogle
        : kind === 'slack'
          ? ADD_ACCOUNT_COPY.signInSlack
          : ADD_ACCOUNT_COPY.resendKey;
    question = (
      <JourneyQuestion title={title}>
        {kind === 'resend' && keyHere && name !== null ? (
          pending === null ? (
            <SecretField
              name="resend-key"
              label={ADD_ACCOUNT_COPY.resendKeyLabel}
              placeholder={ADD_ACCOUNT_COPY.resendKeyPlaceholder}
              saveLabel={ADD_ACCOUNT_COPY.checkKey}
              busy={keyBusy}
              onSecret={(key) => void addKey(key)}
            />
          ) : (
            <ApproveCard
              what={ADD_ACCOUNT_COPY.addResend(name)}
              exact={<UntrustedText text={pending.preview} />}
              exactOpen
              confirm={
                pending.again === true ? (
                  <SecretField
                    name="resend-key-again"
                    label={ADD_ACCOUNT_COPY.keyAgain}
                    placeholder={ADD_ACCOUNT_COPY.resendKeyPlaceholder}
                    saveLabel={ADD_ACCOUNT_COPY.approve}
                    busy={keyBusy}
                    onSecret={(key) => void addKey(key, pending.approvalId)}
                  />
                ) : undefined
              }
              approveLabel={ADD_ACCOUNT_COPY.approve}
              onApprove={pending.again === true ? undefined : () => void addKey(null, pending.approvalId)}
              busy={keyBusy ? 'approve' : null}
              onCancel={() => void cancelPending()}
            />
          )
        ) : kind !== 'resend' && name !== null && sign.here.at !== 'idle' ? (
          sign.here.at === 'signed-in' ? (
            <JourneyWaiting title={ADD_ACCOUNT_COPY.signedIn} />
          ) : (
            <SignInHereView sign={sign} account={name} channel={kind} terminal={terminalWait} />
          )
        ) : opened === null ? (
          <span>
            <Button variant="primary" onClick={() => void signIn()}>
              {kind === 'resend' ? ADD_ACCOUNT_COPY.addKey : ADD_ACCOUNT_COPY.signIn}
            </Button>
          </span>
        ) : (
          terminalWait
        )}
        {opened === null ? null : <TerminalResult outcome={opened} />}
        {problem === null ? null : (
          <p role="alert" className="m-0 text-danger">
            <UntrustedText text={problem} />
          </p>
        )}
      </JourneyQuestion>
    );
    actions = (
      <Button variant="secondary" disabled={signingIn(sign.here)} onClick={restart}>
        {ADD_ACCOUNT_COPY.back}
      </Button>
    );
  } else if (kind !== null && name !== null) {
    question = (
      <Defaults
        product={kind}
        account={name}
        who={who}
        where={into.label}
        list={list.result}
        behaviour={behaviour.result}
        taking={taking.result}
        onOpen={(part) => onOpen(kind, name, part)}
      />
    );
    actions = (
      <>
        <Button variant="secondary" onClick={restart}>
          {ADD_ACCOUNT_COPY.another}
        </Button>
        <Button variant="primary" onClick={() => onOpen(kind, name)}>
          {ADD_ACCOUNT_COPY.openIt}
        </Button>
      </>
    );
  }

  return (
    <JourneyShell
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={<UntrustedText text={ADD_ACCOUNT_COPY.title(into.label)} />}
      step={at}
      of={steps}
      done={done}
      actions={actions}
    >
      {question}
    </JourneyShell>
  );
}

/**
 * While a sign-in is open elsewhere: reads the channel's accounts again every few seconds, and as the window has the
 * focus again, until the account is there, for up to five minutes. Whether it is still watching.
 */
function useWatch(startedAt: number | null, there: boolean, reload: () => Promise<void>): boolean {
  const latest = useRef(reload);
  useEffect(() => {
    latest.current = reload;
  });
  const [endedFor, setEndedFor] = useState<number | null>(null);
  const watching = startedAt !== null && !there && endedFor !== startedAt;
  useEffect(() => {
    if (!watching || startedAt === null) return;
    const ask = () => void latest.current().catch(() => undefined);
    const every = setInterval(ask, SIGN_IN_CHECK_EVERY_MS);
    const over = setTimeout(() => setEndedFor(startedAt), Math.max(0, startedAt + SIGN_IN_CHECK_FOR_MS - Date.now()));
    window.addEventListener('focus', ask);
    return () => {
      clearInterval(every);
      clearTimeout(over);
      window.removeEventListener('focus', ask);
    };
  }, [watching, startedAt]);
  return watching;
}

/** Done (board `add-account` done, with its defaults): it is in the workspace, and what it landed with, each to change. */
function Defaults({
  product,
  account,
  who,
  where,
  list,
  behaviour,
  taking,
  onOpen,
}: {
  product: AccountsProduct;
  account: string;
  who: string;
  where: string;
  list: Loadable<unknown>;
  behaviour: Loadable<BehaviourReport>;
  taking: Loadable<{ accounts: { account: string; required: boolean }[] }>;
  onOpen: (part: string) => void;
}) {
  const view =
    behaviour.state === 'ready' ? behaviour.value.accounts.find((each) => each.account === account) : undefined;
  const acts =
    view === undefined || !isActing(product)
      ? null
      : (() => {
          const allowed = allowedActs(product, view.allowed);
          return ACTS[product].filter((each) => allowed.includes(each.act)).map((each) => each.label);
        })();
  const takingView =
    taking.state === 'ready' ? taking.value.accounts.find((each) => each.account === account) : undefined;
  const inbox =
    product === 'gmail' && list.state === 'ready' && Array.isArray(list.value)
      ? (list.value as InboxView[]).find((each) => each.alias === account)
      : undefined;
  const slack =
    product === 'slack' && list.state === 'ready' && Array.isArray(list.value)
      ? (list.value as WorkspaceView[]).find((each) => each.alias === account)
      : undefined;
  const rows: { key: string; term: string; value: string; part: string }[] = [
    ...(acts === null
      ? []
      : [
          {
            key: 'may',
            term: ADD_ACCOUNT_COPY.agentsMay,
            value: acts.length === 0 ? ADD_ACCOUNT_COPY.nothingYet : acts.join(', '),
            part: 'agents',
          },
        ]),
    ...(inbox === undefined
      ? []
      : [
          {
            key: 'sends',
            term: ADD_ACCOUNT_COPY.sends,
            value: ADD_ACCOUNT_COPY.sendWords[inbox.sendPolicy],
            part: 'about',
          },
        ]),
    ...(slack === undefined
      ? []
      : [
          {
            key: 'mode',
            term: ADD_ACCOUNT_COPY.mode,
            value: slack.mode === 'send' ? ADD_ACCOUNT_COPY.postsToo : ADD_ACCOUNT_COPY.readsOnly,
            part: 'about',
          },
        ]),
    ...(takingView === undefined
      ? []
      : [
          {
            key: 'taking',
            term: ADD_ACCOUNT_COPY.taking,
            value: takingView.required ? ADD_ACCOUNT_COPY.mustTake : ADD_ACCOUNT_COPY.needNotTake,
            part: 'taking',
          },
        ]),
  ];
  return (
    <div className="flex flex-col gap-(--cue-space-3)">
      <JourneyTicked>
        <UntrustedText text={ADD_ACCOUNT_COPY.isIn(who, where)} />
      </JourneyTicked>
      {rows.length === 0 ? null : (
        <ul aria-label={ADD_ACCOUNT_COPY.agentsMay} className="m-0 flex list-none flex-col p-0">
          {rows.map((row) => (
            <li
              key={row.key}
              data-default={row.key}
              className="flex min-w-0 items-center gap-(--cue-space-3) border-border border-t py-(--cue-space-2) first:border-t-0"
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-(length:--cue-text-ui) text-fg-muted">{row.term}</span>
                <span className="min-w-0 truncate text-fg">{row.value}</span>
              </span>
              <Button size="sm" variant="secondary" onClick={() => onOpen(row.part)}>
                {ADD_ACCOUNT_COPY.change}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
