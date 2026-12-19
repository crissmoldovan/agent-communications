import { realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, normalize, posix, relative, sep, win32 } from 'node:path';
import { type AuditLog, CommsError, downloadsFolder, expandHome } from '@agentcomms/core';
import type { CanonicalFullRuleDocument } from '../domain/activation-documents.ts';
import {
  changeAtTerminal,
  personSetupApprover,
  personSetupSurface,
  testBuildElsewhere,
} from '../domain/judge-setup.ts';
import { EventDomainError } from '../domain/lifecycle.ts';
import { isSessionFolder, sessionTargetFiles } from '../domain/session-target.ts';
import type { EventDatabase } from '../store/database.ts';
import {
  claudeStreamOff,
  locateRelay,
  RelayClient,
  RelayError,
  type RelayInfoV1,
  type RelayLocation,
  readRelayToken,
  relayHomeCandidates,
} from './relay-client.ts';

/**
 * Settings → Integrations → "Agent sessions" (0.33.0 design §3.5): where the person's claude-stream relay is, and the
 * folders a session may work in and a file part may be read from. Setting them is the person's, from the app or their
 * terminal (`integration set agent-sessions`).
 *
 * Claude Stream has one switch (no Claude Stream for now, design 2026-11-19), and the event service runs with it off:
 * then nothing of the relay is read — its home, token, port, sessions or roots — every relay read is refused with
 * `CLAUDE_STREAM_OFF`, and the folders are the person's own list alone. With it on, as only a test turns it, the
 * relay's roots are read as before.
 */

/** Whether the event service uses Claude Stream's relay at all: `off` in this release (design 2026-11-19 §1). */
export type ClaudeStreamSwitch = 'off' | 'on';

export interface AgentSessionSettingsV1 {
  /** The relay's home the person gave, or null for the defaults: claude-stream's own, then the Pilot app's. */
  readonly relayHome: string | null;
  /** The relay's port the person gave, or null: the Pilot app's record beside the home, else 4318. */
  readonly relayPort: number | null;
  /** The folders a session may work in and a file part may be read from: the person's own list. */
  readonly allowedFolders: readonly string[];
}

/** `integration show agent-sessions` and `integration set`'s result: the settings, and what the relay said. */
export interface AgentSessionsIntegrationV1 {
  readonly integration: 'agent-sessions';
  readonly settings: AgentSessionSettingsV1;
  readonly relay: {
    readonly found: boolean;
    readonly home: string | null;
    readonly source: RelayLocation['source'] | null;
    readonly url: string | null;
    readonly ready: boolean;
    readonly version: string | null;
    readonly allowedRoots: readonly string[] | null;
    /**
     * The link that asks Claude Stream's app to add working folders, when the relay says one of the two apps' own
     * (`claude-stream-pilot://working-folders/add` or `claude-stream-dev://working-folders/add`); else null (discover
     * projects design §7.3). The app opens it from its Rust side; nothing here does.
     */
    readonly addFoldersLink: string | null;
    /**
     * `too-wide` when the relay says its roots but one of them confines nothing — `/`, the home folder, one that holds it,
     * or a link to one of those — so none of its roots is used, and only the person's folders are; else null.
     */
    readonly rootsIgnored: 'too-wide' | null;
    /** Why it could not be used, as a closed reason; null when it is ready. */
    readonly problem: string | null;
  };
  /** Items waiting for a busy session, across every relay session. */
  readonly waiting: number;
}

/**
 * `integration folders-ticket agent-sessions` (discover projects design §7.3): Claude Stream's own link to add working
 * folders, and a ticket its relay minted for one opening of it. The ticket is in this result alone: never in an error, a
 * log or an audit line. The app opens `<link>?ticket=…&folder=…` from its Rust side, and Claude Stream asks in its own
 * dialog; nothing here writes Claude Stream's settings.
 */
export interface AgentSessionsFoldersTicketV1 {
  readonly link: string;
  readonly ticket: string;
  readonly expiresAt: string;
}

const MAX_FOLDERS = 32;

/** A folder as the settings keep one: absolute, normal, not the root. */
export function isSettingsFolder(value: unknown): value is string {
  return isSessionFolder(value);
}

