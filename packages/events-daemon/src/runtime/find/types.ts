import type { FindNote, WorkflowFindResult } from '../../domain/discover-findings.ts';

/*
 * The find engine's contract (kept findings design 2026-11-23 §7; plan Task 0): the engine ranks documents by words and,
 * with a local model, by meaning; the wire's side builds the documents and wires the engine in.
 */

/** One thing find can return: a workflow or a kept finding, with a version that changes when its text does. */
export interface FindDocument {
  readonly kind: 'workflow' | 'finding';
  readonly id: string;
  readonly version: string;
  readonly text: string;
}

/** The local model: its name, and vectors for texts formatted as a query or as documents. */
export interface Embedder {
  readonly model: string;
  embed(texts: readonly string[], role: 'query' | 'document'): Promise<Float32Array[]>;
}

/** A local model ready to embed, or words only and why. */
export type EmbedderState =
  | { readonly kind: 'ready'; readonly embedder: Embedder }
  | { readonly kind: 'words'; readonly note: FindNote };

export interface FindEngine {
  find(words: string, documents: readonly FindDocument[]): Promise<Omit<WorkflowFindResult, 'kind'>>;
}
