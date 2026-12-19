import { realpath } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { aiAccountEnabledIn, CommsError, type Config, tenantOfAccountId, tenantOfAccounts } from '@agentcomms/core';
import { type CanonicalFullRuleDocument, targetLane } from '../domain/activation-documents.ts';
import { sqlTargetLane } from '../domain/lanes.ts';
import { type WallRef, wallRefs } from '../domain/wall-refs.ts';
import { tenantOfItem, workspacesSettled } from '../store/tenant-items.ts';
import { isInside, meetsStoredFolder, realOfWhereItWouldBe } from './agent-sessions.ts';
import { connectionForTarget, hasLinearConnections, workspacesUsingLinear } from './linear-connections.ts';
import {
  type HomeFacts,
  holds,
  isHomeHolding,
  meetsHolder,
  type ProjectHolder,
  readProjectHolders,
} from './project-holders.ts';
import { purgeUnreferencedSystemTargets, removeRetainedDeliveryTargetReference } from './target-version-references.ts';

/*
 * The wall (design 2026-11-06-workspaces WS14, WS20.2, WS21, WS32, §17): is everything a workflow's document names in the
 * one workspace its trigger accounts belong to, enabled and live? It reads no sender's words, stores nothing, and renews
 * nothing, so when a gap is fixed the workflow is simply no longer stopped (WS22).
 *
 * The checks live here and nowhere else, one per kind of reference, over the one visitor `wallRefs`. A reference it cannot
 * resolve is refused, never passed: a folder that has gone, a project that has been removed, a lane no active target
 * carries, a document this release cannot read. Folders are compared by real path, never by their words, since a session
 * runs at the real path and a symlink inside a checkout can lead out (§17). A project's stored folder was its own real path
 * when it was added: one that no longer is has been moved or swapped for a link, and holds nothing, whatever it leads to.
 *
 * A refusal names only the kind and the step (0.36.0's M3): nothing from the other side, so an agent learns nothing from
 * it. `wallProblems` is for the person's own `workflow check`, which may say more.
 *
 * Between migration 40 and the first adoption, a workflow stopped only by what adoption settles has crossed nothing yet, so at
 * use it waits rather than ends (`assertWall`'s `at-use`). Nothing goes out while it waits, and it is asked again from the start.
 *
 * What holds a folder is every project's folders, where its checkouts make worktrees and the worktrees runs made of it
 * (`project-holders.ts`). A project at the home folder (discover projects design §7.4) is the one that may hold another
 * workspace's, and the wall lets it: a folder another workspace's project holds is that workspace's, though the home
 * project holds it too. Nothing else is let through: a folder that is, or holds, another workspace's project folder,
 * worktree root or run's worktree stops, the home folder itself among them (security review of §7, findings 1 and 2).
 */

export interface WallContext {
  readonly database: DatabaseSync;
  readonly config: Config;
  /** The real path of a folder or file, or null when it cannot be found. */
  realFolder(path: string): Promise<string | null>;
  /** The workspace of the active target that carries this lane; null when none does, or that target isn't placed. */
  laneTenant(lane: string): string | null;
  /** Whether an active target carries this lane at all. */
  laneCarried(lane: string): boolean;
  /** Adoption's preview: the wall read as if what it would place were placed, so it lists only what would still cross. */
  readonly preview?: WallPreview | undefined;
  /**
   * Where the person's home folder really is, and what a project there never holds: asked only when a project could be at
   * it, and refused where the owner said nothing (`bindWallHome`).
   */
  home(): Promise<HomeFacts>;
}

/** What each event database's owner said of its person's home folder: one owner, one database, one home. */
const WALL_HOMES = new WeakMap<DatabaseSync, () => Promise<HomeFacts>>();

/**
 * Says, for every wall read over `database`, where the person's home folder really is and what a project there never
 * holds. The owner says it once, as it opens its database, so the wall at approval, at use and in every list reads the same.
 */
export function bindWallHome(database: DatabaseSync, home: () => Promise<HomeFacts>): void {
  WALL_HOMES.set(database, home);
}

/**
 * What the owner said of the home folder for this database. Asked only when a project could be the home one; with nothing
 * said, the read is refused rather than answered as no home (review of 03543e7ba, 6): every owner says it as it opens its
 * database, and a reader that has not would read a project at the home folder as one that holds what it never does.
 */
export async function boundWallHome(database: DatabaseSync): Promise<HomeFacts> {
  const home = WALL_HOMES.get(database);
  if (home === undefined)
    throw new CommsError('CONFIG', 'the wall does not know where the home folder is for this event database', {
      details: { reason: 'WALL_HOME_UNKNOWN' },
    });
  return home();
}

