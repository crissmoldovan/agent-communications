import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fuse, RRF_K } from '@agentcomms/core';
import { createFindEngine, FIND_NEAR } from '../src/runtime/find/engine.ts';
import type { Embedder, EmbedderState, FindDocument } from '../src/runtime/find/types.ts';

/*
 * Find (kept findings design 2026-11-23 §7; plan Task S2.2): workflows and kept findings by words, and with a local model
 * by meaning, fused by reciprocal rank. The embedder here is a stand-in with fixed vectors: nothing is called.
 */

type Vector = readonly number[];

/** A unit vector at cosine `c` to QUERY. */
function at(c: number): Vector {
  return [c, Math.sqrt(1 - c * c), 0];
}
const QUERY: Vector = [1, 0, 0];
const UNRELATED: Vector = [0, 0, 1];

interface Call {
  readonly role: 'query' | 'document';
  readonly texts: readonly string[];
}

function fakeEmbedder(
  table: Readonly<Record<string, Vector>>,
  calls: Call[] = [],
  model = 'qwen3-embedding:0.6b',
): Embedder {
  return {
    model,
    async embed(texts, role) {
      calls.push({ role, texts: [...texts] });
      return texts.map((text) => Float32Array.from(role === 'query' ? QUERY : (table[text] ?? UNRELATED)));
    },
  };
}

function ready(embedder: Embedder): () => Promise<EmbedderState> {
  return async () => ({ kind: 'ready', embedder });
}

const wordsOnly: () => Promise<EmbedderState> = async () => ({ kind: 'words', note: 'no-model' });

function workflow(id: string, text: string, version = '1'): FindDocument {
  return { kind: 'workflow', id, version, text };
}

function finding(id: string, text: string, version = 'v1'): FindDocument {
  return { kind: 'finding', id, version, text };
}

function ids(hits: readonly { readonly id: string }[]): string[] {
  return hits.map((hit) => hit.id);
}

test('FIND_NEAR is the design’s 0.45', () => {
  assert.equal(FIND_NEAR, 0.45);
});

test('words: every query word must prefix a document word', async () => {
  const engine = createFindEngine({ embedderState: wordsOnly });
  const found = await engine.find('inv rec', [
    workflow('recruiter-invoices', 'Invoices from recruiters'),
    finding('fnd_0000000000000001', 'invoices'),
    finding('fnd_0000000000000002', 'Receipts, and the INVOICES they settle'),
  ]);
  assert.deepEqual(ids(found.workflows), ['recruiter-invoices']);
  assert.deepEqual(ids(found.findings), ['fnd_0000000000000002']);
  // A word inside another word is no prefix of it; NFKC folds the full-width letters first.
  const inside = await engine.find('voice', [finding('fnd_0000000000000003', 'invoices')]);
  assert.deepEqual(inside.findings, []);
  const wide = await engine.find('ＩＮＶ', [finding('fnd_0000000000000003', 'invoices')]);
  assert.deepEqual(ids(wide.findings), ['fnd_0000000000000003']);
});

test('words: rarer words rank first', async () => {
  const engine = createFindEngine({ embedderState: wordsOnly });
  // N = 4. `invoice` is in 3 of them, `reminders` in 2, and `invention`, `remittance` and `exports` in 1 each.
  const documents = [
    finding('fnd_000000000000000a', 'invoice reminders'),
    finding('fnd_000000000000000b', 'invention reminders'),
    finding('fnd_000000000000000c', 'invoice remittance'),
    finding('fnd_000000000000000d', 'invoice exports'),
  ];
  // One word: the document whose word it starts is rarest comes first; the rest keep their order.
  const one = await engine.find('inv', documents);
  assert.deepEqual(ids(one.findings), [
    'fnd_000000000000000b',
    'fnd_000000000000000a',
    'fnd_000000000000000c',
    'fnd_000000000000000d',
  ]);
  // Two words, summed: b and c each hold one rare word (ln(3.5/1.5) each), a holds none; d lacks a word starting `rem`.
  const two = await engine.find('inv rem', documents);
  assert.deepEqual(ids(two.findings), ['fnd_000000000000000b', 'fnd_000000000000000c', 'fnd_000000000000000a']);
});

