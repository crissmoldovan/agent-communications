import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readdir, readlink, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize, posix, relative, resolve, sep } from 'node:path';
import {
  foldName,
  type GuardedName,
  inDenyList,
  NATIVE_EDIT_DENIED,
  NATIVE_READ_DENIED,
  outsideAscii,
} from '../domain/native-session.ts';

/*
 * A started session's worktree, walked before and after every turn (design 2026-11-21 §7.2), by Agent Comms itself and
 * never by a program of the repository's:
 *
 * - every entry, no link followed — a link is recorded as a link, with its target's text — and every file opened
 *   without following a link (`O_NOFOLLOW`), at most 50,000 entries (`FOLDER_TOO_LARGE` past that);
 * - names case-folded and in NFC (`foldName`), so `.GIT`, `Makefile` and `makefile`, or `CLAUDE.md` and `Claude.md`, or
 *   `conftest.py` and its look-alike with a long s, are one name: two that fold to one are one entry, both their hashes
 *   in it; and any name outside printable ASCII is guarded (M1);
 * - each file hashed with its executable bit, so a file made executable is a change too.
 *
 * The walk's two digests — every entry, and the guarded ones only — are kept in the session's record, content-free; the
 * list of what a turn changed or made is kept with its run: guarded files first, then those that run when a folder is
 * opened or built, then CI files, then the rest. The instruction files (§7.5) are listed from the same committed files:
 * each `CLAUDE.md` and `AGENTS.md` and what they `@import` inside the worktree; an import outside it is excluded. The
 * session reads none of them; the person's own sessions do.
 */

/** The most entries a worktree may hold for a session (§7.2). */
export const NATIVE_WALK_MAX_ENTRIES = 50_000;
/** Files up to this size are read whole; larger ones a piece at a time. */
const WHOLE_READ_BYTES = 8 * 1_048_576;
const PIECE_BYTES = 1_048_576;

/** One entry of a walk: where it is (as found), what it is, and its hash. */
export interface WalkEntry {
  readonly path: string;
  readonly kind: 'file' | 'link' | 'folder' | 'other';
  readonly digest: string;
}

/** A walk: its entries by folded path. */
export type WalkSnapshot = ReadonlyMap<string, WalkEntry>;

export type WalkResult = { readonly kind: 'walked'; readonly snapshot: WalkSnapshot } | { readonly kind: 'too-large' };

async function fileDigest(path: string): Promise<string> {
  const hash = createHash('sha256');
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const found = await handle.stat();
    hash.update(`${(found.mode & 0o111) === 0 ? '-' : 'x'}\0`);
    if (found.size <= WHOLE_READ_BYTES) hash.update(await handle.readFile());
    else {
      const piece = Buffer.alloc(PIECE_BYTES);
      for (let at = 0; ; ) {
        const { bytesRead } = await handle.read(piece, 0, PIECE_BYTES, at);
        if (bytesRead === 0) break;
        hash.update(piece.subarray(0, bytesRead));
        at += bytesRead;
      }
    }
  } finally {
    await handle.close();
  }
  return hash.digest('hex');
}

/** Walks `root` (a real folder) as the module's comment says. */
export async function walkWorktree(root: string, maxEntries: number = NATIVE_WALK_MAX_ENTRIES): Promise<WalkResult> {
  const entries = new Map<string, WalkEntry>();
  let count = 0;
  const add = (path: string, entry: WalkEntry) => {
    const key = path.split('/').map(foldName).join('/');
    const before = entries.get(key);
    // Two names that fold to one are one entry: both hashes in it, so a change to either is seen.
    entries.set(
      key,
      before === undefined
        ? entry
        : {
            path: before.path,
            kind: before.kind,
            digest: createHash('sha256').update(`${before.digest}\0${entry.digest}`).digest('hex'),
          },
    );
  };
  const walk = async (folder: string, shown: string): Promise<boolean> => {
    const names = (await readdir(folder)).sort();
    for (const name of names) {
      count += 1;
      if (count > maxEntries) return false;
      const path = join(folder, name);
      const at = shown === '' ? name : `${shown}/${name}`;
      const found = await lstat(path);
      if (found.isSymbolicLink()) {
        add(at, {
          path: at,
          kind: 'link',
          digest: createHash('sha256')
            .update(`l\0${await readlink(path)}`)
            .digest('hex'),
        });
      } else if (found.isDirectory()) {
        add(at, { path: at, kind: 'folder', digest: 'folder' });
        if (!(await walk(path, at))) return false;
      } else if (found.isFile()) {
        add(at, { path: at, kind: 'file', digest: await fileDigest(path) });
      } else add(at, { path: at, kind: 'other', digest: 'other' });
    }
    return true;
  };
  return (await walk(root, '')) ? { kind: 'walked', snapshot: entries } : { kind: 'too-large' };
}

/** Whether `path` is `root` or under it, both absolute. */
function within(path: string, root: string): boolean {
  const between = relative(root, path);
  return between === '' || (!between.startsWith(`..${sep}`) && between !== '..' && !isAbsolute(between));
}

