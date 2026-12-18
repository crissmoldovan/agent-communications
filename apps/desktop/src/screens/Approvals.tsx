import { Button } from '@cueplusplus/ui';
import { CheckCheck, RefreshCw } from 'lucide-react';
import { type ReactNode, useEffect, useId, useMemo, useState } from 'react';
import { useBridge } from '../bridge-context.tsx';
import {
  ApprovalApprove,
  type ApprovalSummary,
  ApprovalTitle,
  approvalState,
  approvalWhere,
  approverOf,
  readApprovals,
  useAccountName,
} from '../components/ApprovalCard.tsx';
import { ListDetail } from '../components/ListDetail.tsx';
import { ListControls, ListIconButton } from '../components/ListHeader.tsx';
import { DetailHeader, ListItem, ListItems, NothingOpen, RowLines, StatusMark } from '../components/ListItems.tsx';
import { MenuButton } from '../components/MenuButton.tsx';
import { SenderWords } from '../components/OutsideText.tsx';
import type { PageHelpContent } from '../components/PageHelp.tsx';
import { PageEmpty, PageError, RowsSkeleton } from '../components/PageStates.tsx';
import { decisionOf, type FinishedApproval, RECENT_COPY, useFinished } from '../components/RecentApprovals.tsx';
import { RowMenu } from '../components/RowMenu.tsx';
import { isSlow, SLOW_TO_ANSWER } from '../components/ScreenState.tsx';
import { UntrustedText } from '../components/UntrustedText.tsx';
import { useListSlot } from '../components/Workspace.tsx';
import { useAppData } from '../data.tsx';
import type { Product } from '../ipc.ts';
import { type ApprovalNames, useApprovalNames } from './approvals/names.ts';
import { ScreenFrame } from './Screen.tsx';
import { useTenantView } from './tenant/TenantProvider.tsx';

/** The screen's words (board `approvals.html`). */
export const APPROVALS_COPY = {
  title: 'Approvals',
  waiting: 'Waiting',
  recent: 'Recent',
  recentChoice: 'Recent, 30 days',
  show: 'Show',
  showLabel: (chosen: string) => `Show: ${chosen}`,
  refresh: 'Read again',
  nothingOpen: 'Choose an approval',
  nothing: 'Nothing waits for your yes',
  nothingIn: (name: string) => `Nothing waits for your yes in ${name}`,
  seeRecent: 'See recent',
  seeWaiting: 'See waiting',
  nothingRecent: 'Nothing finished in the last 30 days',
  more: 'More',
  copyId: 'Copy the approval’s id',
  gone: 'This approval is no longer waiting.',
  unreadable: 'The approvals list could not be read.',
  couldNotRead: 'Approvals couldn’t be read',
  wentWrong: 'What went wrong',
  whatItWas: 'What it was',
  to: 'To',
  subject: 'Subject',
  files: 'Files',
  approved: 'Approved',
} as const;

/** What the screen says when nothing waits: kept for the screens that link here. */
export const NOTHING_WAITING = APPROVALS_COPY.nothing;

/** The same of one workspace: it doesn't speak for the rest of this Mac. */
export const nothingWaitingIn = APPROVALS_COPY.nothingIn;

/** How many wait in the other workspaces (Overview's line). */
export const waitingElsewhere = (count: number): string =>
  count === 1 ? '1 waits in other workspaces.' : `${count} wait in other workspaces.`;

/** The page's help (0.37 design §1): what waits here, and how to answer it. */
export const APPROVALS_HELP: PageHelpContent = {
  what: [
    'What agents asked to do that waits for your yes: a message to send, or a change to a setting. Nothing happens until you approve it.',
  ],
  steps: [
    'Waiting lists each one; open one for exactly what it would do.',
    'Approve reads it again; Approve once more and macOS asks for your Touch ID or login password. On Windows and Linux, Approve in Terminal opens Terminal for its code. Turn down refuses it at once.',
    'Recent, in the menu at the list’s top, shows what no longer waits, from the last 30 days.',
  ],
};

/** The screen's two views (D7): what waits for the person, and what no longer waits. */
type View = 'waiting' | 'recent';

