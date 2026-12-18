/**
 * Discover projects (design 2026-11-18-discover-projects; board `projects-discover.html`), without React: core's
 * `activity folders` read field by field, its windows of a few days (§3, §6), the windows merged by folder, each folder
 * joined with projects through Add a project's own two reads (`project folder`, `project scan` rooted at it), and the
 * suggestions that leaves, each with the workspace and the name it proposes.
 *
 * Nothing here decides whether a folder may be a project for good: `project add` checks each one again, as Add a project's
 * does. What a sender wrote — a Slack conversation's name — stays in core's untrusted-content envelope as it came.
 */
import { splitEnvelopes } from '../../envelope.ts';
import type { ActivityFolderAccountV1, ActivityFoldersV1, ActivityFolderV1 } from '../../ipc.ts';
import { TENANT_PERSONAL, type TenantView, type TenantViewV1 } from '../../tenants.ts';
import type { ProjectFolderStateV1, ProjectScanResultV1, ProjectV1 } from '../../workflows/types.ts';
import { folderName } from '../tenant/folder-words.ts';
import { gitOfFolder } from './folder-git.ts';
import { projectIdOf } from './shared.tsx';

/** How many days one read covers (§6): a few, so the bar moves and Stop takes effect between reads. */
export const WINDOW_DAYS = 5;
/** What the record keeps unless the first answer says otherwise (§2). */
export const DEFAULT_KEPT_DAYS = 30;
export const DAY_MS = 24 * 60 * 60 * 1000;

// ── The answer, read ──────────────────────────────────────────────────────────────────────────────────────────

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((each): each is string => typeof each === 'string') : [];
const count = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : 0;

function accountOf(value: unknown): ActivityFolderAccountV1 | null {
  if (!isRecord(value)) return null;
  const id = text(value.id);
  if (id === null || id === '') return null;
  return {
    id,
    alias: text(value.alias),
    channel: text(value.channel) ?? '',
    tenant: text(value.tenant),
    messagesRead: count(value.messagesRead),
    wrote: count(value.wrote),
  };
}

function folderOf(value: unknown): ActivityFolderV1 | null {
  if (!isRecord(value)) return null;
  const folder = text(value.folder);
  const firstSeen = text(value.firstSeen);
  const lastSeen = text(value.lastSeen);
  // A whole path, as Add a project takes one: nothing else is joined with projects.
  if (folder === null || !folder.startsWith('/') || firstSeen === null || lastSeen === null) return null;
  return {
    folder,
    folderShown: text(value.folderShown) ?? folder,
    sessions: count(value.sessions),
    firstSeen,
    lastSeen,
    clients: strings(value.clients),
    accounts: Array.isArray(value.accounts) ? value.accounts.flatMap((each) => accountOf(each) ?? []) : [],
    conversations: strings(value.conversations),
    directMessages: count(value.directMessages),
    title: typeof value.title === 'string' && value.title !== '' ? value.title : null,
  };
}

/** `activity folders --json`, read: null when it is not that answer at all. */
export function readActivityFolders(value: unknown): ActivityFoldersV1 | null {
  if (!isRecord(value) || !Array.isArray(value.folders) || typeof value.recording !== 'boolean') return null;
  const left = isRecord(value.leftOut) ? value.leftOut : {};
  return {
    since: text(value.since) ?? '',
    until: text(value.until) ?? '',
    recording: value.recording,
    keptDays: count(value.keptDays),
    folders: value.folders.flatMap((each) => folderOf(each) ?? []),
    leftOut: {
      noFolder: count(left.noFolder),
      shared: count(left.shared),
      temporary: count(left.temporary),
      agentComms: count(left.agentComms),
      noClient: count(left.noClient),
    },
  };
}

// ── The windows (§3, §6) ──────────────────────────────────────────────────────────────────────────────────────

/**
 * The `index`th read, newest first: `WINDOW_DAYS` days ending where the one before began, never reaching past the days
 * the record keeps (`kept`, once the first answer said it). Instants in UTC, as Rust takes them.
 */
export function windowAt(now: number, index: number, kept: number | null): { since: string; until: string } {
  const until = now - index * WINDOW_DAYS * DAY_MS;
  const floor = kept === null ? Number.NEGATIVE_INFINITY : now - kept * DAY_MS;
  const since = Math.max(until - WINDOW_DAYS * DAY_MS, floor);
  return { since: new Date(since).toISOString(), until: new Date(until).toISOString() };
}

/** How many of the kept days `reads` reads have covered. */
export function daysCovered(reads: number, kept: number): number {
  return Math.min(reads * WINDOW_DAYS, kept);
}

