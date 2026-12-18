/**
 * Claude Stream's link to add working folders (discover projects design §7.3): each of its two apps registers its own
 * scheme, Pilot `claude-stream-pilot` and Dev `claude-stream-dev`, and its relay says its own app's link on
 * `GET /v1/workspace`, to a control token only. Agent Comms keeps a link only when it is, character for character, one of
 * these two, so no other scheme, host, path, query, fragment, user or port ever reaches the app that opens it.
 */
export const ADD_WORKING_FOLDERS_LINKS: readonly [
  'claude-stream-pilot://working-folders/add',
  'claude-stream-dev://working-folders/add',
] = Object.freeze(['claude-stream-pilot://working-folders/add', 'claude-stream-dev://working-folders/add'] as const);

/** The relay's `addWorkingFoldersLink`, or null when it is anything but exactly one of the two apps' links. */
export function addWorkingFoldersLinkOf(value: unknown): string | null {
  return typeof value === 'string' && (ADD_WORKING_FOLDERS_LINKS as readonly string[]).includes(value) ? value : null;
}

/**
 * A ticket Claude Stream mints for one use of the link: base64url, 22 to 64 characters. Nothing here logs or keeps one; it
 * is handed to the person's app in the one result that asked for it.
 */
export const FOLDERS_TICKET: RegExp = /^[A-Za-z0-9_-]{22,64}$/u;