/**
 * A folder as a too-wide-root check reads it, in either style on any platform: a POSIX path, normal and without its
 * trailing `/`; or a Windows one — a drive letter, a `\\server\share`, or either behind the `\\?\` or `\\.\` prefix —
 * normal, without its trailing `\`, and lower-cased, since Windows compares paths without case. `root` when it is a
 * file system's root.
 */
function folderKey(path: string): { readonly key: string; readonly root: boolean } {
  let value = path;
  // `\\?\C:\…` and `\\.\C:\…` name `C:\…`; `\\?\UNC\server\share\…` names `\\server\share\…`.
  if (/^[\\/]{2}[?.][\\/]/u.test(value)) {
    value = value.slice(4);
    if (/^UNC[\\/]/iu.test(value)) value = `\\\\${value.slice(4)}`;
  }
  const windows = /^[a-z]:(?:[\\/]|$)/iu.test(value) || /^[\\/]{2}[^\\/]/u.test(value) || value.includes('\\');
  if (!windows) {
    const key = posix.normalize(value).replace(/\/+$/u, '') || '/';
    return { key, root: key === '/' };
  }
  const normal = win32.normalize(value).toLowerCase();
  const key = /^[a-z]:\\$/u.test(normal) ? normal : normal.replace(/\\+$/u, '');
  return {
    key,
    // A drive's root (`c:\`, or `c:` alone, which normalises to `c:.`), a share's (`\\server\share`), or the current
    // drive's (`\`).
    root: /^[a-z]:(?:\\|\.)?$/u.test(key) || /^\\\\[^\\]+\\[^\\]+$/u.test(key) || key === '' || key === '\\',
  };
}

/**
 * A root that confines nothing: a file system's root — `/`; a Windows drive's, `C:\`, or share's, `\\server\share`,
 * with or without the `\\?\` prefix — or the person's home folder itself, their user profile on Windows.
 */
export function isTooWideRoot(root: string, homeDirectory: string): boolean {
  return isFileSystemRoot(root) || isHomeFolder(root, homeDirectory);
}

/** A file system's root, in either style: `/`, a Windows drive's or a share's. Never allowed, never a root. */
export function isFileSystemRoot(path: string): boolean {
  return folderKey(path).root;
}

/** The person's home folder itself, in either style, compared as a too-wide-root check compares it. */
export function isHomeFolder(path: string, homeDirectory: string): boolean {
  return folderKey(path).key === folderKey(homeDirectory).key;
}

/** A folder above the home folder, that holds it: `/Users` for a Mac's `~`. It holds every person's, and is never allowed. */
export function holdsHomeFolder(path: string, homeDirectory: string): boolean {
  return !isHomeFolder(path, homeDirectory) && isInside(homeDirectory, path);
}

/**
 * A folder that confines nothing for a session, by its words: a file system's root, the home folder itself, or a folder
 * that holds the home folder (`/Users`), which holds every person's. Never a root, never one of the person's folders
 * (security review of 0.33.0, finding 4, and of discover projects §7, finding 4). Read real paths with it too.
 */
export function confinesNothing(path: string, homeDirectory: string): boolean {
  return isFileSystemRoot(path) || isHomeFolder(path, homeDirectory) || holdsHomeFolder(path, homeDirectory);
}

const realOrNull = (path: string): Promise<string | null> => realpath(path).catch(() => null);

/** Whether `path` is `folder` or inside it, comparing normal absolute paths segment by segment. */
export function isInside(path: string, folder: string): boolean {
  if (!isAbsolute(path) || !isAbsolute(folder)) return false;
  const between = relative(normalize(folder), normalize(path));
  return between === '' || (!between.startsWith(`..${sep}`) && between !== '..' && !isAbsolute(between));
}

/**
 * Whether a real path reaches a project's stored folder. One that is its own real path holds what is inside it, and is held
 * by what holds it. One that isn't there is taken at its words: an unplugged drive is not a folder given up. One that now
 * leads elsewhere has been moved, or swapped for a link: it holds nothing, so a link planted there can make no folder
 * anyone's, but the one real folder it leads to stays spoken for until the person says where the project is now.
 */
export function meetsStoredFolder(real: string, stored: string, storedReal: string | null): boolean {
  if (storedReal === null || storedReal === stored) return isInside(real, stored) || isInside(stored, real);
  return real === storedReal;
}

