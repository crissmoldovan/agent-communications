import { execFile } from 'node:child_process';
import { serverFacts } from './channel-servers.ts';
import type { Core } from './core.ts';
import { launcherName, launcherPaths, readPointer } from './launcher.ts';

/**
 * What belongs to a workspace on the event service's side (design 2026-11-06-workspaces §12): core cannot read its tables,
 * and core cannot depend on it, so it asks the launcher this Mac has, as `gateway/serve.ts` finds it, by `execFile`, bounded,
 * and never through a shell. The answer is counts and nothing else, so a chat can be given it. No launcher on this Mac means
 * no event service: nothing can belong there. A launcher that doesn't answer, or answers in words this can't read, means
 * nobody knows, and the caller allows less.
 */

export interface EventServiceUsesV1 {
  readonly projects: number;
  readonly targets: number;
  readonly subscribers: number;
  readonly linear: number;
  readonly workflows: number;
  /** Linear connections on this Mac this release can't read, each counting as none. Mac-wide, for `doctor`. */
  readonly unreadableLinear: number;
}

const ASK_TIMEOUT_MS = 15_000;
const ASK_MAX_BUFFER = 64 * 1024;
const COUNTS = ['projects', 'targets', 'subscribers', 'linear', 'workflows', 'unreadableLinear'] as const;

function countsIn(text: string): EventServiceUsesV1 | 'unreadable' {
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const counts: Record<string, number> = {};
    for (const key of COUNTS) {
      const value = parsed[key];
      if (!Number.isSafeInteger(value) || (value as number) < 0) return 'unreadable';
      counts[key] = value as number;
    }
    return counts as unknown as EventServiceUsesV1;
  } catch {
    return 'unreadable';
  }
}

export async function askEventServiceUses(
  core: Pick<Core, 'paths'>,
  word: string,
  options: { readonly timeoutMs?: number } = {},
): Promise<EventServiceUsesV1 | 'no-service' | 'unreadable'> {
  return askLauncher(core, ['--json', 'workspace', 'uses', word], countsIn, options);
}

/** A Linear connection as anyone may list it: its id and the workspace it is connected in, and nothing else here. */
export interface EventServiceLinearConnectionV1 {
  readonly id: string;
  readonly tenant: string;
}

/** A Linear connection's id, as the event service makes one (`lnc_` and 16 letters, digits, `_` and `-`). */
const LINEAR_CONNECTION_ID = /^lnc_[A-Za-z0-9_-]{16}$/u;

function connectionsIn(text: string): readonly EventServiceLinearConnectionV1[] | 'unreadable' {
  try {
    const parsed = JSON.parse(text) as { connections?: unknown };
    if (!Array.isArray(parsed.connections)) return 'unreadable';
    const connections: EventServiceLinearConnectionV1[] = [];
    for (const entry of parsed.connections as unknown[]) {
      const { id, tenant } = (entry ?? {}) as { id?: unknown; tenant?: unknown };
      if (typeof id !== 'string' || !LINEAR_CONNECTION_ID.test(id) || typeof tenant !== 'string') return 'unreadable';
      connections.push({ id, tenant });
    }
    return connections;
  } catch {
    return 'unreadable';
  }
}

/**
 * Every Linear connection on this Mac, with the workspace each is connected in (workspaces design WS25), as `linear list`
 * gives anyone: never a team and never a key. Asked as `askEventServiceUses` asks, with the same answers for no service
 * and for one that can't say. `search add` reads it to confirm a Linear connection is the workspace's own.
 */
export async function askEventServiceLinear(
  core: Pick<Core, 'paths'>,
  options: { readonly timeoutMs?: number } = {},
): Promise<readonly EventServiceLinearConnectionV1[] | 'no-service' | 'unreadable'> {
  return askLauncher(core, ['--json', 'linear', 'list'], connectionsIn, options);
}

/**
 * A workflow's id as a move's preview names it, and as it is handed to the launcher: words a person reads and an option
 * parser never takes for an option. One the event service lists in other words is not read at all.
 */
const WORKFLOW_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;

