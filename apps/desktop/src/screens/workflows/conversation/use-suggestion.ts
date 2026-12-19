/**
 * What Describe it finds close to the person's words, one at a time, never a list:
 *
 * - **A kept finding of Discover**, offered under the text box while they write — 600 ms after they stop, and at least
 *   3 words (kept findings design 2026-11-23 §10; board `workflows-kept-findings.html` `describe-suggest`).
 * - **A workflow they already have**, checked when they press Start, before anything is drafted (`checkHave`; the owner
 *   2026-12-04: "once I press Start, that should trigger the lookup and then show me if this already exists").
 *
 * The app asks the event service's `workflow find` for this workspace. Answered by meaning, the top one at `near` ≥
 * `SUGGEST_NEAR` is the close one. Answered by words — no local model, or one not running — or with no find to ask, each
 * is matched by words instead, past a high bar (`already.ts`). Not this hides a finding for this Describe it; Build a new
 * one sets a workflow aside for it.
 *
 * - **Typing fast:** each change of the words numbers a new ask; an answer to an older one is dropped, so a slow answer
 *   never replaces a newer one (the plan's review focus 2).
 * - **What the card shows** comes from `workflow findings list`, read once and again only when a finding is not in it:
 *   never `show`, which would clear the finding's mark. A made finding is never offered.
 * - **Nothing is sent anywhere** but the event service on this Mac: find's words go only to the local model, if any.
 *   The words are cut to find's 500 characters. The workflows' words are matched here, from the list the app read.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useBridge } from '../../../bridge-context.tsx';
import type { Bridge, KeptFindingRowV1, KeptFindingV1, WorkflowFindV1 } from '../../../ipc.ts';
import type { WorkflowWriteupV1 } from '../../../workflows/discover-writeup-types.ts';
import { plainOf } from '../discover/discover-workflows-model.ts';
import { keptListCall, readKeptRows, readKeptShow, readKeptWriteup } from '../found/read-kept.ts';
import { type HaveWorkflow, WORDS_NEAR, wordsNear } from './already.ts';

/** How close a finding must be, by meaning, to be offered (design §10, tuned on the owner's install). */
export const SUGGEST_NEAR = 0.6;
/** How long after the last keystroke the app asks. */
export const SUGGEST_WAIT_MS = 600;
/** The fewest words worth asking about. */
export const SUGGEST_LEAST_WORDS = 3;
/** The most of the words find takes (the event service's `WORKFLOW_FIND_MAX_WORDS`). */
export const FIND_WORDS_MOST = 500;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const NOTES: readonly NonNullable<WorkflowFindV1['note']>[] = ['no-model', 'not-local', 'not-running'];

/** `workflow find`'s answer, or null for one that doesn't read. */
export function readFound(value: unknown): WorkflowFindV1 | null {
  if (!isRecord(value) || value.kind !== 'found') return null;
  if (value.mode !== 'meaning' && value.mode !== 'words') return null;
  const hits = (raw: unknown): { id: string; near: number | null }[] | null =>
    Array.isArray(raw)
      ? raw.flatMap((hit) =>
          isRecord(hit) &&
          typeof hit.id === 'string' &&
          (hit.near === null || (typeof hit.near === 'number' && Number.isFinite(hit.near)))
            ? [{ id: hit.id, near: hit.near as number | null }]
            : [],
        )
      : null;
  const workflows = hits(value.workflows);
  const findings = hits(value.findings);
  if (workflows === null || findings === null) return null;
  return {
    kind: 'found',
    mode: value.mode,
    note: NOTES.find((note) => note === value.note) ?? null,
    workflows,
    findings,
  };
}

/** What Use what was seen came to: the finding with its write-up, gone, or couldn't. */
export type OpenedKept =
  | { readonly kind: 'opened'; readonly finding: KeptFindingV1; readonly writeup: WorkflowWriteupV1 }
  | { readonly kind: 'missing' }
  | { readonly kind: 'failed' };

