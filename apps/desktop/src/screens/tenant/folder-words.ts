/**
 * What a folder is to a workspace, in the boards' words (design 2026-11-06-workspaces WS33, WS38; boards `WorkflowLoose*`,
 * `WorkflowFolder*`, `ProjectAdd`): one answer of `project folder`, said three ways. `say` is the step's own line, `named` is
 * Approve's line for the step that names it, and `box` is what the step's box says on the canvas. `offer` is what the person
 * can do about it here, and nothing when the folder can't be a project at all.
 */
import type { ProjectFolderStateV1 } from '../../workflows/types.ts';

export const FOLDER_COPY = {
  createFromFolder: 'Create a project from this folder',
  createFromCheckout: 'Create a project from this checkout',
  justThisFolder: 'Just this folder',
  allow: 'Allow this folder',
  allowed: (folder: string) => `${folder} is now one of the folders a session may work in.`,
  orProject: (where: string) => `Or use a project in ${where}`,
  chooseProject: (where: string) => `Choose a project in ${where}`,
  notProject: 'This folder can’t be a project',
  loose: 'Folder not in a project',
  outside: 'Not a folder a session may work in',
  inProject: (name: string) => `In the project ${name}`,
  inOther: (where: string) => `In a project in ${where}`,
  checking: 'Looking at this folder…',
  unreadable: 'What this folder is couldn’t be read.',
  plainLimits: 'As a plain folder, a workflow can’t make a worktree here, and a session here asks before acting.',
  checkoutRepo: (repo: string) => `This is a checkout of ${repo}, so the project uses that repository.`,
  projectLine: (where: string, repo: string | null) =>
    `${repo === null ? 'A folder.' : `${repo}.`} A project in ${where}.`,
} as const;

/** What the person can do about a folder, in the place it is shown. */
export type FolderOffer = 'create' | 'inside' | 'allow' | null;

export interface FolderFacts {
  /** It passes: the folder is in one of this workspace's projects. */
  passes: boolean;
  say: string;
  named: string;
  box: string;
  offer: FolderOffer;
  /** The checkout a folder sits inside, and its repository, for Create a project from this checkout. */
  checkout: string | null;
  /** The GitHub repository a checkout's project is made of; null for a folder project. */
  repo: string | null;
}

export interface FolderWordsContext {
  /** The folder as the person sees it, with the home as `~`. */
  shown: string;
  /** The workspace asked about, as the person reads it. */
  here: string;
  /** A workspace's label from its word. */
  labelOf: (word: string) => string;
  /** A project's name from its id, when the app has read the list; else its id. */
  nameOf: (projectId: string) => string;
  /** A folder inside the home, with the home as `~`. */
  showFolder: (folder: string) => string;
}

function facts(
  say: string,
  named: string,
  box: string,
  more: Partial<Omit<FolderFacts, 'say' | 'named' | 'box'>> = {},
): FolderFacts {
  return { passes: false, say, named, box, offer: null, checkout: null, repo: null, ...more };
}

