/**
 * What the Agents screens' pages are drawn with (screens rework design 2026-11-16, L5; boards `projects.html`,
 * `tools.html`, `activity.html`): plain sections under a quiet heading, rows split by hairlines, and the one card a
 * page may hold — a problem that waits on the person, with its fix. The card is its own warm tint, never a stripe (H1).
 */
import { ChevronRight } from 'lucide-react';
import { type ReactNode, useId } from 'react';
import { type MarkTone, StatusMark } from '../components/ListItems.tsx';

/** A plain section (L5): its heading, quiet, with what acts on the whole of it at the far end; its rows under a hairline. */
export function Section({
  title,
  actions,
  slot,
  children,
}: {
  title: string;
  actions?: ReactNode;
  slot?: string | undefined;
  children?: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} data-slot={slot} className="flex min-w-0 flex-col">
      <div className="flex min-h-control-md min-w-0 items-center gap-(--cue-space-2) border-border border-b">
        <h3 id={id} className="m-0 min-w-0 truncate font-semibold text-(length:--cue-text-ui) text-fg-muted">
          {title}
        </h3>
        {actions == null ? null : (
          <span className="ml-auto flex shrink-0 items-center gap-(--cue-space-2)">{actions}</span>
        )}
      </div>
      <div className="flex min-w-0 flex-col">{children}</div>
    </section>
  );
}

/**
 * One row of a section: what it names (`term`), its value with a quieter line under it (`sub`), and at its end how it
 * stands or what it does. With `onOpen` the whole row is one button that goes on elsewhere, a › at its end.
 */
