import { fuse, nearest } from '@agentcomms/core';
import type { FindHitV1, FindNote, WorkflowFindResult } from '../../domain/discover-findings.ts';
import type { Embedder, EmbedderState, FindDocument, FindEngine } from './types.ts';

/*
 * Find (kept findings design 2026-11-23 §7): the list head's one search, over workflows and kept findings together, by
 * words and — with a local model — by meaning, fused by reciprocal rank as core Search fuses them.
 *
 * - **Words:** NFKC, lower case, split on anything not a letter or digit. A document matches when every word of the
 *   query starts one of its words. Each query word scores the rarity of the rarest document word it starts, as core
 *   Search weighs a word (`ln((N − n + ½) / (n + ½))`, never under a millionth); a document scores their sum. Since every
 *   query word must match, what tells two matches apart is how rare the words they matched are.
 * - **Meaning:** the query and the documents embedded by the local model in its own formats; a document is a meaning
 *   match at a cosine of at least `FIND_NEAR`, closest first by core's exact scan.
 * - **Vectors:** in memory only, keyed by document, version and model, made in one batch for those missing. A batch
 *   still being made when a find answers is not wasted: it is kept when it lands, and a find that needs it meanwhile
 *   waits on it rather than asking again.
 * - **In time:** the model's state, the query's vector and the documents' are given `embedTimeoutMs` together. Late, or
 *   failed, find answers by words with `not-running`: the list head never waits on a hanging model.
 *
 * Pure: no file, socket or clock but the deadline's timer. The documents and the embedder come from the caller.
 */

/** The least cosine at which a document is a meaning match (design §7; tuned on the owner's install). */
export const FIND_NEAR: number = 0.45;

/** How long the model may take to answer, state and vectors together, before find answers by words. */
export const FIND_EMBED_TIMEOUT_MS: number = 5_000;

/** The most vectors held: enough for every workspace's workflows and 500 kept findings, several times over. */
const MAX_VECTORS = 5_000;

type FindAnswer = Omit<WorkflowFindResult, 'kind'>;

/** A text's words: NFKC, lower case, runs of letters and digits. */
function wordsOf(text: string): string[] {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0);
}

/** A word's weight: how rare it is among the documents, as core Search's bm25 weighs it. */
function rarity(total: number, holding: number): number {
  const weight = Math.log((total - holding + 0.5) / (holding + 0.5));
  return weight > 0 ? weight : 1e-6;
}

/** The documents every query word matches, best first; equal scores keep the documents' order. */
function byWords(query: readonly string[], documents: readonly FindDocument[]): number[] {
  const held = documents.map((document) => new Set(wordsOf(document.text)));
  const holding = new Map<string, number>();
  for (const words of held) for (const word of words) holding.set(word, (holding.get(word) ?? 0) + 1);
  const scored: { readonly index: number; readonly score: number }[] = [];
  held.forEach((words, index) => {
    let score = 0;
    for (const term of query) {
      let best = -1;
      for (const word of words) {
        if (word.startsWith(term)) best = Math.max(best, rarity(documents.length, holding.get(word) ?? 1));
      }
      if (best < 0) return;
      score += best;
    }
    scored.push({ index, score });
  });
  return scored.sort((a, b) => b.score - a.score || a.index - b.index).map(({ index }) => index);
}

/** A copy scaled to length 1, or null when it has no length or holds something that is not a number. */
function unit(vector: Float32Array | undefined): Float32Array | null {
  if (vector === undefined) return null;
  let sum = 0;
  for (const value of vector) sum += value * value;
  const length = Math.sqrt(sum);
  if (!Number.isFinite(length) || length === 0) return null;
  return vector.map((value) => value / length);
}

function dot(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let index = 0; index < a.length; index += 1) sum += (a[index] ?? 0) * (b[index] ?? 0);
  return sum;
}

/** A cosine as the wire carries it: four places, so a float32 0.45 is 0.45 at the cut and on screen. */
function rounded(cosine: number): number {
  return Math.round(cosine * 10_000) / 10_000;
}

const LATE: unique symbol = Symbol('late');

