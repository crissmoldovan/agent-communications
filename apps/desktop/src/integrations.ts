/**
 * Settings → Integrations (0.33.0, design 2026-10-26-rules-that-act-0330 §3.4, §3.5), as the event service's
 * `integration show <linear|agent-sessions> --json` answers. Read leniently: a field the app cannot read says nothing,
 * and an answer that is not one of these at all is unreadable. Neither ever holds a key or a token. The shapes are
 * the event service's builders' (`linear-integration.ts`, `agent-sessions.ts`):
 *
 *   linear          { integration, connected, workspace: string | null, teams: [{ id, key, name }], labels? }
 *   agent-sessions  { integration, settings: { relayHome, relayPort, allowedFolders },
 *                     relay: { found, home, source, url, ready, version, allowedRoots, problem, addFoldersLink },
 *                     waiting }
 *
 * While Claude Stream is off (design 2026-11-19-no-claude-stream-for-now §1, §4), `relay.problem` is `CLAUDE_STREAM_OFF`:
 * the relay is not read, so it says no roots and no link, and the person's own folders are the only list.
 *
 * From 0.37.0 (native sessions design 2026-11-21 §9.4, §10) agent-sessions says native sessions' part too, all four or
 * none: `programs` (Claude Code's row, then Codex's: `{ id, version, signedIn, status, checked }`), `startSessions`,
 * `limits` (the six of §7.7) and `turnsThisHour`. `sessions started`, which lists the sessions Agent Comms started, has
 * one reader, `readStartedList` (`started-sessions.ts`), for Active work and Settings alike.
 */
import { isStreamOff } from './claude-stream.ts';
import type { LinearTeamShowV1 } from './ipc.ts';

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);
const texts = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((each): each is string => typeof each === 'string' && each !== '') : [];

/** A Linear team the key can see. */
export interface LinearTeam {
  id: string;
  key: string;
  name: string;
}

export interface LinearState {
  connected: boolean;
  workspace: string | null;
  teams: LinearTeam[];
  /** The rules that add issues, when the answer names them; null when it does not say. */
  usedBy: string[] | null;
}

export function readLinear(value: unknown): LinearState | null {
  if (!isRecord(value) || typeof value.connected !== 'boolean') return null;
  const workspace = text(value.workspace) ?? (isRecord(value.workspace) ? text(value.workspace.name) : null);
  const teams = Array.isArray(value.teams)
    ? value.teams.flatMap((team): LinearTeam[] => {
        if (!isRecord(team)) return [];
        const id = text(team.id);
        const key = text(team.key);
        return id === null || key === null ? [] : [{ id, key, name: text(team.name) ?? key }];
      })
    : [];
  return {
    connected: value.connected,
    workspace,
    teams,
    usedBy: Array.isArray(value.usedBy) ? texts(value.usedBy) : null,
  };
}

const STATE_TYPES = ['triage', 'backlog', 'unstarted', 'started', 'completed', 'canceled'] as const;

/** Each entry of `value` that `read` takes, or null when `value` is not a list (an event service that does not say it). */
function entries<T>(value: unknown, read: (entry: Json) => T | null): T[] | null {
  if (!Array.isArray(value)) return null;
  return value.flatMap((entry) => {
    const taken = isRecord(entry) ? read(entry) : null;
    return taken === null ? [] : [taken];
  });
}

/**
 * One team's lists, as `integration show linear --connection --team` answers (design 2026-11-22-describe-linear §4.1);
 * null for an answer that is no Linear view. An entry of no shape, or a status of a type Linear does not have, is left
 * out; a list the answer does not say is null.
 */
export function readLinearTeam(value: unknown): LinearTeamShowV1 | null {
  if (!isRecord(value) || typeof value.connected !== 'boolean') return null;
  return {
    labels: entries(value.labels, (label) => {
      const id = text(label.id);
      const name = text(label.name);
      return id === null || name === null ? null : { id, name };
    }),
    states: entries(value.states, (state) => {
      const id = text(state.id);
      const name = text(state.name);
      const type = STATE_TYPES.find((each) => each === state.type);
      const position = typeof state.position === 'number' && Number.isFinite(state.position) ? state.position : null;
      return id === null || name === null || type === undefined || position === null
        ? null
        : { id, name, type, position };
    }),
    projects: entries(value.projects, (project) => {
      const id = text(project.id);
      const name = text(project.name);
      return id === null || name === null ? null : { id, name, state: text(project.state) ?? '' };
    }),
    members: entries(value.members, (member) => {
      const id = text(member.id);
      const name = text(member.name);
      return id === null || name === null || typeof member.active !== 'boolean'
        ? null
        : { id, name, active: member.active };
    }),
  };
}