/** One answer of `project folder`, in the boards' words. */
export function folderFacts(state: ProjectFolderStateV1, context: FolderWordsContext): FolderFacts {
  const f = context.shown;
  const C = FOLDER_COPY;
  switch (state.state) {
    case 'in-project': {
      const name = context.nameOf(state.projectId);
      return facts(
        `This folder is in the project ${name}, in ${context.here}.`,
        `It names ${f}, which is in the project ${name}.`,
        C.inProject(name),
        { passes: true },
      );
    }
    case 'other-workspace': {
      const where = context.labelOf(state.tenant);
      return facts(
        `This folder is in the project ${state.project}, in ${where}. A folder can’t belong to two projects.`,
        `It names ${f}, which is in the project ${state.project}, in ${where}.`,
        C.inOther(where),
      );
    }
    case 'not-placed': {
      const name = context.nameOf(state.projectId);
      return facts(
        `This folder is in the project ${name}, which isn’t in a workspace yet. Moving this Mac over to workspaces puts it in one.`,
        `It names ${f}, in the project ${name}, which isn’t in a workspace yet.`,
        C.inProject(name),
      );
    }
    case 'moved': {
      const name = context.nameOf(state.projectId);
      const was = context.showFolder(state.folder);
      return facts(
        `The project ${name}’s folder ${was} has moved here. Change that project to this folder in Projects, rather than making a new one.`,
        `It names ${f}, where the project ${name}’s folder has moved.`,
        C.inProject(name),
      );
    }
    case 'checkout':
      if (state.repo === null)
        return facts(
          'This folder isn’t in a project yet, so a workflow can’t work in it.',
          `It names ${f}, which isn’t in a project.`,
          C.loose,
          { offer: 'create' },
        );
      return facts(
        `This folder is a checkout of ${state.repo}, and it isn’t in a project yet, so a workflow can’t work in it.`,
        `It names ${f}, which isn’t in a project.`,
        C.loose,
        { offer: 'create', repo: state.repo },
      );
    case 'inside-checkout':
      return facts(
        `This folder is inside a checkout of ${state.repo}, at ${context.showFolder(state.checkout)}, and it isn’t in a project yet.`,
        `It names ${f}, inside a checkout that isn’t in a project.`,
        C.loose,
        { offer: 'inside', checkout: state.checkout, repo: state.repo },
      );
    case 'plain':
      return facts(
        'This folder isn’t in a project yet, so a workflow can’t work in it.',
        `It names ${f}, which isn’t in a project.`,
        C.loose,
        { offer: 'create' },
      );
    case 'outside-roots':
      return state.relayRoots
        ? facts(
            'A session can’t work here. Claude Stream decides which folders a session may work in, so this one has to be allowed in Claude Stream.',
            `It names ${f}, which has to be allowed in Claude Stream before a session can work there.`,
            C.outside,
          )
        : facts(
            'A session can’t work here, because this isn’t one of the folders a session may work in.',
            `It names ${f}, which isn’t one of the folders a session may work in.`,
            C.outside,
            { offer: 'allow' },
          );
    case 'not-allowed':
      switch (state.why) {
        case 'home':
          return facts(
            'This is your home folder. A project can’t be that broad: it would reach into every workspace.',
            `It names ${f}, your home folder, which can’t be a project.`,
            C.notProject,
          );
        case 'root':
          return facts(
            'This is the top of this Mac’s disk. A project can’t be that broad: it would reach into every workspace.',
            `It names ${f}, the top of this Mac’s disk, which can’t be a project.`,
            C.notProject,
          );
        case 'system':
          return facts(
            'This is a system folder, so it can’t be a project.',
            `It names ${f}, a system folder, which can’t be a project.`,
            C.notProject,
          );
        case 'agent-comms':
          return facts(
            'This folder is kept from sessions, so it can’t be a project.',
            `It names ${f}, a folder kept from sessions, which can’t be a project.`,
            C.notProject,
          );
        case 'holds-other-workspace':
          return facts(
            `${f} holds a project of another workspace. A project here would reach into another workspace.`,
            `It names ${f}, which holds a project of another workspace.`,
            C.notProject,
          );
        case 'not-whole':
          return facts(
            'There is no folder there on this Mac. Type a whole folder, starting with / or ~.',
            `It names ${f}, which isn’t a folder on this Mac.`,
            C.notProject,
          );
        default: {
          const unknown: never = state.why;
          return unknown;
        }
      }
    default: {
      const unknown: never = state;
      return unknown;
    }
  }
}

/**
 * A folder as `project folder` takes it, from what a step names or the person types: `~` is the home folder, and only a
 * whole absolute path is asked about. `/` is answered here, as Rust takes no path that is the disk's top alone.
 */
export function folderToAsk(
  typed: string,
  home: string | null,
): { ask: string } | { answer: ProjectFolderStateV1 } | null {
  const raw = typed.trim();
  if (raw === '') return null;
  if (raw === '/') return { answer: { state: 'not-allowed', why: 'root' } };
  const trimmed = raw.length > 1 ? raw.replace(/\/+$/u, '') : raw;
  const expanded =
    trimmed === '~' ? home : trimmed.startsWith('~/') && home !== null ? `${home}${trimmed.slice(1)}` : trimmed;
  if (expanded === null || !isWholePath(expanded)) return { answer: { state: 'not-allowed', why: 'not-whole' } };
  return { ask: expanded };
}

/** A whole absolute path, as Rust's `FolderPath` takes one: no empty, `.` or `..` step, and no control characters. */
export function isWholePath(value: string): boolean {
  return (
    value.startsWith('/') &&
    value !== '/' &&
    !/[\p{Cc}\p{Cf}]/u.test(value) &&
    value
      .slice(1)
      .split('/')
      .every((step) => step !== '' && step !== '.' && step !== '..')
  );
}

/** A folder's last name, as a new project's name starts. */
export function folderName(folder: string): string {
  return folder.split('/').filter(Boolean).at(-1) ?? folder;
}
