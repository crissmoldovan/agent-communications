import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { assertLoopbackSeal } from '../../../test/helpers/loopback-seal-preload.mjs';
import { watchMemory } from '../src/runtime/native-session-runner.ts';
import { shortTempDir } from './support/short-temp.ts';

assertLoopbackSeal();

/*
 * Claude Code's memory folder for a repository, watched around a turn (design 2026-11-21 §7.3; second security review,
 * M4). The folder is shared by every worktree of the repository, and the turn's own memory goes to a folder of its own,
 * so its one writer during a turn is the person's own Claude Code: Agent Comms names what changed and touches nothing.
 * A throwaway folder with made-up notes; no program runs.
 */

async function folder(): Promise<{ root: string; memory: string; close: () => Promise<void> }> {
  const root = await realpath(await shortTempDir('aev-nmem-'));
  const memory = join(root, 'projects', '-work-acme-site', 'memory');
  await mkdir(memory, { recursive: true });
  return { root, memory, close: () => rm(root, { recursive: true, force: true }) };
}

test('a change to the shared memory folder during a turn is named, and nothing is deleted or put back (M4)', async () => {
  const f = await folder();
  try {
    await writeFile(join(f.memory, 'notes.md'), 'kept\n');
    await writeFile(join(f.memory, 'old.md'), 'to go\n');
    await mkdir(join(f.memory, 'topics'));
    await writeFile(join(f.memory, 'topics', 'build.md'), 'make\n');
    const watch = await watchMemory(f.memory);
    // The person's own Claude Code, in another worktree of the repository, while the turn runs.
    await writeFile(join(f.memory, 'MEMORY.md'), 'the person wrote this\n');
    await writeFile(join(f.memory, 'notes.md'), 'kept, and more\n');
    await rm(join(f.memory, 'old.md'));
    await writeFile(join(f.memory, 'topics', 'build.md'), 'make all\n');
    assert.equal(await watch.changed(), true);
    assert.deepEqual(watch.names(), ['MEMORY.md', 'notes.md', 'old.md', 'topics/build.md']);
    // Exactly as the person left it: nothing removed, nothing restored.
    assert.deepEqual((await readdir(f.memory)).sort(), ['MEMORY.md', 'notes.md', 'topics']);
    assert.equal(await readFile(join(f.memory, 'MEMORY.md'), 'utf8'), 'the person wrote this\n');
    assert.equal(await readFile(join(f.memory, 'notes.md'), 'utf8'), 'kept, and more\n');
    assert.equal(await readFile(join(f.memory, 'topics', 'build.md'), 'utf8'), 'make all\n');
  } finally {
    await f.close();
  }
});

test('an unchanged memory folder names nothing; one made, or a link, is named without being followed (M4)', async () => {
  const f = await folder();
  try {
    await writeFile(join(f.memory, 'notes.md'), 'kept\n');
    const same = await watchMemory(f.memory);
    assert.equal(await same.changed(), false);
    assert.deepEqual(same.names(), []);
    // A folder that was not there before the turn and is after: what it holds is named.
    const absent = join(f.root, 'projects', '-work-acme-api', 'memory');
    const made = await watchMemory(absent);
    await mkdir(absent, { recursive: true });
    await writeFile(join(absent, 'MEMORY.md'), 'new\n');
    assert.equal(await made.changed(), true);
    assert.deepEqual(made.names(), ['MEMORY.md']);
    // A link is listed as a link, by its target's text: never followed, never read through.
    const outside = join(f.root, 'outside.md');
    await writeFile(outside, 'made up\n');
    const linked = await watchMemory(f.memory);
    await symlink(outside, join(f.memory, 'linked.md'));
    assert.equal(await linked.changed(), true);
    assert.deepEqual(linked.names(), ['linked.md']);
    assert.equal(await readFile(outside, 'utf8'), 'made up\n');
  } finally {
    await f.close();
  }
});