/** The time now, read again every half minute, so "27 min left" moves on its own. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** When, short: the time when it is today, the day otherwise, and the full moment on hover. */
function Short({ at }: { at: string | null }) {
  if (at === null) return null;
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return null;
  const today = date.toDateString() === new Date().toDateString();
  return (
    <time
      dateTime={date.toISOString()}
      title={date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
    >
      {today
        ? date.toLocaleTimeString(undefined, { timeStyle: 'short' })
        : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
    </time>
  );
}

/** When in full, for an item's own page. */
function Full({ at }: { at: string | null }) {
  if (at === null) return null;
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return null;
  return (
    <time dateTime={date.toISOString()}>
      {date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
    </time>
  );
}

const DECISION_TONE = { ok: 'ok', warn: 'warn', danger: 'danger', neutral: 'neutral' } as const;

/**
 * Approvals (screens rework design 2026-11-16; board `approvals.html`): a list beside the approval (L1). At the list's
 * top its title, then one row: a menu of what to show — Waiting, with how many, or Recent, 30 days — and Read again
 * (L2). Each row says what it does in words, with names (W1); the approval open is a header and one approve card (J2).
 * Recent says which it was, how it ended and, where it failed, why. An `agentcomms://approvals/<id>` link opens Waiting
 * at that approval, or says it is no longer waiting.
 */
export function Approvals() {
  const { approvals, deepLink, clearDeepLink, refresh, installation } = useAppData();
  const [target, setTarget] = useState<string | null>(null);
  const [view, setView] = useState<View>('waiting');
  const [open, setOpen] = useState<string | null>(null);
  const { showsAccount, current } = useTenantView();
  const accountName = useAccountName();
  const now = useNow();
  // Recent is read only once it is shown, and again each time it is.
  const { lists: finished, reload: reloadFinished } = useFinished(view === 'recent');
  const present: readonly Product[] = installation.state === 'ready' ? installation.value.present : [];

  // A link is taken once: the screen keeps its id, opens Waiting at it, and the shared data lets it go.
  useEffect(() => {
    if (deepLink === null) return;
    setTarget(deepLink.approvalId);
    setView('waiting');
    setOpen(deepLink.approvalId);
    clearDeepLink();
  }, [deepLink, clearDeepLink]);

  const read = approvals.state === 'ready' ? readApprovals(approvals.value) : null;
  // Who and where each goes, by name (W1): the People list's names for addresses, Slack's for conversations.
  const finishedRead = finished.state === 'ready' ? finished.approvals : null;
  const named = useMemo(
    () => [
      ...(read ?? []),
      ...(finishedRead ?? []).map((each) => ({ channel: each.channel, accountId: each.account, to: each.to })),
    ],
    [read, finishedRead],
  );
  const names = useApprovalNames(named, accountName);
  // What a link asked for shows whichever workspace is shown: the person asked to see that one.
  const waiting =
    read === null
      ? null
      : read.filter((approval) => showsAccount(approval.accountId) || approval.approvalId === target);
  const gone = target !== null && read !== null && !read.some((approval) => approval.approvalId === target);
  const recent = finished.state === 'ready' ? finished.approvals.filter((each) => showsAccount(each.account)) : null;
  const shownCount = view === 'waiting' ? (waiting?.length ?? null) : (recent?.length ?? null);
  // Beside the list, the first approval is open until another is picked, as the board draws it; shown one at a time,
  // nothing opens by itself, so the list stays in view.
  const beside = useListSlot() !== undefined;
  const firstId = view === 'waiting' ? waiting?.[0]?.approvalId : recent?.[0]?.approvalId;
  const shownOpen = open ?? (beside && !gone ? (firstId ?? null) : null);

  const pickView = (next: string) => {
    const chosen: View = next === 'recent' ? 'recent' : 'waiting';
    setView(chosen);
    setOpen(null);
    if (chosen === 'waiting') setTarget(null);
  };
  const label = view === 'waiting' ? APPROVALS_COPY.waiting : APPROVALS_COPY.recent;
  const header = (
    <ListControls>
      <MenuButton
        fill
        label={label}
        count={shownCount ?? undefined}
        ariaLabel={APPROVALS_COPY.showLabel(label)}
        groups={[
          {
            caption: APPROVALS_COPY.show,
            items: [
              { id: 'waiting', label: APPROVALS_COPY.waiting, count: waiting?.length, checked: view === 'waiting' },
              {
                id: 'recent',
                label: APPROVALS_COPY.recentChoice,
                count: recent?.length,
                checked: view === 'recent',
              },
            ],
          },
        ]}
        onPick={pickView}
      />
      <ListIconButton
        label={APPROVALS_COPY.refresh}
        icon={RefreshCw}
        onClick={() => void (view === 'waiting' ? refresh('approvals') : reloadFinished())}
      />
    </ListControls>
  );

  let body: ReactNode;
  let empty: ReactNode | undefined;
  let detail: ReactNode | null = null;
  if (view === 'waiting') {
    if (approvals.state === 'loading') body = <RowsSkeleton rows={4} />;
    else if (approvals.state === 'error') {
      if (isSlow(approvals)) body = <p className="m-0 px-(--cue-space-3) text-fg-muted">{SLOW_TO_ANSWER}</p>;
      else
        empty = (
          <PageError
            title={APPROVALS_COPY.couldNotRead}
            reason={<UntrustedText text={approvals.message} />}
            onRetry={() => void refresh('approvals')}
          />
        );
    } else if (waiting === null) {
      empty = (
        <PageError
          title={APPROVALS_COPY.couldNotRead}
          reason={APPROVALS_COPY.unreadable}
          onRetry={() => void refresh('approvals')}
        />
      );
    } else if (waiting.length === 0 && !gone) {
      empty = (
        <PageEmpty
          icon={CheckCheck}
          title={
            current === null ? APPROVALS_COPY.nothing : <UntrustedText text={APPROVALS_COPY.nothingIn(current.label)} />
          }
          actions={
            <>
              {/* What waits in the other workspaces is counted, never hidden: a yes may be needed there. */}
              {current === null || read === null || read.length === 0 ? null : (
                <span data-slot="waiting-elsewhere" className="text-(length:--cue-text-body) text-fg-muted">
                  {waitingElsewhere(read.length)}
                </span>
              )}
              <Button size="sm" variant="secondary" onClick={() => pickView('recent')}>
                {APPROVALS_COPY.seeRecent}
              </Button>
            </>
          }
        />
      );
    } else {
      body = (
        <ListItems label={APPROVALS_COPY.waiting}>
          {waiting.map((approval) => (
            <WaitingRow
              key={approval.approvalId}
              approval={approval}
              names={names}
              where={approvalWhere(approval, accountName)}
              now={now}
              current={approval.approvalId === shownOpen}
              onOpen={() => setOpen(approval.approvalId)}
            />
          ))}
        </ListItems>
      );
      const opened = shownOpen === null ? undefined : waiting.find((approval) => approval.approvalId === shownOpen);
      detail =
        opened !== undefined ? (
          <WaitingPage
            key={opened.approvalId}
            approval={opened}
            names={names}
            approver={approverOf(opened, present)}
            where={approvalWhere(opened, accountName)}
            now={now}
            focus={opened.approvalId === target}
          />
        ) : gone && open === target ? (
          <p role="status" className="m-0 text-fg-muted">
            {APPROVALS_COPY.gone}
          </p>
        ) : null;
    }
  } else {
    if (finished.state === 'loading') body = <RowsSkeleton rows={5} />;
    else if (finished.state === 'error')
      empty = (
        <PageError
          title={APPROVALS_COPY.couldNotRead}
          reason={<UntrustedText text={finished.message} />}
          onRetry={() => void reloadFinished()}
        />
      );
    else if (recent !== null && recent.length === 0 && finished.problems.length === 0) {
      empty = (
        <PageEmpty
          icon={CheckCheck}
          title={APPROVALS_COPY.nothingRecent}
          actions={
            <Button size="sm" variant="secondary" onClick={() => pickView('waiting')}>
              {APPROVALS_COPY.seeWaiting}
            </Button>
          }
        />
      );
    } else if (recent !== null && finished.state === 'ready') {
      body = (
        <>
          {finished.problems.length === 0 ? null : (
            <p role="alert" className="m-0 px-(--cue-space-3) text-(length:--cue-text-ui) text-danger">
              <UntrustedText text={`${RECENT_COPY.someUnreadable} ${finished.problems.join(' ')}`} />
            </p>
          )}
          <ListItems label={APPROVALS_COPY.recent}>
            {recent.map((approval) => (
              <RecentRow
                key={approval.approvalId}
                approval={approval}
                names={names}
                where={approvalWhere({ channel: approval.channel, accountId: approval.account }, accountName)}
                current={approval.approvalId === shownOpen}
                onOpen={() => setOpen(approval.approvalId)}
              />
            ))}
          </ListItems>
        </>
      );
      const opened = shownOpen === null ? undefined : recent.find((approval) => approval.approvalId === shownOpen);
      detail =
        opened === undefined ? null : (
          <RecentPage
            key={opened.approvalId}
            approval={opened}
            names={names}
            where={approvalWhere({ channel: opened.channel, accountId: opened.account }, accountName)}
          />
        );
    }
  }

  return (
    <ScreenFrame filtered title={APPROVALS_COPY.title} help={APPROVALS_HELP}>
      <ListDetail
        label={APPROVALS_COPY.title}
        header={header}
        busy={view === 'waiting' ? approvals.state === 'loading' : finished.state === 'loading'}
        detail={detail}
        placeholder={<NothingOpen title={APPROVALS_COPY.nothingOpen} />}
        onBack={() => setOpen(null)}
        empty={empty}
      >
        {body}
      </ListDetail>
    </ScreenFrame>
  );
}

/** One approval that waits, as a calm row (L4): what it does and when; where, and how it stands as a dot and a word. */
function WaitingRow({
  approval,
  names,
  where,
  now,
  current,
  onOpen,
}: {
  approval: ApprovalSummary;
  names: ApprovalNames;
  where: string;
  now: number;
  current: boolean;
  onOpen: () => void;
}) {
  const state = approvalState(approval, now);
  return (
    <ListItem current={current} onOpen={onOpen} item={{ 'data-approval': approval.approvalId }}>
      <RowLines
        title={<ApprovalTitle approval={approval} names={names} />}
        when={<Short at={approval.createdAt} />}
        meta={where}
        status={<StatusMark tone={state.tone}>{state.words}</StatusMark>}
      />
    </ListItem>
  );
}

/** The ⋯ of an approval's page: its id, only to copy (W1). */
function ApprovalMenu({ approvalId }: { approvalId: string }) {
  const bridge = useBridge();
  return (
    <RowMenu
      always
      label={APPROVALS_COPY.more}
      items={[
        { label: APPROVALS_COPY.copyId, onSelect: () => void bridge.copyText(approvalId).catch(() => undefined) },
      ]}
    />
  );
}

/**
 * One waiting approval's page (L3, J2): its header — what it does, ⋯ with its id to copy — and one quiet line of where it
 * is, the session that asked where core names it, and how long it still waits; then its one approve card.
 */
function WaitingPage({
  approval,
  names,
  approver,
  where,
  now,
  focus,
}: {
  approval: ApprovalSummary;
  names: ApprovalNames;
  approver: Product | null;
  where: string;
  now: number;
  /** A link opened it: it takes the focus, and is scrolled to. */
  focus: boolean;
}) {
  const titleId = useId();
  const state = approvalState(approval, now);
  const [page, setPage] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!focus || page === null) return;
    page.focus({ preventScroll: true });
    if (typeof page.scrollIntoView === 'function') page.scrollIntoView({ block: 'start' });
  }, [focus, page]);
  return (
    <section
      ref={setPage}
      tabIndex={-1}
      aria-labelledby={titleId}
      data-slot="approval-page"
      data-approval={approval.approvalId}
      className="flex w-full max-w-(--cue-measure-narrow) flex-col gap-(--cue-space-5) outline-none"
    >
      <DetailHeader
        titleId={titleId}
        title={<ApprovalTitle approval={approval} names={names} />}
        actions={<ApprovalMenu approvalId={approval.approvalId} />}
        meta={where}
        facts={
          approval.sessionFolder === null
            ? []
            : [<UntrustedText key="by" text={`asked by ${approval.sessionFolder}`} />]
        }
        state={state}
      />
      <ApprovalApprove approval={approval} approver={approver} />
    </section>
  );
}

