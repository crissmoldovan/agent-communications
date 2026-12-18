/**
 * A subscriber's or a webhook target's secret, in the app (screens rework design 2026-11-16, §8; events design D2's note
 * of 2026-11-16; board `workspace-settings.html`, states Secrets, rotate the secret and the new secret, shown once): a
 * live subscriber's access token, a webhook's signing secret, each made or made again, and a webhook's secret address.
 * Self-contained, so a screen opens it with the subscriber or target and the secret, and nothing more: phase 5b wires
 * it into the workspace's Event subscribers part.
 *
 * - **A generated value** (a token, a signing secret): the approve card (J2) says what changes; Approve runs the event
 *   service's own operation through Rust's `event_secret`. The value never reaches the window (the security review of
 *   phase 7b, H1 and L7): Rust copies it to the Mac's pasteboard, marked concealed, and clears it a minute later if it is
 *   still there. The sheet says it was copied, and Done closes it. Lost before it is pasted, Rotate makes a new one.
 * - **A secret address** is typed into 7a's `SecretField`, a bare password input outside Base UI's Field, whose Enter
 *   would keep the value in React state (the security review of phase 7b, L5): read once, the field emptied before it
 *   is sent, handed to Rust, which gives it to the CLI on stdin. What comes back is its host and fingerprint, never it.
 * - **The device's owner first.** Approve or Save has Rust ask macOS for the device's owner (Touch ID or the login
 *   password; desktop design DA18 part 2) before anything runs; while macOS asks, the sheet says so, and a cancelled
 *   prompt makes or keeps nothing, in one line.
 * - **On a Mac only.** The event service takes these only from the app the CLI checks started it. On Windows and Linux,
 *   or when it refuses the app as unattested, a subscriber's opens at the terminal (Do it in Terminal), where it is
 *   shown or typed there; a target's says so.
 */
import { Button, Dialog } from '@cueplusplus/ui';
import { type ReactNode, useState } from 'react';
import { useBridge } from '../bridge-context.tsx';
import { COPY, needsLine } from '../copy.ts';
import { useAppData } from '../data.tsx';
import { atLeast } from '../gates.ts';
import {
  type CliResult,
  type EventSecretRequest,
  errorMessage,
  type SecretAction,
  type TerminalCommand,
} from '../ipc.ts';
import { ApproveCard } from './ApproveCard.tsx';
import { DoInTerminal, refusedAsUnattested, setupsAtTerminal } from './DoInTerminal.tsx';
import { withName } from './OutsideText.tsx';
import { OwnerConfirming } from './OwnerConfirming.tsx';
import { SecretField } from './SecretField.tsx';
import { UntrustedText } from './UntrustedText.tsx';

/** The first events service that takes a subscriber's or target's secret from the attested app (`event_secrets.rs`). */
export const EVENT_SECRETS_VERSION = '0.37.0';

/** Which secret: a live subscriber's access token, a webhook's signing secret, or a webhook's secret address. */
export type EventSecretKind = 'token' | 'signing-secret' | 'address';

/** Whose: a subscriber's or a webhook target's, by its id and the version it is for. */
export type EventSecretOwner =
  | { readonly kind: 'subscriber'; readonly id: string; readonly version: number }
  | { readonly kind: 'target'; readonly id: string; readonly version: number };

/** The sheet's words (board `workspace-settings.html`), a few each; why it is shown once is the page's help's. */
export const EVENT_SECRETS_COPY = {
  newToken: (name: string) => `an access token for ${name}`,
  newTokenAgain: (name: string) => `a new access token for ${name}`,
  newSecret: (name: string) => `a signing secret for ${name}`,
  newSecretAgain: (name: string) => `a new signing secret for ${name}`,
  tokenNow: (name: string) => `${name} has no token`,
  tokenAfter: (name: string) => `${name} connects with the new token`,
  tokenNowAgain: (name: string) => `${name} connects with its token`,
  tokenAfterAgain: (name: string) => `Only the new token works; ${name}’s open streams close`,
  secretNow: (name: string) => `${name}’s events are not signed yet`,
  secretAfter: (name: string) => `${name} checks each event with the new secret`,
  secretNowAgain: (name: string) => `${name} checks events with its signing secret`,
  secretAfterAgain: (name: string) => `Only the new secret works after a short overlap; ${name} needs it before then`,
  tokenTitle: (name: string) => `${name}’s access token`,
  secretTitle: (name: string) => `${name}’s signing secret`,
  shownToken: (name: string) => `${name}’s new access token`,
  shownSecret: (name: string) => `${name}’s new signing secret`,
  copied: 'Copied: paste it within a minute.',
  done: 'Done',
  addressTitle: (name: string) => `${name}’s secret address`,
  addressLabel: 'Its address',
  addressPlaceholder: 'https://…',
  save: 'Save',
  kept: (host: string) => `Kept. ${host}, hidden.`,
  keptNoHost: 'Kept, hidden.',
  targetAtTerminal: 'On this computer, a target’s secret is made at your terminal.',
  unreadable: 'That answer could not be read.',
} as const;