// ── Merged by folder ─────────────────────────────────────────────────────────────────────────────────────────

/** Text out of its envelope, as plain words: what a name field holds, and what tells two reads of a name apart. */
export function plainWords(text: string): string {
  return splitEnvelopes(text)
    .map((part) => part.text)
    .join('')
    .trim();
}

/** A conversation's name out of its envelope: what tells two reads of it apart, as each answer's boundary differs. */
export function conversationKey(name: string): string {
  return plainWords(name);
}

function unionBy<T>(left: readonly T[], right: readonly T[], key: (item: T) => string): T[] {
  const seen = new Set(left.map(key));
  const out = [...left];
  for (const item of right) {
    const k = key(item);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(item);
  }
  return out;
}

/** Two accounts' counts, by id: added up, and the first alias and workspace that say one. */
function mergeAccounts(
  left: readonly ActivityFolderAccountV1[],
  right: readonly ActivityFolderAccountV1[],
): ActivityFolderAccountV1[] {
  const byId = new Map<string, ActivityFolderAccountV1>();
  for (const account of [...left, ...right]) {
    const had = byId.get(account.id);
    byId.set(
      account.id,
      had === undefined
        ? { ...account }
        : {
            ...had,
            alias: had.alias ?? account.alias,
            channel: had.channel === '' ? account.channel : had.channel,
            tenant: had.tenant ?? account.tenant,
            messagesRead: had.messagesRead + account.messagesRead,
            wrote: had.wrote + account.wrote,
          },
    );
  }
  return [...byId.values()];
}

const earlier = (a: string, b: string) => (Date.parse(b) < Date.parse(a) ? b : a);
const later = (a: string, b: string) => (Date.parse(b) > Date.parse(a) ? b : a);

/**
 * One folder's evidence from two windows (§6): sessions, messages read, writes and direct messages added up, the first
 * and last times widened, and clients, accounts (by id) and conversations (by name) put together. A message read in two
 * windows counts twice, as the design accepts. The title is the newer window's, `left` being read first (newest first),
 * else the older's.
 */
export function mergeFolder(left: ActivityFolderV1, right: ActivityFolderV1): ActivityFolderV1 {
  return {
    folder: left.folder,
    folderShown: left.folderShown,
    sessions: left.sessions + right.sessions,
    firstSeen: earlier(left.firstSeen, right.firstSeen),
    lastSeen: later(left.lastSeen, right.lastSeen),
    clients: unionBy(left.clients, right.clients, (each) => each),
    accounts: mergeAccounts(left.accounts, right.accounts),
    conversations: unionBy(left.conversations, right.conversations, conversationKey),
    directMessages: left.directMessages + right.directMessages,
    title: left.title ?? right.title,
  };
}

/** The folders read so far, with one window's added, by folder. */
export function mergeWindow(
  into: ReadonlyMap<string, ActivityFolderV1>,
  folders: readonly ActivityFolderV1[],
): Map<string, ActivityFolderV1> {
  const out = new Map(into);
  for (const folder of folders) {
    const had = out.get(folder.folder);
    out.set(folder.folder, had === undefined ? folder : mergeFolder(had, folder));
  }
  return out;
}

// ── Joined with projects (§3) ────────────────────────────────────────────────────────────────────────────────

/** How a folder the record names stands to the suggestion it went into. */
export type FoldedAs = 'checkout' | 'worktree' | 'inside' | 'folder';

/** Where a folder the record names leads: nowhere (its row drops), or a project's one folder. */
export type Resolution =
  | { readonly kind: 'drop' }
  | {
      readonly kind: 'target';
      /** The project's folder: the checkout it folds into, or the folder itself. */
      readonly folder: string;
      readonly repo: string | null;
      readonly folderKind: 'checkout' | 'worktree' | 'folder';
      /** A checkout's branch, which its worktrees start from. */
      readonly branch: string | null;
      /** Outside the folders a session may work in (owner decision 3): kept, marked Not allowed. */
      readonly outside: { readonly relayRoots: boolean } | null;
      readonly as: FoldedAs;
    };

export const DROP: Resolution = { kind: 'drop' };

/** The two reads Add a project makes of a folder: null where it couldn't be read, which drops the folder. */
export interface FolderReads {
  folderState(path: string, tenant: string): Promise<ProjectFolderStateV1 | null>;
  scan(path: string): Promise<ProjectScanResultV1 | null>;
}

/** What `project folder` says drops a row (§3): it is a project already, or can't be one. */
const DROPS: ReadonlySet<ProjectFolderStateV1['state']> = new Set([
  'in-project',
  'not-placed',
  'moved',
  'other-workspace',
  'not-allowed',
]);

