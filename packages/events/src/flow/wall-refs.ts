import type { AgenticConditionV1 } from '../conditions/types.ts';
import type { ContextPart } from '../context/index.ts';
import type { FlowDocumentV1, FlowStep, Place, StepId, StepKind } from './types.ts';

/*
 * What a workflow's flow reaches outside itself (design 2026-11-06-workspaces WS20.1, §5.1), each by its step. Pure, and
 * total: every switch here ends in `never`, so a new step kind, context part or `Place` fails to compile until it says what
 * it reaches, and what a stored document holds at run time that this release does not know throws rather than reaching
 * nothing. The event service's `wallRefs` adds the rest of a workflow's document, and maps the last three kinds to AI
 * accounts, which this library cannot name. A wall check passes only on what this lists, so missing here means unchecked.
 */

export type FlowWallRef =
  | { readonly kind: 'folder'; readonly path: string; readonly via: 'place' | 'file'; readonly step: string | null }
  | { readonly kind: 'lane'; readonly lane: string; readonly step: string | null }
  | {
      readonly kind: 'project';
      readonly projectId: string;
      readonly folders: readonly string[];
      /** Where this step's worktree would be made: the root it names, or the default beside each folder. Empty when it makes none. */
      readonly worktreeRoots: readonly string[];
      readonly step: string;
    }
  | { readonly kind: 'target'; readonly targetId: string; readonly version: number; readonly step: string }
  | { readonly kind: 'chain'; readonly pattern: string }
  | { readonly kind: 'session'; readonly provider: string; readonly step: string }
  | { readonly kind: 'generate'; readonly provider: string; readonly step: string | null }
  | { readonly kind: 'judge'; readonly judge: AgenticConditionV1; readonly step: string }
  /** A Linear connection and team a step names itself (design 2026-11-22-describe-linear §6): Which team?, Find the thread's issue. */
  | {
      readonly kind: 'linear';
      readonly connection: { readonly id: string; readonly organization: string };
      readonly team: { readonly id: string; readonly key: string };
      readonly step: string;
    };

/** What each kind of step can reach. A kind with an empty list touches nothing outside, and says so here. */
export const STEP_REFS: Readonly<Record<StepKind, readonly FlowWallRef['kind'][]>> = Object.freeze({
  condition: [],
  judge: ['judge'],
  route: ['project', 'judge'],
  team: ['linear', 'judge'],
  'find-session': ['session', 'project', 'folder', 'lane'],
  'find-issue': ['linear'],
  'start-session': ['session', 'project', 'folder', 'lane'],
  worktree: ['project'],
  deliver: ['target'],
  wait: [],
  notify: [],
  split: [],
  raise: [],
});

/**
 * Where each field of a flow is read. Typed by the document's own keys, so a new field fails to compile here. `events`
 * names what the workflow raises, which the event fence holds at delivery, and never a thing it reaches.
 */
export const FLOW_FIELDS: Readonly<Record<keyof FlowDocumentV1, 'steps' | 'chain' | 'nothing'>> = Object.freeze({
  flowVersion: 'nothing',
  start: 'nothing',
  steps: 'steps',
  limits: 'nothing',
  events: 'nothing',
  on: 'chain',
  shadow: 'nothing',
});

/**
 * Each project a route step can choose, as the step `step` reaches it. One that makes or works in a worktree also reaches
 * the root it is made under, which need not be inside the project at all. A route it cannot find is a stored surprise.
 */
function candidatesOf(
  flow: FlowDocumentV1,
  routeId: StepId,
  step: StepId,
  reach: 'folders' | 'worktree',
): readonly FlowWallRef[] {
  const route = flow.steps[routeId];
  if (route?.kind !== 'route') throw new TypeError(`the step ${step} names ${routeId}, which is no route step`);
  return route.candidates.map(
    (candidate): FlowWallRef => ({
      kind: 'project',
      projectId: candidate.projectId,
      folders: candidate.folders,
      worktreeRoots:
        reach === 'folders'
          ? []
          : candidate.worktreeRoot !== null
            ? [candidate.worktreeRoot]
            : candidate.folders.map((folder) => `${folder}-wt`),
      step,
    }),
  );
}

/** What a find or start step's place reaches: a thread is the run's own account's, and reaches nothing else. */
function placeRefs(flow: FlowDocumentV1, place: Place, step: StepId): readonly FlowWallRef[] {
  if ('project' in place) return candidatesOf(flow, place.project, step, 'folders');
  if ('worktree' in place) {
    const worktree = flow.steps[place.worktree];
    if (worktree?.kind !== 'worktree')
      throw new TypeError(`the step ${step} names ${place.worktree}, which is no worktree step`);
    return candidatesOf(flow, worktree.project, step, 'worktree');
  }
  if ('folder' in place) return [{ kind: 'folder', path: place.folder, via: 'place', step }];
  if ('lane' in place) return [{ kind: 'lane', lane: place.lane, step }];
  if ('thread' in place) return [];
  const unknown: never = place;
  throw new TypeError(`a place of an unknown shape: ${JSON.stringify(unknown)}`);
}

function stepRefs(flow: FlowDocumentV1, id: StepId, step: FlowStep): readonly FlowWallRef[] {
  switch (step.kind) {
    case 'condition':
    case 'wait':
    case 'notify':
    case 'split':
    case 'raise':
      return [];
    case 'judge':
      return [{ kind: 'judge', judge: step.ask, step: id }];
    case 'route':
      return [
        ...candidatesOf(flow, id, id, 'folders'),
        ...(step.judge === undefined ? [] : [{ kind: 'judge', judge: step.judge, step: id } as const]),
      ];
    case 'team':
      return [
        ...step.candidates.map(
          (candidate) =>
            ({ kind: 'linear', connection: candidate.connection, team: candidate.team, step: id }) as const,
        ),
        { kind: 'judge', judge: step.judge, step: id } as const,
      ];
    case 'find-issue':
      return [{ kind: 'linear', connection: step.in.connection, team: step.in.team, step: id }];
    case 'find-session':
    case 'start-session':
      return [{ kind: 'session', provider: step.provider, step: id }, ...placeRefs(flow, step.in, id)];
    case 'worktree':
      return candidatesOf(flow, step.project, id, 'worktree');
    case 'deliver':
      return [{ kind: 'target', targetId: step.target.targetId, version: step.target.version, step: id }];
    default: {
      const unknown: never = step;
      throw new TypeError(`a flow step of an unknown kind: ${JSON.stringify(unknown)}`);
    }
  }
}

/** What one context part reaches, with no step: its target knows where it is delivered. */
export function contextPartWallRefs(part: ContextPart): readonly FlowWallRef[] {
  if ('generate' in part) return [{ kind: 'generate', provider: part.generate.provider, step: null }];
  if ('file' in part) return [{ kind: 'folder', path: part.file, via: 'file', step: null }];
  if ('text' in part || 'fields' in part || 'step' in part) return [];
  const unknown: never = part;
  throw new TypeError(`a context part of an unknown shape: ${JSON.stringify(unknown)}`);
}

/** Every outside reference a flow makes, its steps in sorted order, then what it is chained from. */
export function flowWallRefs(flow: FlowDocumentV1): readonly FlowWallRef[] {
  const refs: FlowWallRef[] = [];
  for (const id of Object.keys(flow.steps).sort()) refs.push(...stepRefs(flow, id, flow.steps[id] as FlowStep));
  for (const pattern of flow.on?.raised ?? []) refs.push({ kind: 'chain', pattern });
  return refs;
}
