/**
 * What stops, before something is taken away (design 2026-11-06-workspaces WS12, §12's "At once"; board `WorkspaceTakeOut`):
 * the workflows that stop, then what the person can do. Nothing is taken until they press its button, and it applies at
 * once. The one sheet says it for an AI account, a key, a Linear team or connection and an account's Disconnect….
 */
import { Button, Chip, Sheet } from '@cueplusplus/ui';
import type { ReactNode } from 'react';
import { LoadingRows } from '../../components/Loading.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import { COPY } from '../../copy.ts';

export const TAKE_OUT_COPY = {
  stop: 'These workflows stop',
  stops: 'Stops',
  nothingStops: 'No workflow uses it, so nothing stops.',
  takeTitle: (name: string, where: string) => `Take ${name} out of ${where}?`,
  takeWhy: (name: string) =>
    `A workflow can only use what is enabled in its workspace. ${name} stays on this Mac, and you can enable it here again.`,
  fromAll: (name: string, where: string) =>
    `${name} is set to All workspaces. This changes it to Only these, without ${where}.`,
  keep: (where: string) => `Keep it in ${where}`,
  takeButton: (count: number) => `Take it out, and stop ${count === 1 ? '1 workflow' : `${count} workflows`}`,
  takenOut: (name: string, where: string) => `${name} is out of ${where}. It stays on this Mac.`,
  takenOutStopped: (name: string, where: string, flows: readonly string[]) =>
    `${name} is out of ${where}. ${joinWords(flows)} stopped.`,
  via: {
    judge: (name: string) => `Its judge runs on ${name}.`,
    session: (name: string) => `Its sessions run on ${name}.`,
    generate: (name: string) => `${name} writes part of what it says.`,
  },
  usesIt: (name: string) => `It uses ${name}.`,
  couldNotList: 'What would stop could not be read, so nothing has changed.',
} as const;

/** `a`, `a and b`, `a, b and c`. */
export function joinWords(words: readonly string[]): string {
  if (words.length <= 1) return words[0] ?? '';
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

/** One workflow that stops: its name, and why, in a line. */
export interface StoppingLine {
  readonly name: string;
  readonly line: string;
}

/** The sheet: what stops, why, and what to do. With no `confirm` it only shows, as See what uses it does. */
export function StopsSheet({
  title,
  flows,
  why,
  note,
  nothing = TAKE_OUT_COPY.nothingStops,
  keep,
  confirm,
  busy = false,
  loading = false,
  problem,
  onConfirm,
  onClose,
  children,
}: {
  title: string;
  flows: readonly StoppingLine[];
  why?: string | undefined;
  note?: string | undefined;
  /** What it says when no workflow stops. */
  nothing?: string;
  /** The button that leaves things as they are. */
  keep: string;
  /** The button that takes it away; left out when the sheet only shows. */
  confirm?: string | undefined;
  busy?: boolean;
  /** What stops is still being found out: it says so, and nothing can be taken until it is known. */
  loading?: boolean;
  problem?: string | null | undefined;
  onConfirm?: (() => void) | undefined;
  onClose: () => void;
  children?: ReactNode;
}) {
  return (
    <Sheet.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Sheet.Content side="right" closeLabel={COPY.cancel}>
        <Sheet.Title>
          <UntrustedText text={title} />
        </Sheet.Title>
        {loading ? (
          <LoadingRows rows={2} />
        ) : flows.length === 0 ? (
          <p className="text-fg-muted">{nothing}</p>
        ) : (
          <>
            <h3 className="font-semibold text-fg">{TAKE_OUT_COPY.stop}</h3>
            <ul aria-label={TAKE_OUT_COPY.stop} className="flex flex-col gap-(--cue-space-3)">
              {flows.map((flow) => (
                <li key={flow.name} className="flex items-start gap-(--cue-space-2)" data-stopping={flow.name}>
                  <Chip tone="warn" variant="tinted">
                    {TAKE_OUT_COPY.stops}
                  </Chip>
                  <span className="flex min-w-0 flex-col">
                    <span className="font-medium text-fg">
                      <UntrustedText text={flow.name} />
                    </span>
                    <span className="text-(length:--cue-text-label) text-fg-muted">
                      <UntrustedText text={flow.line} />
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
        {why === undefined ? null : (
          <p className="text-fg-muted">
            <UntrustedText text={why} />
          </p>
        )}
        {note === undefined ? null : (
          <p className="text-(length:--cue-text-label) text-fg-muted">
            <UntrustedText text={note} />
          </p>
        )}
        {children}
        {problem == null ? null : (
          <p role="alert" className="text-danger">
            <UntrustedText text={problem} />
          </p>
        )}
        <Sheet.Footer>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            <UntrustedText text={keep} />
          </Button>
          {loading || confirm === undefined || onConfirm === undefined ? null : (
            <Button variant="primary" loading={busy} onClick={onConfirm}>
              {confirm}
            </Button>
          )}
        </Sheet.Footer>
      </Sheet.Content>
    </Sheet.Root>
  );
}
