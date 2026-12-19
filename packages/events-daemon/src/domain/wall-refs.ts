import { type ContextPart, contextPartWallRefs, type FlowWallRef, flowWallRefs } from '@agentcomms/events';
import type { CanonicalFullRuleDocument, TargetDocument } from './activation-documents.ts';
import { aiAccountOf } from './ai-accounts.ts';
import type { CanonicalJudgeDocument } from './judges.ts';

/*
 * Every outside reference a workflow's document makes, by kind and step (design 2026-11-06-workspaces WS20.1, §5.1). One
 * visitor, pure and total: the checks at approval and at use, `aiAccountsUsedBy` and adoption's list of what crosses all
 * read this, so a reference this lists is checked everywhere and a reference it misses nowhere. Its switches end in
 * `never`, and `WALL_KEYS` is held against the document's fields, so a new field or kind fails to compile or fails a test.
 * A stored value this release does not know throws a `TypeError`, never a quiet nothing, and the wall reads that as refused.
 */

export type WallRef =
  | { readonly kind: 'trigger-accounts'; readonly accountIds: readonly string[] }
  | { readonly kind: 'target'; readonly targetId: string; readonly version: number; readonly step: string | null }
  | { readonly kind: 'subscriber'; readonly subscriberId: string; readonly version: number }
  | {
      readonly kind: 'folder';
      readonly path: string;
      readonly via: 'session-target' | 'place' | 'file';
      readonly step: string | null;
    }
  | { readonly kind: 'lane'; readonly lane: string; readonly step: string | null }
  | {
      readonly kind: 'project';
      readonly projectId: string;
      readonly folders: readonly string[];
      /** Where a worktree this step makes or works in goes: that is where its session runs. Empty when there is none. */
      readonly worktreeRoots: readonly string[];
      readonly step: string;
    }
  | {
      readonly kind: 'ai-account';
      readonly account: string;
      readonly via: 'judge' | 'session' | 'generate';
      readonly step: string | null;
    }
  | {
      readonly kind: 'linear';
      readonly targetId: string;
      readonly version: number;
      readonly teamId: string;
      readonly connection: string | null;
      readonly step: string | null;
    }
  | { readonly kind: 'chain'; readonly pattern: string }
  /**
   * A Linear connection and team a flow step names itself, not through a target (design 2026-11-22-describe-linear §6):
   * Which team?'s candidates and Find the thread's issue. Each must be a connection of this workflow's workspace that may
   * use that team, as a Linear target's must.
   */
  | {
      readonly kind: 'linear-team';
      readonly connection: { readonly id: string; readonly organization: string };
      readonly team: { readonly id: string; readonly key: string };
      readonly step: string;
    };

/**
 * What each field of a workflow document can reach. An empty list is a decision: this field reaches nothing outside the
 * document. `judges` is empty because canonicalisation refuses anything but an empty list: a gate's judge is `agentic`'s.
 */
export const WALL_KEYS: Readonly<Record<keyof CanonicalFullRuleDocument, readonly WallRef['kind'][]>> = Object.freeze({
  ruleId: [],
  version: [],
  source: ['trigger-accounts'],
  event: [],
  condition: [],
  agentic: ['ai-account'],
  mapping: [],
  cloudEventType: [],
  targets: ['target', 'folder', 'lane', 'ai-account', 'linear'],
  subscribers: ['subscriber'],
  judges: [],
  deliveryRateCap: [],
  retention: [],
  flow: ['target', 'folder', 'lane', 'project', 'ai-account', 'chain', 'linear-team'],
});

/** A flow's or a context part's reference, in the terms of this workspace's wall. A target is `wallRefs`' own to read. */
function fromFlow(ref: Exclude<FlowWallRef, { readonly kind: 'target' }>): WallRef {
  switch (ref.kind) {
    case 'folder':
    case 'lane':
    case 'project':
    case 'chain':
      return ref;
    case 'session':
      return {
        kind: 'ai-account',
        account: aiAccountOf({ session: ref.provider as 'claude' | 'codex' }),
        via: 'session',
        step: ref.step,
      };
    case 'generate':
      return {
        kind: 'ai-account',
        account: aiAccountOf({ generate: ref.provider as 'openrouter' | 'anthropic' }),
        via: 'generate',
        step: ref.step,
      };
    case 'judge':
      return {
        kind: 'ai-account',
        account: aiAccountOf({ judge: ref.judge.judge as unknown as CanonicalJudgeDocument }),
        via: 'judge',
        step: ref.step,
      };
    case 'linear':
      return { kind: 'linear-team', connection: ref.connection, team: ref.team, step: ref.step };
    default: {
      const unknown: never = ref;
      throw new TypeError(`a flow reference of an unknown kind: ${JSON.stringify(unknown)}`);
    }
  }
}