/** Where the relay was found: the folder the person set, claude-stream's own home, or the Pilot app's. */
export type RelaySource = 'setting' | 'default' | 'pilot';

export interface SessionsState {
  /** The relay's home the person set, or null for the defaults. */
  relayHome: string | null;
  found: boolean;
  ready: boolean;
  /** Where the relay is, and how it was found. */
  home: string | null;
  source: RelaySource | null;
  version: string | null;
  /** Why it cannot be used, as the event service's closed reason; null when it is ready. */
  problem: string | null;
  /** Claude Stream is off (its problem is `CLAUDE_STREAM_OFF`): its relay is not used for anything. */
  streamOff: boolean;
  /** The folders the relay lets a session work in. */
  allowedRoots: string[];
  /** The folders the person added that a session's file parts may be read from, besides those. */
  allowedFolders: string[];
  /** Items waiting for a busy session. */
  waiting: number;
  /**
   * Claude Stream's own link to add working folders, as its relay says it (discover-projects design 2026-11-18 §7.3):
   * one of `WORKING_FOLDERS_LINKS` exactly, else null — none said, or a Claude Stream from before the link.
   */
  addFoldersLink: string | null;
  /** Native sessions' part (0.37.0): null from an event service before it, or one whose answer can't be read. */
  native: NativeSessionsState | null;
}

/**
 * How a program stands for sessions, as the event service says it: `not-trusted` is on this Mac but not where Agent
 * Comms may trust it, `not-on-this-mac` not here at all.
 */
export type ProgramStatus =
  | 'ready'
  | 'not-checked'
  | 'not-signed-in'
  | 'not-on-this-mac'
  | 'not-trusted'
  | 'not-offered';

const PROGRAM_STATUSES: readonly ProgramStatus[] = [
  'ready',
  'not-checked',
  'not-signed-in',
  'not-on-this-mac',
  'not-trusted',
  'not-offered',
];

/** One program's row: Claude Code's, or Codex's (never offered in 0.37.0). */
export interface ProgramState {
  id: 'claude' | 'codex';
  /** The version it said; null when it was not found. */
  version: string | null;
  /** Whether it is signed in; null when not asked or it could not say. */
  signedIn: boolean | null;
  status: ProgramStatus;
  /** The versions sessions run on. */
  checked: string[];
}

/** The limits of §7.7, as the event service keeps them. */
export interface SessionLimits {
  turnsPerWorkflowHour: number;
  turnsPerHour: number;
  turnsAtOnce: number;
  turnsPerSenderHour: number;
  waitingMax: number;
  turnMinutes: number;
}

export interface NativeSessionsState {
  claude: ProgramState;
  codex: ProgramState;
  /** Start sessions (§7.9). */
  on: boolean;
  limits: SessionLimits;
  turnsThisHour: number;
}

const LIMIT_NAMES: readonly (keyof SessionLimits)[] = [
  'turnsPerWorkflowHour',
  'turnsPerHour',
  'turnsAtOnce',
  'turnsPerSenderHour',
  'waitingMax',
  'turnMinutes',
];

const count = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;

function readProgram(value: unknown, id: ProgramState['id']): ProgramState | null {
  if (!isRecord(value) || value.id !== id) return null;
  const status = PROGRAM_STATUSES.find((each) => each === value.status);
  if (status === undefined) return null;
  return {
    id,
    version: text(value.version),
    signedIn: typeof value.signedIn === 'boolean' ? value.signedIn : null,
    status,
    checked: texts(value.checked),
  };
}

/** Native sessions' part of `integration show agent-sessions`, or null when it says none or none that can be read. */
export function readNativeSessions(value: Json): NativeSessionsState | null {
  if (!Array.isArray(value.programs) || !isRecord(value.limits)) return null;
  const claude = readProgram(value.programs[0], 'claude');
  const codex = readProgram(value.programs[1], 'codex');
  const turnsThisHour = count(value.turnsThisHour);
  const limits = value.limits;
  const read = Object.fromEntries(LIMIT_NAMES.map((name) => [name, count(limits[name])]));
  if (
    claude === null ||
    codex === null ||
    turnsThisHour === null ||
    (value.startSessions !== 'on' && value.startSessions !== 'off') ||
    LIMIT_NAMES.some((name) => read[name] === null)
  )
    return null;
  return { claude, codex, on: value.startSessions === 'on', limits: read as unknown as SessionLimits, turnsThisHour };
}

