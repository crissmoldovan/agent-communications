import { useState } from 'react';
import { useBridge } from '../bridge-context.tsx';
import { COPY } from '../copy.ts';
import { useAppData } from '../data.tsx';
import { useChange } from '../hooks/use-change.ts';
import { type Approver, errorMessage, type Product, type TerminalOutcome } from '../ipc.ts';
import { type ApprovalNames, bare } from '../screens/approvals/names.ts';
import { useTenantView } from '../screens/tenant/TenantProvider.tsx';
import { APPROVE_CARD_COPY as APPROVE_CARD_WORDS, ApproveCard, type ApproveLine } from './ApproveCard.tsx';
import {
  answerOf,
  approverInApp,
  IN_APP_COPY,
  PlacePicker,
  readShown,
  type ShownApproval,
  type ShownPlace,
  useApprovesInApp,
} from './ApproveInApp.tsx';
import type { DetailState } from './ListItems.tsx';
import { OutsideText, SenderWords } from './OutsideText.tsx';
import { TerminalResult } from './TerminalResult.tsx';
import { UntrustedText } from './UntrustedText.tsx';

/**
 * One waiting approval, as `approvals list` summarises it (DA11), read into strings and lists of strings only: every
 * field the CLI might leave out or send in another shape is read here, so nothing else has to guess.
 */
