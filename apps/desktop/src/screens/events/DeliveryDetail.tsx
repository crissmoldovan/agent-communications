/**
 * One delivery's page (owner feedback 0.32.0, §3.5; the screens rework, design 2026-11-16, board `deliveries.html`),
 * from `delivery show`. Its header (L3): "workflow → where it went", with the action that fits where it stands on the
 * title's row — Cancel… while it waits to be tried, Try now while it will try again — and ⋯ for the rest (Stop trying…,
 * Remove… once it has failed, Drop… while it waits for a busy session, and its id to copy); under it one quiet line, its
 * state as a dot and a word, its tries and its time. Then plain sections, never boxed (L5): the message, where and when,
 * with Open in Gmail or Slack and its story; why it was passed on; where it went; its tries. A dry run's page says what
 * it would have delivered, every field a sender wrote marked as theirs.
 *
 * A webhook delivery that failed has Try again from the events service's 0.37.0 (screens rework §8): `delivery resend`,
 * once, now, as the person's act. On a Mac, Rust asks macOS for the device's owner first (desktop design DA18 part 2) and
 * only on its yes runs it, from the app the CLI checks started it; while macOS asks, the page says so, and a cancelled
 * prompt sends nothing, in one line. Off a Mac, or when the event service refuses the app, Do it in Terminal opens the
 * same words there.
 *
 * `delivery show` and `dryrun show` answer the app from the events service's 0.32.0: before it, the page says so and
 * reads neither, and shows what the list knows. Earlier tries are not kept one by one, only their count and the last
 * answer, and the page's help says so (screen text design 2026-11-13).
 */
import { AlertDialog, Button, Link } from '@cueplusplus/ui';
import { ExternalLink } from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import { useBridge } from '../../bridge-context.tsx';
import { productLabel } from '../../components/ApprovalCard.tsx';
import { DoInTerminal, setupsAtTerminal } from '../../components/DoInTerminal.tsx';
import { DetailHeader, StatusMark } from '../../components/ListItems.tsx';
import { LoadingRows } from '../../components/Loading.tsx';
import { SenderWords } from '../../components/OutsideText.tsx';
import { OwnerConfirming } from '../../components/OwnerConfirming.tsx';
import { DetailSkeleton } from '../../components/PageStates.tsx';
import { RowMenu, type RowMenuItem, SEPARATOR } from '../../components/RowMenu.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { usePageAtTop } from '../../components/Workspace.tsx';
import { COPY, needsLine } from '../../copy.ts';
import { type Loadable, useAppData } from '../../data.tsx';
import {
  type DeliveryJudge,
  type DeliveryRow,
  type DeliveryDetail as Detail,
  keptMessage,
  lastAnswer,
  messageLink,
  nextTry,
  readDeliveryShow,
  readDryrunShow,
  readSessionQueue,
  type SessionQueueItem,
  waitingForSession,
} from '../../events-deliveries.ts';
import { channelOf, describeCondition, judgeName, type TargetView } from '../../events-rules.ts';
import { atLeast, GATES } from '../../gates.ts';
import { isRuleId } from '../../grammar.ts';
import { useCall } from '../../hooks/use-call.ts';
import { type Call, errorMessage } from '../../ipc.ts';
import { isEventId } from '../../messages/read.ts';
import { type Destination, useNavigate } from '../../navigation.tsx';
import { accountWords, markOf, triesWords } from './DeliveriesTab.tsx';
import { type EventsLists, type EventsNav, UNREADABLE_LIST } from './lists.ts';
import { Problem, Sentence, Short } from './parts.tsx';
import { documentOf, madeAtOf, targetOf, whereItWent } from './targets.ts';

/** The first events service whose `delivery show` exists and whose `dryrun show` answers the app (`allowlist.rs`). */
export const DELIVERY_DETAIL_VERSION = '0.32.0';

/** The first events service that sends again a webhook delivery that gave up (`allowlist.rs`, `DELIVERY_RESEND_VERSION`). */
export const DELIVERY_RESEND_VERSION = '0.37.0';

