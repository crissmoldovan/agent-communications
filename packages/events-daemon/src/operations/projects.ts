import { EventControlClient } from '../control/client.ts';
import type { PersonSetupOrigin } from '../domain/judge-setup.ts';
import type {
  ProjectRemoveResultV1,
  ProjectScanResultV1,
  ProjectsListResultV1,
  ProjectUsesResultV1,
  ProjectV1,
} from '../domain/projects.ts';
import type { ProjectFolderState } from '../runtime/projects.ts';

/*
 * Projects (workflows design §8.1): the GitHub repositories on this Mac, their folders, a profile and hints. Every one
 * of these is the person's, from the app or their terminal: the CLI refuses the event service's MCP server, an agent's
 * shell and, on macOS, a process the app did not start, before anything is read; the owner takes them only from the
 * person's origin; and no MCP tool calls any of them.
 */

interface Options {
  readonly stateDir?: string | undefined;
  /** Who is asking, as the CLI found it: the terminal, or the app. */
  readonly origin: PersonSetupOrigin;
}

function client(options: Options): EventControlClient {
  return new EventControlClient({ stateDir: options.stateDir, clientName: options.origin });
}

/** Every project, with its folders, profile and hints. */
export async function projectsList(options: Options): Promise<ProjectsListResultV1> {
  return (await client(options).request('projects-list', {})) as ProjectsListResultV1;
}

/** One project. */
export async function projectShow(projectId: string, options: Options): Promise<ProjectV1> {
  return (await client(options).request('project-show', { projectId })) as ProjectV1;
}

/**
 * Adds a project to a workspace: each folder is checked to be a checkout or worktree of its repository, or a plain folder
 * of a folder project, inside the allowed roots. With no workspace it takes the only one, and is refused with several.
 */
export async function projectAdd(
  document: unknown,
  options: Options & { readonly tenant?: string | undefined },
): Promise<ProjectV1> {
  return (await client(options).request('project-add', {
    document,
    ...(options.tenant === undefined ? {} : { tenant: options.tenant }),
  })) as ProjectV1;
}

/** Replaces a project's document: its folders are checked again; its profile and hints change at once. */
export async function projectUpdate(document: unknown, options: Options): Promise<ProjectV1> {
  return (await client(options).request('project-update', { document })) as ProjectV1;
}

/** What a folder is to a workspace (WS33): the person's read, for what the step and Approve offer. */
export async function projectFolder(
  path: string,
  tenant: string | undefined,
  options: Options,
): Promise<ProjectFolderState> {
  return (await client(options).request('project-folder', {
    path,
    ...(tenant === undefined ? {} : { tenant }),
  })) as ProjectFolderState;
}

/** What stops if a project moves (WS24): the active workflows that name it. */
export async function projectUses(projectId: string, options: Options): Promise<ProjectUsesResultV1> {
  return (await client(options).request('project-uses', { projectId })) as ProjectUsesResultV1;
}

/** Moves a project to another workspace, at once. A workflow that names it then crosses the wall, and stops (WS24). */
export async function projectMove(projectId: string, tenant: string, options: Options): Promise<ProjectV1> {
  return (await client(options).request('project-move', { projectId, tenant })) as ProjectV1;
}

/** Removes a project and its folders. A workflow that chose among them then takes `none` with PROJECT_CHANGED. */
export async function projectRemove(projectId: string, options: Options): Promise<ProjectRemoveResultV1> {
  return (await client(options).request('project-remove', { projectId })) as ProjectRemoveResultV1;
}

/** The GitHub checkouts under `roots`, or under the folders sessions may work in, else `~/work` and `~/code`. */
export async function projectScan(roots: readonly string[], options: Options): Promise<ProjectScanResultV1> {
  return (await client(options).request(
    'project-scan',
    roots.length === 0 ? {} : { roots: [...roots] },
  )) as ProjectScanResultV1;
}