export function Row({
  term,
  children,
  sub,
  end,
  onOpen,
  label,
  slot,
  muted = false,
}: {
  term?: ReactNode;
  children?: ReactNode;
  sub?: ReactNode;
  end?: ReactNode;
  onOpen?: (() => void) | undefined;
  /** The row's name for a screen reader and on hover, where it goes on elsewhere. */
  label?: string | undefined;
  slot?: string | undefined;
  muted?: boolean;
}) {
  const body = (
    <>
      {term == null ? null : (
        <span className="w-36 shrink-0 text-(length:--cue-text-ui) text-fg-muted" data-slot="row-term">
          {term}
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-col gap-(--cue-space-1)">
        <span
          data-slot="row-value"
          className={`min-w-0 break-words text-(length:--cue-text-body) ${muted ? 'text-fg-muted' : 'text-fg'}`}
        >
          {children}
        </span>
        {sub == null ? null : (
          <span data-slot="row-sub" className="min-w-0 break-words text-(length:--cue-text-ui) text-fg-muted">
            {sub}
          </span>
        )}
      </span>
      {end == null && onOpen === undefined ? null : (
        <span className="flex shrink-0 items-center gap-(--cue-space-2) text-(length:--cue-text-ui) text-fg-muted">
          {end}
          {onOpen === undefined ? null : <ChevronRight aria-hidden="true" className="size-icon-sm text-fg-subtle" />}
        </span>
      )}
    </>
  );
  const line =
    'flex min-h-control-lg min-w-0 items-center gap-(--cue-space-4) border-border border-b py-(--cue-space-2)';
  if (onOpen === undefined)
    return (
      <div data-slot={slot ?? 'section-row'} className={line}>
        {body}
      </div>
    );
  return (
    <button
      type="button"
      data-slot={slot ?? 'section-row'}
      aria-label={label}
      title={label}
      onClick={onOpen}
      className={`${line} w-full cursor-pointer bg-transparent px-0 text-left hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus`}
    >
      {body}
    </button>
  );
}

/** How something stands at a row's end: a dot of its tone and its word. */
export function RowState({ tone, words }: { tone: MarkTone; words: string }) {
  return <StatusMark tone={tone}>{words}</StatusMark>;
}

/**
 * The one card on a page (L5): a problem that waits on the person — a dot and what is wrong, one line of why where it
 * helps, and its fix, the primary first. Its ground is the warning's own soft tint, with no stripe at any edge (H1).
 */
export function NeedsCard({
  title,
  line,
  actions,
  slot = 'needs-card',
  children,
}: {
  title: ReactNode;
  line?: ReactNode;
  actions?: ReactNode;
  slot?: string;
  children?: ReactNode;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      data-slot={slot}
      className="flex min-w-0 flex-col gap-(--cue-space-3) rounded-surface bg-(--cue-warn-soft) px-(--cue-space-4) py-(--cue-space-4)"
    >
      <h3
        id={id}
        className="m-0 flex items-center gap-(--cue-space-2) font-semibold text-(length:--cue-text-body) text-fg"
      >
        <span aria-hidden="true" className="size-[0.4375rem] shrink-0 rounded-full bg-warn" />
        {title}
      </h3>
      {line == null ? null : <p className="m-0 min-w-0 break-words text-(length:--cue-text-body) text-fg">{line}</p>}
      {children}
      {actions == null ? null : <div className="flex flex-wrap items-center gap-(--cue-space-2)">{actions}</div>}
    </section>
  );
}

/** What the last act on a page came to, in one quiet line: done, or refused with its reason (an error that stops, T6). */
export function SaidLine({ said }: { said: { readonly ok: boolean; readonly text: ReactNode } | null }) {
  if (said === null) return null;
  return said.ok ? (
    <p role="status" data-slot="said" className="m-0 text-(length:--cue-text-ui) text-fg-muted">
      {said.text}
    </p>
  ) : (
    <p role="alert" data-slot="said" className="m-0 text-(length:--cue-text-ui) text-danger">
      {said.text}
    </p>
  );
}

/**
 * One answer of a journey's question (J1; boards' option cards): its mark — a radio, or an icon for an answer that acts
 * at once (Choose its folder…) — its name, a quieter line, and a tag at its end (Work has it). Checked, it takes the
 * accent's border and soft ground.
 */
export function OptionCard({
  title,
  sub,
  tag,
  icon,
  checked,
  onPick,
  slot,
  compact = false,
  disabled = false,
}: {
  title: ReactNode;
  sub?: ReactNode;
  tag?: ReactNode;
  /** An icon in place of the radio: the answer acts at once. */
  icon?: ReactNode;
  /** Checked or not, as a radio; undefined for an answer that acts at once. */
  checked?: boolean | undefined;
  onPick: () => void;
  slot?: string | undefined;
  /** A smaller row, for a list of choices under one answer (one of your projects). */
  compact?: boolean;
  disabled?: boolean;
}) {
  const on = checked === true;
  return (
    <button
      type="button"
      {...(checked === undefined ? {} : { role: 'radio', 'aria-checked': on })}
      data-slot={slot ?? 'option'}
      disabled={disabled}
      onClick={onPick}
      className={`flex w-full min-w-0 cursor-pointer items-center gap-(--cue-space-3) rounded-surface border text-left transition-colors duration-fast focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:cursor-not-allowed disabled:opacity-60 ${compact ? 'px-(--cue-space-3) py-(--cue-space-2)' : 'px-(--cue-space-3) py-(--cue-space-3)'} ${on ? 'border-accent bg-(--cue-accent-soft)' : 'border-border bg-surface-1 hover:bg-surface-2'}`}
    >
      {icon !== undefined ? (
        <span
          aria-hidden="true"
          className="flex size-control-sm shrink-0 items-center justify-center rounded-control bg-surface-2 text-fg-muted"
        >
          {icon}
        </span>
      ) : (
        <span
          aria-hidden="true"
          className={`flex size-4 shrink-0 items-center justify-center rounded-full border-[1.5px] ${on ? 'border-accent' : 'border-fg-subtle'}`}
        >
          {on ? <span className="size-2 rounded-full bg-accent" /> : null}
        </span>
      )}
      <span
        className={`flex min-w-0 flex-1 ${compact ? 'flex-row flex-wrap items-baseline gap-x-(--cue-space-3)' : 'flex-col gap-(--cue-space-1)'}`}
      >
        <span className="min-w-0 break-words font-medium text-(length:--cue-text-body) text-fg">{title}</span>
        {sub == null ? null : (
          <span className="min-w-0 break-words text-(length:--cue-text-ui) text-fg-muted">{sub}</span>
        )}
      </span>
      {tag == null ? null : (
        <span className="shrink-0 rounded-full bg-surface-3 px-(--cue-space-2) py-(--cue-space-1) text-(length:--cue-text-label) text-fg-muted">
          {tag}
        </span>
      )}
    </button>
  );
}

/** A journey's question: its heading, then its answers. */
export function Question({ title, children }: { title: ReactNode; children?: ReactNode }) {
  const id = useId();
  return (
    <fieldset aria-labelledby={id} className="m-0 flex min-w-0 flex-col gap-(--cue-space-3) border-0 p-0">
      <h3 id={id} className="m-0 font-semibold text-(length:--cue-text-emphasis) text-fg">
        {title}
      </h3>
      {children}
    </fieldset>
  );
}

/** How long ago, in a row's few characters (boards: "3 min", "2 d"): now, minutes, hours, days, then the day. */
export function shortAgo(at: Date, now: number = Date.now()): string {
  const minutes = Math.max(0, Math.floor((now - at.getTime()) / 60_000));
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} d`;
  return at.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

/** A moment as `shortAgo` says it, the whole moment on hover. */
export function ShortAgo({ at }: { at: string | number }) {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return null;
  return (
    <time
      dateTime={date.toISOString()}
      title={date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
    >
      {shortAgo(date)}
    </time>
  );
}
