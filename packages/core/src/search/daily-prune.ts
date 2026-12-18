import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Core } from '../core.ts';
import { writeFileAtomic } from '../fs.ts';
import { searchPaths } from './folder.ts';
import type { SearchDeps } from './indexer.ts';

/** The marker of the last day a core command pruned Search, beside the folder. */
const PRUNED_DAY_FILE = '.pruned-day';

/**
 * The day's prune (S10: the first core call each day prunes, as activity does): the first `agentcomms` command of the
 * day — never an MCP server, never a channel's read — deletes what Activity's days no longer keep, where there is an
 * index to prune. Best effort and bounded: a run that holds the index prunes anyway.
 *
 * Its own module, apart from the indexer, because every core command asks it first: whether there is an index, and
 * whether today's prune is done, is two looks at files, and only a prune that is due loads the indexer to do it.
 */
export async function dailySearchPrune(
  core: Pick<Core, 'config' | 'paths'>,
  deps: Pick<SearchDeps, 'now'> = {},
): Promise<void> {
  const paths = searchPaths(core.paths.stateDir);
  if (!(await exists(paths.database))) return;
  const today = new Date((deps.now ?? Date.now)()).toISOString().slice(0, 10);
  const marker = join(paths.dir, PRUNED_DAY_FILE);
  const said = await readFile(marker, 'utf8').catch(() => '');
  if (said.trim() === today) return;
  await writeFileAtomic(marker, `${today}\n`).catch(() => undefined);
  const { pruneSearchIndex } = await import('./indexer.ts');
  await pruneSearchIndex(core, deps, 1_000).catch(() => 0);
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