/** Every workflow's versions can be a long answer: the list is read to this, and anything longer is not read. */
const LIST_MAX_BUFFER = 8 * 1024 * 1024;

/** The active workflows a `workflows list` answer says watch `accountId`, each once and sorted; or that it can't say. */
function watchingIn(accountId: string): (text: string) => readonly string[] | 'unreadable' {
  return (text) => {
    try {
      const parsed = JSON.parse(text) as unknown;
      if (!Array.isArray(parsed)) return 'unreadable';
      const watching = new Set<string>();
      for (const row of parsed as unknown[]) {
        const { rule_id: id, state, accountIds } = (row ?? {}) as Record<string, unknown>;
        if (typeof id !== 'string' || typeof state !== 'string' || !Array.isArray(accountIds)) return 'unreadable';
        if (accountIds.some((each) => typeof each !== 'string')) return 'unreadable';
        if (state !== 'active' || !accountIds.includes(accountId)) continue;
        if (!WORKFLOW_ID.test(id)) return 'unreadable';
        watching.add(id);
      }
      return [...watching].sort();
    } catch {
      return 'unreadable';
    }
  };
}

/**
 * The active workflows that watch this account, by their ids (workspaces design WS23, as the owner decided on 28 Nov): what
 * stops when it moves to another workspace. Asked as `askEventServiceUses` asks, with the same answers for no service and
 * for one that can't say. The event service's own list carries each version's trigger accounts (`accountIds`).
 */
export async function askEventServiceWorkflowsOn(
  core: Pick<Core, 'paths'>,
  accountId: string,
  options: { readonly timeoutMs?: number } = {},
): Promise<readonly string[] | 'no-service' | 'unreadable'> {
  return askLauncher(core, ['--json', 'workflows', 'list'], watchingIn(accountId), {
    ...options,
    maxBuffer: LIST_MAX_BUFFER,
  });
}

/**
 * Stops one workflow with the event service's own `workflow disable`: its versions are revoked, so it runs no more until the
 * person approves it again (`workflow enable` prepares that). No other kind of stop: a moved account's workflows are
 * stopped this way (WS23). An id in other words than a workflow's is never passed on.
 */
export async function stopEventServiceWorkflow(
  core: Pick<Core, 'paths'>,
  ruleId: string,
  options: { readonly timeoutMs?: number } = {},
): Promise<'stopped' | 'no-service' | 'unreadable'> {
  if (!WORKFLOW_ID.test(ruleId)) return 'unreadable';
  return askLauncher(
    core,
    ['--json', 'workflow', 'disable', ruleId],
    (text) => {
      try {
        const { ruleId: stopped, disabled } = JSON.parse(text) as { ruleId?: unknown; disabled?: unknown };
        return stopped === ruleId && disabled === true ? 'stopped' : 'unreadable';
      } catch {
        return 'unreadable';
      }
    },
    options,
  );
}

/** Runs the event service's launcher with `words`, bounded and with no shell, and reads its answer with `read`. */
async function askLauncher<T>(
  core: Pick<Core, 'paths'>,
  words: readonly string[],
  read: (text: string) => T | 'unreadable',
  options: { readonly timeoutMs?: number; readonly maxBuffer?: number },
): Promise<T | 'no-service' | 'unreadable'> {
  const name = launcherName(serverFacts('events').packageName);
  let pointer: Awaited<ReturnType<typeof readPointer>>;
  try {
    pointer = await readPointer(core.paths.dataDir, name);
  } catch {
    return 'unreadable';
  }
  if (pointer === undefined) return 'no-service';
  const { launcher } = launcherPaths(core.paths.dataDir, name);
  // On Windows a launcher is a script that Node starts, as a managed entry starts it.
  const [command, args] =
    process.platform === 'win32' ? [process.execPath, [launcher, ...words]] : [launcher, [...words]];
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      {
        timeout: options.timeoutMs ?? ASK_TIMEOUT_MS,
        maxBuffer: options.maxBuffer ?? ASK_MAX_BUFFER,
        windowsHide: true,
      },
      (error, stdout) => resolve(error === null ? read(String(stdout)) : 'unreadable'),
    );
  });
}