/*
 * Links in a project (the owner's decision 7, 2026-11-28). The skills tool installs skills as links inside `.claude`:
 * full paths to the original checkout, or relative ones to `.agents/skills`, committed or not. Refusing every link
 * that leads outside, and every link below `.claude`, refused sessions in four of the owner's projects. So:
 *
 * - **A link inside a folder a session can never open is skipped** by the link check: inside one of the Read deny
 *   list's folders (`.claude`, `.git`), taken from that list and never from one of this file's, at any depth, by names
 *   all in printable ASCII (one outside it may be a look-alike the deny rule, which names letters, does not deny; M1).
 *   Nothing reads through such a link for a started session: Claude Code's Read rule denies the folder (live checks of
 *   2026-11-27, rows 11, 13 and 18: Read, Glob and the case variants), and so does its Edit rule; `--restricted`
 *   reads no settings file there, `--disable-slash-commands` loads no skill or command (row 24d, with project skills,
 *   commands and agents committed), and an agent loaded from one would stop the turn (`nativeInitAllowed`); and the file
 *   tools refuse a path that resolves through a link to outside the worktree anyway (row 10). The walk follows no link,
 *   so its digests hash the link's words, which are guarded there (`.claude` and `.git` are Edit-denied too).
 * - **What such a link leads to inside the worktree is guarded** (`walkGuardedFolders`): the person's own Claude Code,
 *   once the session is handed over or in the branch an Edit files session leaves, does read through it — a skill, a
 *   command, a settings file's hooks — so a turn that changes or makes a file behind one is a guarded change, which
 *   ends the session with the file named first. One that leads outside the worktree names nothing a session reaches.
 * - **The instruction-file links stay refused** (`claudeReadsThrough`, M5): a `.claude` folder that is a link, its
 *   `rules` folder or anything below it, and a `.md` directly in it. Claude Code reads instructions through them, and
 *   the approval lists and hashes instruction files, never what a link names.
 * - `.codex` is not skipped: it is in the Edit deny list only, so a session can open it. Nor is a folder laid out as a
 *   git folder (M2): the walk guards it, but a session can read it. A link in either is checked as any other.
 * - **Elsewhere, a link inside the worktree is refused only when what it leads to is a secret or agent configuration,
 *   or something that runs** (`refusedTarget`): a harmless name is what the deny rules, which match names, never see,
 *   and for those the walk's after-the-turn catch is not enough. A link to a plain file, even in an Edit-guarded folder
 *   (`CONTRIBUTING.md` to `.github/CONTRIBUTING.md`), is allowed: an edit through it changes the file it leads to,
 *   which the walk sees at its own path, and guards as that path is guarded.
 *
 * Two kinds of link outside those folders still refused two of the owner's projects after that, and the owner allowed
 * both (decision 7b, 2026-11-28):
 *
 * - **A link that leads nowhere is taken by its words, from its own folder** (`linkLeads`), as the system would follow
 *   it. Words that stay inside the worktree are checked as any other inside link (`refusedTarget`, what it may come to
 *   be unknown), and where they lead is guarded (`walkGuardedFolders`), read again at every walk: one project's
 *   `skills/<name>` to `../.agents/skills/<name>`, not committed, lead nowhere in a fresh worktree, and a turn that
 *   makes a skill there makes what the person's own tools load by that link. Words that leave it, full paths among
 *   them, are a link that leads outside, below.
 * - **A link that leads outside the worktree is allowed**, unless where it leads is a secret (`secretOutside`): the
 *   other project's two are full paths to a folder of its original checkout. A session's file tools refuse a path
 *   that resolves through a link to outside the worktree — Read, Grep, Glob and Write alike (live checks of
 *   2026-11-27, row 10) — so a session reaches nothing through one, and nothing here watches what is outside: the walk
 *   follows no link, hashes only the link's words, and a change out there is none of a turn's. The person's own
 *   tools, once a session is handed over, follow it to what is the person's anyway.
 */

/** The folders a session can never open: the Read deny list's folders, `.claude` and `.git` (decision 7). */
const NEVER_OPENED: readonly GuardedName[] = Object.freeze(NATIVE_READ_DENIED.filter((entry) => entry.folder));

/** Whether a worktree-relative path is inside one of them, at any depth: by its folded names, all printable ASCII. */
function insideNeverOpened(path: string): boolean {
  const names = path.split('/');
  return !names.some(outsideAscii) && inDenyList(names.map(foldName), NEVER_OPENED);
}

/**
 * The Edit deny list's names that neither run nor say what runs (decision 7): the instruction files, which a session
 * may read anyway and whose every change is guarded, and `.github`, apart from what GitHub runs (`githubRuns`). A link
 * may lead to these. Every other name of that list runs, or configures what runs — hooks, scripts, build and package
 * files, the editors' and agents' configuration, CI, git's own files — and a name added to it later is refused too.
 */
const PLAIN_EDIT_DENIED: ReadonlySet<string> = new Set(['CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', '.github']);
const RUNS_EDIT_DENIED: readonly GuardedName[] = Object.freeze(
  NATIVE_EDIT_DENIED.filter((entry) => !PLAIN_EDIT_DENIED.has(entry.pattern)),
);