/**
 * Whether a folder read again after it was allowed is now a suggestion inside the allowed folders — a checkout, a folder
 * inside one, or a plain folder — and so ticked (security review of §7). Outside still, a project's already, or one that
 * can't be: never ticked.
 */
export function nowSuggested(state: ProjectFolderStateV1): boolean {
  return state.state === 'checkout' || state.state === 'inside-checkout' || state.state === 'plain';
}

/** The checkout a folder folds into, read as any folder is: null where it drops. */
async function checkoutStanding(
  checkout: string,
  tenant: string,
  reads: FolderReads,
): Promise<{ outside: { relayRoots: boolean } | null } | null> {
  const state = await reads.folderState(checkout, tenant);
  if (state === null || DROPS.has(state.state)) return null;
  return { outside: state.state === 'outside-roots' ? { relayRoots: state.relayRoots } : null };
}

/** A folder git says is a repository's: the checkout itself, or a worktree folded into its checkout. */
async function fromGit(
  folder: string,
  hint: string | null,
  tenant: string,
  outside: { relayRoots: boolean } | null,
  reads: FolderReads,
): Promise<Resolution> {
  const scan = await reads.scan(folder);
  const git = scan === null ? null : gitOfFolder(scan, folder);
  const repo = git?.repo ?? hint;
  if (repo === null)
    return { kind: 'target', folder, repo: null, folderKind: 'folder', branch: null, outside, as: 'folder' };
  if (git?.kind === 'worktree' && scan !== null) {
    const checkout = scan.repos.find((entry) => entry.repo === repo)?.folders.find((each) => each.kind === 'checkout');
    if (checkout !== undefined && checkout.folder !== folder) {
      const standing = await checkoutStanding(checkout.folder, tenant, reads);
      if (standing === null) return DROP;
      return {
        kind: 'target',
        folder: checkout.folder,
        repo,
        folderKind: 'checkout',
        branch: checkout.defaultBranch,
        outside: standing.outside,
        as: 'worktree',
      };
    }
    return { kind: 'target', folder, repo, folderKind: 'worktree', branch: null, outside, as: 'worktree' };
  }
  return {
    kind: 'target',
    folder,
    repo,
    folderKind: 'checkout',
    branch: git?.branch ?? null,
    outside,
    as: 'checkout',
  };
}

/**
 * What one folder the record names comes to (§3): `project folder` asked of it in `tenant`. Already a project, one that
 * can't be, or gone from the disk: it drops. Outside the allowed folders: kept, marked Not allowed. A checkout, a folder
 * inside one or a plain folder: a suggestion. A worktree or a folder inside a checkout folds into that checkout, which is
 * read too.
 */
export async function resolveFolder(folder: string, tenant: string, reads: FolderReads): Promise<Resolution> {
  const state = await reads.folderState(folder, tenant);
  if (state === null || DROPS.has(state.state)) return DROP;
  switch (state.state) {
    case 'plain':
      return { kind: 'target', folder, repo: null, folderKind: 'folder', branch: null, outside: null, as: 'folder' };
    case 'checkout':
      return state.repo === null
        ? { kind: 'target', folder, repo: null, folderKind: 'folder', branch: null, outside: null, as: 'folder' }
        : fromGit(folder, state.repo, tenant, null, reads);
    case 'inside-checkout': {
      const standing = await checkoutStanding(state.checkout, tenant, reads);
      if (standing === null) return DROP;
      const scan = await reads.scan(state.checkout);
      const git = scan === null ? null : gitOfFolder(scan, state.checkout);
      return {
        kind: 'target',
        folder: state.checkout,
        repo: state.repo,
        folderKind: 'checkout',
        branch: git?.repo === state.repo ? git.branch : null,
        outside: standing.outside,
        as: 'inside',
      };
    }
    case 'outside-roots':
      return fromGit(folder, null, tenant, { relayRoots: state.relayRoots }, reads);
    default:
      return DROP;
  }
}

// ── The suggestions ──────────────────────────────────────────────────────────────────────────────────────────

/** One folder the record names, as a suggestion folded it in. */
export interface Folded {
  readonly folder: string;
  readonly folderShown: string;
  readonly as: FoldedAs;
}

