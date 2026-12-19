/**
 * The folder Agent Comms makes and keeps for a project with none of its own (the owner, 2026-11-14: "Does it have a custom
 * folder? If not, it will use a shared folder"; workspaces design WS38's addendum): `~/Agent Comms/Projects/<project id>`,
 * in the home folder, where Finder shows it. Rust makes it (`project_home_folder`); the event service checks it as any
 * folder; Projects shows it as any plain folder, marked Kept by Agent Comms.
 */

/** Where, under the home folder, the kept folders are. Rust's `project_home::PARENT`. */
export const KEPT_PARENT = 'Agent Comms/Projects';

/** A project's kept folder as the person reads it, before it is made. */
export function keptFolderShown(projectId: string): string {
  return `~/${KEPT_PARENT}/${projectId}`;
}

/** The folder that holds every kept folder, from one kept folder's path: allowing it allows every later one. */
export function keptParentOf(folder: string): string {
  const at = folder.lastIndexOf('/');
  return at <= 0 ? folder : folder.slice(0, at);
}

/** Whether `folder` is one Agent Comms keeps: right inside `~/Agent Comms/Projects`. */
export function isKeptFolder(folder: string, home: string | null): boolean {
  if (home === null || home === '') return false;
  const parent = `${home.replace(/\/+$/u, '')}/${KEPT_PARENT}/`;
  if (!folder.startsWith(parent)) return false;
  const rest = folder.slice(parent.length);
  return rest !== '' && !rest.includes('/');
}