/**
 * The links the app opens to ask Claude Stream to add working folders (§7.3): Pilot's and Dev's, exactly. Rust holds the
 * same, and opens each in its own Claude Stream by bundle id.
 */
export const WORKING_FOLDERS_LINKS = [
  'claude-stream-pilot://working-folders/add',
  'claude-stream-dev://working-folders/add',
] as const;

/** The most folders one such link names (§7.3). */
export const WORKING_FOLDERS_MOST = 20;

/** `value`, when it is one of `WORKING_FOLDERS_LINKS` exactly; else null. */
export function workingFoldersLink(value: unknown): string | null {
  return WORKING_FOLDERS_LINKS.find((link) => link === value) ?? null;
}

/**
 * A ticket made for that link (security reviews of §7), as the window sees `integration folders-ticket agent-sessions`:
 * which link, and until when. The ticket itself stays in Rust, which puts it in the link it opens.
 */
export interface FoldersTicket {
  readonly link: string;
  readonly expiresAt: string | null;
}

/** The answer read: its link one of `WORKING_FOLDERS_LINKS`; null for anything else. */
export function readFoldersTicket(value: unknown): FoldersTicket | null {
  if (!isRecord(value)) return null;
  const link = workingFoldersLink(value.link);
  return link === null ? null : { link, expiresAt: text(value.expiresAt) };
}

/** The folders a session may work in as one word, to tell when Claude Stream has changed them: its roots, then the person's. */
export function rootsKey(state: SessionsState): string {
  return JSON.stringify([[...state.allowedRoots].sort(), [...state.allowedFolders].sort()]);
}

const SOURCES: readonly RelaySource[] = ['setting', 'default', 'pilot'];

/**
 * The folders a session may work in, as the event service decides them (workspaces design WS38): the relay's allowed roots
 * when it says them, and only Claude Stream can widen them; else — and always while Claude Stream is off — the person's
 * own, which Allow this folder adds to.
 */
export function sessionRoots(state: SessionsState): { roots: string[]; relay: boolean } {
  return state.allowedRoots.length > 0
    ? { roots: state.allowedRoots, relay: true }
    : { roots: state.allowedFolders, relay: false };
}

/** Whether `folder` is `root` or inside it, by its words: the event service compares real paths, and says so itself. */
export function folderIsInside(folder: string, root: string): boolean {
  const base = root.length > 1 ? root.replace(/\/+$/u, '') : root;
  return folder === base || folder.startsWith(base === '/' ? '/' : `${base}/`);
}

export function readAgentSessions(value: unknown): SessionsState | null {
  if (!isRecord(value) || !isRecord(value.relay)) return null;
  const settings = isRecord(value.settings) ? value.settings : {};
  const relay = value.relay;
  // Off, the relay is not read: whatever else it says, it holds no folders and offers no link (§2).
  const streamOff = isStreamOff(relay.problem);
  return {
    relayHome: text(settings.relayHome),
    found: relay.found === true,
    ready: relay.ready === true,
    home: text(relay.home),
    source: SOURCES.find((source) => source === relay.source) ?? null,
    version: text(relay.version),
    problem: text(relay.problem),
    streamOff,
    allowedRoots: streamOff ? [] : texts(relay.allowedRoots),
    allowedFolders: texts(settings.allowedFolders),
    waiting: typeof value.waiting === 'number' && Number.isSafeInteger(value.waiting) ? value.waiting : 0,
    addFoldersLink: streamOff ? null : workingFoldersLink(relay.addFoldersLink),
    native: readNativeSessions(value),
  };
}

/** Where the relay was found, for a person. */
export const SOURCE_WORDS: Readonly<Record<RelaySource, string>> = {
  setting: 'the folder you set',
  default: 'claude-stream’s own home',
  pilot: 'the Pilot app’s home',
};

/** Whether `path` is inside one of `roots`, with `~` read as `home`. A path that steps out with `..` is in none. */
export function insideAny(path: string, roots: readonly string[], home: string | null): boolean {
  const whole = path.startsWith('~/') && home !== null ? `${home.replace(/\/$/u, '')}${path.slice(1)}` : path;
  if (!whole.startsWith('/') || whole.split('/').some((part) => part === '..' || part === '.')) return false;
  return roots.some((root) => {
    const base = root.replace(/\/+$/u, '');
    return base !== '' && (whole === base || whole.startsWith(`${base}/`));
  });
}