/** The page's words (board `deliveries.html`), in sentence case. */
export const DELIVERY_COPY = {
  allDeliveries: 'All deliveries',
  message: 'Message',
  why: 'Why',
  where: 'Where',
  story: 'Its story ›',
  noJudge: 'No judge',
  would: 'What it would have delivered',
  wouldGone: 'The dry-run log no longer has this entry.',
  every: 'Every field',
  linearAdded: (identifier: string) => `Added ${identifier} in Linear.`,
  openInLinear: 'Open in Linear',
  signed: (host: string) => `${host}, signed`,
  tries: 'Tries',
  notTried: 'Not tried yet',
  firstTry: 'Delivered on the first try',
  written: 'Written to the dry-run log on this Mac',
  keptUntil: 'kept until',
  tryNow: 'Try now',
  tryAgain: 'Try again',
  alreadyResent: 'Already sent again',
  more: 'More for this delivery',
  copyId: 'Copy its id',
  stopTrying: 'Stop trying…',
  stopTitle: 'Stop trying this delivery?',
  stopTryingBody:
    'It is not tried again. The message it kept for its next try is deleted now, and nothing more is sent for it.',
  stopFailedBody: 'It failed, and the message it kept for it is deleted now. Nothing is sent for it.',
  inFlight: 'It is being sent right now, so it cannot be stopped yet. If this try fails, you can stop it then.',
  stopAction: 'Stop trying',
  // One waiting to be tried is cancelled, and one that failed has what it kept removed (screen audit 2026-11-16).
  cancel: 'Cancel…',
  cancelTitle: 'Cancel this delivery?',
  cancelBody: 'It is never tried. The message it kept is deleted now, and nothing is sent for it.',
  cancelAction: 'Cancel delivery',
  keep: 'Keep it',
  remove: 'Remove…',
  removeTitle: 'Remove the message it kept?',
  removeAction: 'Remove',
  drop: 'Drop…',
  dropTitle: 'Drop this waiting match?',
  dropBody:
    "It is waiting for the session's run to end. Dropping it cancels its delivery and deletes what it kept for the session, at once: it is never passed on.",
  dropAction: 'Drop it',
  waitingSince: "Waiting for the session's run to end since ",
  passedOnThen: ': it is passed on then.',
  waitingNoSince: "Waiting for the session's run to end: it is passed on then.",
  waitsUntil: 'It waits at most until ',
  released: "The session's run has ended: it is passed on in a moment.",
  unreadable: 'That answer could not be read.',
  gone: 'This delivery is no longer listed.',
} as const;

/** A plain section of the page (L5): its name, quiet, over its lines; never a box. */
function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-(--cue-space-2)">
      <h3 id={id} className="m-0 font-medium text-(length:--cue-text-ui) text-fg-subtle">
        {title}
      </h3>
      {children}
    </section>
  );
}

/** A quiet line under a section's first. */
function Quiet({ children }: { children: ReactNode }) {
  return <p className="m-0 text-(length:--cue-text-ui) text-fg-muted">{children}</p>;
}

/** A name and what it says, in a two-column list; a record's field says which it is and who wrote it. */
function Pair({
  name,
  children,
  field,
  source,
}: {
  name: string;
  children: ReactNode;
  field?: string;
  source?: string;
}) {
  return (
    <>
      <dt className="text-(length:--cue-text-label) text-fg-muted">{name}</dt>
      <dd
        className="min-w-0 break-words text-fg"
        {...(field === undefined ? {} : { 'data-field': field })}
        {...(source === undefined ? {} : { 'data-source': source })}
      >
        {children}
      </dd>
    </>
  );
}

const PAIRS = 'grid grid-cols-[max-content_minmax(0,1fr)] items-baseline gap-x-(--cue-space-4) gap-y-(--cue-space-2)';

/** What the judge said, in a few words: "Jev said yes, 86% sure", or that its answer is no longer kept. */
function judgeSaid(judge: DeliveryJudge): string {
  const name = judgeName(judge.kind);
  if (judge.answer === null) return `${name}'s answer is no longer kept.`;
  if (judge.confidence === null) return `${name} said ${judge.answer}.`;
  return judge.calibrated === false
    ? `${name} said ${judge.answer}, with a score of ${judge.confidence.toFixed(2)}.`
    : `${name} said ${judge.answer}, ${Math.round(judge.confidence * 100)}% sure.`;
}

/** Reads `call` when it is given, and reads its answer again with `read`; nothing while it is not. */
function useRead<T>(
  call: Call | null,
  read: (value: unknown) => T | null,
): { read: Loadable<T>; reload(): Promise<void> } {
  const { result, reload } = useCall<unknown>(call);
  if (result.state !== 'ready') return { read: result, reload };
  const value = read(result.value);
  return {
    read: value === null ? { state: 'error', message: DELIVERY_COPY.unreadable } : { state: 'ready', value },
    reload,
  };
}

/**
 * How a delivery is stopped, in the words of where it stands — each `delivery drop`: one waiting to be tried is
 * cancelled and one that will try again stops trying (from the events service's 0.32.0), and one that failed has what
 * it kept removed. Null where nothing stops it: delivered, cancelled, being sent, or waiting for a busy session. A match
 * waiting for a busy session is dropped from the busy queue instead (`drop`).
 */
type Stop = 'cancel' | 'stop' | 'remove' | 'drop';

