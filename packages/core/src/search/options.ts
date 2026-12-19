/**
 * The options only `search` reads. `--account`, `--since`, `--limit` and `--channel` are shared with others.
 *
 * In a module of its own, and re-exported from `command.ts`: core's CLI refuses them on every other command before it
 * runs one, and loads Search's code only for a search command. `--add`, `--remove`, `--hide` and `--show` are
 * `search aka`'s; `--why`, `--forget` and `--list` are `search apart`'s (discover people design, 2026-11-20).
 * `--forget-apart` is `search link`'s: join two people the person kept handles of apart, and forget those pairs.
 */
export const SEARCH_OPTIONS: readonly [
  'person',
  'until',
  'budget',
  'direction',
  'all',
  'confirm',
  'add',
  'remove',
  'hide',
  'show',
  'why',
  'forget',
  'list',
  'forget-apart',
] = Object.freeze([
  'person',
  'until',
  'budget',
  'direction',
  'all',
  'confirm',
  'add',
  'remove',
  'hide',
  'show',
  'why',
  'forget',
  'list',
  'forget-apart',
] as const);
