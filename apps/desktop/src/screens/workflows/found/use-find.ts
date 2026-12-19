/**
 * The list head's find, over workflows and what Discover kept (kept findings design 2026-11-23 §7, §11): `workflow find`
 * for each workspace in view, 250 ms after the person stops typing. Its answer keeps the two groups, each closest first,
 * and says when it matched words only. An answer to older words that arrives after newer ones were asked is dropped, so
 * typing fast never shows what was typed before. Where find can't be asked (an older event service) or fails, the list
 * matches workflows by name as it did before (`state: 'off' | 'failed'`).
 */
import { useEffect, useRef, useState } from 'react';
import { useBridge } from '../../../bridge-context.tsx';
import type { FindNoteV1 } from '../../../ipc.ts';
import type { KeptRef } from './use-kept-findings.ts';

/** How long find waits after the last key before it asks (§11). */
export const FIND_DEBOUNCE_MS = 250;
/** The most of find's words the event service takes. */
export const FIND_WORDS_MOST = 500;

/** What find answered for the words now typed. */
export interface FindAnswer {
  readonly words: string;
  readonly mode: 'meaning' | 'words';
  readonly note: FindNoteV1 | null;
  /** The workflows that match, by id, closest first. */
  readonly workflows: readonly string[];
  /** The kept findings that match, closest first. */
  readonly findings: readonly KeptRef[];
}

export type FindState =
  | { readonly state: 'off' }
  | { readonly state: 'waiting'; readonly before: FindAnswer | null }
  | { readonly state: 'ready'; readonly answer: FindAnswer }
  | { readonly state: 'failed' };

const NOTES: readonly FindNoteV1[] = ['no-model', 'not-local', 'not-running'];
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A hit list's ids, in its order; ids of another shape left out. */
function idsOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((each) => (isRecord(each) && typeof each.id === 'string' ? [each.id] : []));
}

/** `workflow find`'s answer, read; null when it is not one. */
export function readFind(
  value: unknown,
): { mode: 'meaning' | 'words'; note: FindNoteV1 | null; workflows: string[]; findings: string[] } | null {
  if (!isRecord(value) || value.kind !== 'found') return null;
  if (value.mode !== 'meaning' && value.mode !== 'words') return null;
  const note = NOTES.find((each) => each === value.note) ?? null;
  return { mode: value.mode, note, workflows: idsOf(value.workflows), findings: idsOf(value.findings) };
}

/** Find's words as they are sent: one line, white space as one space, at most 500 characters. */
export function findWords(words: string): string {
  return [...words.replace(/\s+/gu, ' ').trim()].slice(0, FIND_WORDS_MOST).join('');
}

export function useFind(words: string, workspaces: readonly string[], enabled: boolean): FindState {
  const bridge = useBridge();
  const wanted = findWords(words);
  const [state, setState] = useState<FindState>({ state: 'off' });
  const latest = useRef<symbol | null>(null);
  const last = useRef<FindAnswer | null>(null);
  const key = workspaces.join(' ');

  useEffect(() => {
    const own = Symbol('find');
    latest.current = own;
    if (!enabled || wanted === '' || key === '') {
      last.current = null;
      setState({ state: 'off' });
      return;
    }
    setState({ state: 'waiting', before: last.current });
    const timer = setTimeout(() => {
      void (async () => {
        const each = await Promise.all(
          key.split(' ').map(async (workspace) => {
            try {
              const result = await bridge.cli({ kind: 'workflowFind', workspace, words: wanted });
              const read = result.status === 'ok' ? readFind(result.data) : null;
              return read === null ? null : { workspace, ...read };
            } catch {
              return null;
            }
          }),
        );
        // Words typed since: this answer is theirs no longer.
        if (latest.current !== own) return;
        const answered = each.filter((one): one is NonNullable<typeof one> => one !== null);
        if (answered.length === 0) {
          last.current = null;
          setState({ state: 'failed' });
          return;
        }
        const answer: FindAnswer = {
          words: wanted,
          mode: answered.every((one) => one.mode === 'meaning') ? 'meaning' : 'words',
          note: answered.find((one) => one.note !== null)?.note ?? null,
          workflows: [...new Set(answered.flatMap((one) => one.workflows))],
          findings: answered.flatMap((one) => one.findings.map((id) => ({ workspace: one.workspace, id }))),
        };
        last.current = answer;
        setState({ state: 'ready', answer });
      })();
    }, FIND_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [bridge, wanted, key, enabled]);

  return state;
}