function stopOf(row: DeliveryRow, stopsWhileTrying: boolean): Exclude<Stop, 'drop'> | null {
  if (waitingForSession(row)) return null;
  if (row.state === 'dead-lettered') return 'remove';
  if (!stopsWhileTrying) return null;
  if (row.state === 'queued') return 'cancel';
  return row.state === 'retryable' ? 'stop' : null;
}

/** Each way of stopping one: its button, its question, what it does, and the two answers. */
const STOP_WORDS: Readonly<
  Record<Stop, { button: string; title: string; body: string; action: string; keep: string }>
> = {
  cancel: {
    button: DELIVERY_COPY.cancel,
    title: DELIVERY_COPY.cancelTitle,
    body: DELIVERY_COPY.cancelBody,
    action: DELIVERY_COPY.cancelAction,
    keep: DELIVERY_COPY.keep,
  },
  stop: {
    button: DELIVERY_COPY.stopTrying,
    title: DELIVERY_COPY.stopTitle,
    body: DELIVERY_COPY.stopTryingBody,
    action: DELIVERY_COPY.stopAction,
    keep: COPY.cancel,
  },
  remove: {
    button: DELIVERY_COPY.remove,
    title: DELIVERY_COPY.removeTitle,
    body: DELIVERY_COPY.stopFailedBody,
    action: DELIVERY_COPY.removeAction,
    keep: COPY.cancel,
  },
  drop: {
    button: DELIVERY_COPY.drop,
    title: DELIVERY_COPY.dropTitle,
    body: DELIVERY_COPY.dropBody,
    action: DELIVERY_COPY.dropAction,
    keep: COPY.cancel,
  },
};

/**
 * Whether a refusal is the event service's for a delivery being sent right now (`deliveryInFlight`, in
 * `b3-operator-control.ts`): its reason is not on the CLI's error line, so its words are read.
 */
export function refusedInFlight(result: { code: string; message: string }): boolean {
  return result.code === 'APPROVAL_VOID' && /being sent right now/u.test(result.message);
}

/**
 * Whether the event service refused Try again because the person already sent this delivery again once (its closed
 * reason `DELIVERY_ALREADY_RESENT`, security review of phase 7b, M4): the page says Already sent again.
 */
export function refusedAlreadyResent(result: { code: string; message: string }): boolean {
  return result.code === 'APPROVAL_VOID' && /already sent again once/u.test(result.message);
}

/**
 * The actions that fit where a delivery stands (screen audit 2026-11-16; board `deliveries.html`), on its header's row:
 * Cancel… while it waits to be tried; Try now while it will try again; Try again once a webhook's has failed (0.37.0,
 * screens rework §8); none once delivered. ⋯ holds the rest:
 * Stop trying… while it will try again, Remove… once it failed, Drop… while it waits for a busy session (0.33.0), and
 * its id to copy (W1). Each that deletes something asks first. And what any came to when it went wrong.
 */