/** One finished approval, as a calm row: which it was and when; where, and how it ended as a dot and a word. */
function RecentRow({
  approval,
  names,
  where,
  current,
  onOpen,
}: {
  approval: FinishedApproval;
  names: ApprovalNames;
  where: string;
  current: boolean;
  onOpen: () => void;
}) {
  const decision = decisionOf(approval);
  return (
    <ListItem
      current={current}
      onOpen={onOpen}
      item={{ 'data-approval': approval.approvalId, 'data-state': approval.state }}
    >
      <RowLines
        title={<ApprovalTitle approval={{ ...approval, accountId: approval.account }} names={names} />}
        when={<Short at={approval.at} />}
        meta={where}
        status={
          <span data-slot="decision">
            <StatusMark tone={DECISION_TONE[decision.tone]}>{decision.words}</StatusMark>
          </span>
        }
      />
    </ListItem>
  );
}

/**
 * One finished approval's page (board `approvals.html`, Recent · failed): its header, what went wrong where it did, and
 * what it was, as plain sections (L5). Read-only.
 */
function RecentPage({ approval, names, where }: { approval: FinishedApproval; names: ApprovalNames; where: string }) {
  const titleId = useId();
  const decision = decisionOf(approval);
  const lines: { term: string; value: ReactNode }[] = [
    ...(approval.to.length === 0 ? [] : [{ term: APPROVALS_COPY.to, value: <SenderList texts={approval.to} /> }]),
    ...(approval.kind === 'change' || approval.subject === null || approval.subject === ''
      ? []
      : [{ term: APPROVALS_COPY.subject, value: <SenderList texts={[approval.subject]} /> }]),
    ...(approval.files.length === 0
      ? []
      : [{ term: APPROVALS_COPY.files, value: <SenderList texts={approval.files} /> }]),
    ...(approval.approvedAt === null
      ? []
      : [{ term: APPROVALS_COPY.approved, value: <Full at={approval.approvedAt} /> }]),
  ];
  return (
    <section
      aria-labelledby={titleId}
      data-slot="approval-page"
      data-approval={approval.approvalId}
      className="flex w-full max-w-(--cue-measure-narrow) flex-col gap-(--cue-space-5)"
    >
      <DetailHeader
        titleId={titleId}
        title={<ApprovalTitle approval={{ ...approval, accountId: approval.account }} names={names} />}
        actions={<ApprovalMenu approvalId={approval.approvalId} />}
        meta={where}
        facts={approval.at === null ? [] : [<Full key="at" at={approval.at} />]}
        state={{ tone: DECISION_TONE[decision.tone], words: decision.words }}
      />
      {approval.reason === null ? null : (
        <section aria-label={APPROVALS_COPY.wentWrong} className="flex flex-col gap-(--cue-space-2)">
          <h3 className="m-0 font-semibold text-(length:--cue-text-ui) text-fg-subtle">{APPROVALS_COPY.wentWrong}</h3>
          <p className="m-0 text-(length:--cue-text-body) text-fg">
            <UntrustedText text={approval.reason} />
          </p>
        </section>
      )}
      {lines.length === 0 ? null : (
        <section aria-label={APPROVALS_COPY.whatItWas} className="flex flex-col gap-(--cue-space-2)">
          <h3 className="m-0 font-semibold text-(length:--cue-text-ui) text-fg-subtle">{APPROVALS_COPY.whatItWas}</h3>
          <dl className="m-0 grid grid-cols-[auto_1fr] items-baseline gap-x-(--cue-space-5) gap-y-(--cue-space-2) text-(length:--cue-text-body)">
            {lines.map((line) => (
              <div key={line.term} className="contents">
                <dt className="text-(length:--cue-text-ui) text-fg-subtle">{line.term}</dt>
                <dd className="m-0 min-w-0 break-words text-fg">{line.value}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
    </section>
  );
}

/** A sender's strings, one to a line, each standing as theirs. */
function SenderList({ texts }: { texts: readonly string[] }) {
  return (
    <span className="flex flex-col gap-(--cue-space-1)">
      {texts.map((text, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the list is never reordered.
        <span key={index}>
          <SenderWords text={text} />
        </span>
      ))}
    </span>
  );
}
