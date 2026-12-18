/**
 * An approval an agent prepared, approved in the app on a Mac (0.37.0, screens rework §8, DA18): what the CLI read back
 * and showed, and for a download's question where its files go. The window never has the approval's code: Rust keeps
 * it, and answers with it only once macOS has confirmed the device's owner (the security review of phase 7a, MED-1).
 * Nothing here is believed about what is approved. The preview arrives inside its untrusted-content envelope and is
 * shown as text.
 */
import { Input, Radio, RadioGroup } from '@cueplusplus/ui';
import { useAppData } from '../data.tsx';
import { supports } from '../gates.ts';
import type { ApprovalPlace, Approver, Product } from '../ipc.ts';
import { isMac } from '../platform.ts';
import { UntrustedText } from './UntrustedText.tsx';

export const IN_APP_COPY = {
  saveTo: 'Save to',
  downloads: 'Downloads',
  current: 'The session’s folder',
  other: 'Another folder',
  otherHint: '~/folder',
  approved: 'Approved',
  /** While macOS asks for the device's owner. */
  confirming: 'Confirm it’s you in the macOS prompt…',
} as const;

/** One place a download's question offers, as the CLI read it back. */
export interface ShownPlace {
  readonly choice: 'downloads' | 'current' | 'other';
  readonly path: string | null;
  /** Why it is not offered, in core's words; null when it is. */
  readonly unavailable: string | null;
}

/** What `approve --app-show` read back, as Rust lets the window have it: the preview, and a question's places. */
export interface ShownApproval {
  readonly kind: string;
  readonly preview: string;
  readonly places: readonly ShownPlace[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The CLI's answer to a show, read into what the card needs; null when it is not one for `approvalId`. */
export function readShown(data: unknown, approvalId: string): ShownApproval | null {
  if (!isRecord(data) || data.approvalId !== approvalId) return null;
  if (typeof data.preview !== 'string' || typeof data.kind !== 'string') return null;
  const places = Array.isArray(data.places)
    ? data.places.filter(isRecord).flatMap((place): ShownPlace[] =>
        place.choice === 'downloads' || place.choice === 'current' || place.choice === 'other'
          ? [
              {
                choice: place.choice,
                path: typeof place.path === 'string' ? place.path : null,
                unavailable: typeof place.unavailable === 'string' ? place.unavailable : null,
              },
            ]
          : [],
      )
    : [];
  return { kind: data.kind, preview: data.preview, places };
}

/** The kinds the app approves itself; every other stays at a terminal. */
const IN_APP_KINDS: readonly string[] = ['send', 'download', 'change', 'standing'];

/**
 * Whose `approve` shows and answers this approval in the app: the channel's own for a send, when its launcher is here;
 * core's for the rest. Null where the app does not approve it itself: an earlier release's record, one that no longer
 * waits, and a kind it leaves at a terminal.
 */
export function approverInApp(
  approval: {
    readonly kind: string | null;
    readonly channel: string | null;
    readonly legacy: boolean;
    readonly state: string;
  },
  present: readonly Product[],
): Approver | null {
  if (approval.legacy || approval.state !== 'pending' || approval.kind === null) return null;
  if (!IN_APP_KINDS.includes(approval.kind)) return null;
  if (approval.kind !== 'send') return 'core';
  const channel = approval.channel;
  return (channel === 'gmail' || channel === 'slack' || channel === 'resend') && present.includes(channel)
    ? channel
    : null;
}

/** Whether this app approves an agent's approvals itself: a CLI that can, on a Mac, where the app is attested. */
export function useApprovesInApp(): boolean {
  const { installation } = useAppData();
  const version = installation.state === 'ready' ? installation.value.version : null;
  return supports(version, 'appApprovals') && isMac();
}

/**
 * What the answer carries besides the approval's id: for a download's question, the place picked (null until one is);
 * for the rest, nothing — `{}` — since Rust answers with the code it kept, after macOS has confirmed the owner.
 */
export function answerOf(
  shown: ShownApproval,
  place: ShownPlace['choice'] | null,
  folder: string,
): { place?: ApprovalPlace } | null {
  if (shown.kind !== 'download') return {};
  if (place === 'downloads' || place === 'current') return { place: { choice: place } };
  if (place === 'other') {
    const path = folder.trim();
    return path.startsWith('/') || path.startsWith('~/') ? { place: { choice: 'other', folder: path } } : null;
  }
  return null;
}

/** Where a download's files go: the places the question offered, a place not offered shown with why. */
export function PlacePicker({
  places,
  value,
  folder,
  onChange,
  onFolder,
}: {
  places: readonly ShownPlace[];
  value: ShownPlace['choice'] | null;
  folder: string;
  onChange: (value: ShownPlace['choice']) => void;
  onFolder: (value: string) => void;
}) {
  const words = { downloads: IN_APP_COPY.downloads, current: IN_APP_COPY.current, other: IN_APP_COPY.other };
  return (
    <div className="flex flex-col gap-(--cue-space-2)">
      <RadioGroup
        aria-label={IN_APP_COPY.saveTo}
        className="flex flex-col gap-(--cue-space-2)"
        value={value ?? ''}
        onValueChange={(next) => onChange(String(next) as ShownPlace['choice'])}
      >
        {places.map((place) => (
          <Radio
            key={place.choice}
            value={place.choice}
            disabled={place.unavailable !== null}
            label={
              <span className="flex flex-col">
                <span>{words[place.choice]}</span>
                {place.path === null ? null : (
                  <span className="font-mono text-(length:--cue-text-ui) text-fg-muted">
                    <UntrustedText text={place.path} />
                  </span>
                )}
                {place.unavailable === null ? null : (
                  <span className="text-(length:--cue-text-ui) text-fg-muted">
                    <UntrustedText text={place.unavailable} />
                  </span>
                )}
              </span>
            }
          />
        ))}
      </RadioGroup>
      {value !== 'other' ? null : (
        <Input
          value={folder}
          aria-label={IN_APP_COPY.other}
          placeholder={IN_APP_COPY.otherHint}
          autoComplete="off"
          spellCheck={false}
          className="font-mono"
          onValueChange={(next: string) => onFolder(next)}
        />
      )}
    </div>
  );
}