test('meaning: a document at cosine ≥ 0.45 matches without a shared word; one at 0.44 does not', async () => {
  const engine = createFindEngine({
    embedderState: ready(fakeEmbedder({ 'Supplier bills': at(0.45), 'Team lunch': at(0.44) })),
  });
  const found = await engine.find('receipt', [
    finding('fnd_0000000000000010', 'Supplier bills'),
    finding('fnd_0000000000000011', 'Team lunch'),
  ]);
  assert.equal(found.mode, 'meaning');
  assert.equal(found.note, null);
  assert.deepEqual(found.findings, [{ id: 'fnd_0000000000000010', near: 0.45 }]);
});

test('results keep two groups, each closest first, near = cosine in meaning mode and null in words mode', async () => {
  const documents = [
    workflow('invoice-filing', 'invoice filing'),
    workflow('invoice-chasing', 'invoice chasing'),
    finding('fnd_0000000000000020', 'invoice from a supplier'),
    finding('fnd_0000000000000021', 'invoice for a client'),
  ];
  const meaning = createFindEngine({
    embedderState: ready(
      fakeEmbedder({
        'invoice filing': at(0.5),
        'invoice chasing': at(0.8),
        'invoice from a supplier': at(0.9),
        'invoice for a client': at(0.7),
      }),
    ),
  });
  const byMeaning = await meaning.find('invoice', documents);
  assert.equal(byMeaning.mode, 'meaning');
  assert.deepEqual(byMeaning.workflows, [
    { id: 'invoice-chasing', near: 0.8 },
    { id: 'invoice-filing', near: 0.5 },
  ]);
  assert.deepEqual(byMeaning.findings, [
    { id: 'fnd_0000000000000020', near: 0.9 },
    { id: 'fnd_0000000000000021', near: 0.7 },
  ]);
  const byWords = await createFindEngine({ embedderState: wordsOnly }).find('invoice', documents);
  assert.equal(byWords.mode, 'words');
  assert.deepEqual(byWords.workflows, [
    { id: 'invoice-filing', near: null },
    { id: 'invoice-chasing', near: null },
  ]);
  assert.deepEqual(byWords.findings, [
    { id: 'fnd_0000000000000020', near: null },
    { id: 'fnd_0000000000000021', near: null },
  ]);
});

test('fused by reciprocal rank, k = 60', async () => {
  // Words: a (1st), c (2nd). Meaning: b (1st, 0.9), a (2nd, 0.6); c is at 0.1, under the cut, so a words hit alone.
  const documents = [
    finding('fnd_00000000000000a0', 'invoice reminders'),
    finding('fnd_00000000000000b0', 'supplier bills'),
    finding('fnd_00000000000000c0', 'invoice exports'),
  ];
  const engine = createFindEngine({
    embedderState: ready(
      fakeEmbedder({ 'invoice reminders': at(0.6), 'supplier bills': at(0.9), 'invoice exports': at(0.1) }),
    ),
  });
  const found = await engine.find('invoice', documents);
  const expected = fuse([0, 2], [1, 0], new Map(), RRF_K).map((row) => documents[row.id]?.id);
  assert.deepEqual(expected, ['fnd_00000000000000a0', 'fnd_00000000000000b0', 'fnd_00000000000000c0']);
  assert.deepEqual(ids(found.findings), expected);
  assert.deepEqual(
    found.findings.map((hit) => hit.near),
    [0.6, 0.9, 0.1],
  );
});

test('vectors are reused until the document’s version or the model changes', async () => {
  const calls: Call[] = [];
  let embedder = fakeEmbedder({}, calls);
  const engine = createFindEngine({ embedderState: async () => ({ kind: 'ready', embedder }) });
  const documented = () => calls.filter((call) => call.role === 'document').map((call) => call.texts);
  const first = [workflow('invoice-filing', 'invoice filing', '3'), finding('fnd_0000000000000030', 'supplier bills')];
  await engine.find('invoice', first);
  await engine.find('bills', first);
  assert.deepEqual(documented(), [['invoice filing', 'supplier bills']], 'two finds, one batch');
  assert.equal(calls.filter((call) => call.role === 'query').length, 2, "each find's words are embedded");
  // A new version of one document: only it is embedded again.
  const changed = [
    workflow('invoice-filing', 'invoice filing, again', '4'),
    finding('fnd_0000000000000030', 'supplier bills'),
  ];
  await engine.find('invoice', changed);
  assert.deepEqual(documented().at(-1), ['invoice filing, again']);
  // Another model: every document again.
  embedder = fakeEmbedder({}, calls, 'bge-m3:latest');
  await engine.find('invoice', changed);
  assert.deepEqual(documented().at(-1), ['invoice filing, again', 'supplier bills']);
  assert.equal(documented().length, 3);
});