/** The event service's own operation for it, as Rust's `event_secret` takes it. */
export function secretRequest(
  secret: EventSecretKind,
  owner: EventSecretOwner,
  action: SecretAction,
  newVersion?: number,
): EventSecretRequest | null {
  if (owner.kind === 'subscriber') {
    if (secret === 'token') return { kind: 'subscriberToken', subscriberId: owner.id, version: owner.version, action };
    if (secret === 'signing-secret')
      return { kind: 'subscriberSecret', subscriberId: owner.id, version: owner.version, action };
    return { kind: 'subscriberUrl', subscriberId: owner.id, version: newVersion ?? owner.version };
  }
  if (secret === 'token') return null;
  if (secret === 'signing-secret') return { kind: 'targetSecret', targetId: owner.id, version: owner.version, action };
  if (newVersion === undefined) return null;
  return { kind: 'targetUrl', targetId: owner.id, predecessorVersion: owner.version, newVersion };
}

/** The same operation at a terminal, where one exists for it: a subscriber's three; a target's none from the app. */
export function secretAtTerminal(request: EventSecretRequest): TerminalCommand | null {
  switch (request.kind) {
    case 'subscriberToken':
      return {
        kind: 'subscriberToken',
        subscriberId: request.subscriberId,
        version: request.version,
        action: request.action,
      };
    case 'subscriberSecret':
      return {
        kind: 'subscriberSecret',
        subscriberId: request.subscriberId,
        version: request.version,
        action: request.action,
      };
    case 'subscriberUrl':
      return { kind: 'subscriberUrl', subscriberId: request.subscriberId, version: request.version };
    default:
      return null;
  }
}

/** The event service's words for it, folded under Exact change: what it acts on, and nothing secret. */
export function exactWords(request: EventSecretRequest): string {
  switch (request.kind) {
    case 'subscriberToken':
      return `subscriber token ${request.action} ${request.subscriberId} --version ${request.version}`;
    case 'subscriberSecret':
      return `subscriber secret ${request.action} ${request.subscriberId} --version ${request.version}`;
    case 'subscriberUrl':
      return `subscriber url set ${request.subscriberId} --version ${request.version}`;
    case 'targetSecret':
      return `target secret ${request.action} ${request.targetId} --version ${request.version}`;
    case 'targetUrl':
      return `target url set ${request.targetId} --predecessor-version ${request.predecessorVersion} --new-version ${request.newVersion}`;
  }
}

/** Whether Rust copied a generated value (`{ receipt, copied: true }`): the window never has the value itself. */
export function copiedOnce(result: CliResult): boolean {
  if (result.status !== 'ok') return false;
  return (result.data as { readonly copied?: unknown } | null)?.copied === true;
}

/** The host a secret address's answer names, from its authority (`{ scheme, host, port, sha256 }`); never the address. */
export function keptHost(result: CliResult): string | null {
  if (result.status !== 'ok') return null;
  const host = (result.data as { readonly host?: unknown } | null)?.host;
  return typeof host === 'string' && host.length > 0 ? host : null;
}

/** What went wrong, as the CLI said it, or that its answer could not be read. */
function failureWords(result: CliResult): string {
  return result.status === 'failed' ? result.message : EVENT_SECRETS_COPY.unreadable;
}