/** The folders of `.github` that GitHub shows and never runs: its issue, pull request and discussion templates. */
const GITHUB_TEMPLATES: readonly string[] = Object.freeze([
  'issue_template',
  'pull_request_template',
  'discussion_template',
]);

/** What a link leads to, as far as can be told: a link that leads nowhere may come to be either. */
type TargetKind = 'file' | 'folder' | 'unknown';

/**
 * Whether a path inside a `.github` folder (its parts folded) is one GitHub may run, or one that cannot be told: all
 * but a file directly in it (`CONTRIBUTING.md`, `SECURITY.md`) or in one of its template folders, and a template folder
 * itself. Its workflows, its actions, every other folder in it and `.github` itself are refused.
 */
function githubRuns(parts: readonly string[], kind: TargetKind): boolean {
  const at = parts.indexOf('.github');
  if (at === -1) return false;
  const below = parts.slice(at + 1);
  const template = below.length > 0 && GITHUB_TEMPLATES.includes(below[0] as string);
  const depth = template ? below.length - 1 : below.length;
  return !((depth === 1 && kind === 'file') || (template && depth === 0 && kind === 'folder'));
}

/**
 * Whether a link may not lead to a worktree-relative path (second security review, L4, as decision 7 narrows it): a
 * name outside printable ASCII, which may be a look-alike of any of these (M1); a name of the Read deny list or a file
 * or folder below one of its folders (the secrets, `.claude`, `.git`); a name that runs or says what runs — the Edit
 * deny list's but the plain ones (`RUNS_EDIT_DENIED`), the files that run when a folder is opened or built, CI's, and
 * GitHub's own (`githubRuns`); or a path in a git folder or a hooks folder (`folders`). Each name as a file, and as a
 * folder whose every file is below it.
 */
function refusedTarget(path: string, folders: ReadonlySet<string>, kind: TargetKind): boolean {
  const names = path.split('/');
  if (names.some(outsideAscii)) return true;
  const parts = names.map(foldName);
  const asFolder = [...parts, '\0'];
  const named = (list: readonly GuardedName[]) => inDenyList(parts, list) || inDenyList(asFolder, list);
  return (
    named(NATIVE_READ_DENIED) ||
    named(RUNS_EDIT_DENIED) ||
    named(RUNS_ON_OPEN_NAMES) ||
    named(CI_NAMES) ||
    githubRuns(parts, kind) ||
    inGitFolder(asFolder, folders)
  );
}

/** A real path's kind, read without following a link. */
async function kindOf(path: string): Promise<TargetKind> {
  const found = await lstat(path).catch(() => null);
  return found?.isDirectory() === true ? 'folder' : found?.isFile() === true ? 'file' : 'unknown';
}

/**
 * What a link that leads outside may not lead to (decision 7b, and an addition to it): a secret by the Read deny list's
 * file and folder entries — `.env*`, `*.pem`, `*.key`, `id_*`, `credentials*`, `.npmrc`, `.mcp.json` and the rest of
 * that list, and anything below a `.claude` or a `.git` — and anything below a `.ssh`, which that list does not hold:
 * the keys of the home folder a link out may reach. Taken from that list, never copied, so a secret added to it is
 * refused here too. The Edit list's names are not here: what runs outside the worktree is the person's, and no turn
 * can change it.
 */
const OUTSIDE_SECRETS: readonly GuardedName[] = Object.freeze([
  ...NATIVE_READ_DENIED,
  Object.freeze({ pattern: '.ssh', folder: true }),
]);

/**
 * Whether a path outside the worktree (absolute, real or as a link's words) is a secret (`OUTSIDE_SECRETS`), by its
 * names folded as the walk folds them: the last as a file and as a folder, and every folder on the way to it, so a link
 * into `~/.claude` or a checkout's `.git` is one. Only names: what a folder holds is not read, and a link to a folder
 * that holds a secret, the home folder say, is not one.
 */
function secretOutside(path: string): boolean {
  const parts = path
    .split(sep)
    .filter((name) => name !== '')
    .map(foldName);
  return inDenyList(parts, OUTSIDE_SECRETS) || inDenyList([...parts, '\0'], OUTSIDE_SECRETS);
}

/**
 * Where a walked link leads (decision 7b): its real path (`realpath`, which reads no file), or for one that leads
 * nowhere its words taken from its own folder and normalised, a full path as it is, as the system would follow them.
 * Null when it cannot be read at all.
 */
async function linkLeads(
  root: string,
  path: string,
): Promise<{ readonly path: string; readonly nowhere: boolean } | null> {
  const at = join(root, ...path.split('/'));
  const resolved = await realpath(at).catch(() => null);
  if (resolved !== null) return { path: resolved, nowhere: false };
  const target = await readlink(at).catch(() => null);
  return target === null ? null : { path: resolve(dirname(at), target), nowhere: true };
}

