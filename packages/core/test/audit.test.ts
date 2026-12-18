import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { AuditLog, type AuditRecord, recipientDomains } from '../src/audit.ts';
import { tempDir } from './helpers/temp.ts';

test('records land in a monthly owner-only JSONL file and read back newest last', async () => {
  const state = tempDir();
  const log = new AuditLog(state);
  await log.append({
    at: '2026-08-31T23:59:00.000Z',
    inboxId: 'ibx_WORKWORKWORKWORK',
    alias: 'work',
    operation: 'draft.create',
    outcome: 'ok',
  });
  await log.append({
    at: '2026-09-01T00:00:01.000Z',
    inboxId: 'ibx_HOMEHOMEHOMEHOME',
    alias: 'home',
    operation: 'modify',
    outcome: 'ok',
  });
  await log.append({
    at: '2026-09-02T10:00:00.000Z',
    inboxId: 'ibx_WORKWORKWORKWORK',
    alias: 'work',
    operation: 'send.execute',
    outcome: 'refused',
    reason: 'digest changed',
  });

  assert.deepEqual(readdirSync(join(state, 'audit')).sort(), ['2026-08.jsonl', '2026-09.jsonl']);
  if (process.platform !== 'win32') assert.equal(statSync(join(state, 'audit', '2026-09.jsonl')).mode & 0o777, 0o600);

  const all = await log.tail();
  assert.deepEqual(
    all.map((r) => r.operation),
    ['draft.create', 'modify', 'send.execute'],
  );
  const work = await log.tail({ inbox: 'work' });
  assert.deepEqual(
    work.map((r) => r.at),
    ['2026-08-31T23:59:00.000Z', '2026-09-02T10:00:00.000Z'],
  );
  const recent = await log.tail({ since: '2026-09-01T00:00:00.000Z' });
  assert.equal(recent.length, 2);
  assert.equal((await log.tail({ limit: 1 }))[0]?.operation, 'send.execute');
});

test('tail on a missing log is empty and a corrupt line is skipped', async () => {
  const state = tempDir();
  const log = new AuditLog(state);
  assert.deepEqual(await log.tail(), []);
  await log.append({ at: '2026-09-02T10:00:00.000Z', inboxId: 'ibx_AAAAAAAAAAAAAAAA', operation: 'x', outcome: 'ok' });
  const file = join(state, 'audit', '2026-09.jsonl');
  const { appendFileSync } = await import('node:fs');
  appendFileSync(file, 'not json\n');
  assert.equal((await log.tail()).length, 1);
  assert.ok(readFileSync(file, 'utf8').includes('not json'));
});

test('recipientDomains keeps only lower-cased unique domains', () => {
  assert.deepEqual(recipientDomains(['A@Example.COM', 'b@example.com', 'c@other.test', 'no-at-sign']), [
    'example.com',
    'other.test',
  ]);
  // What a written-out address leaves after its domain — the closing bracket, white space — is not part of it.
  assert.deepEqual(recipientDomains(['Jo <jo@Example.com> ', 'sam@other.test\t\n', 'ana@third.test>>']), [
    'example.com',
    'other.test',
    'third.test',
  ]);
});

test('recipientDomains reads an address with a long run of white space inside its domain in time', () => {
  /*
   * The trailing `>` and white space came off with `/[>\s]+$/`, which tried the run from each of its characters to
   * the end and failed at the last when something else ended the text: 10,000 tabs took more than a second on a loaded
   * Mac, and doubling them quadrupled it (code scanning, js/polynomial-redos). Read from the end, it takes
   * milliseconds; the bound is generous so a busy machine does not fail it.
   */
  const tabs = '\t'.repeat(40_000);
  const started = performance.now();
  assert.deepEqual(recipientDomains([`a@b${tabs}x`, `c@d.test${tabs}`]), [`b${tabs}x`, 'd.test']);
  const took = performance.now() - started;
  assert.ok(took < 2_000, `took ${Math.round(took)} ms`);
});

test('large id lists are condensed so lines stay small', async () => {
  const state = tempDir();
  const log = new AuditLog(state);
  const ids = Array.from({ length: 500 }, (_, i) => `m${i}`);
  const written = await log.append({
    inboxId: 'ibx_AAAAAAAAAAAAAAAA',
    operation: 'modify',
    outcome: 'ok',
    ids: { messageIds: ids },
  });
  const condensed = written.ids?.messageIds as { count: number; first: string[]; sha256: string };
  assert.equal(condensed.count, 500);
  assert.equal(condensed.first.length, 20);
  assert.match(condensed.sha256, /^[0-9a-f]{64}$/);
  assert.ok(JSON.stringify(written).length < 4096);
});

test('audit preserves a daemon execution surface separately from the client origin', async () => {
  const state = tempDir();
  const log = new AuditLog(state);
  const rows: AuditRecord[] = [
    {
      at: '2026-10-07T10:00:00.000Z',
      inboxId: '',
      operation: 'event.activation',
      outcome: 'ok',
      surface: 'cli',
      origin: 'cli',
    },
    {
      at: '2026-10-07T10:00:01.000Z',
      inboxId: '',
      operation: 'event.activation',
      outcome: 'ok',
      surface: 'mcp',
      origin: 'mcp',
    },
    {
      at: '2026-10-07T10:00:02.000Z',
      inboxId: '',
      operation: 'event.activation',
      outcome: 'ok',
      surface: 'app',
      origin: 'app',
    },
    {
      at: '2026-10-07T10:00:03.000Z',
      inboxId: '',
      operation: 'event.activation',
      outcome: 'ok',
      surface: 'daemon',
      origin: 'app',
    },
    {
      at: '2026-10-07T10:00:04.000Z',
      inboxId: '',
      operation: 'event.dispatch',
      outcome: 'ok',
      surface: 'daemon',
      origin: 'daemon',
    },
  ];
  for (const row of rows) await log.append(row);
  assert.deepEqual(await log.tail(), rows);
});
