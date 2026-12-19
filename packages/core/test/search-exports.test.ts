import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fuse, nearest, RRF_K, type SearchModelProfile, searchModelProfile } from '../src/index.ts';

/*
 * The event service's find (kept findings design 2026-11-23 §7) ranks workflows and kept findings as Search ranks
 * messages: by core's fusion and with the reviewed models' own query and document formats. So core exports them.
 */

test('core exports the ranking and model formats', () => {
  assert.equal(typeof fuse, 'function');
  assert.equal(typeof nearest, 'function');
  assert.equal(RRF_K, 60);
  const profile: SearchModelProfile | undefined = searchModelProfile('qwen3-embedding:0.6b');
  assert.ok(profile !== undefined);
  assert.equal(profile.dimensions, 512);
  assert.notEqual(profile.query('x'), profile.document(undefined, 'x'));
  // Off the reviewed list, and a cloud name, are no profile.
  assert.equal(searchModelProfile('nimble'), undefined);
  assert.equal(searchModelProfile('qwen3-embedding:0.6b-cloud'), undefined);
});