/** What adoption would place, and has not. `items` is keyed by kind and id, as `${kind}:${id}`. */
export interface WallPreview {
  readonly items: ReadonlyMap<string, string>;
  readonly projects: ReadonlyMap<string, string>;
  /** The connection this run would make of the old slot's key, with its teams' ids: read as if it were made. */
  readonly linear?: { readonly tenant: string; readonly teams: readonly string[] } | undefined;
}

/** Why a reference fails, for the person's own read. Closed, and it names nothing. */
export type WallWhy =
  | 'no-workspace'
  | 'not-placed'
  | 'other-workspace'
  | 'gone'
  | 'moved'
  | 'two-workspaces'
  | 'loose'
  | 'not-enabled'
  | 'no-connection'
  | 'lane-not-carried'
  | 'folder-project';

export interface WallProblem {
  readonly kind: WallRef['kind'];
  readonly step: string | null;
  readonly why: WallWhy;
  /** The reference itself: for the person's read alone, and never in a refusal. */
  readonly ref: WallRef | null;
}

/** What only adoption settles, so that before it has run they say nothing has crossed: it places, enables and connects. */
const ADOPTION_SETTLES: ReadonlySet<WallWhy> = new Set<WallWhy>(['not-placed', 'not-enabled', 'no-connection']);

/** The one way to wait: `TRANSIENT`, as a paused service is, so that every caller leaves its work where it is. */
export function wallAwaitsAdoption(): CommsError {
  return new CommsError('TRANSIENT', 'this workflow waits until this Mac has moved over to workspaces', {
    details: { reason: 'WALL_AWAITS_ADOPTION' },
    hint: 'Move this Mac over to workspaces: workspace adopt.',
  });
}

export function isWallAwaitingAdoption(error: unknown): boolean {
  return error instanceof CommsError && error.details?.reason === 'WALL_AWAITS_ADOPTION';
}

/** The one refusal: `APPROVAL_VOID`, with a closed kind and the step, and nothing else. */
export function wallRefusal(kind: WallRef['kind'], step: string | null): CommsError {
  return new CommsError('APPROVAL_VOID', 'this workflow reaches outside its workspace', {
    details: { reason: 'WALL_CROSSED', kind, step },
  });
}

export function isWallStopped(error: unknown): boolean {
  return error instanceof CommsError && error.details?.reason === 'WALL_CROSSED';
}

/** The id of the active target that carries `lane`, or null: a lane is its name, and one target carries it (B5). */
function laneCarrierOf(database: DatabaseSync, lane: string): string | null {
  const carrier = database
    .prepare(
      `SELECT json_extract(target.value, '$.targetId') AS target_id
         FROM active_versions AS pointer
         JOIN rule_versions AS stored ON stored.rule_id = pointer.object_id AND stored.version = pointer.version
         JOIN json_each(stored.document, '$.targets') AS target
        WHERE pointer.kind = 'rule' AND ${sqlTargetLane('target.value')} = ?
        ORDER BY pointer.object_id
        LIMIT 1`,
    )
    .get(lane) as { target_id: string } | undefined;
  return carrier?.target_id ?? null;
}

/** The workspace of the active target that carries `lane`. */
export function laneTenantOf(database: DatabaseSync, lane: string, preview?: WallPreview): string | null {
  const carrier = laneCarrierOf(database, lane);
  if (carrier === null) return null;
  return preview?.items.get(`target:${carrier}`) ?? tenantOfItem(database, 'target', carrier);
}

/** What the wall reads, as an owner reads it. */
export function wallContext(database: DatabaseSync, config: Config, preview?: WallPreview): WallContext {
  return {
    database,
    config,
    realFolder: (path) => realpath(path).catch(() => null),
    laneTenant: (lane) => laneTenantOf(database, lane, preview),
    laneCarried: (lane) => laneCarrierOf(database, lane) !== null,
    preview,
    home: () => boundWallHome(database),
  };
}

/** A project's workspace, once a person or adoption has placed it: until then its `personal` is only a column's default. */
function placedTenant(
  context: WallContext,
  project: { readonly id: string; readonly tenant: string; readonly placed_by: string | null },
): string | null {
  return context.preview?.projects.get(project.id) ?? (project.placed_by === null ? null : project.tenant);
}

/** A holder, with its project's workspace as the wall reads it: null while nothing has placed it (adoption's preview too). */
interface WallHolder {
  readonly holder: ProjectHolder;
  readonly tenant: string | null;
}