/**
 * Whether a walked worktree holds a link that may not be (decision 7b), `REPO_LINK_DENIED`, or null. A link inside a
 * folder a session can never open is skipped (decision 7, above). Each other is taken where it leads (`linkLeads`):
 * inside the worktree, it is refused when that is a secret or something that runs (second security review, L4;
 * decision 7): a `.env` or a hook reached by a harmless name, which a rule matched by name never sees; outside it, only
 * when that is a secret (`secretOutside`). One that cannot be read is refused: nothing is taken unseen. `root` is a
 * real path; `guarded` the folders the walk guards besides its lists (`hooksFolders`), folded.
 *
 * A link that leads outside was refused by its own word, `REPO_LINK_OUTSIDE` (review M5), until decision 7b allowed
 * it. That word is no longer given: one out to a secret is a link to a file a session may not use, as one inside to a
 * secret is, so it is `REPO_LINK_DENIED` too. Sessions refused before keep their word.
 */
export async function linkOutside(
  root: string,
  snapshot: WalkSnapshot,
  guarded: readonly string[] = [],
): Promise<'REPO_LINK_DENIED' | null> {
  const folders = new Set([...gitFolders(snapshot), ...guarded]);
  for (const entry of snapshot.values()) {
    if (entry.kind !== 'link' || insideNeverOpened(entry.path)) continue;
    const leads = await linkLeads(root, entry.path);
    if (leads === null) return 'REPO_LINK_DENIED';
    if (!within(leads.path, root)) {
      if (secretOutside(leads.path)) return 'REPO_LINK_DENIED';
      continue;
    }
    const inside = relative(root, leads.path).split(sep).join(posix.sep);
    const kind = leads.nowhere ? 'unknown' : await kindOf(leads.path);
    if (inside !== '' && refusedTarget(inside, folders, kind)) return 'REPO_LINK_DENIED';
  }
  return null;
}

/**
 * The folders a walk guards besides its lists, for `walkDigests` and `changedFiles`: `hooks` (`hooksFolders`, L4);
 * where each link inside a folder a session never opens leads inside the worktree (decision 7, above), by its real
 * path, or for one that leads nowhere by its words; and where each other link that leads nowhere leads inside it, by
 * its words (decision 7b); folded, each once, sorted. A link that leads outside adds none, and nor does one elsewhere
 * that leads somewhere: what it leads to is judged by its own path. Read again at every walk: a link that led nowhere
 * may lead somewhere after a turn, and the caller guards what a turn made with what was guarded before it.
 */
export async function walkGuardedFolders(
  root: string,
  snapshot: WalkSnapshot,
  hooks: readonly string[] = [],
): Promise<readonly string[]> {
  const out = new Set(hooks);
  for (const entry of snapshot.values()) {
    if (entry.kind !== 'link') continue;
    const skipped = insideNeverOpened(entry.path);
    const leads = await linkLeads(root, entry.path);
    if (leads === null || (!skipped && !leads.nowhere)) continue;
    if (within(leads.path, root)) out.add(relative(root, leads.path).split(sep).map(foldName).join('/'));
  }
  return [...out].sort();
}

/**
 * The folders inside a worktree that git runs hooks from (second security review, L4), as `core.hooksPath` names them
 * at any scope but the git runner's own command line (which names `/dev/null`): read through the gated runner, never
 * a program of the repository's. A relative path is from the worktree's top, as git takes it; `~/` is the home. Each
 * inside the worktree is given by its path in it, `/`-separated and folded (`''` for the worktree itself), sorted; one
 * outside it is no folder a session reaches. Null when git's config cannot be read: the caller refuses.
 */
export async function hooksFolders(git: GitLike, worktree: string, home: string): Promise<readonly string[] | null> {
  const listed = await git.run(['config', '--list', '--show-scope', '-z'], worktree);
  if (listed.code !== 0) return null;
  const tokens = listed.stdout.split('\0');
  if (tokens.pop() !== '' || tokens.length % 2 !== 0) return null;
  const out = new Set<string>();
  for (let at = 0; at < tokens.length; at += 2) {
    const scope = tokens[at] as string;
    const entry = tokens[at + 1] as string;
    const newline = entry.indexOf('\n');
    if (scope === 'command' || newline === -1 || entry.slice(0, newline).toLowerCase() !== 'core.hookspath') continue;
    const value = entry.slice(newline + 1);
    if (value === '') continue;
    const path = value === '~' || value.startsWith('~/') ? join(home, value.slice(2)) : resolve(worktree, value);
    if (!within(path, worktree)) continue;
    out.add(relative(worktree, path).split(sep).map(foldName).join('/'));
  }
  return [...out].sort();
}

/** What a changed file is, for the order the person sees them in (§7.2). */
export type ChangedKind = 'guarded' | 'runs' | 'ci' | 'other';

/**
 * Files that run when a folder is opened or built. Those also guarded are listed with the guarded ones first; they are
 * here too so the group says what they are.
 */
