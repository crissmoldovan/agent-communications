import assert from 'node:assert/strict';
import { renameSync, writeFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { ConfigStore } from '../src/config.ts';
import { tempDir } from './helpers/temp.ts';

/**
 * Runs `swap` once, the moment the store reads the bytes of `path` — after it has looked at the file and before the
 * bytes arrive — whichever way it reads them: by the path, or through a file it opened. What a test does there is what
 * a write racing the read could do.
 */
function beforeBytesOf(t: TestContext, path: string, swap: () => void): { swapped: () => boolean } {
  let done = false;
  const once = (): void => {
    if (done) return;
    done = true;
    swap();
  };
  const readFile = fs.readFile;
  const open = fs.open;
  t.mock.method(fs, 'readFile', async (...args: Parameters<typeof readFile>) => {
    if (String(args[0]) === path) once();
    return readFile(...args);
  });
  t.mock.method(fs, 'open', async (...args: Parameters<typeof open>) => {
    const handle = await open(...args);
    if (String(args[0]) === path) {
      const read = handle.readFile.bind(handle);
      t.mock.method(handle, 'readFile', async (...rest: Parameters<typeof read>) => {
        once();
        return read(...rest);
      });
    }
    return handle;
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  return { swapped: () => done };
}

test('the config is read from the file the store looked at, so what it keeps is what that file held', async (t) => {
  /*
   * The store keeps the last config it read under what it saw of the file — which file, when written, how long — and
   * reads the file again only when that changes. It used to look at the file by its path and then read it by its path
   * again, so a write landing between the two left it keeping the new bytes under the old file's description. When
   * the old file was back — the same file, as a move puts it, or one that happens to look the same — it handed out
   * the new bytes for it (code scanning, js/file-system-race). Now the look and the read are of one opened file.
   */
  const directory = tempDir();
  await new ConfigStore(directory).update((config) => ({
    ...config,
    defaults: { ...config.defaults, timezone: 'Europe/Paris' },
  }));
  const path = join(directory, 'config.json');
  const aside = join(directory, 'config.json.aside');
  const written = JSON.parse(await fs.readFile(path, 'utf8')) as { defaults: Record<string, unknown> };
  const other = JSON.stringify({ ...written, defaults: { ...written.defaults, timezone: 'Europe/London' } });

  const store = new ConfigStore(directory);
  const race = beforeBytesOf(t, path, () => {
    renameSync(path, aside);
    writeFileSync(path, other);
  });
  const first = await store.load();
  t.mock.restoreAll();
  syncBuiltinESMExports();
  assert.equal(race.swapped(), true, 'the file was swapped between the look and the read');
  assert.equal(first.defaults.timezone, 'Europe/Paris', 'what was read is the file that was looked at');

  // The file it looked at, moved back: the same file, written when it was and as long as it was.
  renameSync(aside, path);
  assert.equal((await store.load()).defaults.timezone, 'Europe/Paris', 'the store hands out what that file holds');
});
