import type { ReactNode } from 'react';
import type { Loadable } from '../data.tsx';
import { LoadingBlock } from './Loading.tsx';
import { UntrustedText } from './UntrustedText.tsx';

/**
 * A read that ran out of time, said as slow rather than as broken (owner feedback 2026-11-02): the shared reads and
 * `useCall` both ask again while it is so, and a reading they had stays.
 */
export const SLOW_TO_ANSWER = 'Slow to answer just now. Trying again…';

/** Whether a read ran out of time: the app stopped a launcher that did not answer within its time. */
export function isSlow(value: Loadable<unknown>): boolean {
  return value.state === 'error' && value.code === 'APP_TIMEOUT';
}

/**
 * What a read that failed came to, for a screen that shows it itself: slow, quietly, when it only ran out of time —
 * for a read that is asked again — and otherwise what went wrong, as an alert.
 */
export function ReadProblem({ value }: { value: { readonly message: string; readonly code?: string | undefined } }) {
  if (value.code === 'APP_TIMEOUT') return <p className="text-fg-muted">{SLOW_TO_ANSWER}</p>;
  return (
    <p role="alert" className="text-danger">
      <UntrustedText text={value.message} />
    </p>
  );
}

/**
 * Shows what a read came to: a skeleton where its value will go while it loads (the owner, 2026-11-13: "skeletons
 * everywhere things are being loaded") — `loading`, in the shape of what comes, or a few lines of text when a screen
 * gives none — that it is slow, what went wrong, or its value through `children`.
 */
export function ScreenState<T>({
  value,
  loading,
  children,
}: {
  value: Loadable<T>;
  /** What stands where the value will go while it is read: a skeleton in its shape (`components/Loading.tsx`). */
  loading?: ReactNode;
  children: (value: T) => ReactNode;
}) {
  switch (value.state) {
    case 'loading':
      return loading === undefined ? <LoadingBlock /> : loading;
    case 'error':
      return <ReadProblem value={value} />;
    case 'ready':
      return <>{children(value.value)}</>;
  }
}