export const NATIVE_RUNS_ON_OPEN: readonly string[] = Object.freeze([
  '.npmrc',
  '.yarnrc.yml',
  '.pnpmfile.cjs',
  'bunfig.toml',
  '.gitmodules',
  'pyproject.toml',
  'setup.py',
  'setup.cfg',
  'tox.ini',
  'noxfile.py',
  'cargo.toml',
  'build.gradle',
  'build.gradle.kts',
  'settings.gradle',
  'settings.gradle.kts',
  'pom.xml',
  'gemfile',
  'rakefile',
  'cmakelists.txt',
  'meson.build',
  'dockerfile',
  'docker-compose.yml',
  'compose.yml',
  'tsconfig.json',
  'deno.json',
  '.nvmrc',
  '.tool-versions',
  '*.code-workspace',
  '.editorconfig',
]);
const RUNS_FOLDERS: readonly string[] = Object.freeze(['.idea', '.devcontainer']);
/** CI files, besides the guarded ones. */
const CI: readonly string[] = Object.freeze(['.travis.yml', 'bitbucket-pipelines.yml', '.drone.yml', 'appveyor.yml']);
const CI_FOLDERS: readonly string[] = Object.freeze(['.buildkite', '.gitea', '.forgejo']);
const asNames = (names: readonly string[], folders: readonly string[]): readonly GuardedName[] =>
  Object.freeze([
    ...names.map((pattern) => ({ pattern, folder: false })),
    ...folders.map((pattern) => ({ pattern, folder: true })),
  ]);
/** The files and folders that run when a folder is opened or built (`changedKind`'s `runs`), as deny-list entries. */
const RUNS_ON_OPEN_NAMES: readonly GuardedName[] = asNames(NATIVE_RUNS_ON_OPEN, RUNS_FOLDERS);
/** CI's files and folders besides the guarded ones (`changedKind`'s `ci`), as deny-list entries. */
const CI_NAMES: readonly GuardedName[] = asNames(CI, CI_FOLDERS);

/**
 * The folders of a walk laid out as a git folder (second security review, M2), by their folded paths: a `HEAD` beside
 * `objects` and `refs`, or beside `commondir`, as git tells a repository's folder by its contents. git takes such a
 * folder, however ordinary its name, for a bare repository when the person runs git in it, and runs what its `config`
 * names (`core.fsmonitor`, say). Everything in one is guarded.
 */
export function gitFolders(snapshot: WalkSnapshot): ReadonlySet<string> {
  const out = new Set<string>();
  const folderLike = (entry: WalkEntry | undefined) => entry?.kind === 'folder' || entry?.kind === 'link';
  for (const [key, entry] of snapshot) {
    const parts = key.split('/');
    if (parts.at(-1) !== 'head' || entry.kind === 'folder') continue;
    const folder = parts.slice(0, -1).join('/');
    const at = (name: string) => snapshot.get(folder === '' ? name : `${folder}/${name}`);
    const common = at('commondir');
    if ((folderLike(at('objects')) && folderLike(at('refs'))) || (common !== undefined && common.kind !== 'folder'))
      out.add(folder);
  }
  return out;
}

/** Whether a path (its parts folded) is in one of the git folders, or is one. */
function inGitFolder(parts: readonly string[], folders: ReadonlySet<string>): boolean {
  if (folders.size === 0) return false;
  for (let length = 0; length <= parts.length; length += 1)
    if (folders.has(parts.slice(0, length).join('/'))) return true;
  return false;
}

/**
 * Which of the four a worktree-relative path is. Any path with a part outside printable ASCII is guarded (second
 * security review, M1): the walk folds the look-alikes it knows (`foldName`), but it cannot know how this Mac's disk,
 * git or every tool that opens a file by name folds each one, and Claude Code's deny rules name letters, not every
 * character a disk may take for one. In Edit files such a change hands the session to the person, the file named first.
 */
export function changedKind(path: string, git: ReadonlySet<string> = new Set()): ChangedKind {
  // By the name as found, before folding: one the fold maps into ASCII is still one another tool may not.
  if (path.split('/').some(outsideAscii)) return 'guarded';
  const parts = path.split('/').map(foldName);
  if (inDenyList(parts, NATIVE_EDIT_DENIED) || inGitFolder(parts, git)) return 'guarded';
  if (inDenyList(parts, RUNS_ON_OPEN_NAMES)) return 'runs';
  if (inDenyList(parts, CI_NAMES)) return 'ci';
  return 'other';
}

/** One file a turn changed, made or removed: its path and kind, content-free. */
export interface ChangedFile {
  readonly path: string;
  readonly change: 'made' | 'changed' | 'removed';
  readonly kind: ChangedKind;
}

const ORDER: Readonly<Record<ChangedKind, number>> = { guarded: 0, runs: 1, ci: 2, other: 3 };

/**
 * What changed between two walks, guarded first, then run-on-open, then CI, then the rest; each by its path. A git
 * folder in either walk guards what is in it (M2), and so does each of `guarded`, the folders git runs hooks from
 * (`hooksFolders`, L4).
 */
export function changedFiles(
  before: WalkSnapshot,
  after: WalkSnapshot,
  guarded: readonly string[] = [],
): readonly ChangedFile[] {
  const out: ChangedFile[] = [];
  const git = new Set([...gitFolders(before), ...gitFolders(after), ...guarded]);
  const kind = (path: string) => changedKind(path, git);
  for (const [key, entry] of after) {
    const was = before.get(key);
    if (entry.kind === 'folder' && was?.kind === 'folder') continue;
    if (was === undefined) {
      if (entry.kind !== 'folder') out.push({ path: entry.path, change: 'made', kind: kind(entry.path) });
    } else if (was.kind !== entry.kind || was.digest !== entry.digest)
      out.push({ path: entry.path, change: 'changed', kind: kind(entry.path) });
  }
  for (const [key, entry] of before)
    if (!after.has(key) && entry.kind !== 'folder')
      out.push({ path: entry.path, change: 'removed', kind: kind(entry.path) });
  return out.sort((left, right) => ORDER[left.kind] - ORDER[right.kind] || (left.path < right.path ? -1 : 1));
}

