/**
 * What the app can change in a draft so a workflow stays inside its workspace (design 2026-11-06-workspaces WS20, WS32, WS38;
 * boards `WorkflowRefused`, `WorkflowRefusedWorktree`): pure, JSON in and out, each a change the person presses for and then
 * saves and approves as ever. Nothing here decides what crosses: the event service's wall does, at approval and at use.
 */
import { copyOf, isObject, type JsonObject } from '../rule-editor/model.ts';
import { applyDelete, stepTitle } from './canvas.ts';
import type { ProjectV1 } from './types.ts';

/**
 * A route step's candidate for a project (WS38): its checkouts, or a folder project's folders, never a worktree, which a run
 * makes of a checkout. Before folder projects only checkouts were kept, which left a folder project with no folder.
 */
export function routeCandidateOf(project: ProjectV1): JsonObject {
  return {
    projectId: project.projectId,
    name: project.name,
    folders: project.folders
      .filter((folder) => folder.kind === 'checkout' || folder.kind === 'folder')
      .map((folder) => folder.folder),
    worktreeRoot: project.folders.find((folder) => folder.worktreeRoot !== null)?.worktreeRoot ?? null,
  };
}

function stepsOf(document: JsonObject): Record<string, JsonObject> {
  const flow = isObject(document.flow) ? document.flow : null;
  const steps = flow !== null && isObject(flow.steps) ? flow.steps : {};
  return Object.fromEntries(Object.entries(steps).filter((entry): entry is [string, JsonObject] => isObject(entry[1])));
}

/** A step's name as the canvas says it: the author's label, else what its kind is called. */
export function stepName(document: JsonObject, stepId: string | null): string {
  if (stepId === null) return 'Start';
  const step = stepsOf(document)[stepId];
  if (step === undefined) return stepId;
  return typeof step.label === 'string' && step.label.trim() !== '' ? step.label : stepTitle(document, step);
}

/** A worktree step whose route can choose a folder project (WS38, Task 5.1): refused at approval, in plain words. */
export interface WorktreeOnFolder {
  worktreeId: string;
  routeId: string;
  /** The folder projects its route can choose, by id and name. */
  folders: { projectId: string; name: string }[];
}

/** The route step a worktree step takes its project from, when that route has candidates; null otherwise. */
export function worktreeRoute(document: JsonObject, worktreeId: string): { routeId: string; route: JsonObject } | null {
  const steps = stepsOf(document);
  const step = steps[worktreeId];
  if (step === undefined || step.kind !== 'worktree' || typeof step.project !== 'string') return null;
  const route = steps[step.project];
  if (route === undefined || route.kind !== 'route' || !Array.isArray(route.candidates)) return null;
  return { routeId: step.project, route };
}

/** Every worktree step whose route step can choose a folder project, as the projects list says what each one is. */
export function worktreesOnFolders(document: JsonObject, projects: readonly ProjectV1[]): WorktreeOnFolder[] {
  const plain = new Map(
    projects.filter((project) => project.repo === null).map((project) => [project.projectId, project]),
  );
  return Object.keys(stepsOf(document)).flatMap((worktreeId) => {
    const found = worktreeRoute(document, worktreeId);
    if (found === null) return [];
    const { routeId, route } = found;
    const folders = (route.candidates as unknown[]).flatMap((candidate) => {
      if (!isObject(candidate) || typeof candidate.projectId !== 'string') return [];
      const project = plain.get(candidate.projectId);
      return project === undefined ? [] : [{ projectId: project.projectId, name: project.name }];
    });
    return folders.length === 0 ? [] : [{ worktreeId, routeId, folders }];
  });
}

/** The route step `routeId` without these candidates: Take scratch out of Which project?. */
export function takeOutOfRoute(document: JsonObject, routeId: string, projectIds: readonly string[]): JsonObject {
  const next = copyOf(document);
  const route = stepsOf(next)[routeId];
  if (route === undefined || !Array.isArray(route.candidates)) return document;
  route.candidates = route.candidates.filter(
    (candidate) => !(isObject(candidate) && projectIds.includes(String(candidate.projectId))),
  );
  return next;
}

/**
 * Work in the project's folder instead: the worktree step goes, what led to it leads where it went on to, and every session
 * step that worked in its worktree works in the folder of the project its route chose. With no worktree a session can't
 * accept edits, so one that did asks first, as a session in a folder does (WS38).
 */
export function workInProjectFolder(document: JsonObject, worktreeId: string): JsonObject {
  const next = copyOf(document);
  const steps = stepsOf(next);
  const worktree = steps[worktreeId];
  if (worktree === undefined || typeof worktree.project !== 'string') return document;
  const routeId = worktree.project;
  const after =
    isObject(worktree.next) && typeof worktree.next.otherwise === 'string' ? worktree.next.otherwise : 'end';
  for (const [id, step] of Object.entries(steps)) {
    if (id === worktreeId) continue;
    if (isObject(step.next))
      for (const [outcome, to] of Object.entries(step.next)) if (to === worktreeId) step.next[outcome] = after;
    if (Array.isArray(step.branches))
      step.branches = step.branches.map((branch) => (branch === worktreeId ? after : branch));
    if (isObject(step.in) && step.in.worktree === worktreeId) {
      step.in = { project: routeId };
      if (step.mode === 'acceptEdits') step.mode = 'manual';
    }
  }
  const flow = isObject(next.flow) ? next.flow : null;
  if (flow !== null && flow.start === worktreeId) flow.start = after === 'end' ? '' : after;
  return applyDelete(next, worktreeId);
}

/** The AI account a judge runs on, as the event service's `aiAccountOf` says (WS27); null for one the app can't read. */
export function judgeAccountOf(judge: unknown): string | null {
  if (!isObject(judge) || typeof judge.kind !== 'string') return null;
  switch (judge.kind) {
    case 'typesafe':
    case 'decision-model':
      return typeof judge.provider === 'string' ? judge.provider : null;
    case 'local-endpoint':
      return 'ollama';
    case 'laya':
      return 'laya';
    default:
      return null;
  }
}

/** Where a step keeps its judge: a judge step's ask, a route step's own, or the workflow's gate with no step. */
function askOf(document: JsonObject, stepId: string | null): JsonObject | null {
  if (stepId === null) return isObject(document.agentic) ? document.agentic : null;
  const step = stepsOf(document)[stepId];
  if (step === undefined) return null;
  if (step.kind === 'judge') return isObject(step.ask) ? step.ask : null;
  if (step.kind === 'route') return isObject(step.judge) ? step.judge : null;
  return null;
}

/** The AI account a step asks a model on: its judge's, or a session step's provider. */
export function aiAccountOfStep(document: JsonObject, stepId: string | null): string | null {
  const ask = askOf(document, stepId);
  if (ask !== null) return judgeAccountOf(ask.judge);
  const step = stepId === null ? undefined : stepsOf(document)[stepId];
  if (step !== undefined && (step.kind === 'find-session' || step.kind === 'start-session'))
    return typeof step.provider === 'string' ? step.provider : 'claude';
  return null;
}

/** Whether the step at `stepId` asks a judge the person can choose: Use TypeSafe instead changes it. */
export function asksAJudge(document: JsonObject, stepId: string | null): boolean {
  return askOf(document, stepId) !== null;
}

/** The draft with this judge at the step, as the step's own Judge choice writes one. */
export function withJudgeAt(document: JsonObject, stepId: string | null, judge: JsonObject): JsonObject {
  const next = copyOf(document);
  const ask = askOf(next, stepId);
  if (ask === null) return document;
  ask.judge = copyOf(judge);
  return next;
}
