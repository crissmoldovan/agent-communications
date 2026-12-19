/**
 * The words of what Discover kept (kept findings design 2026-11-23 §7, §8, §11; board `workflows-kept-findings.html`): the
 * Found by Discover group in Workflows' list, its rows and marks, find's words-only line, and a found one's page. Short,
 * as the screen-text design asks: what each is means is in the page's ⓘ.
 */
import type { FindNoteV1, KeptFindingRowV1, KeptMarkV1 } from '../../../ipc.ts';

const plural = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;

/** The local start of the day `ms` falls in. */
function dayStart(ms: number): number {
  const date = new Date(ms);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/** How long ago, as the board says it: "just now", "2 hours ago", "yesterday", "3 days ago", then "12 Nov". */
export function agoWords(at: string | null, now: number = Date.now()): string | null {
  if (at === null) return null;
  const ms = Date.parse(at);
  if (Number.isNaN(ms)) return null;
  const gone = Math.max(0, now - ms);
  if (gone < MINUTE_MS) return 'just now';
  if (gone < HOUR_MS) return plural(Math.floor(gone / MINUTE_MS), 'minute ago', 'minutes ago');
  const days = Math.round((dayStart(now) - dayStart(ms)) / DAY_MS);
  if (days <= 0) return plural(Math.floor(gone / HOUR_MS), 'hour ago', 'hours ago');
  if (days === 1) return 'yesterday';
  if (days < 14) return `${days} days ago`;
  return new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

/** A day as a found one's meta line says it: "today", "yesterday", "12 Nov". */
export function foundDay(at: string, now: number = Date.now()): string {
  const ms = Date.parse(at);
  if (Number.isNaN(ms)) return '';
  const days = Math.round((dayStart(now) - dayStart(ms)) / DAY_MS);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  return new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

export const FOUND_COPY = {
  group: 'Found by Discover',
  marks: { found: 'Found', again: 'Found again', new: 'New' },
  /** Where it came from, as a row's second line starts. */
  sources: { slack: 'Slack', mail: 'Mail', sessions: 'Past sessions' } satisfies Record<
    KeptFindingRowV1['source'],
    string
  >,
  times: (n: number) => plural(n, 'time', 'times'),
  /** A row's second line: "Mail · 7 times · last 3 days ago". */
  facts: (row: KeptFindingRowV1, now: number = Date.now()) => {
    const last = agoWords(row.last, now);
    return [FOUND_COPY.sources[row.source], FOUND_COPY.times(row.count), last === null ? null : `last ${last}`]
      .filter((part): part is string => part !== null)
      .join(' · ');
  },
  /** How often's first line on its page, the app's own: "7 times · last 3 days ago". */
  often: (count: number, last: string | null, now: number = Date.now()) => {
    const ago = agoWords(last, now);
    return ago === null ? FOUND_COPY.times(count) : `${FOUND_COPY.times(count)} · last ${ago}`;
  },
  /** When it was found, its page's meta line: "Found 12 Nov", "Found again today". */
  foundWhen: (row: Pick<KeptFindingRowV1, 'firstFoundAt' | 'foundAt'>, now: number = Date.now()) =>
    Date.parse(row.foundAt) > Date.parse(row.firstFoundAt)
      ? `Found again ${foundDay(row.foundAt, now)}`
      : `Found ${foundDay(row.firstFoundAt, now)}`,
  /** Nothing open beside the list, with only found ones in it. */
  chooseOne: 'Choose one',
  /** Find, without the local model (§7): one quiet line above the results, no button. */
  wordsOnly: {
    'not-running': 'Matched words only · the local model isn’t running',
    'no-model': 'Matched words only · no local model is set up',
    'not-local': 'Matched words only · the model isn’t on this Mac',
  } satisfies Record<FindNoteV1, string>,
  /** The find results' first group, over the workflows that matched. */
  workflows: 'Workflows',
  findLabel: 'Find workflows and found ones',
  noneMatch: (words: string) => `Nothing matches “${words}”.`,
  // A found one's page (§8, board `finding`).
  aboutThis: 'About this',
  info: [
    'Discover found it in your messages and wrote what was seen, as someone else’s words. It stays here until you make it a workflow.',
    'Not useful removes it. A later Discover may find it again.',
  ],
  make: 'Make it a workflow…',
  notUseful: 'Not useful',
  removed: 'Removed',
  undo: 'Undo',
  writing: 'Writing what was seen…',
  couldntWrite: 'Couldn’t write what was seen',
  tryAgain: 'Try again',
  examples: 'Examples',
  realMessages: (n: number) => plural(n, 'real message', 'real messages'),
  more: (n: number) => `${n} more`,
  showAll: (n: number) => `Show all ${n}`,
  gone: 'It isn’t there any more.',
  unreadable: 'It couldn’t be read.',
} as const;

/** A row's mark, where a workflow's status sits: Found, Found again or New. */
export function markWords(mark: KeptMarkV1): string {
  return mark === 'new' ? FOUND_COPY.marks.new : mark === 'again' ? FOUND_COPY.marks.again : FOUND_COPY.marks.found;
}