/**
 * A walk's two digests (§7.2): every entry, and the guarded entries only — with the git folders it holds (M2) and the
 * hooks folders git names (`guardedFolders`, L4). Content-free, kept in the record.
 */
export function walkDigests(
  snapshot: WalkSnapshot,
  guardedFolders: readonly string[] = [],
): { readonly all: string; readonly guarded: string } {
  const all = createHash('sha256');
  const guarded = createHash('sha256');
  const git = new Set([...gitFolders(snapshot), ...guardedFolders]);
  for (const key of [...snapshot.keys()].sort()) {
    const entry = snapshot.get(key) as WalkEntry;
    const line = `${key}\0${entry.kind}\0${entry.digest}\n`;
    all.update(line);
    if (changedKind(entry.path, git) === 'guarded') guarded.update(line);
  }
  return { all: all.digest('hex'), guarded: guarded.digest('hex') };
}

/*
 * Instruction files (§7.5). A started session reads none: under `--restricted` Claude Code loads no instruction file,
 * the worktree's own neither (live checks of 2026-11-27). The person's own later sessions in that checkout do read a
 * worktree's `CLAUDE.md` and `AGENTS.md` (and `CLAUDE.local.md`, `.claude/CLAUDE.md` and every `.md` at any depth below
 * `.claude/rules`), and whatever they `@import`, so these are still listed, hashed and approved, and a change refuses
 * the next turn. The list is made from committed files, given as a path list and a reader: at approval the project's
 * checkout at `HEAD` (through the git runner), before every turn the worktree itself.
 */

/**
 * Whether a worktree-relative path is one Claude Code reads instruction files through, as a link (review M5, as
 * decision 7 narrows it), by its folded names: a `.claude` folder itself, its `rules` folder or anything below that,
 * or a `.md` directly in it; and any path below a `.claude` with a name outside printable ASCII, which may be a
 * look-alike of these (M1). A link at one of these would bring in what no list names. Every other link below a
 * `.claude` — a skill, a command, an agent, a settings file — is no instruction file: a started session opens none of
 * them, the link check skips it, and the walk guards where it leads (`walkGuardedFolders`).
 */
function claudeReadsThrough(path: string): boolean {
  const names = path.split('/');
  const parts = names.map(foldName);
  for (let at = 0; at < parts.length; at += 1) {
    if (parts[at] !== '.claude') continue;
    const below = parts.slice(at + 1);
    if (names.slice(at + 1).some(outsideAscii)) return true;
    if (below.length === 0 || below[0] === 'rules' || (below.length === 1 && (below[0] as string).endsWith('.md')))
      return true;
  }
  return false;
}

const INSTRUCTION_FILE = (parts: readonly string[]): boolean => {
  const name = parts.at(-1) ?? '';
  if (name === 'claude.md' || name === 'agents.md' || name === 'claude.local.md') return true;
  if (!name.endsWith('.md')) return false;
  if (parts.length >= 2 && parts.at(-2) === '.claude') return true;
  // Every `.md` at any depth below `.claude/rules`, as Claude Code reads them.
  for (let at = 0; at + 2 < parts.length; at += 1)
    if (parts[at] === '.claude' && parts[at + 1] === 'rules') return true;
  return false;
};

/** How many `@import` hops Claude Code follows. */
const IMPORT_DEPTH = 5;
/** The most of an instruction file that is read for its imports. */
const INSTRUCTION_MAX_BYTES = 1_048_576;

/**
 * Every `@path` a file names, code included (second security review, L1): Claude Code passes over fenced blocks and code
 * spans as CommonMark reads them, and a line this list took for a fence that CommonMark does not — one indented four
 * spaces, or one whose info string holds a backtick — would hide an import it reads. Over-counting is safe: an import
 * that is not a file is listed as missing, and one outside the worktree is excluded. An `@` after a letter or a digit
 * (an address) is none; each path also counts without the punctuation that may end its sentence.
 */