function Actions({
  row,
  kind,
  stopsWhileTrying,
  dropsWaiting,
  resends,
  onChanged,
  onProblem,
  onAtTerminal,
  onAsking,
  onAlreadyResent,
}: {
  row: DeliveryRow;
  /** Where it goes: only a webhook's delivery that failed is sent again. */
  kind: string | null;
  /** Whether the events service stops a delivery that will be tried, not only a failed one (0.32.0). */
  stopsWhileTrying: boolean;
  /** Whether the events service drops a match from its busy queue (0.33.0). */
  dropsWaiting: boolean;
  /** Whether the events service sends again a webhook delivery that gave up (0.37.0). */
  resends: boolean;
  onChanged: () => Promise<void>;
  onProblem: (problem: string | null) => void;
  /** Try again where the app cannot attest the person: the page offers Do it in Terminal. */
  onAtTerminal: () => void;
  /** While macOS asks for the device's owner before Try again runs. */
  onAsking: (asking: boolean) => void;
  /** The event service said it was sent again once already: the page says so, and offers it no more. */
  onAlreadyResent: () => void;
}) {
  const bridge = useBridge();
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<Stop | null>(null);
  // A match waiting for a busy session is not tried again by hand: the relay would say busy again. It is dropped from
  // the busy queue instead, which cancels its delivery.
  const waiting = waitingForSession(row);
  const tryNow = row.openable && row.state === 'retryable' && !waiting;
  // Try again: a webhook's delivery that gave up, sent again once, now, as the person's act (screens rework §8).
  const tryAgain = row.openable && resends && row.state === 'dead-lettered' && kind === 'webhook';
  const stop = row.openable ? stopOf(row, stopsWhileTrying) : null;
  const drop = row.openable && waiting && dropsWaiting;
  const apply = async (call: Call) => {
    setBusy(true);
    onProblem(null);
    try {
      const result = await bridge.cli(call);
      if (result.status === 'ok') await onChanged();
      else if (result.status === 'failed' && refusedInFlight(result)) {
        onProblem(DELIVERY_COPY.inFlight);
        await onChanged();
      } else onProblem(result.status === 'failed' ? result.message : DELIVERY_COPY.unreadable);
    } catch (error) {
      onProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  // On a Mac, Rust asks macOS for the device's owner and the CLI checks the app started it: that prompt is the way
  // through there, and a refusal is said as it is, never sent to a terminal that would skip the prompt. Elsewhere, the
  // terminal.
  const resend = async () => {
    if (setupsAtTerminal()) {
      onAtTerminal();
      return;
    }
    setBusy(true);
    onAsking(true);
    onProblem(null);
    try {
      const result = await bridge.deliveryResend(row.id);
      onAsking(false);
      if (result.status === 'ok') await onChanged();
      else if (result.status === 'failed' && refusedAlreadyResent(result)) onAlreadyResent();
      else onProblem(result.status === 'failed' ? result.message : DELIVERY_COPY.unreadable);
    } catch (error) {
      onProblem(errorMessage(error));
    } finally {
      onAsking(false);
      setBusy(false);
    }
  };
  const confirm = (which: Stop) =>
    void apply(
      which === 'drop'
        ? { kind: 'sessionQueueDrop', deliveryId: row.id }
        : { kind: 'eventsDeliveryDrop', deliveryId: row.id },
    );
  // Cancel… stands on the row for one waiting to be tried; the others that delete are in ⋯.
  const inMenu: Stop[] = [...(stop !== null && stop !== 'cancel' ? [stop] : []), ...(drop ? ['drop' as const] : [])];
  const items: (RowMenuItem | typeof SEPARATOR)[] = [
    ...inMenu.map((which) => ({
      label: STOP_WORDS[which].button,
      danger: true,
      disabled: busy,
      onSelect: () => setAsking(which),
    })),
    SEPARATOR,
    { label: DELIVERY_COPY.copyId, onSelect: () => void bridge.copyText(row.id).catch(() => undefined) },
  ];
  const words = asking === null ? null : STOP_WORDS[asking];
  return (
    <span className="flex items-center gap-(--cue-space-2)">
      {tryNow ? (
        <Button
          size="sm"
          variant="primary"
          disabled={busy}
          loading={busy}
          onClick={() => void apply({ kind: 'eventsDeliveryRetry', deliveryId: row.id })}
        >
          {DELIVERY_COPY.tryNow}
        </Button>
      ) : null}
      {tryAgain ? (
        <Button size="sm" variant="primary" disabled={busy} loading={busy} onClick={() => void resend()}>
          {DELIVERY_COPY.tryAgain}
        </Button>
      ) : null}
      {stop === 'cancel' ? (
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => setAsking('cancel')}>
          {STOP_WORDS.cancel.button}
        </Button>
      ) : null}
      <RowMenu always label={DELIVERY_COPY.more} items={items} />
      <AlertDialog.Root open={asking !== null} onOpenChange={(open: boolean) => (open ? undefined : setAsking(null))}>
        <AlertDialog.Content>
          <AlertDialog.Title>{words?.title}</AlertDialog.Title>
          <AlertDialog.Description>{words?.body}</AlertDialog.Description>
          <AlertDialog.Footer>
            <AlertDialog.Cancel>{words?.keep}</AlertDialog.Cancel>
            <AlertDialog.Action
              tone="danger"
              onClick={() => {
                if (asking !== null) confirm(asking);
                setAsking(null);
              }}
            >
              {words?.action}
            </AlertDialog.Action>
          </AlertDialog.Footer>
        </AlertDialog.Content>
      </AlertDialog.Root>
    </span>
  );
}

/** Since when a match waits for a busy session, and until when at most; or that the session's run has ended. */
function Waiting({ item }: { item: SessionQueueItem | null }) {
  if (item?.released === true) return <p className="m-0 text-fg">{DELIVERY_COPY.released}</p>;
  return (
    <>
      <p className="m-0 text-fg" data-slot="waiting">
        {item === null ? (
          DELIVERY_COPY.waitingNoSince
        ) : (
          <>
            {DELIVERY_COPY.waitingSince}
            <Short at={item.queuedAt} />
            {DELIVERY_COPY.passedOnThen}
          </>
        )}
      </p>
      {item?.expiresAt == null ? null : (
        <Quiet>
          {DELIVERY_COPY.waitsUntil}
          <Short at={item.expiresAt} />.
        </Quiet>
      )}
    </>
  );
}

/**
 * What opens this message's story on the Messages screen (§3.6): `navigate({ screen: 'messages', eventId })`, through the
 * app's navigation (`navigation.tsx`). Messages reads that destination as it mounts and opens the story of the event
 * with this id — from its list, or from `message show` when the list's page does not hold it.
 *
 * Null, and the link is then its words alone, when there is no event id the event service makes (32 lowercase hex
 * digits), or no navigation (a page shown without the shell).
 */
export function messageStoryOpener(
  eventId: string | null,
  navigate: ((to: Destination) => void) | null,
): (() => void) | null {
  if (eventId === null || navigate === null || !isEventId(eventId)) return null;
  return () => navigate({ screen: 'messages', eventId });
}

/** The message's links: Open in Gmail or Slack where its account's address or team is known, and its story. */
function MessageLinks({
  link,
  eventId,
  onProblem,
}: {
  link: { label: string; url: string } | null;
  eventId: string | null;
  onProblem: (problem: string | null) => void;
}) {
  const bridge = useBridge();
  const story = messageStoryOpener(eventId, useNavigate());
  return (
    <div className="flex flex-wrap items-center gap-x-(--cue-space-5) gap-y-(--cue-space-1) text-(length:--cue-text-body)">
      {link === null ? null : (
        <Link
          render={<button type="button" />}
          onClick={() => {
            onProblem(null);
            bridge.openLink(link.url).catch((error: unknown) => onProblem(errorMessage(error)));
          }}
          className="inline-flex items-center gap-(--cue-space-1)"
        >
          {link.label}
          <ExternalLink aria-hidden="true" className="size-icon-sm" />
        </Link>
      )}
      {story === null ? (
        <span data-slot="message-story" aria-disabled="true" className="text-fg-muted">
          {DELIVERY_COPY.story}
        </span>
      ) : (
        <Link render={<button type="button" />} onClick={story}>
          {DELIVERY_COPY.story}
        </Link>
      )}
    </div>
  );
}

/** Where and when it arrived, as one quiet line: its channel, its account by name, and its time. */
function arrivedLine(lists: EventsLists, row: DeliveryRow, detail: Detail | null): ReactNode {
  const channel = channelOf(documentOf(lists, row)) ?? detail?.event?.type?.split('.')[0] ?? null;
  const account = accountWords(lists, detail?.event?.accountId ?? row.accountId);
  const when = detail?.event?.occurredAt ?? detail?.event?.observedAt ?? null;
  const words = [channel === null ? null : productLabel(channel), account].filter(
    (each): each is string => each !== null,
  );
  return (
    <>
      <UntrustedText text={words.join(' · ')} />
      {when === null ? null : (
        <>
          {words.length === 0 ? null : ' · '}
          <Short at={when} />
        </>
      )}
    </>
  );
}

/** The message: who sent it and what it is about where the delivery kept them, where and when, and its links. */
function Message({
  row,
  detail,
  record,
  lists,
  onProblem,
}: {
  row: DeliveryRow;
  detail: Detail | null;
  record: unknown;
  lists: EventsLists;
  onProblem: (problem: string | null) => void;
}) {
  const accountId = detail?.event?.accountId ?? row.accountId;
  const link = messageLink(detail?.event?.source ?? null, lists.names.get(accountId));
  const kept = keptMessage(record);
  return (
    <Section title={DELIVERY_COPY.message}>
      <Kept from={kept.from} subject={kept.subject} />
      <Quiet>{arrivedLine(lists, row, detail)}</Quiet>
      <MessageLinks link={link} eventId={detail?.event?.eventId ?? row.eventId} onProblem={onProblem} />
    </Section>
  );
}

/** Who sent it and what it is about, where a delivery kept them: each the sender's own words, marked as theirs (T5). */
function Kept({ from, subject }: { from: string | null; subject: string | null }) {
  if (from === null && subject === null) return null;
  return (
    <p data-slot="kept-message" className="m-0 text-(length:--cue-text-body) text-fg">
      {from === null ? null : (
        <strong className="font-semibold">
          <SenderWords text={from} />
        </strong>
      )}
      {from === null || subject === null ? null : ' · '}
      {subject === null ? null : (
        <>
          “<SenderWords text={subject} />”
        </>
      )}
    </p>
  );
}

/** Why it was passed on: the workflow and its version, what it matches, and what its judge said. */
function Why({
  row,
  detail,
  lists,
  nav,
}: {
  row: DeliveryRow;
  detail: Detail | null;
  lists: EventsLists;
  nav: EventsNav;
}) {
  const document = documentOf(lists, row);
  const judge = detail?.decision?.judge ?? null;
  return (
    <Section title={DELIVERY_COPY.why}>
      <p className="m-0 text-(length:--cue-text-body) text-fg">
        {isRuleId(row.ruleId) ? (
          <Link render={<button type="button" />} onClick={() => nav.openRule(row.ruleId)}>
            <UntrustedText text={row.ruleId} />
          </Link>
        ) : (
          <UntrustedText text={row.ruleId} />
        )}
        {row.ruleVersion === null ? null : `, version ${row.ruleVersion}`}
        {document === null ? null : (
          <>
            {': '}
            <Sentence parts={describeCondition(document.condition, false)} names={lists.names} />
          </>
        )}
      </p>
      {detail === null ? null : <Quiet>{judge === null ? DELIVERY_COPY.noJudge : judgeSaid(judge)}</Quiet>}
    </Section>
  );
}

/** A dry run's would-be record: who and what, then every field folded, a sender's marked; or that the log deleted it. */
function WouldHave({
  row,
  detail,
  lists,
  read,
  onProblem,
}: {
  row: DeliveryRow;
  detail: Detail;
  lists: EventsLists;
  read: Loadable<ReturnType<typeof readDryrunShow>> | null;
  onProblem: (problem: string | null) => void;
}) {
  const record = read?.state === 'ready' ? read.value?.record : null;
  const kept = keptMessage(record);
  const accountId = detail.event?.accountId ?? row.accountId;
  const link = messageLink(detail.event?.source ?? null, lists.names.get(accountId));
  return (
    <Section title={DELIVERY_COPY.would}>
      {detail.dryRun?.expiresAt == null ? (
        <p className="m-0 text-fg-muted">{DELIVERY_COPY.wouldGone}</p>
      ) : read === null || read.state === 'loading' ? (
        <LoadingRows rows={2} />
      ) : read.state === 'error' ? (
        <Problem message={read.message} />
      ) : (
        <>
          <Kept from={kept.from} subject={kept.subject} />
          <Quiet>{arrivedLine(lists, row, detail)}</Quiet>
          <details data-slot="every-field" className="text-(length:--cue-text-ui) text-fg-muted">
            <summary className="w-max cursor-pointer">{DELIVERY_COPY.every}</summary>
            <dl className={`${PAIRS} mt-(--cue-space-2) text-(length:--cue-text-body)`}>
              {(read.value?.fields ?? []).map((field) => (
                <Pair key={field.name} name={field.name} field={field.name} source={field.source}>
                  {field.source === 'attribute' ? (
                    <span className="font-mono text-(length:--cue-text-label)">
                      <UntrustedText text={field.value} />
                    </span>
                  ) : (
                    <SenderWords text={field.value} />
                  )}
                </Pair>
              ))}
            </dl>
          </details>
        </>
      )}
      <MessageLinks link={link} eventId={detail.event?.eventId ?? row.eventId} onProblem={onProblem} />
    </Section>
  );
}

/**
 * Where it went: the lane, the webhook's host (signed with the target's key), or the Linear issue it added, with its page
 * opened in the person's browser.
 */
function Where({
  where,
  kind,
  host,
  issue,
  onProblem,
}: {
  where: string;
  kind: string | null;
  host: string | null;
  issue: DeliveryRow['linear'];
  onProblem: (problem: string | null) => void;
}) {
  const bridge = useBridge();
  const url = issue?.url ?? null;
  return (
    <Section title={DELIVERY_COPY.where}>
      <p className="m-0 text-(length:--cue-text-body) text-fg">
        {issue !== null ? (
          <UntrustedText text={DELIVERY_COPY.linearAdded(issue.identifier)} />
        ) : kind === 'webhook' && host !== null ? (
          <UntrustedText text={DELIVERY_COPY.signed(host)} />
        ) : (
          <UntrustedText text={where} />
        )}
      </p>
      {url === null ? null : (
        <p className="m-0">
          <Link
            href={url}
            external
            onClick={(event) => {
              // The window never leaves the app: the issue opens in the browser, through `open_link`.
              event.preventDefault();
              bridge.openLink(url).catch((error: unknown) => onProblem(errorMessage(error)));
            }}
          >
            {DELIVERY_COPY.openInLinear}
          </Link>
        </p>
      )}
    </Section>
  );
}

/** Joins a line's parts with a dot between each. */
function Dotted({ parts }: { parts: readonly ReactNode[] }) {
  const shown = parts.filter((part) => part !== null && part !== false && part !== undefined);
  return (
    <>
      {shown.map((part, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the parts come in a fixed order and never move.
        <span key={index}>
          {index === 0 ? null : ' · '}
          {part}
        </span>
      ))}
    </>
  );
}

/**
 * Its tries, in one line: how many of how many, the last answer, and the next try while it waits or when it gave up. That
 * only these are kept, and how long the dry-run log keeps an entry, are the page's help's (screen text design, T3).
 */
function Tries({
  row,
  kind,
  retryLimit,
  waiting,
}: {
  row: DeliveryRow;
  kind: string | null;
  retryLimit: number | null;
  /** For a match waiting for a busy session: its item in the busy queue, or null while it is not known. */
  waiting: SessionQueueItem | null;
}) {
  const next = nextTry(row);
  const answer = lastAnswer({ ...row, targetKind: kind });
  if (kind === 'dry-run') {
    return (
      <Section title={DELIVERY_COPY.tries}>
        <p className="m-0 text-(length:--cue-text-body) text-fg">
          {DELIVERY_COPY.written}
          {row.deliveredAt === null ? null : (
            <>
              {' at '}
              <Short at={row.deliveredAt} />
            </>
          )}
        </p>
      </Section>
    );
  }
  const count =
    row.attempts === 0
      ? DELIVERY_COPY.notTried
      : row.state === 'delivered' && row.attempts <= 1
        ? DELIVERY_COPY.firstTry
        : retryLimit === null || row.attempts > retryLimit
          ? `Tried ${row.attempts} ${row.attempts === 1 ? 'time' : 'times'}`
          : `${row.attempts} of ${retryLimit}`;
  return (
    <Section title={DELIVERY_COPY.tries}>
      <p className="m-0 text-(length:--cue-text-body) text-fg">
        <Dotted
          parts={[
            count,
            answer === null ? null : `the last answer: ${answer}`,
            next === null ? null : (
              <span key="next" data-slot="next-try">
                {'next at '}
                <Short at={next} />
              </span>
            ),
            row.state === 'dead-lettered' && row.deadLetteredAt !== null ? (
              <span key="gave-up" data-slot="gave-up">
                {'gave up at '}
                <Short at={row.deadLetteredAt} />
              </span>
            ) : null,
            row.state === 'delivered' && row.deliveredAt !== null && row.attempts > 1 ? (
              <span key="delivered">
                {'delivered at '}
                <Short at={row.deliveredAt} />
              </span>
            ) : null,
          ]}
        />
      </p>
      {waitingForSession(row) ? <Waiting item={waiting} /> : null}
    </Section>
  );
}

/** The header's quiet line (L3): its state as a dot and a word, its tries, and its time. */
function headerLine(
  lists: EventsLists,
  row: DeliveryRow,
  kind: string | null,
  detail: Detail | null,
): { state: ReactNode; facts: ReactNode[] } {
  const removed = kind === 'dry-run' && detail?.dryRun != null && detail.dryRun.expiresAt === null;
  const { words, tone } = markOf(lists, row, removed);
  const next = nextTry(row);
  const state = (
    <StatusMark tone={tone}>
      <span data-slot="delivery-state">
        {words}
        {row.state === 'retryable' && next !== null ? (
          <>
            {' at '}
            <Short at={next} />
          </>
        ) : null}
      </span>
    </StatusMark>
  );
  const made = madeAtOf(lists, row);
  const facts: ReactNode[] = [];
  if (kind === 'dry-run') {
    if (row.deliveredAt !== null) facts.push(<Short at={row.deliveredAt} />);
    const until = detail?.dryRun?.expiresAt ?? null;
    if (until !== null)
      facts.push(
        <span>
          {`${DELIVERY_COPY.keptUntil} `}
          <Short at={until} />
        </span>,
      );
    return { state, facts };
  }
  if (row.state === 'queued') facts.push(row.attempts === 0 ? DELIVERY_COPY.notTried.toLowerCase() : null);
  else if (row.state === 'dead-lettered')
    facts.push(`gave up after ${row.attempts} ${row.attempts === 1 ? 'try' : 'tries'}`);
  else if (!waitingForSession(row)) facts.push(triesWords(lists, row));
  const at = row.state === 'dead-lettered' ? row.deadLetteredAt : row.state === 'delivered' ? row.deliveredAt : made;
  if (at !== null) facts.push(<Short at={at} />);
  return { state, facts: facts.filter((fact) => fact !== null) };
}

export function DeliveryDetail({ id, lists, nav }: { id: string; lists: EventsLists; nav: EventsNav }) {
  usePageAtTop(`delivery:${id}`);
  const { eventsVersion } = useAppData();
  const [problem, setProblem] = useState<string | null>(null);
  const installed = eventsVersion !== 'absent' && eventsVersion.state === 'ready' ? eventsVersion.value : null;
  const versionKnown = eventsVersion !== 'absent' && eventsVersion.state !== 'loading';
  const supported = installed !== null && atLeast(installed, DELIVERY_DETAIL_VERSION);
  const listed = lists.deliveries.state === 'ready' ? lists.deliveries.value.find((each) => each.id === id) : undefined;
  const show = useRead(supported ? { kind: 'eventsDeliveryShow', deliveryId: id } : null, readDeliveryShow);
  const detail = show.read.state === 'ready' ? show.read.value : null;
  const dryRunKept = detail?.dryRun != null && detail.dryRun.expiresAt !== null;
  const dry = useRead(dryRunKept ? { kind: 'eventsDryrunShow', deliveryId: id } : null, readDryrunShow);
  const row = detail?.delivery ?? listed ?? null;
  const dropsWaiting = installed !== null && atLeast(installed, GATES.ruleEditor);
  const resends = installed !== null && atLeast(installed, DELIVERY_RESEND_VERSION);
  const [atTerminal, setAtTerminal] = useState(false);
  const [asking, setAsking] = useState(false);
  const [alreadyResent, setAlreadyResent] = useState(false);
  const waiting = row !== null && dropsWaiting && waitingForSession(row);
  const queue = useRead(waiting ? { kind: 'sessionQueueList' } : null, readSessionQueue);
  const queued =
    queue.read.state === 'ready' ? (queue.read.value.find((each) => each.deliveryId === id) ?? null) : null;
  if (row === null) {
    return (
      <section aria-label="Delivery" className="flex flex-col gap-(--cue-space-4)">
        {show.read.state === 'error' ? (
          <Problem message={show.read.message} />
        ) : lists.deliveries.state === 'loading' || !versionKnown || (supported && show.read.state === 'loading') ? (
          <DetailSkeleton />
        ) : (
          <Problem message={lists.deliveries.state === 'error' ? UNREADABLE_LIST : DELIVERY_COPY.gone} />
        )}
      </section>
    );
  }
  const target = targetOf(lists, row);
  const kind = detail?.target.kind ?? row.targetKind ?? target?.kind ?? null;
  const host = detail?.target.host ?? target?.host ?? null;
  const where = whereItWent(lists, row, {
    ...(kind === null ? {} : { kind: kind as TargetView['kind'] }),
    ...(detail?.target.lane == null ? {} : { lane: detail.target.lane }),
    ...(host === null ? {} : { host }),
  });
  const reload = async () => {
    await Promise.all([show.reload(), lists.reloadDeliveries(), ...(waiting ? [queue.reload()] : [])]);
  };
  const line = headerLine(lists, row, kind, detail);
  return (
    <section aria-label="Delivery" className="flex flex-col gap-(--cue-space-5)">
      <DetailHeader
        title={<UntrustedText text={`${row.ruleId} → ${where}`} />}
        meta={line.state}
        facts={line.facts}
        actions={
          <Actions
            row={row}
            kind={kind}
            stopsWhileTrying={supported}
            dropsWaiting={dropsWaiting}
            resends={resends && !alreadyResent}
            onChanged={reload}
            onProblem={setProblem}
            onAtTerminal={() => setAtTerminal(true)}
            onAsking={setAsking}
            onAlreadyResent={() => setAlreadyResent(true)}
          />
        }
      />
      {asking ? <OwnerConfirming /> : null}
      {alreadyResent ? (
        <p role="status" data-slot="already-resent" className="m-0 text-fg-muted">
          {DELIVERY_COPY.alreadyResent}
        </p>
      ) : null}
      {problem === null ? null : <Problem message={problem} />}
      {atTerminal && row.state === 'dead-lettered' ? (
        <DoInTerminal
          command={{ kind: 'atTerminal', call: { kind: 'eventsDeliveryResend', deliveryId: row.id } }}
          onDone={() => {
            setAtTerminal(false);
            void reload();
          }}
          onCancel={() => setAtTerminal(false)}
        />
      ) : null}
      {!versionKnown ? <LoadingRows rows={2} /> : null}
      {versionKnown && !supported ? (
        <div className="flex flex-col gap-(--cue-space-1)">
          <p className="m-0 text-fg">{COPY.updateToUse}</p>
          <Quiet>{needsLine(DELIVERY_DETAIL_VERSION, installed)}</Quiet>
        </div>
      ) : null}
      {show.read.state === 'error' ? <Problem message={show.read.message} /> : null}
      {supported && show.read.state === 'loading' ? <LoadingRows rows={3} /> : null}
      {detail !== null && kind === 'dry-run' ? (
        <WouldHave row={row} detail={detail} lists={lists} read={dryRunKept ? dry.read : null} onProblem={setProblem} />
      ) : (
        <Message row={row} detail={detail} record={null} lists={lists} onProblem={setProblem} />
      )}
      <Why row={row} detail={detail} lists={lists} nav={nav} />
      {kind === 'dry-run' ? null : (
        <Where where={where} kind={kind} host={host} issue={row.linear} onProblem={setProblem} />
      )}
      <Tries row={row} kind={kind} retryLimit={target?.retryLimit ?? null} waiting={queued} />
    </section>
  );
}
