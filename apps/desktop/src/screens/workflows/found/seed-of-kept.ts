/**
 * A kept finding as Describe it opens with it (kept findings design 2026-11-23 §9; hand-over design §5, §6): its words,
 * its place, What was seen when it is written, and its messages as the examples that become test cases — from the
 * finding's kept refs, so they are read again from the channel as the Discover pane's are. It carries the finding's id,
 * so the workflow's first save marks it made. No write-up request rides with it: the event service holds the basis.
 */
import { splitEnvelopes } from '../../../envelope.ts';
import type { KeptExampleV1, KeptFindingV1 } from '../../../ipc.ts';
import { slackParts } from '../../../messages/read.ts';
import type { TenantAccountV1 } from '../../../tenants.ts';
import {
  type DiscoverExampleV1,
  type DiscoverSeedV1,
  EXAMPLES_MOST,
  type WorkflowWriteupV1,
} from '../../../workflows/discover-writeup-types.ts';
import { AI_ACCOUNT_WORDS } from '../../tenant/ai-account-words.ts';
import { oneLine } from '../discover/discover-workflows-model.ts';

/** Discover's copy as What was seen shows it: plain, at most this many characters. */
const PREVIEW_MOST = 200;
/** An example's file names, at most. */
const FILES_MOST = 10;
/** A Gmail message's id, which `gmail read` reads again; a key made of a thread and a time is not one. */
const GMAIL_ID = /^[0-9A-Za-z_-]{1,128}$/;
/** A Slack person's id (`U…`, `W…`), as a case's sender is matched by. */
const SLACK_USER = /^[UW][A-Z0-9]{2,31}$/;
/** The spans a Discover run reads; a kept finding's is the least that holds its oldest message. */
const SPANS = [7, 30, 90] as const;
const LONGEST = 90;
const DAY_MS = 86_400_000;

/** An envelope's content, or the text as it came: plain. */
function plain(text: string): string {
  return splitEnvelopes(text)
    .map((part) => part.text)
    .join('');
}

/**
 * One kept message as an example to keep as a test case, or null: only one that answered something, whose message can
 * be read again by its id — a Gmail message id, or a Slack `<channel>/<ts>` — as the pane's `exampleOf` keeps them. The
 * account is named as the Discover pane names it, by the workspace's account of that id (`names`).
 */
function exampleOf(example: KeptExampleV1, id: string, names: ReadonlyMap<string, string>): DiscoverExampleV1 | null {
  if (example.answered === null) return null;
  const channel = example.channel === 'mail' ? 'gmail' : 'slack';
  const sourceId = example.ref.sourceId;
  const slack = channel === 'slack' ? slackParts(sourceId) : null;
  if (channel === 'slack' ? slack === null : !GMAIL_ID.test(sourceId)) return null;
  const user = example.ref.userId ?? '';
  const who = example.author === null ? '' : oneLine(example.author, 120);
  return {
    id,
    channel,
    account: example.account,
    accountName: names.get(example.account) ?? '',
    sourceId,
    at: example.at,
    who: who === '' ? null : who,
    userId: channel === 'slack' && SLACK_USER.test(user) ? user : null,
    channelId: slack?.channelId ?? null,
    where: oneLine(example.place, 120),
    preview: oneLine(example.answered, PREVIEW_MOST),
    files: example.ref.files
      .map(plain)
      .filter((file) => file.trim() !== '')
      .slice(0, FILES_MOST),
    acted: null,
    did: example.did === '' ? null : example.did,
  };
}

/** The least of Discover's spans that holds the finding's oldest message, else the longest. */
function spanOf(finding: KeptFindingV1, now: number): number {
  const times = [...finding.examples.map((each) => Date.parse(each.at)), Date.parse(finding.last ?? '')].filter(
    (ms) => !Number.isNaN(ms),
  );
  if (times.length === 0) return LONGEST;
  const days = Math.ceil((now - Math.min(...times)) / DAY_MS);
  return SPANS.find((span) => days <= span) ?? LONGEST;
}

/** Each account's name by its id, as the workspace lists them: what the Discover pane reads a message again by. */
export function accountNames(accounts: readonly Pick<TenantAccountV1, 'id' | 'name'>[]): Map<string, string> {
  return new Map(accounts.map((account) => [account.id, account.name]));
}

/**
 * The seed for Describe it from a kept finding (kept findings design §9): `findingId` its id, its examples from its kept
 * messages (newest first, at most `EXAMPLES_MOST`, each named by its account as the pane names it: pass the workspace's
 * `accounts`), What was seen as `writeup` gives it (or as it was kept), and no request.
 */
export function seedOfKept(
  finding: KeptFindingV1,
  writeup: WorkflowWriteupV1 | null,
  accounts: readonly Pick<TenantAccountV1, 'id' | 'name'>[] = [],
  now: number = Date.now(),
): DiscoverSeedV1 {
  const names = accountNames(accounts);
  const newest = [...finding.examples].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, EXAMPLES_MOST);
  const examples = newest.flatMap((example, index) => {
    const one = exampleOf(example, `i${index + 1}`, names);
    return one === null ? [] : [one];
  });
  return {
    title: finding.title,
    words: finding.words,
    place: finding.place,
    by: finding.provider === null ? '' : AI_ACCOUNT_WORDS[finding.provider].short,
    count: finding.count,
    span: spanOf(finding, now),
    last: finding.last,
    request: null,
    writeup: writeup ?? finding.writeup,
    writeupFailed: null,
    examples,
    acts: [],
    findingId: finding.id,
  };
}