/** One row of Discover: a project it proposes, from the folders that fold into it. */
export interface Suggestion {
  /** Its repository's, or its folder's: what a tick, a name and a workspace are kept by. */
  readonly key: string;
  readonly folder: string;
  readonly repo: string | null;
  readonly folderKind: 'checkout' | 'worktree' | 'folder';
  readonly branch: string | null;
  readonly outside: { readonly relayRoots: boolean } | null;
  /** The evidence of every folder folded in, merged. */
  readonly evidence: ActivityFolderV1;
  readonly folded: readonly Folded[];
  /**
   * Whether its folder is the person's home folder (§7.4): a project there is for grouping only (the owner, 2026-11-19),
   * never a folder to allow, and never sent to Claude Stream.
   */
  readonly home: boolean;
  /**
   * A name from its newest session's title (§7.6, security reviews of §7), for a row with no repository, the home
   * folder's too: the title cleaned (`cleanTitle`), offered on the row and never its name until the person takes it —
   * a project's name reaches a judge's prompt as it is; null where there is none.
   */
  readonly suggested: string | null;
  /** The name it proposes (§3, §7.6): the repository's, else the folder's last part, the home folder's being Home. */
  readonly name: string;
  /** The workspace it proposes (§3), or null where there is none to choose. */
  readonly workspace: string | null;
}

/** What the home folder's row is called when its session has no title (§7.6). */
export const HOME_NAME = 'Home';

/**
 * The name a row proposes (§3, §7.6): its repository's name; else the folder's last part, the home folder's being Home.
 * A session's title is only ever offered (`cleanTitle`), the home folder's too.
 */
export function proposedName(repo: string | null, folder: string, home = false): string {
  if (repo !== null) return repo.split('/').at(-1) ?? folderName(folder);
  return home ? HOME_NAME : folderName(folder);
}

/** The most characters a name taken from a session's title has (security review of §7). */
export const TITLE_NAME_MOST = 40;

/** Letters that show nothing: Hangul's fillers. */
const INVISIBLE_LETTERS = /[\u115F\u1160\u3164\uFFA0]/gu;

/**
 * A session's title (enveloped, §7.6) as a name a person may take (security review of §7): its plain words, with only
 * letters, digits, spaces and `-_.` kept — any other space a space, nothing invisible — spaces run together, trimmed, and
 * at most `TITLE_NAME_MOST` characters. Null where nothing is left.
 */
export function cleanTitle(title: string | null): string | null {
  if (title === null) return null;
  const kept = [...plainWords(title).replace(INVISIBLE_LETTERS, '').replace(/\s+/gu, ' ')]
    .filter((character) => /^[\p{L}\p{N} _.-]$/u.test(character))
    .join('')
    .replace(/ {2,}/gu, ' ')
    .trim();
  const cut = [...kept].slice(0, TITLE_NAME_MOST).join('').trim();
  return cut === '' ? null : cut;
}

/**
 * The workspace the person is in: the one in view, else the only one, else Personal where it is listed, else the
 * first. Null with no workspaces at all.
 */
export function workspaceHere(view: TenantView, tenants: readonly TenantViewV1[]): string | null {
  if (view.kind === 'one') return view.word;
  if (tenants.length === 1) return tenants[0]?.word ?? null;
  if (tenants.some((tenant) => tenant.word === TENANT_PERSONAL)) return TENANT_PERSONAL;
  return tenants[0]?.word ?? null;
}

/**
 * The workspace a row proposes (§3): the one with the most of its lines, by each account's workspace (the record's, else
 * the workspaces list's), counted by messages read and written, or by accounts where none was. A tie, or none, gives
 * `here`, the workspace the person is in.
 */
export function proposedWorkspace(
  accounts: readonly ActivityFolderAccountV1[],
  tenants: readonly TenantViewV1[],
  here: string | null,
): string | null {
  const listed = new Set(tenants.map((tenant) => tenant.word));
  const words = accounts.flatMap((account) => {
    const word =
      account.tenant ?? tenants.find((tenant) => tenant.accounts.some((each) => each.id === account.id))?.word ?? null;
    return word === null || !listed.has(word) ? [] : [{ word, lines: account.messagesRead + account.wrote }];
  });
  const anyLines = words.some((each) => each.lines > 0);
  const scores = new Map<string, number>();
  for (const each of words) scores.set(each.word, (scores.get(each.word) ?? 0) + (anyLines ? each.lines : 1));
  let best: string | null = null;
  let top = 0;
  let tied = false;
  for (const [word, score] of scores) {
    if (score > top) {
      best = word;
      top = score;
      tied = false;
    } else if (score === top) tied = true;
  }
  return best === null || tied ? here : best;
}

/** The newest first. */
const byLastSeen = (a: Suggestion, b: Suggestion) => Date.parse(b.evidence.lastSeen) - Date.parse(a.evidence.lastSeen);

