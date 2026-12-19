/**
 * A session's area (screens rework design 2026-11-16, L5a; board `active-work.html`): the one contained area on an item's
 * page, a plain rounded surface with the session at its top — the app it runs in, its folder and lane, how it stands as a
 * dot and a word — and Open session at the top's right; under it the last few things the session did, newest last; and,
 * while it works, Live and a way to show them all. A session that has ended keeps its last status: when it ended and
 * what it said last, above its last few lines.
 *
 * Its lines come from the session's own record (§10, `session-reads.ts`): what it was asked (›), what it said, and what
 * it ran (a small dot, the accent one pulsing while it runs). While they are read it shows placeholder lines; a read that
 * failed says so in one line, with Try again.
 */
import { Button } from '@cueplusplus/ui';
import { ExternalLink } from 'lucide-react';
import type { ReactNode } from 'react';
import { COPY } from '../copy.ts';
import { type MarkTone, StatusMark } from './ListItems.tsx';
import { LoadingBlock } from './Loading.tsx';

export const SESSION_AREA_COPY = {
  label: 'Session',
  open: 'Open session',
  live: 'Live',
  showAll: (count: number) => `Show all ${count}`,
  showFew: 'Show the last few',
  reading: 'Reading the session',
  unread: 'Couldn’t read the session.',
} as const;

/** How many of a session's lines show at rest while it works, and once it has ended. */
export const SESSION_AREA_FEW = 7;
export const SESSION_AREA_ENDED_FEW = 3;

/** One thing a session did, as its area lists it. */
export interface SessionLine {
  readonly key: string;
  /** What asked (the person, a message), what it said, or what it ran. */
  readonly kind: 'asked' | 'said' | 'did';
  readonly text: ReactNode;
  /** Still running: it ends when the next line comes. */
  readonly running?: boolean | undefined;
}

/** A line's own look: what was asked after a ›, what was said as text, what was done after a small dot, quieter. */
function Line({ line, working }: { line: SessionLine; working: boolean }) {
  const running = working && line.running === true;
  if (line.kind === 'asked')
    return (
      <li data-kind="asked" className="flex min-w-0 gap-(--cue-space-2) text-fg">
        <span aria-hidden="true" className="shrink-0 font-semibold text-fg-subtle">
          ›
        </span>
        <span className="min-w-0 flex-1">{line.text}</span>
      </li>
    );
  if (line.kind === 'said')
    return (
      <li data-kind="said" className="min-w-0 text-fg">
        {line.text}
      </li>
    );
  return (
    <li
      data-kind="did"
      data-running={running ? '' : undefined}
      className="flex min-w-0 items-baseline gap-(--cue-space-2) text-(length:--cue-text-ui) text-fg-muted"
    >
      <span
        aria-hidden="true"
        className={`relative top-[-0.1em] size-1.5 shrink-0 rounded-full ${running ? 'animate-pulse bg-accent' : 'bg-fg-subtle'}`}
      />
      <span className="min-w-0 flex-1">{line.text}</span>
    </li>
  );
}