/**
 * The real path of `path`, or of where it would be if it does not exist yet: its nearest ancestor that does, resolved, with
 * the rest put back. For a folder a run makes later, whose real place is decided by the folders above it.
 */
export async function realOfWhereItWouldBe(
  path: string,
  realFolder: (path: string) => Promise<string | null>,
): Promise<string> {
  const rest: string[] = [];
  for (let at = path; ; at = dirname(at)) {
    const real = await realFolder(at);
    if (real !== null) return join(real, ...rest);
    if (dirname(at) === at) return path;
    rest.unshift(basename(at));
  }
}

export interface AgentSessionServiceOptions {
  readonly store: EventDatabase;
  /** The person's home folder, or how to find it: asked only when the relay or a root is looked at, never before. */
  readonly homeDirectory: string | (() => string);
  /**
   * Agent Comms' own configuration, state, secrets and data folders (security review of 0.33.0, finding 4): no file
   * part is read from them and no session works in them, whatever the roots say.
   */
  readonly deniedFolders?: readonly string[] | undefined;
  readonly audit?: Pick<AuditLog, 'append'> | undefined;
  readonly now?: (() => number) | undefined;
  /** Whether this event service's own state folder is a test profile's, the only one the test build may change. */
  readonly testProfile?: (() => boolean) | undefined;
  /**
   * The Downloads folder the person set (`defaults.downloadsDir`), read when asked, so a change counts at once: one of the
   * folders no session works in, as core's own downloads go there.
   */
  readonly configuredDownloads?: (() => Promise<string | undefined>) | undefined;
  /** The environment `CLAUDE_CONFIG_DIR`, `CODEX_HOME` and the Downloads folder are read from: the process's by default. */
  readonly environment?: NodeJS.ProcessEnv | undefined;
  /**
   * Claude Stream's switch (design 2026-11-19 §1). `on` when left out, so a test of the relay itself needs no seam; the
   * owner, the one production maker of this service, always says it, and says `off` unless a test's seam turns it on.
   */
  readonly claudeStream?: ClaudeStreamSwitch | undefined;
}

/** A ready client of the person's relay, with what it said about itself. */
export interface ReadyRelay {
  readonly client: RelayClient;
  readonly location: RelayLocation;
  readonly info: RelayInfoV1;
}

export class AgentSessionService {
  readonly #store: EventDatabase;
  readonly #home: () => string;
  #homeFound: string | undefined;
  #homeRealFound: Promise<string> | undefined;
  readonly #deniedFolders: readonly string[];
  readonly #audit: Pick<AuditLog, 'append'> | undefined;
  readonly #now: () => number;
  readonly #testProfile: () => boolean;
  readonly #configuredDownloads: () => Promise<string | undefined>;
  readonly #environment: NodeJS.ProcessEnv;
  readonly #claudeStream: ClaudeStreamSwitch;

  constructor(options: AgentSessionServiceOptions) {
    this.#store = options.store;
    const home = options.homeDirectory;
    this.#home = typeof home === 'string' ? () => home : home;
    this.#deniedFolders = options.deniedFolders ?? [];
    this.#audit = options.audit;
    this.#now = options.now ?? Date.now;
    this.#testProfile = options.testProfile ?? (() => false);
    this.#configuredDownloads = options.configuredDownloads ?? (async () => undefined);
    this.#environment = options.environment ?? process.env;
    this.#claudeStream = options.claudeStream ?? 'on';
  }

  /** Claude Stream's switch: `off`, and every relay read is refused, `CLAUDE_STREAM_OFF`, before it reads anything. */
  get claudeStream(): ClaudeStreamSwitch {
    return this.#claudeStream;
  }