/** `work`, or LATE once `ms` have passed. The timer never outlives the answer. */
async function within<T>(work: Promise<T>, ms: number): Promise<T | typeof LATE> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<typeof LATE>((resolve) => {
    timer = setTimeout(resolve, ms, LATE);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

function answer(
  documents: readonly FindDocument[],
  order: readonly number[],
  mode: FindAnswer['mode'],
  note: FindNote | null,
  near: readonly (number | null)[] = [],
): FindAnswer {
  const workflows: FindHitV1[] = [];
  const findings: FindHitV1[] = [];
  for (const index of order) {
    const document = documents[index];
    if (document === undefined) continue;
    (document.kind === 'workflow' ? workflows : findings).push({ id: document.id, near: near[index] ?? null });
  }
  return { mode, note, workflows, findings };
}

export function createFindEngine(options: {
  readonly embedderState: () => Promise<EmbedderState>;
  readonly embedTimeoutMs?: number;
}): FindEngine {
  const timeoutMs = options.embedTimeoutMs ?? FIND_EMBED_TIMEOUT_MS;
  /** Each vector by `kind|id|version|model`, with the document it is of. Oldest first, for the bound. */
  const vectors = new Map<string, { readonly document: string; readonly vector: Float32Array }>();
  /** Each document's newest key: a vector of its older version, or another model's, is dropped when a new one lands. */
  const latest = new Map<string, string>();
  /** Each key of a batch being made, to that batch. */
  const waiting = new Map<string, Promise<void>>();

  const keep = (document: string, key: string, made: Float32Array | undefined): void => {
    const vector = unit(made);
    if (vector === null) return;
    const older = latest.get(document);
    if (older !== undefined && older !== key) vectors.delete(older);
    latest.set(document, key);
    vectors.delete(key);
    vectors.set(key, { document, vector });
    for (const [oldest, held] of vectors) {
      if (vectors.size <= MAX_VECTORS) break;
      vectors.delete(oldest);
      if (latest.get(held.document) === oldest) latest.delete(held.document);
    }
  };

  const batch = (
    embedder: Embedder,
    entries: readonly { readonly document: string; readonly key: string; readonly text: string }[],
  ): Promise<void> => {
    const made = (async () => {
      const answered = await embedder.embed(
        entries.map((entry) => entry.text),
        'document',
      );
      if (answered.length !== entries.length) throw new Error('the model did not give one vector for each document');
      entries.forEach((entry, index) => {
        keep(entry.document, entry.key, answered[index]);
      });
    })();
    const settled: Promise<void> = made.finally(() => {
      for (const entry of entries) if (waiting.get(entry.key) === settled) waiting.delete(entry.key);
    });
    // A find that stopped waiting leaves no rejection unhandled; one still waiting sees it through its own await.
    settled.catch(() => undefined);
    for (const entry of entries) waiting.set(entry.key, settled);
    return settled;
  };

  /** Each document's vector, made in one batch for those neither held nor being made; null for an empty text. */
  const documentVectors = async (
    embedder: Embedder,
    documents: readonly FindDocument[],
  ): Promise<(Float32Array | null)[]> => {
    const keys = documents.map((document) => `${document.kind}|${document.id}|${document.version}|${embedder.model}`);
    const waits = new Set<Promise<void>>();
    const missing = new Map<string, { readonly document: string; readonly key: string; readonly text: string }>();
    documents.forEach((document, index) => {
      const key = keys[index] as string;
      if (vectors.has(key) || missing.has(key) || document.text.trim() === '') return;
      const pending = waiting.get(key);
      if (pending !== undefined) waits.add(pending);
      else missing.set(key, { document: `${document.kind}|${document.id}`, key, text: document.text });
    });
    if (missing.size > 0) waits.add(batch(embedder, [...missing.values()]));
    await Promise.all(waits);
    return keys.map((key) => vectors.get(key)?.vector ?? null);
  };

  /** The meaning side: the model's state, then the query's and the documents' vectors, at the same time. */
  const byMeaning = async (
    words: string,
    documents: readonly FindDocument[],
  ): Promise<
    | { readonly kind: 'words'; readonly note: FindNote }
    | { readonly kind: 'meaning'; readonly order: number[]; readonly near: (number | null)[] }
  > => {
    const state = await options.embedderState();
    if (state.kind === 'words') return state;
    const [asked, held] = await Promise.all([
      state.embedder.embed([words], 'query'),
      documentVectors(state.embedder, documents),
    ]);
    const query = unit(asked[0]);
    if (query === null || asked.length !== 1) throw new Error('the model gave no vector for the query');
    const near = held.map((vector) =>
      vector === null || vector.length !== query.length ? null : rounded(dot(query, vector)),
    );
    const rows = held.flatMap((vector, index) =>
      vector === null ? [] : [{ id: index, at: documents.length - index, vector }],
    );
    const order = nearest(query, rows, rows.length).filter((index) => (near[index] ?? -1) >= FIND_NEAR);
    return { kind: 'meaning', order, near };
  };

  return {
    async find(words, documents) {
      const query = [...new Set(wordsOf(words))];
      if (query.length === 0) return answer(documents, [], 'words', null);
      const matched = byWords(query, documents);
      let meaning: Awaited<ReturnType<typeof byMeaning>> | typeof LATE;
      try {
        meaning = await within(byMeaning(words, documents), timeoutMs);
      } catch {
        meaning = LATE;
      }
      if (meaning === LATE) return answer(documents, matched, 'words', 'not-running');
      if (meaning.kind === 'words') return answer(documents, matched, 'words', meaning.note);
      // Equal sums keep the documents' order: the earlier document is the "newer" to `fuse`.
      const order = new Map(documents.map((_, index) => [index, documents.length - index]));
      const fused = fuse(matched, meaning.order, order).map((row) => row.id);
      return answer(documents, fused, 'meaning', null, meaning.near);
    },
  };
}