/**
 * A kept finding opened for What was seen (design §8, §10): `workflow finding show`, and, when it has no kept write-up,
 * `workflow finding writeup`, which writes it once and keeps it. Missing when it was removed or made meanwhile.
 */
export async function openKept(bridge: Bridge, workspace: string, id: string): Promise<OpenedKept> {
  try {
    const shown = await bridge.cli({ kind: 'workflowFindingShow', workspace, id });
    const read = shown.status === 'ok' ? readKeptShow(shown.data) : null;
    if (read === null) return { kind: 'failed' };
    if (read.kind === 'missing') return { kind: 'missing' };
    const { finding } = read;
    if (finding.writeup !== null) return { kind: 'opened', finding, writeup: finding.writeup };
    const written = await bridge.cli({ kind: 'workflowFindingWriteup', workspace, id });
    const result = written.status === 'ok' ? readKeptWriteup(written.data) : null;
    if (result?.kind === 'missing') return { kind: 'missing' };
    return result?.kind === 'writeup' ? { kind: 'opened', finding, writeup: result.writeup } : { kind: 'failed' };
  } catch {
    return { kind: 'failed' };
  }
}

/** How many words the person has written. */
export function wordCount(words: string): number {
  return words.split(/\s+/u).filter((word) => word !== '').length;
}

/** The finding offered now, if any, and Not this; and Start's check of the workflows the person has. */
export interface Suggestion {
  readonly offered: KeptFindingRowV1 | null;
  /** Hides `id`'s card for this Describe it. */
  readonly notThis: (id: string) => void;
  /**
   * The workflow the person already has that is closest to the words now, past the bar and not set aside, or null:
   * Start asks it before anything is drafted.
   */
  readonly checkHave: () => Promise<HaveWorkflow | null>;
  /** Sets the workflow `id` aside for this Describe it: Build a new one. Nothing is stored. */
  readonly notThisWorkflow: (id: string) => void;
}

/** The ids at `bar` or nearer, nearest first. */
function nearest(hits: readonly { id: string; near: number | null }[], bar: number): string[] {
  return hits
    .filter((hit) => hit.near !== null && hit.near >= bar)
    .sort((one, other) => (other.near ?? 0) - (one.near ?? 0))
    .map((hit) => hit.id);
}

/**
 * The kept finding to offer for `words`, in `workspace` — none while `on` is false (a Describe it that came from a
 * finding, or an event service without kept findings) or without a workspace — and Start's check of `have`, the
 * workflows the person has there.
 *
 * By meaning when `workflow find` answers by meaning; otherwise — no local model, one not running, or no find to ask —
 * by words, past the owner's high bar (`already.ts`, 2026-12-04).
 */