function partRefs(part: ContextPart, step: string | null): readonly WallRef[] {
  return contextPartWallRefs(part).map((ref) => {
    if (ref.kind === 'target') throw new TypeError('a context part names no target');
    return fromFlow({ ...ref, step } as Exclude<FlowWallRef, { readonly kind: 'target' }>);
  });
}

function sessionFindRefs(
  target: Extract<TargetDocument, { kind: 'session' }>,
  step: string | null,
): readonly WallRef[] {
  const find = target.find;
  if ('folder' in find) return [{ kind: 'folder', path: find.folder, via: 'session-target', step }];
  if ('lane' in find) return [{ kind: 'lane', lane: find.lane, step }];
  if ('flow' in find) return [];
  const unknown: never = find;
  throw new TypeError(`a session target's find of an unknown shape: ${JSON.stringify(unknown)}`);
}

function targetRefs(target: TargetDocument, step: string | null): readonly WallRef[] {
  const own: WallRef = { kind: 'target', targetId: target.targetId, version: target.version, step };
  switch (target.kind) {
    case 'dry-run':
      return [];
    case 'webhook':
    case 'sse':
      return [own];
    case 'queue':
      return target.lane === undefined ? [own] : [own, { kind: 'lane', lane: target.lane.name, step }];
    case 'session':
      return [
        own,
        ...sessionFindRefs(target, step),
        { kind: 'ai-account', account: aiAccountOf({ session: target.provider }), via: 'session', step },
        ...target.context.flatMap((part) => partRefs(part, step)),
      ];
    case 'linear':
    case 'linear-change':
      return [
        own,
        {
          kind: 'linear',
          targetId: target.targetId,
          version: target.version,
          teamId: target.team.id,
          connection: target.connection?.id ?? null,
          step,
        },
      ];
    default: {
      const unknown: never = target;
      throw new TypeError(`a target of an unknown kind: ${JSON.stringify(unknown)}`);
    }
  }
}

/**
 * Every outside reference `rule` makes, each place once: its trigger accounts, its gate's judge, its targets and what they
 * name, the subscribers its SSE targets bind, and each flow step's. A target a deliver step names is read from the
 * document's target, under that step's id; one no step names has none. A dry-run target touches nothing, so it gives none.
 */
export function wallRefs(rule: CanonicalFullRuleDocument): readonly WallRef[] {
  const fromSteps = rule.flow === undefined ? [] : flowWallRefs(rule.flow);
  const delivered = new Map<string, string>();
  const refs: WallRef[] = [{ kind: 'trigger-accounts', accountIds: rule.source.accountIds }];
  if (rule.agentic !== undefined)
    refs.push({ kind: 'ai-account', account: aiAccountOf({ judge: rule.agentic.judge }), via: 'judge', step: null });
  const key = (id: string, version: number): string => JSON.stringify([id, version]);
  for (const ref of fromSteps) {
    if (ref.kind !== 'target') continue;
    const named = key(ref.targetId, ref.version);
    if (!delivered.has(named)) delivered.set(named, ref.step);
  }
  for (const target of rule.targets)
    refs.push(...targetRefs(target, delivered.get(key(target.targetId, target.version)) ?? null));
  for (const subscriber of rule.subscribers)
    refs.push({ kind: 'subscriber', subscriberId: subscriber.subscriberId, version: subscriber.version });
  const known = new Set(rule.targets.map((target) => key(target.targetId, target.version)));
  for (const ref of fromSteps) {
    if (ref.kind !== 'target') refs.push(fromFlow(ref));
    // A deliver step whose target the document does not hold is refused by canonicalisation; if one is stored, it is
    // still a reference, and one that the wall can only refuse.
    else if (!known.has(key(ref.targetId, ref.version))) refs.push(ref);
  }
  const seen = new Set<string>();
  return refs.filter((ref) => {
    const each = JSON.stringify(ref);
    if (seen.has(each)) return false;
    seen.add(each);
    return true;
  });
}
