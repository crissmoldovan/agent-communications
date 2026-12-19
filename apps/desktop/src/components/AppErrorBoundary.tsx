/**
 * What the window shows when a screen fails to draw, instead of nothing (the owner, 2026-11-14: "there's no UI
 * showing"). React takes away everything under a component that throws while it draws; this keeps the window: a short
 * line, what went wrong as plain text, and Reload, which draws the app again from the start. Nothing is lost by it: what
 * the app shows is read again from this Mac.
 */
import { Button } from '@cueplusplus/ui';
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { UntrustedText } from './UntrustedText.tsx';

export const APP_ERROR_COPY = {
  title: 'This window hit a problem',
  reload: 'Reload',
} as const;

type State = { readonly error: Error | null };

export class AppErrorBoundary extends Component<{ children: ReactNode; onReload?: () => void }, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: unknown): State {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error('A screen failed to draw', error, info.componentStack);
  }

  override render(): ReactNode {
    const { error } = this.state;
    if (error === null) return this.props.children;
    const reload = this.props.onReload ?? (() => window.location.reload());
    return (
      <div
        role="alert"
        data-slot="app-error"
        className="flex h-dvh w-full flex-col items-center justify-center gap-(--cue-space-3) bg-bg p-(--cue-space-6) text-center"
      >
        <p className="font-medium text-fg">{APP_ERROR_COPY.title}</p>
        <p className="max-w-xl text-(length:--cue-text-ui) text-fg-muted">
          <UntrustedText text={error.message} />
        </p>
        <Button variant="primary" onClick={reload}>
          {APP_ERROR_COPY.reload}
        </Button>
      </div>
    );
  }
}