export function importsOf(text: string): readonly string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(/(?:^|[^A-Za-z0-9_])@((?:[^\s\\]|\\ )+)/gu)) {
    const path = (match[1] ?? '').replaceAll('\\ ', ' ');
    if (path === '' || path.startsWith('@')) continue;
    found.add(path);
    const trimmed = path.replace(/[`'"()[\]{}<>.,;:!?]+$/u, '');
    if (trimmed !== '' && trimmed !== path) found.add(trimmed);
  }
  return [...found];
}

/** One instruction file: its path in the worktree and its hash. */
export interface InstructionFile {
  readonly path: string;
  readonly digest: string;
}

export interface InstructionList {
  /** Each file, by its worktree-relative path, sorted. */
  readonly files: readonly InstructionFile[];
  /** Imports that reach outside the worktree, as absolute paths (§7.3's excludes), sorted. */
  readonly importsOutside: readonly string[];
  /** Imports of a file inside it that is not one of its committed files: listed, never read. */
  readonly missing: readonly string[];
  /**
   * Instruction files and imports that are a link, or reached through one, and every link Claude Code reads instruction
   * files through at a `.claude` folder (`claudeReadsThrough`; review M5, decision 7), sorted: a session gets none while
   * any is (`INSTRUCTIONS_LINK`), since what a link names can change without its own bytes changing.
   */
  readonly links: readonly string[];
}

/**
 * The instruction files of a set of committed files (`paths`, worktree-relative, `/`-separated), read by `read`, with
 * what their imports reach. `root` is the folder they are under; `home` resolves `@~/…`.
 */
export async function instructionFiles(input: {
  readonly root: string;
  readonly home: string;
  readonly paths: readonly string[];
  readonly read: (path: string) => Promise<Buffer | null>;
  /** An imported file not among `paths`, looked up by its path (case-folded): its committed path, or null. */
  readonly find?: ((path: string) => Promise<string | null>) | undefined;
  /** Whether a committed path (`/`-separated) is a link; left out, none is. */
  readonly linkAt?: ((path: string) => boolean | Promise<boolean>) | undefined;
}): Promise<InstructionList> {
  const committed = new Map<string, string>();
  for (const path of input.paths) committed.set(path.split('/').map(foldName).join('/'), path);
  const files = new Map<string, InstructionFile>();
  const outside = new Set<string>();
  const missing = new Set<string>();
  const links = new Set<string>();
  /** A path that is a link, or under a folder that is one. */
  const throughLink = async (path: string): Promise<boolean> => {
    if (input.linkAt === undefined) return false;
    const parts = path.split('/');
    for (let length = 1; length <= parts.length; length += 1)
      if (await input.linkAt(parts.slice(0, length).join('/'))) return true;
    return false;
  };
  const visit = async (path: string, depth: number): Promise<void> => {
    const key = path.split('/').map(foldName).join('/');
    if (files.has(key)) return;
    if (await throughLink(path)) links.add(path);
    const bytes = await input.read(path);
    if (bytes === null) {
      missing.add(path);
      return;
    }
    files.set(key, { path, digest: createHash('sha256').update(bytes).digest('hex') });
    if (depth >= IMPORT_DEPTH) return;
    const text = bytes.subarray(0, INSTRUCTION_MAX_BYTES).toString('utf8');
    for (const target of importsOf(text)) {
      const absolute = target.startsWith('~/')
        ? join(input.home, target.slice(2))
        : isAbsolute(target)
          ? normalize(target)
          : join(input.root, dirname(path), target);
      const inside = relative(input.root, absolute);
      if (inside === '' || inside.startsWith('..') || isAbsolute(inside)) {
        outside.add(absolute);
        continue;
      }
      const shown = inside.split(sep).join(posix.sep);
      if (await throughLink(shown)) {
        links.add(shown);
        continue;
      }
      const found = committed.get(shown.split('/').map(foldName).join('/')) ?? (await input.find?.(shown)) ?? undefined;
      if (found === undefined) missing.add(shown);
      else await visit(found, depth + 1);
    }
  };
  for (const [key, path] of [...committed].sort(([left], [right]) => (left < right ? -1 : 1)))
    if (INSTRUCTION_FILE(key.split('/'))) await visit(path, 0);
  // A committed link Claude Code reads instruction files through, at a `.claude` folder, its rules or a `.md` in it,
  // wherever it leads (review M5, decision 7): a walk that follows no link never lists what is behind it.
  if (input.linkAt !== undefined)
    for (const path of input.paths) if (claudeReadsThrough(path) && (await input.linkAt(path))) links.add(path);
  return {
    files: [...files.values()].sort((left, right) => (left.path < right.path ? -1 : 1)),
    importsOutside: [...outside].sort(),
    missing: [...missing].sort(),
    links: [...links].sort(),
  };
}

/** What the git runner a committed-files read needs: `git` in a folder, never throwing for git's own failure. */
interface GitLike {
  run(args: readonly string[], cwd: string): Promise<{ code: number; stdout: string }>;
}

/** The instruction files' names, as a pathspec Claude Code's reading of a folder covers, case-folded. */
const INSTRUCTION_PATHSPECS: readonly string[] = Object.freeze([
  ':(icase,glob)**/CLAUDE.md',
  ':(icase,glob)**/AGENTS.md',
  ':(icase,glob)**/CLAUDE.local.md',
  ':(icase,glob)**/.claude/*.md',
  ':(icase,glob)**/.claude/rules/**/*.md',
]);
/**
 * Every `.claude`, and everything below one, case-folded: where a committed link may be one Claude Code reads
 * instruction files through (review M5; `claudeReadsThrough` tells which, decision 7).
 */
const CLAUDE_FOLDER_PATHSPECS: readonly string[] = Object.freeze([
  ':(icase,glob)**/.claude',
  ':(icase,glob)**/.claude/**',
]);

/**
 * The instruction files of a checkout's committed files at `HEAD` (§7.5), as the approval lists and records them: read
 * through the git runner (hooks off, every program key overridden), a link as `linkBytes` of its target, never from the
 * working tree. Hashed as a turn's walk hashes them, so the two digests are one when nothing changed.
 */
export async function committedInstructions(git: GitLike, checkout: string, home: string): Promise<InstructionList> {
  const listed = await git.run(['ls-files', '-s', '-z', '--', ...INSTRUCTION_PATHSPECS], checkout);
  const modes = new Map<string, string>();
  if (listed.code === 0)
    for (const entry of listed.stdout.split('\0')) {
      const match = /^([0-7]{6}) [0-9a-f]{40,64} \d\t(.+)$/u.exec(entry);
      if (match !== null) modes.set(match[2] as string, match[1] as string);
    }
  // The committed links at a `.claude` or below one (review M5), listed with the others so those Claude Code reads
  // instructions through are refused as the walk refuses them. A listing that cannot be read — too long to read whole,
  // say — is taken as one: nothing is approved unseen.
  const folders = await git.run(['ls-files', '-s', '-z', '--', ...CLAUDE_FOLDER_PATHSPECS], checkout);
  if (folders.code === 0)
    for (const entry of folders.stdout.split('\0')) {
      const match = /^120000 [0-9a-f]{40,64} \d\t(.+)$/u.exec(entry);
      if (match !== null) modes.set(match[1] as string, '120000');
    }
  const read = async (path: string): Promise<Buffer | null> => {
    const shown = await git.run(['show', `HEAD:${path}`], checkout);
    if (shown.code !== 0) return null;
    return modes.get(path) === '120000' ? linkBytes(shown.stdout) : Buffer.from(shown.stdout, 'utf8');
  };
  const find = async (path: string): Promise<string | null> => {
    const found = await git.run(['ls-files', '-s', '-z', '--', `:(icase,literal)${path}`], checkout);
    const entry = found.code === 0 ? found.stdout.split('\0').find((line) => line !== '') : undefined;
    const match = entry === undefined ? null : /^([0-7]{6}) [0-9a-f]{40,64} \d\t(.+)$/u.exec(entry);
    if (match === null) return null;
    modes.set(match[2] as string, match[1] as string);
    return match[2] as string;
  };
  // A committed link is a blob of mode 120000: an instruction file's own, or one a path to an import passes through.
  const linkAt = async (path: string): Promise<boolean> => {
    const known = modes.get(path);
    if (known !== undefined) return known === '120000';
    const found = await git.run(['ls-files', '-s', '-z', '--', `:(icase,literal)${path}`], checkout);
    // The path itself, never a file below a folder of that name.
    return (
      found.code === 0 &&
      found.stdout.split('\0').some((line) => {
        const match = /^120000 [0-9a-f]{40,64} \d\t(.+)$/u.exec(line);
        return match !== null && foldName(match[1] as string) === foldName(path);
      })
    );
  };
  const found = await instructionFiles({ root: checkout, home, paths: [...modes.keys()], read, find, linkAt });
  return folders.code === 0 ? found : { ...found, links: [...new Set([...found.links, '.claude'])].sort() };
}

/** The instruction list's digest: what the approval records and every turn compares (§7.5). */
export function instructionsDigest(list: InstructionList): string {
  const hash = createHash('sha256');
  for (const file of list.files) hash.update(`${foldName(file.path)}\0${file.digest}\n`);
  return hash.digest('hex');
}

/**
 * How a link is read for the instruction list, at approval (git's blob of mode 120000) and before a turn alike: its
 * target's text after a fixed word, so a committed `CLAUDE.md` that is a link is listed and hashed, and never followed.
 */
export function linkBytes(target: string): Buffer {
  return Buffer.from(`link:${target}`, 'utf8');
}

/**
 * The committed files of a walked worktree: its files' and links' paths, `/`-separated, and a reader that follows no
 * link — a link reads as `linkBytes` of its target.
 */
export function walkedFiles(
  root: string,
  snapshot: WalkSnapshot,
): {
  readonly paths: readonly string[];
  readonly read: (path: string) => Promise<Buffer | null>;
  readonly linkAt: (path: string) => boolean;
} {
  const kinds = new Map<string, WalkEntry['kind']>();
  const linked = new Set<string>();
  for (const entry of snapshot.values()) {
    if (entry.kind === 'file' || entry.kind === 'link') kinds.set(entry.path, entry.kind);
    if (entry.kind === 'link') linked.add(entry.path.split('/').map(foldName).join('/'));
  }
  return {
    paths: [...kinds.keys()],
    linkAt: (path) => linked.has(path.split('/').map(foldName).join('/')),
    read: async (path) => {
      const at = join(root, ...path.split('/'));
      try {
        if (kinds.get(path) === 'link') return linkBytes(await readlink(at));
        const handle = await open(at, constants.O_RDONLY | constants.O_NOFOLLOW);
        try {
          const found = await handle.stat();
          if (!found.isFile()) return null;
          return await handle.readFile();
        } finally {
          await handle.close();
        }
      } catch {
        return null;
      }
    },
  };
}
