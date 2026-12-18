// @vitest-environment node
/**
 * The app knows the event service's ITEM_NOT_PLACED and ITEM_NOT_FOUND refusals only by their messages, since the events
 * CLI prints no reason (`item-refusals.ts`). This holds the three messages `store/tenant-items.ts` writes to what the app
 * reads: a reworded one fails here, rather than reaching the person as the event service wrote it.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { plainItemRefusal } from '../item-refusals.ts';

const source = readFileSync(
  fileURLToPath(new URL('../../../../packages/events-daemon/src/store/tenant-items.ts', import.meta.url)),
  'utf8',
);

/** Each message the store throws with a reason of the two, as its template, with `${kind}` and `${id}` in it. */
function templates(): readonly { readonly reason: string; readonly text: string }[] {
  const found: { reason: string; text: string }[] = [];
  const thrown = /new CommsError\(\s*'[A-Z_]+',\s*`([^`]+)`,\s*\{\s*details:\s*\{\s*reason:\s*'(ITEM_NOT_[A-Z]+)'/g;
  for (const [, text, reason] of source.matchAll(thrown)) found.push({ reason: reason ?? '', text: text ?? '' });
  return found;
}

describe("the event service's item refusals, in the app's words", () => {
  it('reads all three of the store’s messages', () => {
    const all = templates();
    expect(all.map(({ reason }) => reason).sort()).toEqual(['ITEM_NOT_FOUND', 'ITEM_NOT_PLACED', 'ITEM_NOT_PLACED']);
    for (const { text } of all) expect(text).toMatch(/\$\{kind\}.*\$\{id\}/);
  });

  for (const kind of ['target', 'subscriber']) {
    it(`turns each into plain words for a ${kind}`, () => {
      for (const { reason, text } of templates()) {
        const message = text.replace(/\$\{kind\}/g, kind).replace(/\$\{id\}/g, 'hook');
        const words = plainItemRefusal(message);
        expect(words, `${reason}: ${message}`).not.toBe(message);
        expect(words).toContain('hook');
      }
    });
  }
});