  /** The home folder, found once, the first time something needs it. */
  #homeFolder(): string {
    this.#homeFound ??= this.#home();
    return this.#homeFound;
  }
  /** The person's home folder, found once: where `project scan` looks by default, `~/work` and `~/code` (0.36). */
  homeFolder(): string {
    return this.#homeFolder();
  }

  settings(): AgentSessionSettingsV1 {
    const row = this.#store.database
      .prepare('SELECT relay_home, relay_port, allowed_folders FROM agent_session_settings WHERE singleton = 1')
      .get() as { relay_home: string | null; relay_port: number | null; allowed_folders: string } | undefined;
    if (row === undefined) return { relayHome: null, relayPort: null, allowedFolders: [] };
    let folders: unknown;
    try {
      folders = JSON.parse(row.allowed_folders);
    } catch {
      folders = [];
    }
    // Never `/`, the home folder or one that holds it, as `settingsFrom` never adds them; where each really leads is read
    // where the folders are used (`#personFolders`).
    return {
      relayHome: row.relay_home,
      relayPort: row.relay_port,
      allowedFolders: Array.isArray(folders)
        ? folders.filter((folder) => isSettingsFolder(folder) && !confinesNothing(folder, this.#homeFolder()))
        : [],
    };
  }

  /** The home folder's real path, found once: what every root and folder is compared with, as they are real paths too. */
  homeReal(): Promise<string> {
    this.#homeRealFound ??= realOrNull(this.#homeFolder()).then((real) => real ?? this.#homeFolder());
    return this.#homeRealFound;
  }

  /**
   * Whether a folder confines nothing, by its words or by where it really leads: a link to the home folder, or to a folder
   * that holds it, confines no more than the home folder does (security review of discover projects §7, finding 4).
   */
  async #confinesNothing(path: string): Promise<boolean> {
    const home = this.#homeFolder();
    if (confinesNothing(path, home)) return true;
    const real = await realOfWhereItWouldBe(path, realOrNull);
    return confinesNothing(real, home) || confinesNothing(real, await this.homeReal());
  }

  /** The folders the person gave, each that still confines something where it really leads. */
  async #personFolders(): Promise<readonly string[]> {
    const folders: string[] = [];
    for (const folder of this.settings().allowedFolders)
      if (!(await this.#confinesNothing(folder))) folders.push(folder);
    return folders;
  }

  /**
   * A client of the person's relay, checked: found, its token safe to read, and its protocol and capabilities the ones
   * this release relies on. Refused with a `RelayError` naming why, otherwise — with `CLAUDE_STREAM_OFF` while the
   * switch is off, before its home, token or port is looked at.
   */
  async relay(): Promise<ReadyRelay> {
    if (this.#claudeStream === 'off') throw claudeStreamOff();
    const settings = this.settings();
    const location = await locateRelay(settings, this.#homeFolder());
    const token = await readRelayToken(location.home);
    const client = new RelayClient({ url: location.url, token });
    const info = await client.ready();
    return { client, location, info };
  }

  /**
   * The relay's allowed roots when Claude Stream is on and its relay is ready and says them (claude-stream's
   * `session-files`); null otherwise, and always while the switch is off. A relay with no root policy says `/`, and one
   * may name the home folder itself, or a folder that holds it, or a link to either: each confines nothing, so then the
   * relay's roots are not used at all, and only the folders the person added are (security review of 0.33.0, finding 4;
   * of discover projects §7, finding 4). Compared by words and by real path.
   */
  async relayAllowedRoots(ready?: ReadyRelay): Promise<readonly string[] | null> {
    if (this.#claudeStream === 'off') return null;
    let roots: readonly string[] | null;
    try {
      const relay = ready ?? (await this.relay());
      roots = await relay.client.allowedRoots();
    } catch (error) {
      if (error instanceof RelayError) return null;
      throw error;
    }
    return (await this.#confining(roots)).roots;
  }

  /** The relay's roots if every one confines something; else null, and whether that is because one did not. */
  async #confining(
    roots: readonly string[] | null,
  ): Promise<{ readonly roots: readonly string[] | null; readonly ignored: boolean }> {
    if (roots === null) return { roots: null, ignored: false };
    for (const root of roots) if (await this.#confinesNothing(root)) return { roots: null, ignored: true };
    return { roots, ignored: false };
  }

  /** Agent Comms' own folders, never read and never worked in. */
  deniedFolders(): readonly string[] {
    return this.#deniedFolders;
  }

  /**
   * The folders a session may work in: the folders the person gave in the settings. Only while Claude Stream is on, as
   * a test turns it, do the relay's allowed roots take their place when it says them — the relay itself checks a new
   * session's folder too.
   */
  async sessionRoots(ready?: ReadyRelay): Promise<readonly string[]> {
    return (await this.relayAllowedRoots(ready)) ?? (await this.#personFolders());
  }

  /** The folders a file part may be read from: the folders the person added, and the relay's roots while it is on. */
  async fileRoots(ready?: ReadyRelay): Promise<readonly string[]> {
    return [...new Set([...((await this.relayAllowedRoots(ready)) ?? []), ...(await this.#personFolders())])];
  }

  /**
   * Why no session may work in `folder`, or null: it is the home folder itself, or is inside or holds one of the folders
   * kept from sessions (`keptOutFolders`) — by its words and by where it really leads (security review of discover
   * projects §7, finding 3). Asked at activation and again at the point of use, so a session is never started in, or
   * delivered to, such a folder.
   */
  async sessionFolderProblem(folder: string): Promise<'home' | 'agent-comms' | null> {
    const home = this.#homeFolder();
    const meets = (path: string, kept: readonly string[]): boolean =>
      kept.some((own) => isInside(path, own) || isInside(own, path));
    if (isHomeFolder(folder, home)) return 'home';
    const kept = await this.keptOutFolders();
    if (meets(folder, kept)) return 'agent-comms';
    const real = await realOfWhereItWouldBe(folder, realOrNull);
    if (isHomeFolder(real, home) || isHomeFolder(real, await this.homeReal())) return 'home';
    const keptReal = await Promise.all(kept.map((own) => realOfWhereItWouldBe(own, realOrNull)));
    if (meets(real, keptReal)) return 'agent-comms';
    return null;
  }

  /**
   * The folders no session works in and a project at the home folder never holds (security review of discover projects
   * §7, findings 1 and 3, matched to core): Agent Comms' own; the Downloads folder core saves to — the person's own, the
   * one they set, and core's `downloadsDir`; the folders `claude` and `codex` keep their settings and sessions in, at
   * `~/.claude` and `~/.codex` and wherever `CLAUDE_CONFIG_DIR` and `CODEX_HOME` say; and wherever the relay's home is or
   * would be. Read when asked, so a setting changed since counts at once.
   */
  async keptOutFolders(): Promise<readonly string[]> {
    const home = this.#homeFolder();
    const env = this.#environment;
    const settings = this.settings();
    let relayHomes: readonly string[] = [];
    try {
      relayHomes = relayHomeCandidates(settings, home).map((candidate) => candidate.home);
    } catch {
      // Under test with the account's real home, the defaults are not looked for: the setting alone, if there is one.
      relayHomes = settings.relayHome === null ? [] : [settings.relayHome];
    }
    const configured = await this.#configuredDownloads().catch(() => undefined);
    const absolute = (path: string | undefined): readonly string[] =>
      path !== undefined && path.length > 0 && isAbsolute(expandHome(path, home)) ? [expandHome(path, home)] : [];
    const listed = [
      ...new Set([
        ...this.#deniedFolders,
        // The XDG folders are read from the environment's own home only, never another's settings for a home given here.
        downloadsFolder({
          ...env,
          HOME: home,
          USERPROFILE: home,
          ...(env.HOME === home ? {} : { XDG_CONFIG_HOME: join(home, '.config'), XDG_DOWNLOAD_DIR: '' }),
        }),
        ...absolute(configured),
        join(home, '.claude'),
        ...absolute(env.CLAUDE_CONFIG_DIR),
        join(home, '.codex'),
        ...absolute(env.CODEX_HOME),
        ...relayHomes,
      ]),
    ];
    // One setting that names `/`, the home folder or a folder above it (a `defaults.downloadsDir` of `~`, say) would keep
    // sessions out of everything: such an entry is dropped, by its words or where it leads (review of 03543e7ba, 5).
    const kept: string[] = [];
    for (const folder of listed) if (!(await this.#confinesNothing(folder))) kept.push(folder);
    return kept;
  }

  /** What a project at the home folder never holds: the folders kept from sessions (`keptOutFolders`). */
  unheldFolders(): Promise<readonly string[]> {
    return this.keptOutFolders();
  }

  /**
   * The activation check (§3.5): a session target's folder is inside the folders a session may work in, and each file
   * it reads is under a folder it may be read from. Refused naming the folder or the file.
   */
  async assertActivation(rule: CanonicalFullRuleDocument): Promise<void> {
    const targets = rule.targets.filter((target) => target.kind === 'session');
    if (targets.length === 0) return;
    let ready: ReadyRelay | undefined;
    try {
      // Off, nothing of the relay is asked: the person's folders alone are the roots.
      if (this.#claudeStream === 'on') ready = await this.relay();
    } catch (error) {
      if (!(error instanceof RelayError)) throw error;
    }
    // Off, no session is found by its folder, and such a target is refused as needing Claude Stream when a version is
    // approved (`assertNeedsNoClaudeStream`): its folder is not weighed against roots that no longer count, so a
    // derived tightening of a version already on is not held back by them. The home and kept-out rules stand.
    const weighed = this.#claudeStream === 'on';
    const sessionRoots = await this.sessionRoots(ready);
    const fileRoots = await this.fileRoots(ready);
    // A file part is never read from a folder kept from sessions, by its words or where it leads (review of 03543e7ba, 4).
    const kept = await this.keptOutFolders();
    const keptReal = await Promise.all(kept.map((folder) => realOfWhereItWouldBe(folder, realOrNull)));
    const denied = async (path: string): Promise<boolean> => {
      if (kept.some((folder) => isInside(path, folder))) return true;
      const real = await realOfWhereItWouldBe(path, realOrNull);
      return keptReal.some((folder) => isInside(real, folder));
    };
    for (const target of targets) {
      if ('folder' in target.find) {
        const folder = target.find.folder;
        const problem = await this.sessionFolderProblem(folder);
        if (problem === 'home')
          throw new EventDomainError(
            'VERSION_DOCUMENT_INVALID',
            `the session folder ${folder} is your home folder itself, which no session is started in or sent to`,
          );
        if (problem === 'agent-comms')
          throw new EventDomainError(
            'VERSION_DOCUMENT_INVALID',
            `the session folder ${folder} is, or holds, a folder no session works in: Agent Comms' own, your Downloads, Claude's or Codex's, or the relay's home`,
          );
        if (weighed && sessionRoots.length === 0)
          throw new EventDomainError(
            'VERSION_DOCUMENT_INVALID',
            `the session folder ${folder} cannot be checked: the relay does not say its allowed roots, and none is set: add its root in Settings → Integrations → Agent sessions (integration set agent-sessions --allow-folder)`,
          );
        if (weighed && !sessionRoots.some((root) => isInside(folder, root)))
          throw new EventDomainError(
            'VERSION_DOCUMENT_INVALID',
            `the session folder ${folder} is not inside the relay's allowed roots`,
          );
      }
      for (const file of sessionTargetFiles(target)) {
        if (await denied(file))
          throw new EventDomainError(
            'VERSION_DOCUMENT_INVALID',
            `the file ${file} is in a folder a session's context never reads: Agent Comms' own, your Downloads, Claude's or Codex's, or the relay's home`,
          );
        if (!fileRoots.some((root) => isInside(file, root)))
          throw new EventDomainError(
            'VERSION_DOCUMENT_INVALID',
            this.#claudeStream === 'off'
              ? `the file ${file} is not under a folder a session's context may be read from: one added with integration set agent-sessions --allow-folder`
              : `the file ${file} is not under a folder a session's context may be read from: the relay's allowed roots, or one added with integration set agent-sessions --allow-folder`,
          );
      }
    }
  }

  /**
   * A single-use ticket for Claude Stream's add-working-folders link, from the person's relay (discover projects design
   * §7.3): refused unless the relay says one of the two apps' own links, exactly, and answers a ticket of the right shape.
   * The person's alone, from the app or their terminal; the owner checks the origin before this is asked.
   */
  async foldersTicket(): Promise<AgentSessionsFoldersTicketV1> {
    const ready = await this.relay();
    const { addWorkingFoldersLink: link } = await ready.client.workspace();
    if (link === null)
      throw new CommsError(
        'CONFIG',
        "the relay does not offer Claude Stream's link to add working folders: add the folder in Claude Stream, Hosts › This Mac › Settings › Working folders",
        { details: { reason: 'NO_ADD_FOLDERS_LINK' } },
      );
    const { ticket, expiresAt } = await ready.client.addFoldersTicket();
    return { link, ticket, expiresAt };
  }

  /** How many items wait for a busy session. */
  waiting(): number {
    return (this.#store.database.prepare('SELECT COUNT(*) AS count FROM session_queue').get() as { count: number })
      .count;
  }

  /**
   * `integration show agent-sessions`: the person's view of the settings and the relay, refused to an agent window.
   * While Claude Stream is off it keeps its shape and reads nothing of the relay: not found, not ready,
   * `CLAUDE_STREAM_OFF`, and nothing waiting — the app reads that reason to know the switch is off.
   */
  async show(): Promise<AgentSessionsIntegrationV1> {
    const settings = this.settings();
    if (this.#claudeStream === 'off')
      return {
        integration: 'agent-sessions',
        settings,
        relay: {
          found: false,
          home: null,
          source: null,
          url: null,
          ready: false,
          version: null,
          allowedRoots: null,
          rootsIgnored: null,
          addFoldersLink: null,
          problem: 'CLAUDE_STREAM_OFF',
        },
        waiting: 0,
      };
    let location: RelayLocation | undefined;
    let info: RelayInfoV1 | undefined;
    let roots: readonly string[] | null = null;
    let ignored = false;
    let link: string | null = null;
    let problem: string | null = null;
    try {
      location = await locateRelay(settings, this.#homeFolder());
      const ready = await this.relay();
      info = ready.info;
      // One read of `GET /v1/workspace` for both: a relay that can't answer it is still ready, with neither.
      const workspace = await ready.client.workspace().catch((error: unknown) => {
        if (error instanceof RelayError) return { allowedRoots: null, addWorkingFoldersLink: null };
        throw error;
      });
      ({ roots, ignored } = await this.#confining(workspace.allowedRoots));
      link = workspace.addWorkingFoldersLink;
    } catch (error) {
      if (!(error instanceof RelayError)) throw error;
      problem = error.reason;
    }
    return {
      integration: 'agent-sessions',
      settings,
      relay: {
        found: location !== undefined,
        home: location?.home ?? null,
        source: location?.source ?? null,
        url: location?.url ?? null,
        ready: info !== undefined,
        version: info?.version ?? null,
        allowedRoots: roots,
        rootsIgnored: ignored ? 'too-wide' : null,
        addFoldersLink: link,
        problem,
      },
      waiting: this.waiting(),
    };
  }

  /**
   * `integration set agent-sessions`: the person's own, from the app or their terminal — the origin is checked here
   * again, and audited. Each given field replaces its setting; `default` clears the relay's home or port.
   */
  async set(args: Readonly<Record<string, unknown>>, origin: string | undefined): Promise<AgentSessionsIntegrationV1> {
    const approver = personSetupApprover(origin);
    // `app` only for an attested app, `cli` for a terminal, and none for anyone else (0.34.0 review, finding 2).
    const surface = personSetupSurface(approver, this.#testProfile);
    const audit = async (outcome: 'ok' | 'refused' | 'failed', reason?: string) =>
      this.#audit?.append({
        inboxId: '',
        operation: 'events.integrationSet',
        outcome,
        ...(surface === undefined ? {} : { surface, origin: surface }),
        // `originCheck: claimed`: the caller's own word, which this service can't check (as `JudgeSetupService.#audited`).
        ids: {
          integration: 'agent-sessions',
          ...(approver === null ? {} : { approvedBy: approver, originCheck: 'claimed' }),
        },
        ...(reason === undefined ? {} : { reason }),
      });
    if (approver === null) {
      await audit('refused', 'PERSON_SETUP_ONLY');
      throw new CommsError(
        'APPROVAL_REQUIRED',
        'where Agent Comms finds your claude-stream relay is your own setting, from the app or your terminal',
      );
    }
    // Repointing the relay decides which listener receives session prompts: from an origin nothing attests (Windows,
    // Linux) it is the terminal's, should any client claim it (second look of the 0.33.0 security review).
    if (approver === 'desktop-app (unattested)') {
      await audit('refused', 'ORIGIN_UNATTESTED');
      throw changeAtTerminal(
        'change where Agent Comms finds your claude-stream relay',
        'integration set agent-sessions, with the same options',
      );
    }
    // The local test build changes only its own test profile (security review of 0.34.0, finding 1).
    if (approver === 'desktop-app (test build)' && !this.#testProfile()) {
      await audit('refused', 'NOT_A_TEST_PROFILE');
      throw testBuildElsewhere();
    }
    try {
      const current = this.settings();
      const next = settingsFrom(args, current, this.#homeFolder());
      // Where each new folder really leads, too: a link to the home folder confines no more than the home folder does. And
      // none is, or sits inside, a folder kept from sessions (review of 03543e7ba, 4): no session works, nor file is read,
      // there.
      const kept = await this.keptOutFolders();
      const keptReal = await Promise.all(kept.map((folder) => realOfWhereItWouldBe(folder, realOrNull)));
      for (const folder of next.allowedFolders) {
        if (current.allowedFolders.includes(folder)) continue;
        if (await this.#confinesNothing(folder)) usage(TOO_WIDE_FOLDER);
        const real = await realOfWhereItWouldBe(folder, realOrNull);
        if (kept.some((own) => isInside(folder, own)) || keptReal.some((own) => isInside(real, own)))
          usage(
            "a folder a session may work in is never one no session works in: Agent Comms' own, your Downloads, Claude's or Codex's, or the relay's home",
          );
      }
      this.#store.immediate(() =>
        this.#store.database
          .prepare(
            `INSERT INTO agent_session_settings (singleton, relay_home, relay_port, allowed_folders, updated_at)
             VALUES (1, ?, ?, ?, ?)
             ON CONFLICT (singleton) DO UPDATE SET relay_home = excluded.relay_home, relay_port = excluded.relay_port,
               allowed_folders = excluded.allowed_folders, updated_at = excluded.updated_at`,
          )
          .run(next.relayHome, next.relayPort, JSON.stringify(next.allowedFolders), this.#now()),
      );
      await audit('ok');
      return this.show();
    } catch (error) {
      await audit('failed');
      throw error;
    }
  }
}

const TOO_WIDE_FOLDER =
  'a folder a session may work in is never / or your home folder itself, nor one that holds it or leads to it: name the folder inside it';

function usage(message: string): never {
  throw new CommsError('USAGE', message);
}

/** The settings after `args`: only the given fields change, and each is checked. */
export function settingsFrom(
  args: Readonly<Record<string, unknown>>,
  current: AgentSessionSettingsV1,
  homeDirectory?: string,
): AgentSessionSettingsV1 {
  for (const key of Object.keys(args))
    if (!['relayHome', 'relayPort', 'allowFolders', 'removeFolders'].includes(key))
      usage(`integration set agent-sessions takes no ${key}`);
  let relayHome = current.relayHome;
  if (args.relayHome !== undefined) {
    if (args.relayHome === 'default') relayHome = null;
    else if (!isSettingsFolder(args.relayHome))
      usage("the relay's home is an absolute folder, written without . or .. steps or a trailing /");
    else relayHome = args.relayHome;
  }
  let relayPort = current.relayPort;
  if (args.relayPort !== undefined) {
    if (args.relayPort === 'default') relayPort = null;
    else if (!Number.isInteger(args.relayPort) || (args.relayPort as number) < 1 || (args.relayPort as number) > 65_535)
      usage("the relay's port is a whole number from 1 to 65535, or default");
    else relayPort = args.relayPort as number;
  }
  const list = (value: unknown, what: string): readonly string[] => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || !value.every(isSettingsFolder))
      usage(`${what} is an absolute folder, written without . or .. steps or a trailing /`);
    return value as readonly string[];
  };
  const removed = new Set(list(args.removeFolders, 'a folder to remove'));
  if (
    homeDirectory !== undefined &&
    list(args.allowFolders, 'a folder to allow').some((folder) => confinesNothing(folder, homeDirectory))
  )
    usage(TOO_WIDE_FOLDER);
  const folders = [...new Set([...current.allowedFolders, ...list(args.allowFolders, 'a folder to allow')])].filter(
    (folder) => !removed.has(folder),
  );
  if (folders.length > MAX_FOLDERS) usage(`at most ${MAX_FOLDERS} folders may be allowed`);
  return { relayHome, relayPort, allowedFolders: folders };
}