/** Every holder of every project, as the disk has it now. */
async function wallHolders(context: WallContext): Promise<readonly WallHolder[]> {
  return (await readProjectHolders(context.database, context.realFolder)).map((holder) => ({
    holder,
    tenant: placedTenant(context, {
      id: holder.projectId,
      tenant: holder.tenant,
      placed_by: holder.placed ? 'placed' : null,
    }),
  }));
}

/**
 * The one workspace of the accounts a workflow still has. One since removed has gone dark on its own, and the version stays
 * live for the rest (K6), so it is not the wall's to stop: nothing of it can be reached. With every account gone there is no
 * workspace, and that stops. Back with an id in another workspace, it is two workspaces again.
 */
export function workspaceOfLiveAccounts(config: Config, accountIds: readonly string[]): string | null {
  return tenantOfAccounts(
    config,
    accountIds.filter((id) => tenantOfAccountId(config, id) !== null),
  );
}

/** Whether a chain pattern names an active workflow of another workspace, by the namespace and workflow it says literally (W34). */
function chainCrosses(context: WallContext, rule: CanonicalFullRuleDocument, pattern: string, tenant: string): boolean {
  const [namespace, workflow] = pattern.split('.');
  const rows = context.database
    .prepare(
      `SELECT json_extract(stored.document, '$.source.accountIds') AS accounts
         FROM active_versions AS pointer
         JOIN rule_versions AS stored ON stored.rule_id = pointer.object_id AND stored.version = pointer.version
        WHERE pointer.kind = 'rule' AND pointer.object_id <> ?
          AND json_extract(stored.document, '$.flow.events.namespace') = ?
          AND json_extract(stored.document, '$.flow.events.workflow') = ?`,
    )
    .all(rule.ruleId, namespace ?? '', workflow ?? '') as unknown as readonly { readonly accounts: string }[];
  return rows.some(
    ({ accounts }) => workspaceOfLiveAccounts(context.config, JSON.parse(accounts) as string[]) !== tenant,
  );
}

/**
 * Everything in `rule` that the wall stops, in the order the document names them. Empty is the only pass. With no workspace
 * at all nothing else can be asked, so that is the one problem.
 */
