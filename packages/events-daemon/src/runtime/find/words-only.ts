import type { FindHitV1, FindNote } from '../../domain/discover-findings.ts';
import type { FindDocument, FindEngine } from './types.ts';

/*
 * A find that matches words only (kept findings design 2026-11-23 §7, its words half): the stand-in the event service
 * composes until the find engine with meaning (`runtime/find/engine.ts`, plan Track S2) takes its place in the owner.
 * NFKC and lower case, split on anything not a letter or digit; a document matches when every query word is the start of
 * one of its words, ranked by how rare the words are (core's `ln((N − n + ½) / (n + ½))`, summed over the words each
 * starts); each group closest first, `near` null. It never asks a model.
 */

/** The words of a text: NFKC, lower case, split on anything not a letter or digit. */
export function findWords(text: string): string[] {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0);
}

/** Whether a document's words take every query word as the start of one. */
function hasEvery(query: readonly string[], words: readonly string[]): boolean {
  return query.every((wanted) => words.some((word) => word.startsWith(wanted)));
}

/** A find that ranks by words alone, saying `note` for why there is no meaning. */
export function wordsOnlyFindEngine(note: FindNote = 'no-model'): FindEngine {
  return {
    find: async (text, documents) => {
      const query = [...new Set(findWords(text))];
      if (query.length === 0) return { mode: 'words', note, workflows: [], findings: [] };
      const indexed = documents.map((document) => ({ document, words: findWords(document.text) }));
      const total = indexed.length;
      const weight = new Map(
        query.map((wanted) => {
          const n = indexed.filter(({ words }) => words.some((word) => word.startsWith(wanted))).length;
          return [wanted, Math.log((total - n + 0.5) / (n + 0.5))];
        }),
      );
      const scored = indexed
        .filter(({ words }) => hasEvery(query, words))
        // Each query word's rarity, as often as the document has a word it starts: every match has every query word.
        .map(({ document, words }) => ({
          document,
          score: query.reduce(
            (sum, wanted) => sum + (weight.get(wanted) ?? 0) * words.filter((word) => word.startsWith(wanted)).length,
            0,
          ),
        }))
        .sort((a, b) => b.score - a.score);
      const hits = (kind: FindDocument['kind']): FindHitV1[] =>
        scored
          .filter(({ document }) => document.kind === kind)
          .map(({ document }) => ({ id: document.id, near: null }));
      return { mode: 'words', note, workflows: hits('workflow'), findings: hits('finding') };
    },
  };
}
