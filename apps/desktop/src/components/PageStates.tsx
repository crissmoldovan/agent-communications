/**
 * A page's empty and error states, and the skeletons that stand where its rows will go (screens rework design
 * 2026-11-16, L6; boards `messages.html` Empty and Loading, `workflows.html` No workflows and Couldn't be read):
 *
 * - One empty state for the page, in its middle: an icon in a soft square, what is missing in a few words, and the
 *   action that starts things. Never a list column with "nothing here" beside an empty page.
 * - One error state, the same shape: what could not be read, the reason when there is one (an error that stops the
 *   person, screen text T6), Try again first, and a way to where it is fixed.
 * - Skeleton rows in the shape of the list's calm rows (two lines: a name and a time; a quiet line and a state), and a
 *   skeleton of an item's page beside them.
 */
import { Button, Skeleton } from '@cueplusplus/ui';
import { CircleAlert } from 'lucide-react';
import type { ElementType, ReactNode } from 'react';
import { COPY } from '../copy.ts';

/** An icon in a soft square, as both states draw it. */
function StateIcon({ icon: Icon, tone = 'neutral' }: { icon: ElementType; tone?: 'neutral' | 'danger' }) {
  return (
    <span
      aria-hidden="true"
      data-slot="page-state-icon"
      className={`flex size-11 items-center justify-center rounded-surface bg-surface-2 ${tone === 'danger' ? 'text-danger' : 'text-fg-subtle'}`}
    >
      <Icon className="size-5" />
    </span>
  );
}

/**
 * The page's one empty state (L6): `title` says what is missing ("No messages yet"), `actions` start things, the
 * primary first.
 */
export function PageEmpty({
  icon,
  title,
  fact,
  actions,
}: {
  icon: ElementType;
  title: ReactNode;
  /** A quiet fact under the title, a few words (Discover's "Last 30 days"), never a sentence. */
  fact?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div
      data-slot="page-empty"
      className="flex min-h-[60vh] flex-1 flex-col items-center justify-center gap-(--cue-space-3) px-(--cue-space-6) text-center"
    >
      <StateIcon icon={icon} />
      <h2 className="m-0 mt-(--cue-space-1) font-semibold text-(length:--cue-text-emphasis) text-fg">{title}</h2>
      {fact == null ? null : (
        <span data-slot="page-empty-fact" className="text-(length:--cue-text-ui) text-fg-subtle">
          {fact}
        </span>
      )}
      {actions == null ? null : (
        <div className="mt-(--cue-space-1) flex flex-wrap items-center justify-center gap-(--cue-space-2)">
          {actions}
        </div>
      )}
    </div>
  );
}

/**
 * The page's one error state (L6): what could not be read, why when it is known, Try again, and where to fix it
 * (`more`: Event service settings).
 */
export function PageError({
  title,
  reason,
  onRetry,
  retrying = false,
  more,
}: {
  title: ReactNode;
  /** Why, in the words the read failed with: an error that stops the person (T6). */
  reason?: ReactNode;
  onRetry?: (() => void) | undefined;
  retrying?: boolean;
  more?: ReactNode;
}) {
  return (
    <div
      role="alert"
      data-slot="page-error"
      className="flex min-h-[60vh] flex-1 flex-col items-center justify-center gap-(--cue-space-3) px-(--cue-space-6) text-center"
    >
      <StateIcon icon={CircleAlert} tone="danger" />
      <h2 className="m-0 mt-(--cue-space-1) font-semibold text-(length:--cue-text-emphasis) text-fg">{title}</h2>
      {reason == null ? null : (
        <p className="m-0 max-w-(--cue-measure-narrow) text-(length:--cue-text-body) text-fg-muted">{reason}</p>
      )}
      {onRetry === undefined && more == null ? null : (
        <div className="mt-(--cue-space-1) flex flex-wrap items-center justify-center gap-(--cue-space-2)">
          {onRetry === undefined ? null : (
            <Button variant="primary" size="sm" loading={retrying} disabled={retrying} onClick={onRetry}>
              {COPY.tryAgain}
            </Button>
          )}
          {more}
        </div>
      )}
    </div>
  );
}

const TITLE_WIDTHS = ['w-3/5', 'w-1/2', 'w-2/3', 'w-[55%]', 'w-[62%]', 'w-[45%]'] as const;
const META_WIDTHS = ['w-2/5', 'w-1/2', 'w-1/3', 'w-[45%]', 'w-[30%]', 'w-[42%]'] as const;

/**
 * Where a list's rows will go while it is read (L6): rows in the shape of its calm rows, a name and a time over a quiet
 * line and a state, said once as loading.
 */
export function RowsSkeleton({ rows = 8, label = COPY.loading }: { rows?: number; label?: string }) {
  return (
    <div role="status" aria-label={label} data-slot="rows-skeleton" className="flex flex-col">
      {Array.from({ length: rows }, (_, index) => `row-${index}`).map((key, index) => (
        <div
          key={key}
          aria-hidden="true"
          className="flex flex-col gap-(--cue-space-2) px-(--cue-space-3) py-(--cue-space-3)"
        >
          <div className="flex items-center gap-(--cue-space-3)">
            <Skeleton className={`h-3 ${TITLE_WIDTHS[index % TITLE_WIDTHS.length]}`} />
            <Skeleton className="ml-auto h-2.5 w-8" />
          </div>
          <div className="flex items-center gap-(--cue-space-3)">
            <Skeleton className={`h-2.5 ${META_WIDTHS[index % META_WIDTHS.length]}`} />
            <Skeleton className="ml-auto h-2.5 w-14" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** An item's page while it is read, beside its list (L6): its title's place, its quiet line, and a few lines. */
export function DetailSkeleton({ label = COPY.loading }: { label?: string }) {
  return (
    <div role="status" aria-label={label} data-slot="detail-skeleton" className="flex flex-col gap-(--cue-space-4)">
      <div aria-hidden="true" className="flex flex-col gap-(--cue-space-2)">
        <Skeleton className="h-5 w-[46%]" />
        <Skeleton className="h-3 w-[38%]" />
      </div>
      <div aria-hidden="true" className="flex flex-col gap-(--cue-space-2)">
        <Skeleton className="h-3.5 w-4/5" />
        <Skeleton className="h-3.5 w-[64%]" />
      </div>
      <div aria-hidden="true" className="flex flex-col gap-(--cue-space-2)">
        <Skeleton className="h-3 w-1/5" />
        <Skeleton className="h-3 w-[70%]" />
        <Skeleton className="h-3 w-[58%]" />
        <Skeleton className="h-3 w-2/3" />
      </div>
    </div>
  );
}
