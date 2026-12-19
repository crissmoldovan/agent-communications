import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { askToStop, STOP_LOOK_MS, watchForStop } from '../src/stop-file.ts';
import { tempDir } from './helpers/temp.ts';

const posix = process.platform !== 'win32';

/** Whether `promise` settles within `ms`: its value, or `'waiting'`. */
async function within<T>(promise: Promise<T>, ms: number): Promise<T | 'waiting'> {
  let timer: NodeJS.Timeout | undefined;
  const waiting = new Promise<'waiting'>((settle) => {
    timer = setTimeout(() => settle('waiting'), ms);
  });
  try {
    return await Promise.race([promise, waiting]);
  } finally {
    clearTimeout(timer);
  }
}

test('askToStop writes an empty, private stop file, and a folder that is gone is no error', async () => {
  const root = tempDir();
  const stop = join(root, 'fl_x.stop');
  await askToStop(stop);
  assert.equal(readFileSync(stop, 'utf8'), '');
  if (posix) assert.equal(statSync(stop).mode & 0o777, 0o600);
  // Asked again: still there, still empty.
  await askToStop(stop);
  assert.equal(readFileSync(stop, 'utf8'), '');
  await askToStop(join(root, 'gone', 'fl_y.stop'));
  assert.equal(existsSync(join(root, 'gone')), false, 'nothing is made for a helper that has gone');
});

test('a watch is asked to stop once its stop file appears, within a look or two', async () => {
  const root = tempDir();
  const stopFile = join(root, 'fl_x.stop');
  const record = join(root, 'fl_x.json');
  writeFileSync(record, '{}');
  const watch = watchForStop({ stopFile, record, everyMs: 20 });
  try {
    assert.equal(await within(watch.asked, 100), 'waiting', 'nothing asked yet');
    assert.equal(watch.stopped(), false);
    writeFileSync(stopFile, '');
    assert.equal(await within(watch.asked, 500), 'stop-file');
    assert.equal(watch.stopped(), true);
  } finally {
    watch.close();
  }
});

test('a stop file already there is seen at the first look', async () => {
  const root = tempDir();
  const stopFile = join(root, 'fl_x.stop');
  writeFileSync(stopFile, '');
  const watch = watchForStop({ stopFile, everyMs: 20 });
  try {
    assert.equal(await within(watch.asked, 500), 'stop-file');
  } finally {
    watch.close();
  }
});

test('a watch is asked to stop once its record has gone, on two looks in a row', async () => {
  const root = tempDir();
  const stopFile = join(root, 'fl_x.stop');
  const record = join(root, 'fl_x.json');
  writeFileSync(record, '{}');
  const watch = watchForStop({ stopFile, record, everyMs: 20 });
  try {
    assert.equal(await within(watch.asked, 100), 'waiting');
    rmSync(record);
    assert.equal(await within(watch.asked, 500), 'record-gone');
  } finally {
    watch.close();
  }
});

test('a record missing at one look only, as one being replaced, is not taken for gone', async () => {
  const looks: boolean[] = [true, false, true, true, false, true, true];
  let at = 0;
  const watch = watchForStop({
    stopFile: '/nowhere/fl_x.stop',
    record: '/nowhere/fl_x.json',
    everyMs: 5,
    // The stop file is never there; the record is missing on two looks that are never in a row.
    exists: (path) => (path.endsWith('.json') ? (looks[Math.min(at++, looks.length - 1)] ?? true) : false),
  });
  try {
    assert.equal(await within(watch.asked, 200), 'waiting');
    assert.ok(at >= looks.length, 'every look was made');
  } finally {
    watch.close();
  }
});

test('a closed watch looks no more', async () => {
  const root = tempDir();
  const stopFile = join(root, 'fl_x.stop');
  const watch = watchForStop({ stopFile, everyMs: 20 });
  watch.close();
  writeFileSync(stopFile, '');
  assert.equal(await within(watch.asked, 150), 'waiting');
  assert.equal(watch.stopped(), false);
});

test('a watch never keeps its process alive', async () => {
  // A process with nothing but a watch ends on its own: the watch's timer is not what keeps a helper up.
  const script = `
    import { watchForStop } from ${JSON.stringify(new URL('../src/stop-file.ts', import.meta.url).href)};
    watchForStop({ stopFile: ${JSON.stringify(join(tempDir(), 'fl_x.stop'))}, everyMs: 20 });
  `;
  const child = spawn(
    process.execPath,
    ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', '--input-type=module', '--eval', script],
    { stdio: 'ignore' },
  );
  const exit = new Promise<number | null>((settle) => child.once('exit', (code) => settle(code)));
  assert.equal(await within(exit, 10_000), 0, 'the process ended by itself');
});

test('the look is short enough that a stop is seen well within a second', () => {
  assert.ok(STOP_LOOK_MS > 0 && STOP_LOOK_MS <= 250, `${STOP_LOOK_MS} ms`);
});