test('a hanging embedder falls back to words in time', async () => {
  const hanging: Embedder = { model: 'qwen3-embedding:0.6b', embed: () => new Promise(() => {}) };
  const engine = createFindEngine({ embedderState: ready(hanging) });
  const started = performance.now();
  const found = await engine.find('invoice', [finding('fnd_0000000000000040', 'invoice reminders')]);
  const took = performance.now() - started;
  assert.ok(took >= 4_900, `waited the default 5,000 ms, not less (${Math.round(took)} ms)`);
  assert.ok(took < 5_500, `answered within 5,000 ms + 500 (${Math.round(took)} ms)`);
  assert.equal(found.mode, 'words');
  assert.equal(found.note, 'not-running');
  assert.deepEqual(found.findings, [{ id: 'fnd_0000000000000040', near: null }]);
});

test('a state read or an embed that fails or hangs answers words, not-running', async () => {
  const documents = [finding('fnd_0000000000000050', 'invoice reminders')];
  const failing: Embedder = {
    model: 'qwen3-embedding:0.6b',
    embed: async () => {
      throw new Error('the server went away');
    },
  };
  const short: Embedder = { model: 'qwen3-embedding:0.6b', embed: async () => [] };
  for (const embedderState of [
    ready(failing),
    ready(short),
    async (): Promise<EmbedderState> => {
      throw new Error('could not read the model');
    },
    () => new Promise<EmbedderState>(() => {}),
  ]) {
    const found = await createFindEngine({ embedderState, embedTimeoutMs: 50 }).find('invoice', documents);
    assert.equal(found.mode, 'words');
    assert.equal(found.note, 'not-running');
    assert.deepEqual(ids(found.findings), ['fnd_0000000000000050']);
  }
});

test('a batch still being made when find answers is kept for the next find', async () => {
  const calls: Call[] = [];
  const quick = fakeEmbedder({ 'supplier bills': at(0.9) }, calls);
  const slow: Embedder = {
    model: quick.model,
    async embed(texts, role) {
      if (role === 'document') await delay(150);
      return quick.embed(texts, role);
    },
  };
  const engine = createFindEngine({ embedderState: ready(slow), embedTimeoutMs: 30 });
  const documents = [finding('fnd_0000000000000060', 'supplier bills')];
  const first = await engine.find('receipt', documents);
  assert.equal(first.note, 'not-running');
  await delay(300);
  const second = await engine.find('receipt', documents);
  assert.equal(second.mode, 'meaning');
  assert.deepEqual(second.findings, [{ id: 'fnd_0000000000000060', near: 0.9 }]);
  assert.equal(calls.filter((call) => call.role === 'document').length, 1);
});

test('words state passes its note through', async () => {
  const documents = [workflow('invoice-filing', 'invoice filing')];
  for (const note of ['no-model', 'not-local', 'not-running'] as const) {
    const found = await createFindEngine({ embedderState: async () => ({ kind: 'words', note }) }).find(
      'invoice',
      documents,
    );
    assert.deepEqual(found, { mode: 'words', note, workflows: [{ id: 'invoice-filing', near: null }], findings: [] });
  }
});

test('words with no letter or digit find nothing and ask no model', async () => {
  const calls: Call[] = [];
  let asked = 0;
  const engine = createFindEngine({
    embedderState: async () => {
      asked += 1;
      return { kind: 'ready', embedder: fakeEmbedder({}, calls) };
    },
  });
  const found = await engine.find(' — ', [workflow('invoice-filing', 'invoice filing')]);
  assert.deepEqual(found, { mode: 'words', note: null, workflows: [], findings: [] });
  assert.equal(asked, 0);
  assert.deepEqual(calls, []);
});
