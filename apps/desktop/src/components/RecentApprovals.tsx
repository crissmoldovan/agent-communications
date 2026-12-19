import { useCallback, useEffect, useRef, useState } from 'react';
import { useBridge } from '../bridge-context.tsx';
import { useReloadOnReturn } from '../hooks/use-reload-on-return.ts';
import { errorMessage, FINISHED_APPROVAL_STATES } from '../ipc.ts';

/** Recent's words. */
export const RECENT_COPY = {
  nothing: 'Nothing finished in the last 30 days.',
  unreadable: 'The approvals list could not be read.',
  someUnreadable: 'Some finished approvals could not be read:',
} as const;

/** How far back Recent looks: 30 days (design 2026-10-25-activity §4.5). The store keeps 90. */
export const RECENT_DAYS = 30;

/**
 * One finished approval, as Recent shows it: which it was — its recipients, subject and files, each a sender's words in
 * its untrusted-content envelope, as Waiting shows them (screens rework design 2026-11-16: "Recent says which send") —
 * and how it ended.
 */
export interface FinishedApproval {
  approvalId: string;
  kind: string | null;
  channel: string | null;
  /** The mailbox or account it belonged to, by its id: software data, never a name a sender chose. */
  account: string | null;
  state: string;
  /** When it was decided or ended, by its state: used, approved, failed, expired, revoked. */
  at: string | null;
  /** Why it failed, was revoked or ended unknown, in core's words. */
  reason: string | null;
  /** Each inside its untrusted-content envelope, as the CLI gave it. */
  to: string[];
  subject: string | null;
  files: string[];
  /** When the person approved it, where they did. */
  approvedAt: string | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((each): each is string => typeof each === 'string') : [];

/** The moment a record's state names: when it was used, approved, failed, expired or revoked; its creation else. */
function decidedAt(record: Record<string, unknown>, state: string): string | null {
  const first = (...keys: string[]) => keys.map((key) => text(record[key])).find((value) => value !== null) ?? null;
  switch (state) {
    case 'used':
      return first('usedAt', 'sentAt', 'approvedAt', 'createdAt');
    case 'approved':
    case 'answered':
      return first('approvedAt', 'usedAt', 'createdAt');
    case 'failed':
      return first('failedAt', 'sendingAt', 'createdAt');
    case 'unknown':
      return first('unknownAt', 'sendingAt', 'createdAt');
    case 'expired':
      return first('expiredAt', 'expiresAt', 'createdAt');
    case 'revoked':
      return first('revokedAt', 'createdAt');
    default:
      return first('createdAt');
  }
}

/** One list `approvals list --state <state>` gave, read: null when it is not a list. */
export function readFinished(value: unknown): FinishedApproval[] | null {
  if (!Array.isArray(value)) return null;
  return value.filter(isRecord).flatMap((record) => {
    const approvalId = text(record.approvalId);
    if (approvalId === null) return [];
    const state = text(record.state) ?? 'unknown';
    const expected = isRecord(record.expect) ? record.expect : {};
    const files = isRecord(record.files) ? record.files : {};
    return [
      {
        approvalId,
        kind: text(record.kind),
        channel: text(record.channel),
        account: text(record.inboxId),
        state,
        at: decidedAt(record, state),
        reason: state === 'failed' || state === 'unknown' || state === 'revoked' ? text(record.reason) : null,
        to: strings(expected.to),
        subject: text(expected.subject),
        files: strings(files.names),
        approvedAt: text(record.approvedAt),
      },
    ];
  });
}

/** Those decided in the last `RECENT_DAYS` days, newest first, each once. */
export function recentOf(lists: readonly FinishedApproval[][], now: number = Date.now()): FinishedApproval[] {
  const from = now - RECENT_DAYS * 24 * 60 * 60 * 1000;
  const seen = new Set<string>();
  const time = (each: FinishedApproval) => (each.at === null ? Number.NaN : Date.parse(each.at));
  return lists
    .flat()
    .filter((each) => {
      if (seen.has(each.approvalId)) return false;
      seen.add(each.approvalId);
      const at = time(each);
      return Number.isFinite(at) && at >= from;
    })
    .sort((a, b) => time(b) - time(a));
}

type Tone = 'ok' | 'warn' | 'danger' | 'neutral';

/** The decision, in a word or two, and its tone: what happened to it in the end. */
export function decisionOf(approval: FinishedApproval): { words: string; tone: Tone } {
  switch (approval.state) {
    case 'used':
      return {
        words:
          approval.kind === 'send'
            ? 'Sent'
            : approval.kind === 'change'
              ? 'Applied'
              : approval.kind === 'download'
                ? 'Saved'
                : 'Used',
        tone: 'ok',
      };
    case 'approved':
      return { words: 'Approved', tone: 'ok' };
    case 'answered':
      return { words: 'Answered', tone: 'ok' };
    case 'failed':
      return { words: 'Failed', tone: 'danger' };
    case 'unknown':
      return { words: approval.kind === 'send' ? 'Not known if sent' : 'Outcome unknown', tone: 'warn' };
    case 'expired':
      return { words: 'Expired', tone: 'neutral' };
    case 'revoked':
      return { words: 'Turned down', tone: 'neutral' };
    default:
      return { words: approval.state, tone: 'neutral' };
  }
}

export type Lists =
  | { state: 'loading' }
  | { state: 'ready'; approvals: FinishedApproval[]; problems: string[] }
  | { state: 'error'; message: string };

/**
 * Every finished state's list (S5), read together when Recent opens (`enabled`) and again when the window comes back:
 * one allow-listed `approvalsFinished` call for each state, since `approvals list` takes one. A list that fails is said,
 * beside what the others found. `reload` reads them again (Read again).
 */
export function useFinished(enabled = true): { lists: Lists; reload: () => Promise<void> } {
  const bridge = useBridge();
  const [lists, setLists] = useState<Lists>({ state: 'loading' });
  const asked = useRef(0);
  const run = useCallback(async () => {
    const ask = ++asked.current;
    const answers = await Promise.all(
      FINISHED_APPROVAL_STATES.map(async (state) => {
        try {
          const result = await bridge.cli({ kind: 'approvalsFinished', state });
          if (result.status === 'ok') {
            const list = readFinished(result.data);
            return list === null ? { problem: RECENT_COPY.unreadable } : { list };
          }
          return { problem: result.status === 'failed' ? result.message : RECENT_COPY.unreadable };
        } catch (error) {
          return { problem: errorMessage(error) };
        }
      }),
    );
    if (ask !== asked.current) return;
    const found = answers.flatMap((answer) => ('list' in answer ? [answer.list] : []));
    const problems = [...new Set(answers.flatMap((answer) => ('problem' in answer ? [answer.problem] : [])))];
    setLists(
      found.length === 0
        ? { state: 'error', message: problems[0] ?? RECENT_COPY.unreadable }
        : { state: 'ready', approvals: recentOf(found), problems },
    );
  }, [bridge]);
  useEffect(() => {
    if (enabled) void run();
  }, [run, enabled]);
  const onReturn = useCallback(async () => {
    if (enabled) await run();
  }, [enabled, run]);
  useReloadOnReturn(onReturn);
  return { lists, reload: run };
}