export function EventSecretSheet({
  secret,
  action,
  owner,
  newVersion,
  name,
  open,
  onClose,
  onDone,
}: {
  secret: EventSecretKind;
  /** Made for the first time, or made again. An address is always set into a new version (`newVersion`). */
  action?: SecretAction | undefined;
  owner: EventSecretOwner;
  /** An address's new version: the next after `owner.version`. */
  newVersion?: number | undefined;
  /** The subscriber's or target's name, as the screen shows it. */
  name: string;
  open: boolean;
  onClose: () => void;
  /** Once it is made or kept. Nothing secret is passed on. */
  onDone?: (() => void) | undefined;
}) {
  const bridge = useBridge();
  const { eventsVersion } = useAppData();
  const installed = eventsVersion !== 'absent' && eventsVersion.state === 'ready' ? eventsVersion.value : null;
  const supported = installed !== null && atLeast(installed, EVENT_SECRETS_VERSION);
  const request = secretRequest(secret, owner, action ?? 'create', newVersion);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // Whether Rust copied the generated value to the pasteboard; the window never has it.
  const [copied, setCopied] = useState(false);
  const [kept, setKept] = useState<string | null>(null);
  const [terminal, setTerminal] = useState<TerminalCommand | 'none' | null>(null);

  const close = () => {
    setCopied(false);
    setKept(null);
    setTerminal(null);
    setProblem(null);
    onClose();
  };
  const finished = () => {
    setCopied(false);
    onDone?.();
    close();
  };
  const toTerminal = () => {
    if (request === null) return;
    setTerminal(secretAtTerminal(request) ?? 'none');
  };

  const run = async (address?: string) => {
    if (request === null) return;
    if (setupsAtTerminal()) {
      toTerminal();
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      const result =
        address === undefined ? await bridge.eventSecret(request) : await bridge.eventSecret(request, address);
      if (result.status === 'failed' && refusedAsUnattested(result.code)) toTerminal();
      else if (result.status !== 'ok') setProblem(failureWords(result));
      else if (secret === 'address') setKept(keptHost(result) ?? '');
      else if (copiedOnce(result)) setCopied(true);
      else setProblem(EVENT_SECRETS_COPY.unreadable);
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  // Each line names the subscriber or target by what someone outside chose: boxed, as an envelope is (L9).
  const named = (words: (name: string) => string): ReactNode => withName(words, name);
  const title = named(
    secret === 'address'
      ? EVENT_SECRETS_COPY.addressTitle
      : secret === 'token'
        ? copied
          ? EVENT_SECRETS_COPY.shownToken
          : EVENT_SECRETS_COPY.tokenTitle
        : copied
          ? EVENT_SECRETS_COPY.shownSecret
          : EVENT_SECRETS_COPY.secretTitle,
  );
  const again = action === 'rotate';
  const what = named(
    secret === 'token'
      ? again
        ? EVENT_SECRETS_COPY.newTokenAgain
        : EVENT_SECRETS_COPY.newToken
      : again
        ? EVENT_SECRETS_COPY.newSecretAgain
        : EVENT_SECRETS_COPY.newSecret,
  );
  const now = named(
    secret === 'token'
      ? again
        ? EVENT_SECRETS_COPY.tokenNowAgain
        : EVENT_SECRETS_COPY.tokenNow
      : again
        ? EVENT_SECRETS_COPY.secretNowAgain
        : EVENT_SECRETS_COPY.secretNow,
  );
  const after = named(
    secret === 'token'
      ? again
        ? EVENT_SECRETS_COPY.tokenAfterAgain
        : EVENT_SECRETS_COPY.tokenAfter
      : again
        ? EVENT_SECRETS_COPY.secretAfterAgain
        : EVENT_SECRETS_COPY.secretAfter,
  );

  let body: ReactNode;
  if (!supported) {
    body = (
      <div className="flex flex-col gap-(--cue-space-1)">
        <p className="m-0 text-fg">{COPY.updateToUse}</p>
        <p className="m-0 text-(length:--cue-text-ui) text-fg-muted">{needsLine(EVENT_SECRETS_VERSION, installed)}</p>
      </div>
    );
  } else if (terminal === 'none') {
    body = (
      <p role="alert" className="m-0 text-fg">
        {EVENT_SECRETS_COPY.targetAtTerminal}
      </p>
    );
  } else if (terminal !== null) {
    body = <DoInTerminal command={terminal} onDone={finished} onCancel={close} />;
  } else if (copied) {
    body = (
      <div className="flex flex-col gap-(--cue-space-3)" data-slot="secret-copied">
        <p role="status" className="m-0 text-fg">
          {EVENT_SECRETS_COPY.copied}
        </p>
        <div className="flex justify-end">
          <Button variant="primary" size="sm" onClick={finished}>
            {EVENT_SECRETS_COPY.done}
          </Button>
        </div>
      </div>
    );
  } else if (kept !== null) {
    body = (
      <div className="flex flex-col gap-(--cue-space-3)" data-slot="secret-kept">
        <p className="m-0 text-fg">
          {kept === '' ? EVENT_SECRETS_COPY.keptNoHost : <UntrustedText text={EVENT_SECRETS_COPY.kept(kept)} />}
        </p>
        <div className="flex justify-end">
          <Button variant="primary" size="sm" onClick={finished}>
            {EVENT_SECRETS_COPY.done}
          </Button>
        </div>
      </div>
    );
  } else if (secret === 'address') {
    // Read once, then gone from the window: `SecretField` empties itself before it hands the address on.
    body = (
      <div className="flex flex-col gap-(--cue-space-3)" data-slot="secret-address">
        <SecretField
          name="secret-address"
          label={EVENT_SECRETS_COPY.addressLabel}
          placeholder={EVENT_SECRETS_COPY.addressPlaceholder}
          saveLabel={EVENT_SECRETS_COPY.save}
          busy={busy}
          onSecret={(address) => void run(address)}
        />
        <div className="flex justify-end">
          <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={close}>
            {COPY.cancel}
          </Button>
        </div>
        {busy ? <OwnerConfirming /> : null}
      </div>
    );
  } else {
    body = (
      <ApproveCard
        what={what}
        now={now}
        after={after}
        exact={request === null ? undefined : <UntrustedText text={exactWords(request)} />}
        onCancel={close}
        onApprove={request === null ? undefined : () => void run()}
        busy={busy ? 'approve' : null}
        confirm={busy ? <OwnerConfirming /> : undefined}
      />
    );
  }

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next: boolean) => {
        if (!next) close();
      }}
    >
      <Dialog.Content width="md" closeLabel={COPY.cancel} data-slot="event-secret">
        <Dialog.Title>{title}</Dialog.Title>
        <div className="flex flex-col gap-(--cue-space-3)">
          {body}
          {problem === null ? null : (
            <p role="alert" className="m-0 text-danger">
              <UntrustedText text={problem} />
            </p>
          )}
        </div>
      </Dialog.Content>
    </Dialog.Root>
  );
}