/**
 * The rows Discover shows: each folder that resolved to a project's folder, folded with the others of its repository
 * (worktrees and folders inside a checkout into that checkout) or of its folder, newest first. A repository a project
 * already has drops: its folders are that project's. `leaveOut` holds the rows already added. `homeFolder` is the
 * person's home, whose row is marked and named Home where its session has no title (§7.4, §7.6).
 */
export function buildSuggestions({
  evidence,
  resolved,
  known,
  tenants,
  here,
  leaveOut = new Set(),
  homeFolder = null,
}: {
  evidence: ReadonlyMap<string, ActivityFolderV1>;
  resolved: ReadonlyMap<string, Resolution>;
  known: readonly ProjectV1[];
  tenants: readonly TenantViewV1[];
  here: string | null;
  leaveOut?: ReadonlySet<string>;
  homeFolder?: string | null;
}): Suggestion[] {
  const knownRepos = new Set(known.flatMap((project) => (project.repo === null ? [] : [project.repo])));
  const homeBase = homeFolder === null || homeFolder.length <= 1 ? homeFolder : homeFolder.replace(/\/+$/u, '');
  const groups = new Map<
    string,
    { target: Extract<Resolution, { kind: 'target' }>; evidence: ActivityFolderV1; folded: Folded[] }
  >();
  for (const [folder, found] of evidence) {
    const resolution = resolved.get(folder);
    if (resolution === undefined || resolution.kind === 'drop') continue;
    if (resolution.repo !== null && knownRepos.has(resolution.repo)) continue;
    // The home folder comes allowed (the event service says `plain` of it): one outside is never offered for allowing.
    if (homeBase !== null && resolution.folder === homeBase && resolution.outside !== null) continue;
    const key = resolution.repo === null ? `folder:${resolution.folder}` : `repo:${resolution.repo}`;
    if (leaveOut.has(key)) continue;
    const folded: Folded = { folder, folderShown: found.folderShown, as: resolution.as };
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, { target: resolution, evidence: { ...found, folder: resolution.folder }, folded: [folded] });
      continue;
    }
    group.evidence = mergeFolder(group.evidence, found);
    group.folded.push(folded);
    // The checkout itself, once one folded in, is the row's folder.
    if (resolution.as === 'checkout' && group.target.as !== 'checkout') group.target = resolution;
  }
  return [...groups.entries()]
    .map(([key, { target, evidence: merged, folded }]): Suggestion => {
      const home = homeBase !== null && target.folder === homeBase;
      const titled = target.repo === null ? cleanTitle(merged.title) : null;
      const name = proposedName(target.repo, target.folder, home);
      return {
        key,
        folder: target.folder,
        repo: target.repo,
        folderKind: target.folderKind,
        branch: target.branch,
        outside: target.outside,
        evidence: { ...merged, folder: target.folder },
        folded: [...folded].sort((a, b) => FOLD_ORDER[a.as] - FOLD_ORDER[b.as] || a.folder.localeCompare(b.folder)),
        home,
        suggested: titled === name ? null : titled,
        name,
        workspace: proposedWorkspace(merged.accounts, tenants, here),
      };
    })
    .sort(byLastSeen);
}

/** Folders in links of at most `most` each, in order (§7.3: one link names at most 20). */
export function inLinks(folders: readonly string[], most: number): string[][] {
  const out: string[][] = [];
  for (let at = 0; at < folders.length; at += most) out.push(folders.slice(at, at + most));
  return out;
}

const FOLD_ORDER: Readonly<Record<FoldedAs, number>> = { checkout: 0, folder: 1, worktree: 2, inside: 3 };

/** How many worktrees a row folded in: its folder line's "2 worktrees". */
export function worktreesOf(row: Suggestion): number {
  return row.folded.filter((each) => each.as === 'worktree').length;
}

/** A row's id from its name, and whether it can be used: a valid id no project has, nor an earlier ticked row. */
export function idProblems(
  rows: readonly { key: string; name: string; ticked: boolean }[],
  known: readonly ProjectV1[],
  isId: (id: string) => boolean,
): Map<string, 'wrong' | 'taken'> {
  const taken = new Set(known.map((project) => project.projectId));
  const out = new Map<string, 'wrong' | 'taken'>();
  for (const row of rows) {
    const id = projectIdOf(row.name.trim());
    if (row.name.trim() === '' || !isId(id)) out.set(row.key, 'wrong');
    else if (taken.has(id)) out.set(row.key, 'taken');
    if (row.ticked) taken.add(id);
  }
  return out;
}