export interface ApprovalSummary {
  approvalId: string;
  kind: string | null;
  /** The channel's word, or null for core's own. */
  channel: string | null;
  /** The mailbox or account it belongs to, by its id; null for a change of the whole Mac's, which shows only in All. */
  accountId: string | null;
  state: string;
  createdAt: string | null;
  expiresAt: string | null;
  /** An earlier release's record: shown, never used here. */
  legacy: boolean;
  /** Where it stands, in core's words. */
  said: string | null;
  /** Why a corrupt record could not be read. */
  reason: string | null;
  /** Each inside its untrusted-content envelope, as the CLI gave it. */
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string | null;
  files: string[];
  /**
   * The preflight's line, on a send raised because the session is working on another workspace's message (workspaces design
   * WS36): core's words and an account's name, with no sender's word in them. Null on any other approval.
   */
  otherWorkspaceLine: string | null;
  /**
   * The start of what that send says (WS36, board `SendPreflight`'s "What it says"), cut by core and inside its
   * untrusted-content envelope: the message may quote a sender. Null on any other approval.
   */
  says: string | null;
  /**
   * The folder of the session that prepared that send (WS36, board `SendPreflight`'s "The session"), with the home as
   * `~`, as core read it from the activity log for the app alone. Null when core says it can't be known, and when it says
   * nothing at all: either way the card says it is not known. Read only beside `otherWorkspaceLine`.
   */
  sessionFolder: string | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const textOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((each): each is string => typeof each === 'string') : [];

/**
 * The approvals list, read: one summary per record that has an id, or null when the answer is not a list at all.
 */
export function readApprovals(value: unknown): ApprovalSummary[] | null {
  if (!Array.isArray(value)) return null;
  return value
    .filter(isRecord)
    .filter((record) => typeof record.approvalId === 'string')
    .map((record) => {
      const expected = isRecord(record.expect) ? record.expect : {};
      const files = isRecord(record.files) ? record.files : {};
      return {
        approvalId: record.approvalId as string,
        kind: textOrNull(record.kind),
        channel: textOrNull(record.channel),
        accountId: textOrNull(record.inboxId) || null,
        state: textOrNull(record.state) ?? 'pending',
        createdAt: textOrNull(record.createdAt),
        expiresAt: textOrNull(record.expiresAt),
        legacy: record.legacy === true,
        said: textOrNull(record.said),
        reason: textOrNull(record.reason),
        to: strings(expected.to),
        cc: strings(expected.cc),
        bcc: strings(expected.bcc),
        subject: textOrNull(expected.subject),
        files: strings(files.names),
        otherWorkspaceLine: textOrNull(record.otherWorkspaceLine),
        says: textOrNull(record.bodyExcerpt),
        sessionFolder: textOrNull(record.sessionFolder) || null,
      };
    });
}

/** What a product or channel is called on screen. A word this release does not know is shown as it came. */
export function productLabel(product: string | null): string {
  switch (product) {
    case null:
    case 'core':
      return 'agent-communications';
    case 'gmail':
      return 'Gmail';
    case 'slack':
      return 'Slack';
    case 'resend':
      return 'Resend';
    case 'whatsapp':
      return 'WhatsApp';
    case 'events-daemon':
      return 'Events';
    default:
      return product;
  }
}

export const KIND_WORDS: Readonly<Record<string, string>> = {
  send: 'Send',
  change: 'Change',
  download: 'Download',
  disclosure: 'Disclosure',
  standing: 'Standing approval',
};

/** The products whose launcher takes `approve <id>` (DA10). */
const APPROVERS: readonly Product[] = ['core', 'gmail', 'slack', 'resend', 'whatsapp'];

/**
 * The launcher that approves this one, when it can be approved from here: core's own changes through core, a channel's
 * through that channel's, and only when that launcher is on this machine. An earlier release's record, and one that is
 * not pending, are never sent to Terminal.
 */
export function approverOf(approval: ApprovalSummary, present: readonly Product[]): Product | null {
  if (approval.legacy || approval.state !== 'pending') return null;
  const product = (approval.channel ?? 'core') as Product;
  return APPROVERS.includes(product) && present.includes(product) ? product : null;
}

/** A time the CLI gave, as this machine's locale writes it; a time that cannot be read is shown as it came. */
export function formatWhen(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

/** A time, readable, with the CLI's own value kept on the element. */
export function When({ iso }: { iso: string }) {
  return <time dateTime={iso}>{formatWhen(iso)}</time>;
}

export const PREFLIGHT_COPY = {
  sendsFrom: 'Sends from',
  /** The board's label for the folder of the session that prepared the send. */
  session: 'The session',
  /** What that row says when core can't say which session it was, or where. */
  sessionUnknown: 'Not known',
  /** The board's label for the start of what the send says. */
  says: 'What it says',
  /** The tick, as the board `SendPreflight` words it: the account it sends from, and the workspaces the session is on. */
  agree: (account: string, workspaces: string) =>
    `Yes, send this from ${account}, even though the session is working on ${workspaces}.`,
  /** The tick for core's other lines (it can't tell, or couldn't read): they name no workspace, and no board words them. */
  agreeAnyway: 'Yes, send this anyway.',
} as const;

/**
 * What core's preflight line names, when it is the one that says a session is working elsewhere (`take-flow.ts`): the
 * workspaces, as core lists them, and the account it sends from. Null for its other lines, which name neither. Core keeps
 * the line to workspace words and an account's name, so nothing here is a sender's.
 */
export function preflightNames(line: string): { workspaces: string; account: string } | null {
  const found =
    /^This session is working on (?:a message|messages) in (.+)\. This would send from (.+), in [^,]+\.$/u.exec(line);
  return found === null ? null : { workspaces: found[1] as string, account: found[2] as string };
}

/** The preflight's tick: the board's sentence where core's line names the account and workspaces, else the plain one. */
function agreeWords(line: string): string {
  const named = preflightNames(line);
  return named === null ? PREFLIGHT_COPY.agreeAnyway : PREFLIGHT_COPY.agree(named.account, named.workspaces);
}

/** Strings a sender controls, one to a line, each standing on its own: an address or a file name in mono (checked letter by letter). */
function SenderLines({ texts, literal = false }: { texts: readonly string[]; literal?: boolean }) {
  return (
    <span className={literal ? 'flex flex-col gap-(--cue-space-1) font-mono' : 'flex flex-col gap-(--cue-space-1)'}>
      {texts.map((text, index) => (
        // The same address may appear twice; its place in the list is what tells them apart.
        // biome-ignore lint/suspicious/noArrayIndexKey: the list is never reordered.
        <span key={index}>
          <SenderWords text={text} />
        </span>
      ))}
    </span>
  );
}

export const APPROVAL_COPY = {
  thisMac: 'This Mac',
  otherWorkspace: 'Other workspace',
  expired: 'Expired',
  waiting: 'Waiting',
  unreadable: 'Unreadable',
  earlier: 'Earlier release',
  minutesLeft: (minutes: number) => `${minutes} min left`,
  hoursLeft: (hours: number) => `${hours} h left`,
  daysLeft: (days: number) => `${days} days left`,
  askedBy: (folder: string) => `asked by ${folder}`,
  sendTo: 'Send to ',
  postIn: 'Post in ',
  reactIn: 'React in ',
  editIn: 'Edit in ',
  deleteIn: 'Delete in ',
  aConversation: 'a conversation',
  more: (count: number) => ` and ${count} more`,
  aMessage: 'Send a message',
  download: 'Download ',
  aFile: 'Download a file',
  aChange: 'A change',
  turnDown: 'Turn down',
  from: 'From',
  to: 'To',
  cc: 'Cc',
  bcc: 'Bcc',
  subject: 'Subject',
  files: 'Files',
  appliesTo: 'Applies to',
  where: 'Where it stands',
  why: 'Why',
  what: {
    send: 'send this message',
    change: 'this change',
    download: 'save this file on this Mac',
    standing: 'this standing approval',
    disclosure: 'this disclosure',
    other: 'this',
  },
  notRevoked: 'This approval was not turned down.',
} as const;

/** Where an approval is, in words: its channel and its account's name — or This Mac for core's own — never an id. */
export function approvalWhere(
  approval: { readonly channel: string | null; readonly accountId: string | null },
  accountName: (id: string) => string | null,
): string {
  const channel =
    approval.channel === null || approval.channel === 'core' ? APPROVAL_COPY.thisMac : productLabel(approval.channel);
  const account = approval.accountId === null ? null : accountName(approval.accountId);
  return account === null ? channel : `${channel} · ${account}`;
}

/** How long it still waits, in a few words: Expired once its time is past. Null when no time is known. */
export function timeLeft(expiresAt: string | null, now: number): string | null {
  if (expiresAt === null) return null;
  const at = Date.parse(expiresAt);
  if (Number.isNaN(at)) return null;
  const minutes = Math.ceil((at - now) / 60_000);
  if (minutes <= 0) return APPROVAL_COPY.expired;
  if (minutes < 60) return APPROVAL_COPY.minutesLeft(minutes);
  const hours = Math.round(minutes / 60);
  if (hours < 48) return APPROVAL_COPY.hoursLeft(hours);
  return APPROVAL_COPY.daysLeft(Math.round(hours / 24));
}

/** How a waiting approval stands, as a dot and a word: from another workspace, how long it still has, or unreadable. */
export function approvalState(approval: ApprovalSummary, now: number): DetailState {
  if (approval.state === 'corrupt') return { tone: 'danger', words: APPROVAL_COPY.unreadable };
  if (approval.legacy) return { tone: 'neutral', words: APPROVAL_COPY.earlier };
  if (approval.otherWorkspaceLine !== null) return { tone: 'warn', words: APPROVAL_COPY.otherWorkspace };
  const left = timeLeft(approval.expiresAt, now);
  if (left === null) return { tone: 'accent', words: APPROVAL_COPY.waiting };
  return left === APPROVAL_COPY.expired ? { tone: 'neutral', words: left } : { tone: 'accent', words: left };
}

/**
 * What an approval does, in words, as its row and its page name it (W1: never its id): "Send to jo@example.com", "Download
 * plan.pdf", or a change's own summary. What a sender wrote is boxed as theirs in the app's line (screen text T5).
 */
export function ApprovalTitle({
  approval,
  names,
}: {
  approval: {
    readonly kind: string | null;
    readonly to: readonly string[];
    readonly files: readonly string[];
    readonly subject: string | null;
    readonly channel?: string | null;
    readonly accountId?: string | null;
  };
  /** Who and where, by name (screens rework W1): the People list's for an address, Slack's for a conversation. */
  names?: ApprovalNames | undefined;
}) {
  switch (approval.kind) {
    case 'send': {
      const first = approval.to[0];
      if (first === undefined) {
        // No recipient core names: the subject says which it is, else plain words.
        if (approval.subject === null || approval.subject === '') return APPROVAL_COPY.aMessage;
        return <SenderWords text={approval.subject} />;
      }
      // A Slack act says what it does where: Post, React, Edit or Delete in the conversation, by its name — never its
      // id, which only ⋯ copies.
      if (approval.channel === 'slack') {
        // Slack's name for the conversation, boxed as from outside with its envelope kept: anyone there can rename it.
        const place = names?.place(approval.accountId ?? null, first) ?? null;
        return (
          <>
            {slackVerb(approval.subject)}
            {place === null ? (
              APPROVAL_COPY.aConversation
            ) : (
              <>
                #<OutsideText text={place} />
              </>
            )}
          </>
        );
      }
      // The address always; beside it, only a name the person gave its owner in People (LOW-3).
      const person = names?.person(first) ?? null;
      return (
        <>
          {APPROVAL_COPY.sendTo}
          {person === null ? null : <span data-slot="person-label">{`${person} `}</span>}
          <OutsideText text={first} />
          {approval.to.length > 1 ? APPROVAL_COPY.more(approval.to.length - 1) : null}
        </>
      );
    }
    case 'download': {
      const first = approval.files[0];
      if (first === undefined) return <>{APPROVAL_COPY.aFile}</>;
      return (
        <>
          {APPROVAL_COPY.download}
          <OutsideText text={first} />
        </>
      );
    }
    case 'change':
      if (approval.subject === null || approval.subject === '') return APPROVAL_COPY.aChange;
      return <SenderWords text={approval.subject} />;
    default:
      return <>{(approval.kind === null ? undefined : KIND_WORDS[approval.kind]) ?? approval.kind ?? 'Approval'}</>;
  }
}

/** What a Slack act does, from what core's expectation says of it: `reaches N`, `edits …`, `deletes …`, `:x: on …`. */
function slackVerb(subject: string | null): string {
  const said = subject === null ? '' : bare(subject);
  if (said.startsWith('edits ')) return APPROVAL_COPY.editIn;
  if (said.startsWith('deletes ')) return APPROVAL_COPY.deleteIn;
  if (/^:[^:\s]+: on /u.test(said)) return APPROVAL_COPY.reactIn;
  return APPROVAL_COPY.postIn;
}

/** The account's name in the workspaces, by its id; null where no workspace names it. */
export function useAccountName(): (id: string) => string | null {
  const { tenants } = useTenantView();
  return (id) => tenants.flatMap((tenant) => tenant.accounts).find((account) => account.id === id)?.name ?? null;
}

/** Core's codes for an approval that can no longer be approved: the list is read again, and it leaves Waiting. */
const SPENT_CODES: readonly string[] = ['APPROVAL_VOID', 'APPROVAL_EXPIRED', 'NOT_FOUND', 'APPROVAL_INTEGRITY'];

/**
 * One waiting approval's approve card (screens rework design 2026-11-16, J2; board `approvals.html`): "Approve: what
 * changes", what it would do in plain lines — From, To, Subject, Files, or what a change applies to — what it says, the
 * exact change folded, and Turn down · Approve. Turn down (`approvalRevoke`) applies at once and reads the list again.
 *
 * On a Mac, with a CLI that can (DA18), Approve is the app's own: `approvalShow` reads the approval back — its preview,
 * shown open in place of the summary; for a download's question the person picks where its files go — and Approve again
 * sends `approvalAnswer`, the id alone (and the place), on which Rust asks macOS for the device's owner and, only on its
 * yes, answers with the code it kept. The window never has the code (security review of phase 7a, MED-1); while macOS
 * asks, the card waits and says so, and a cancelled prompt is one line. Elsewhere, and for a kind the app leaves at
 * a terminal, Approve in Terminal opens that channel's approve, through its own launcher (DA5.3, DA8).
 *
 * A send raised by the preflight (workspaces design WS36) asks its question first: core's line and the tick, which
 * Approve waits for. Every string a sender wrote stands as theirs, as text.
 */
export function ApprovalApprove({
  approval,
  approver,
}: {
  approval: ApprovalSummary;
  /** The launcher that approves it, or null when it cannot be approved from here. */
  approver: Product | null;
}) {
  const bridge = useBridge();
  const { refresh, installation } = useAppData();
  const change = useChange();
  const accountName = useAccountName();
  const [busy, setBusy] = useState<'cancel' | 'approve' | null>(null);
  const [opened, setOpened] = useState<TerminalOutcome | null>(null);
  const [problem, setProblem] = useState<{ message: string; hint: string | null } | null>(null);
  const present: readonly Product[] = installation.state === 'ready' ? installation.value.present : [];
  const inApp: Approver | null = useApprovesInApp() ? approverInApp(approval, present) : null;
  // What the CLI read back and showed, and what the person has given since.
  const [shown, setShown] = useState<ShownApproval | null>(null);
  const [place, setPlace] = useState<ShownPlace['choice'] | null>(null);
  const [folder, setFolder] = useState('');
  const [approved, setApproved] = useState(false);
  // While macOS asks for the device's owner: the card says so, and waits.
  const [confirming, setConfirming] = useState(false);

  const revoke = async () => {
    setBusy('cancel');
    setProblem(null);
    try {
      const outcome = await change.run({ kind: 'approvalRevoke', approvalId: approval.approvalId });
      if (outcome.state === 'applied') {
        await refresh('approvals');
        return;
      }
      setProblem(
        outcome.state === 'failed'
          ? { message: outcome.message, hint: outcome.hint }
          : { message: APPROVAL_COPY.notRevoked, hint: null },
      );
    } finally {
      setBusy(null);
    }
  };

  const approve = async (product: Product) => {
    setBusy('approve');
    setProblem(null);
    try {
      setOpened(await bridge.openInTerminal({ kind: 'approve', product, approvalId: approval.approvalId }));
    } catch (error) {
      setProblem({ message: errorMessage(error), hint: null });
    } finally {
      setBusy(null);
    }
  };

  /** A failure core gave: said, and the list read again when the approval can no longer be approved. */
  const failed = async (outcome: { code: string; message: string; hint: string | null }) => {
    setProblem({ message: outcome.message, hint: outcome.hint });
    if (SPENT_CODES.includes(outcome.code)) {
      setShown(null);
      await refresh('approvals');
    }
  };

  /** The approval read back and shown: the first press of Approve in the app. Its code stays in Rust. */
  const show = async (approver: Approver) => {
    setBusy('approve');
    setProblem(null);
    try {
      const result = await bridge.cli({ kind: 'approvalShow', approver, approvalId: approval.approvalId });
      if (result.status === 'ok') {
        const read = readShown(result.data, approval.approvalId);
        if (read === null) setProblem({ message: errorMessage('the approval could not be read'), hint: null });
        setShown(read);
        setPlace(null);
      } else if (result.status === 'failed') await failed(result);
      else setProblem({ message: errorMessage('the approval could not be read'), hint: null });
    } catch (error) {
      setProblem({ message: errorMessage(error), hint: null });
    } finally {
      setBusy(null);
    }
  };

  /**
   * The person's yes, for exactly what was shown: Rust asks macOS for the device's owner, then answers with the code it
   * kept (or the place picked). A cancelled prompt answers nothing, and says so in one line.
   */
  const answer = async (read: ShownApproval) => {
    const given = answerOf(read, place, folder);
    if (given === null) return;
    setBusy('approve');
    setConfirming(true);
    setProblem(null);
    try {
      const result = await bridge.cli({ kind: 'approvalAnswer', approvalId: approval.approvalId, ...given });
      if (result.status === 'ok') {
        setApproved(true);
        setShown(null);
        await refresh('approvals');
      } else if (result.status === 'failed') await failed(result);
      else setProblem({ message: errorMessage('the answer was not taken'), hint: null });
    } catch (error) {
      setProblem({ message: errorMessage(error), hint: null });
    } finally {
      setConfirming(false);
      setBusy(null);
    }
  };

  const isChange = approval.kind === 'change';
  const preflight = approval.otherWorkspaceLine;
  const from = approval.accountId === null ? null : accountName(approval.accountId);
  const lines: ApproveLine[] = [
    ...(from === null || isChange ? [] : [{ term: APPROVAL_COPY.from, value: from }]),
    ...(approval.to.length === 0
      ? []
      : [{ term: APPROVAL_COPY.to, value: <SenderLines texts={approval.to} literal /> }]),
    ...(approval.cc.length === 0
      ? []
      : [{ term: APPROVAL_COPY.cc, value: <SenderLines texts={approval.cc} literal /> }]),
    ...(approval.bcc.length === 0
      ? []
      : [{ term: APPROVAL_COPY.bcc, value: <SenderLines texts={approval.bcc} literal /> }]),
    ...(isChange || approval.subject === null || approval.subject === ''
      ? []
      : [{ term: APPROVAL_COPY.subject, value: <SenderLines texts={[approval.subject]} /> }]),
    ...(approval.files.length === 0
      ? []
      : [{ term: APPROVAL_COPY.files, value: <SenderLines texts={approval.files} literal /> }]),
    ...(isChange ? [{ term: APPROVAL_COPY.appliesTo, value: approvalWhere(approval, accountName) }] : []),
    ...(approval.said === null ? [] : [{ term: APPROVAL_COPY.where, value: approval.said }]),
    ...(approval.reason === null ? [] : [{ term: APPROVAL_COPY.why, value: <UntrustedText text={approval.reason} /> }]),
  ];
  const what =
    approval.kind !== null && approval.kind in APPROVAL_COPY.what
      ? APPROVAL_COPY.what[approval.kind as keyof typeof APPROVAL_COPY.what]
      : APPROVAL_COPY.what.other;
  const corrupt = approval.state === 'corrupt';
  const given = shown === null ? null : answerOf(shown, place, folder);
  const onApprove =
    corrupt || approved
      ? undefined
      : inApp !== null
        ? shown === null
          ? () => void show(inApp)
          : () => void answer(shown)
        : approver === null
          ? undefined
          : () => void approve(approver);
  return (
    <ApproveCard
      key={shown === null ? 'summary' : 'shown'}
      what={what}
      lines={lines}
      body={approval.says === null || approval.says === '' ? undefined : <SenderWords text={approval.says} />}
      exact={
        shown !== null ? (
          <UntrustedText text={shown.preview} />
        ) : isChange && approval.subject !== null && approval.subject !== '' ? (
          <SenderWords text={approval.subject} />
        ) : undefined
      }
      exactOpen={shown !== null}
      confirm={
        shown === null || shown.kind !== 'download' ? undefined : (
          <PlacePicker places={shown.places} value={place} folder={folder} onChange={setPlace} onFolder={setFolder} />
        )
      }
      question={
        preflight === null || (approver === null && inApp === null) || corrupt
          ? undefined
          : { line: <UntrustedText text={preflight} />, tick: agreeWords(preflight) }
      }
      cancelLabel={APPROVAL_COPY.turnDown}
      approveLabel={inApp !== null ? APPROVE_CARD_WORDS.approve : COPY.approveInTerminal}
      onCancel={corrupt || approved ? undefined : () => void revoke()}
      onApprove={onApprove}
      disabled={shown !== null && given === null}
      busy={busy}
      result={
        opened === null && problem === null && !approved && !confirming ? undefined : (
          <>
            {confirming ? (
              <p role="status" data-slot="approval-confirming" className="m-0 text-fg-muted">
                {IN_APP_COPY.confirming}
              </p>
            ) : null}
            {approved ? (
              <p role="status" className="m-0 text-ok">
                {IN_APP_COPY.approved}
              </p>
            ) : null}
            {opened === null ? null : <TerminalResult outcome={opened} />}
            {problem === null ? null : (
              <p role="alert" className="m-0 text-danger">
                <UntrustedText text={problem.hint === null ? problem.message : `${problem.message} ${problem.hint}`} />
              </p>
            )}
          </>
        )
      }
    />
  );
}