export async function wallProblems(
  rule: CanonicalFullRuleDocument,
  context: WallContext,
): Promise<readonly WallProblem[]> {
  let refs: readonly WallRef[];
  try {
    refs = wallRefs(rule);
  } catch {
    // A stored value this release does not know: it reaches something this cannot name, so it stops.
    return [{ kind: 'trigger-accounts', step: null, why: 'gone', ref: null }];
  }
  const tenant = workspaceOfLiveAccounts(context.config, rule.source.accountIds);
  if (tenant === null) {
    const accounts = refs.find((ref) => ref.kind === 'trigger-accounts') ?? null;
    return [{ kind: 'trigger-accounts', step: null, why: 'no-workspace', ref: accounts }];
  }
  let held: readonly WallHolder[] | undefined;
  const holders = async (): Promise<readonly WallHolder[]> => {
    held ??= await wallHolders(context);
    return held;
  };
  let homeFacts: Promise<HomeFacts> | undefined;
  // Asked only when a project could be the home one: a folder project holding the path, or meeting it from another side.
  const home = (): Promise<HomeFacts> => {
    homeFacts ??= context.home();
    return homeFacts;
  };
  const inWorkspace = async (
    path: string,
    via?: 'file',
  ): Promise<'in' | 'gone' | 'moved' | 'two-workspaces' | 'loose' | 'not-placed'> => {
    // A file part's file may not be there yet, and the prompt says so: what the wall asks is where it would be.
    const real = (await context.realFolder(path)) ?? (via === 'file' ? await context.realFolder(dirname(path)) : null);
    if (real === null) return 'gone';
    const all = await holders();
    const facts = all.some(({ holder }) => holder.kind === 'folder' && meetsHolder(holder, real)) ? await home() : null;
    const homeReal = facts?.real ?? null;
    // A project at the home folder groups what it holds and gives no workflow anything (the owner: "grouping only, no
    // workflows"; review of 03543e7ba, 1): a folder it holds and no nearer project does is as loose as before §7. Only the
    // home folder itself is that project's own.
    const holding = (entry: WallHolder): boolean =>
      holds(entry.holder, real, facts) && !isHomeHolding(entry.holder, real, homeReal);
    if (all.some((entry) => entry.tenant === tenant && holding(entry))) {
      // A folder is one workspace's (WS38), so another's that is it, holds it or sits inside it lets neither side through:
      // a folder, a worktree root or a run's worktree. Only a project at the home folder that holds it does not count.
      const across = all.filter(
        (entry) =>
          entry.tenant !== tenant && meetsHolder(entry.holder, real) && !isHomeHolding(entry.holder, real, homeReal),
      );
      if (across.length === 0) return 'in';
      return across.some((entry) => entry.tenant !== null) ? 'two-workspaces' : 'not-placed';
    }
    // In a project nothing has placed yet: no workspace may pass for it, and adoption will say whose it is.
    if (all.some((entry) => entry.tenant === null && holding(entry))) return 'not-placed';
    // Named by a path whose project's folder is no longer there: that project is the person's to put right.
    const named = ({ holder }: WallHolder): boolean =>
      holder.kind === 'folder' && holder.real !== holder.stored && isInside(path, holder.stored);
    if (all.some((entry) => entry.tenant === tenant && named(entry))) return 'moved';
    return 'loose';
  };
  /** A worktree root need not be inside its project, so all it is asked is whether it reaches into another workspace. */
  const rootReaches = async (root: string): Promise<WallWhy | null> => {
    const real = await realOfWhereItWouldBe(root, context.realFolder);
    const met = (await holders()).filter(
      ({ holder, tenant: itsOwn }) =>
        itsOwn !== tenant && holder.kind === 'folder' && meetsStoredFolder(real, holder.stored, holder.real),
    );
    if (met.length === 0) return null;
    // Another workspace's project at the home folder holding where this one makes worktrees is the one that does not count.
    const homeReal = (await home()).real;
    const reaching = met.filter(({ holder }) => !isHomeHolding(holder, real, homeReal));
    if (reaching.length === 0) return null;
    return reaching.some((entry) => entry.tenant !== null) ? 'other-workspace' : 'not-placed';
  };
  const placed = (kind: 'target' | 'subscriber', id: string): string | null =>
    context.preview?.items.get(`${kind}:${id}`) ?? tenantOfItem(context.database, kind, id);
  const problems: WallProblem[] = [];
  const stop = (ref: WallRef, step: string | null, why: WallWhy): void => {
    problems.push({ kind: ref.kind, step, why, ref });
  };
  for (const ref of refs) {
    switch (ref.kind) {
      case 'trigger-accounts':
        break;
      case 'target': {
        const itsOwn = placed('target', ref.targetId);
        if (itsOwn !== tenant) stop(ref, ref.step, itsOwn === null ? 'not-placed' : 'other-workspace');
        break;
      }
      case 'subscriber': {
        const itsOwn = placed('subscriber', ref.subscriberId);
        if (itsOwn !== tenant) stop(ref, null, itsOwn === null ? 'not-placed' : 'other-workspace');
        break;
      }
      case 'folder': {
        const where = await inWorkspace(ref.path, ref.via === 'file' ? 'file' : undefined);
        if (where !== 'in') stop(ref, ref.step, where);
        break;
      }
      case 'lane': {
        // A target of this document carries it as soon as it is approved: the target's own reference holds that one.
        if (rule.targets.some((target) => targetLane(target) === ref.lane)) break;
        const carrier = context.laneTenant(ref.lane);
        if (carrier === tenant) break;
        if (carrier !== null) stop(ref, ref.step, 'other-workspace');
        else stop(ref, ref.step, context.laneCarried(ref.lane) ? 'not-placed' : 'lane-not-carried');
        break;
      }
      case 'project': {
        const project = context.database
          .prepare('SELECT id, tenant, repo, placed_by FROM projects WHERE id = ?')
          .get(ref.projectId) as
          | {
              readonly id: string;
              readonly tenant: string;
              readonly repo: string | null;
              readonly placed_by: string | null;
            }
          | undefined;
        if (project === undefined) {
          stop(ref, ref.step, 'gone');
          break;
        }
        const itsOwn = placedTenant(context, project);
        if (itsOwn !== tenant) {
          stop(ref, ref.step, itsOwn === null ? 'not-placed' : 'other-workspace');
          break;
        }
        // A worktree needs a checkout, and a folder project has none (WS38).
        if (project.repo === null && rule.flow?.steps[ref.step]?.kind === 'worktree') {
          stop(ref, ref.step, 'folder-project');
          break;
        }
        let reached: WallWhy | null = null;
        for (const folder of ref.folders) {
          const where = await inWorkspace(folder);
          if (where !== 'in') {
            reached = where === 'loose' ? 'other-workspace' : where;
            break;
          }
        }
        for (const root of ref.worktreeRoots) reached ??= await rootReaches(root);
        if (reached !== null) stop(ref, ref.step, reached);
        break;
      }
      case 'ai-account':
        if (!aiAccountEnabledIn(context.config, ref.account, tenant)) stop(ref, ref.step, 'not-enabled');
        break;
      case 'linear': {
        const target = rule.targets.find((each) => each.targetId === ref.targetId && each.version === ref.version) as {
          readonly team: { readonly id: string };
          readonly connection?: { id: string; organization: string };
        };
        const adopting = context.preview?.linear;
        if (ref.connection === null && adopting !== undefined) {
          if (adopting.tenant !== tenant || !adopting.teams.includes(target.team.id))
            stop(ref, ref.step, 'no-connection');
          break;
        }
        // On a Mac that has not moved over the old slot still decides, until it goes (§13, Task 4.7), but it has one key and
        // no workspace of its own. So it passes only while one workspace uses Linear. Any more, and nobody has said which it
        // belongs to, so they all stop, and adoption lists them.
        if (ref.connection === null && !hasLinearConnections(context.database)) {
          const using = new Set(workspacesUsingLinear(context.database, context.config)).add(tenant);
          if (using.size > 1) stop(ref, ref.step, 'no-connection');
          break;
        }
        if (connectionForTarget(context.database, target, tenant) === null) stop(ref, ref.step, 'no-connection');
        break;
      }
      case 'chain':
        if (chainCrosses(context, rule, ref.pattern, tenant)) stop(ref, null, 'other-workspace');
        break;
      // A step's own Linear connection and team (design 2026-11-22-describe-linear §6): as a Linear target's are.
      case 'linear-team':
        if (connectionForTarget(context.database, { team: ref.team, connection: ref.connection }, tenant) === null)
          stop(ref, ref.step, 'no-connection');
        break;
      default: {
        const unknown: never = ref;
        throw new TypeError(`a wall reference of an unknown kind: ${JSON.stringify(unknown)}`);
      }
    }
  }
  return problems;
}