export function SessionArea({
  app,
  who,
  state,
  lines,
  working = false,
  all = false,
  total,
  onShowAll,
  onOpen,
  ended,
  loading = false,
  failed,
  empty,
  actions,
  headerActions,
}: {
  /** The app it runs in, as a small mark before its name (Claude Code, Codex). */
  app?: ReactNode;
  /** The session: its app, folder and lane, in one line. */
  who?: ReactNode;
  state?: { readonly tone: MarkTone; readonly words: string } | undefined;
  lines?: readonly SessionLine[];
  /** It is working now: Live shows under its lines. */
  working?: boolean;
  /** Every line shows, not the last few. */
  all?: boolean;
  /** How many lines it has in all, for Show all. */
  total?: number | undefined;
  onShowAll?: ((all: boolean) => void) | undefined;
  /** Open session; none where nothing can open it. */
  onOpen?: (() => void) | undefined;
  /** Once it has ended: when, and what it said last — the first line, above its last few. */
  ended?: ReactNode;
  /** Its lines are still being read: placeholders where they will be. */
  loading?: boolean;
  /** Its lines could not be read: why, and Try again. */
  failed?: { readonly message: ReactNode; readonly onRetry: () => void } | undefined;
  /** No session has it: what the area says instead of a session, and what to do about it. */
  empty?: ReactNode;
  actions?: ReactNode;
  /**
   * The header's own actions, at its right, in place of Open session: a session Agent Comms started has Stop while a
   * turn runs or Open session between turns, and ⋯ (native sessions design 2026-11-21 §9.3).
   */
  headerActions?: ReactNode;
}) {
  const few = ended == null ? SESSION_AREA_FEW : SESSION_AREA_ENDED_FEW;
  const shown = all ? (lines ?? []) : (lines ?? []).slice(-few);
  const count = total ?? lines?.length ?? 0;
  const more = !loading && failed === undefined && count > few && onShowAll !== undefined;
  // Live only under lines that are there: not while they are read, nor when they could not be.
  const live = working && !loading && failed === undefined;
  return (
    <section
      aria-label={SESSION_AREA_COPY.label}
      data-slot="session-area"
      className="flex min-w-0 max-w-[47.5rem] flex-col rounded-surface border border-border bg-surface-1"
    >
      {empty != null ? (
        <div className="flex flex-col gap-(--cue-space-3) px-(--cue-space-4) py-(--cue-space-3) text-(length:--cue-text-body) text-fg-muted">
          {empty}
          {actions == null ? null : <div className="flex flex-wrap gap-(--cue-space-2)">{actions}</div>}
        </div>
      ) : (
        <>
          <div className="flex min-w-0 items-center gap-(--cue-space-3) border-border border-b px-(--cue-space-4) py-(--cue-space-2)">
            {app == null ? null : <span className="flex shrink-0 items-center">{app}</span>}
            <span className="min-w-0 truncate font-medium text-(length:--cue-text-body) text-fg">{who}</span>
            {state === undefined ? null : <StatusMark tone={state.tone}>{state.words}</StatusMark>}
            {headerActions ?? null}
            {onOpen === undefined || headerActions != null ? null : (
              <Button size="sm" variant="secondary" icon={ExternalLink} className="ml-auto shrink-0" onClick={onOpen}>
                {SESSION_AREA_COPY.open}
              </Button>
            )}
          </div>
          {loading ? (
            <div className="px-(--cue-space-5) py-(--cue-space-3)">
              <LoadingBlock lines={4} label={SESSION_AREA_COPY.reading} />
            </div>
          ) : failed !== undefined ? (
            <div
              role="alert"
              data-slot="session-unread"
              className="flex flex-wrap items-center gap-x-(--cue-space-3) gap-y-(--cue-space-2) px-(--cue-space-5) py-(--cue-space-3) text-(length:--cue-text-body)"
            >
              <span className="font-medium text-danger">{SESSION_AREA_COPY.unread}</span>
              <span className="min-w-0 text-fg-muted">{failed.message}</span>
              <Button size="sm" variant="secondary" onClick={failed.onRetry}>
                {COPY.tryAgain}
              </Button>
            </div>
          ) : (
            <ol
              data-slot="session-lines"
              className={`m-0 flex list-none flex-col gap-(--cue-space-2) px-(--cue-space-5) py-(--cue-space-3) text-(length:--cue-text-body) leading-normal ${all ? 'max-h-[19rem] overflow-y-auto' : ''}`}
            >
              {ended == null ? null : (
                <li data-kind="ended" className="min-w-0 font-medium text-fg">
                  {ended}
                </li>
              )}
              {shown.map((line) => (
                <Line key={line.key} line={line} working={working} />
              ))}
            </ol>
          )}
          {!live && !more ? null : (
            <div className="flex items-center gap-(--cue-space-4) px-(--cue-space-5) pb-(--cue-space-3) text-(length:--cue-text-ui) text-fg-subtle">
              {live ? <StatusMark tone="accent">{SESSION_AREA_COPY.live}</StatusMark> : null}
              {!more || onShowAll === undefined ? null : (
                <button
                  type="button"
                  onClick={() => onShowAll(!all)}
                  className="cursor-pointer border-0 bg-transparent p-0 font-medium text-accent hover:underline"
                >
                  {all ? SESSION_AREA_COPY.showFew : SESSION_AREA_COPY.showAll(count)}
                </button>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