export function useSuggestion(input: {
  words: string;
  workspace: string | null;
  on: boolean;
  /** The workflows the person has, in this workspace, with each one's words; none finds none. */
  have?: readonly { readonly workflow: HaveWorkflow; readonly text: string }[];
}): Suggestion {
  const { words, workspace, on } = input;
  const bridge = useBridge();
  // The close ones of the newest answer, closest first; the list's rows, by id; the ones hidden by Not this.
  const [close, setClose] = useState<readonly string[]>([]);
  const [rows, setRows] = useState<ReadonlyMap<string, KeptFindingRowV1>>(new Map());
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const aside = useRef<ReadonlySet<string>>(new Set());
  const asked = useRef(0);
  const rowsNow = useRef(rows);
  rowsNow.current = rows;
  // The list read once for the words' fallback, even when it holds no finding: not read again on every ask.
  const listedOnce = useRef(false);
  const haveNow = useRef(input.have ?? []);
  haveNow.current = input.have ?? [];

  const trimmed = words.trim();
  const wordsNow = useRef(trimmed);
  wordsNow.current = trimmed;
  const finding = on && workspace !== null;
  const enough = finding && wordCount(trimmed) >= SUGGEST_LEAST_WORDS;
  useEffect(() => {
    // Every change of the words is a new ask: whatever an older one answers is dropped.
    asked.current += 1;
    const ask = asked.current;
    if (!enough || workspace === null) {
      setClose([]);
      return;
    }
    const timer = setTimeout(() => {
      void (async () => {
        const said = [...trimmed].slice(0, FIND_WORDS_MOST).join('');
        const readRows = async (): Promise<boolean> => {
          const listed = await bridge.cli(keptListCall(workspace));
          if (ask !== asked.current) return false;
          const read = listed.status === 'ok' ? readKeptRows(listed.data) : null;
          if (read !== null) {
            listedOnce.current = true;
            setRows(new Map(read.map((row) => [row.id, row])));
            rowsNow.current = new Map(read.map((row) => [row.id, row]));
          }
          return true;
        };
        let found: WorkflowFindV1 | null = null;
        try {
          const answer = await bridge.cli({ kind: 'workflowFind', workspace, words: said });
          if (ask !== asked.current) return;
          found = answer.status === 'ok' ? readFound(answer.data) : null;
        } catch {
          if (ask !== asked.current) return;
        }
        let near: string[] = [];
        if (found?.mode === 'meaning') near = nearest(found.findings, SUGGEST_NEAR);
        else if (found !== null) {
          // By words, past a high bar: there is no local model to say it by meaning (the owner, 2026-12-04).
          try {
            if (!listedOnce.current && !(await readRows())) return;
          } catch {
            // A list that can't be read offers no finding.
          }
          near = nearest(
            [...rowsNow.current.values()].map((row) => ({ id: row.id, near: wordsNear(said, plainOf(row.title)) })),
            WORDS_NEAR,
          );
        }
        try {
          // What the card shows, read when one of them is not in the rows the app has.
          if (near.some((id) => !rowsNow.current.has(id)) && !(await readRows())) return;
        } catch {
          // An event service that can't answer offers nothing of Discover's.
          if (ask === asked.current) near = [];
        }
        if (ask !== asked.current) return;
        setClose(near);
      })();
    }, SUGGEST_WAIT_MS);
    return () => clearTimeout(timer);
  }, [bridge, enough, trimmed, workspace]);

  const checkHave = useCallback(async (): Promise<HaveWorkflow | null> => {
    const have = haveNow.current.filter(({ workflow }) => !aside.current.has(workflow.id));
    const said = [...wordsNow.current].slice(0, FIND_WORDS_MOST).join('');
    if (have.length === 0 || said === '') return null;
    let found: WorkflowFindV1 | null = null;
    if (workspace !== null) {
      try {
        const answer = await bridge.cli({ kind: 'workflowFind', workspace, words: said });
        found = answer.status === 'ok' ? readFound(answer.data) : null;
      } catch {
        // No find to ask: by words.
      }
    }
    const ids =
      found?.mode === 'meaning'
        ? nearest(found.workflows, SUGGEST_NEAR)
        : nearest(
            have.map(({ workflow, text }) => ({ id: workflow.id, near: wordsNear(said, text) })),
            WORDS_NEAR,
          );
    return (
      ids
        .map((id) => have.find(({ workflow }) => workflow.id === id)?.workflow)
        .find((workflow): workflow is HaveWorkflow => workflow !== undefined) ?? null
    );
  }, [bridge, workspace]);

  const notThis = useCallback((id: string) => setHidden((before) => new Set([...before, id])), []);
  const notThisWorkflow = useCallback((id: string) => {
    aside.current = new Set([...aside.current, id]);
  }, []);
  const offered = !enough
    ? null
    : (close
        .filter((id) => !hidden.has(id))
        .map((id) => rows.get(id))
        .find((row): row is KeptFindingRowV1 => row !== undefined && row.made === null) ?? null);
  return { offered, notThis, checkHave, notThisWorkflow };
}