/**
 * A delivery that met the wall before anything left (WS22): it ends cancelled and content-free, as a removed account's does,
 * and is never tried again. Nothing is revoked: the next message after the gap is fixed goes through as usual. Inside the
 * caller's transaction. A delivery already settled is left as it is.
 */
export function endWallStoppedDelivery(database: DatabaseSync, deliveryId: string, now: number): void {
  const cancelled = database
    .prepare(
      `UPDATE deliveries SET state = 'cancelled', encrypted_record = NULL, lease_until = NULL, next_at = NULL,
              last_error_code = 'WALL'
        WHERE id = ? AND state IN ('queued', 'retryable', 'disclosing')`,
    )
    .run(deliveryId).changes;
  if (cancelled === 0) return;
  for (const target of removeRetainedDeliveryTargetReference(database, deliveryId))
    purgeUnreferencedSystemTargets(database, { ...target, now });
}

/**
 * Whether what stops this workflow is only what the first adoption settles, so that nothing has crossed yet. A real crossing
 * beside it stops as usual: nothing adoption can do would let that one through.
 */
export function waitsForAdoption(database: DatabaseSync, problems: readonly WallProblem[]): boolean {
  return problems.length > 0 && problems.every(({ why }) => ADOPTION_SETTLES.has(why)) && !workspacesSettled(database);
}

/** A delivery waiting for adoption, left as it is and tried again later, so a full batch of them can't hold back the rest. */
export function holdDeliveryForAdoption(database: DatabaseSync, deliveryId: string, until: number): void {
  database
    .prepare("UPDATE deliveries SET next_at = ? WHERE id = ? AND state IN ('queued', 'retryable')")
    .run(until, deliveryId);
}

/**
 * Refuses a workflow that crosses the wall, naming the first thing that does by its kind and step alone. `at-use` is a delivery
 * claimed, a message evaluated or a run's next step: stopped only by what the first adoption settles, it waits instead, with
 * nothing sent and nothing ended, and the wall asks again from the start. Approving something new never waits: it is refused.
 */
export async function assertWall(
  rule: CanonicalFullRuleDocument,
  context: WallContext,
  when: 'approval' | 'at-use' = 'approval',
): Promise<void> {
  const problems = await wallProblems(rule, context);
  const [first] = problems;
  if (first === undefined) return;
  if (when === 'at-use' && waitsForAdoption(context.database, problems)) throw wallAwaitsAdoption();
  throw wallRefusal(first.kind, first.step);
}
