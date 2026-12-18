import { randomInt } from 'node:crypto';
import { mkdir, open, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  type CliHandoffs,
  CommsError,
  handoffSentenceToFill,
  type LooseningConsent,
  type ProfileSlackTarget,
} from '@agentcomms/core';
import type { InstallMode } from '../manifest.ts';
import { safeSlackFailureText } from './authorize.ts';

/**
 * A sign-in that outlives the command that started it.
 *
 * The obvious design keeps the PKCE verifier in a variable and waits for the browser. It works at a terminal and
 * fails for the case this package exists to serve: an agent's shell call returns in seconds and consent takes
 * minutes, so by the time somebody has found the Slack tab, approved, and been redirected, the process holding
 * the verifier is long gone and the code it receives cannot be exchanged by anyone.
 *
 * So the verifier is written down, once, under 0600, with a ten-minute life — and `--finish` claims it. The
 * Gmail side reached the same shape for the same reason, and the parallel is deliberate: two flows that look
 * alike are two flows somebody can reason about together.
 *
 * What is on disk is a PKCE verifier and a `state`, not a credential. Both are useless after the flow completes
 * or expires, and the claim below is atomic so two `--finish` calls cannot both spend one.
 */

export const FLOW_TTL_MS: number = 10 * 60_000;
export const FLOW_ID_PATTERN: RegExp = /^sfl_[A-Za-z0-9]{22}$/;

export interface SlackFlow {
  readonly flowId: string;
  readonly mode: InstallMode;
  /** The alias the workspace will be connected under. */
  readonly alias: string;
  /** Present on a reauth: the account this must turn out to be, checked before anything is replaced. */
  readonly expect?:
    | {
        readonly accountId: string;
        readonly workspaceId: string;
        readonly userId: string;
        readonly oauthClientId?: string | undefined;
        readonly appId?: string | undefined;
        /**
         * The credential this renewal replaces.
         *
         * A renewal keeps the account's id, so the id cannot say whether another renewal landed first; this can. A
         * flow started by an earlier version has none, and is bound to the id alone — which still strands nothing,
         * because the credential a renewal replaces is read under the config lock.
         */
        readonly secretRef?: string | undefined;
      }
    | undefined;
  readonly clientId: string;
  /** The exact profile app selected at start; absent from own-app and older flows. Display fields are neutralised. */
  readonly profile?: ProfileSlackTarget | undefined;
  /** Only this bound profile reauth may move away from the source app. */
  readonly transition?: 'profile-app' | undefined;
  /**
   * The consent a person gave to widen this workspace's access: a change approval claimed as the sign-in started,
   * bound to the values it moves between and the account it moves them on.
   *
   * On the flow rather than gathered at `--finish`, because `--finish` may be headless and may be a different
   * process entirely — which is the whole reason the two-step form exists. The person consented before the sign-in
   * was started, which is also the moment they were shown what they were about to change.
   *
   * It sits beside the PKCE verifier under the same 0600 file and the same ten-minute life. Anything that can
   * read this file can already finish the sign-in.
   */
  readonly consent?: LooseningConsent | undefined;
  /**
   * Where the app's client secret is, for a client-secret sign-in (design 2026-10-15 S1, revised): a reference into the
   * secret store, never the secret. Absent for a PKCE sign-in, which proves itself with `verifier` instead. A secret
   * typed for this sign-in is in a slot of its own (`pendingClientSecretRefFor`); one a renewal reuses, in the app's.
   */
  readonly clientSecretRef?: string | undefined;
  readonly verifier: string;
  readonly state: string;
  readonly redirectUrl: string;
  readonly port: number;
  /**
   * The detached listener holding that port open, once it has said it is ready: its process, for a look at whether it
   * is still there. Never a signal's target (the owner's decision, 2026-11-28): the listener is asked to end through its
   * flow's stop file ({@link listenerStopFile}), and a number read from this file may be another process's by then.
   */
  readonly listenerPid?: number | undefined;
  readonly createdAt: string;
  readonly expiresAt: string;
}

/**
 * What the detached listener saw, left for `--finish` to collect.
 *
 * A separate file from the flow itself, written by a different process. Keeping them apart means the listener
 * never rewrites the record holding the PKCE verifier, so a crash mid-write cannot destroy the one thing that
 * makes the code exchangeable.
 */
export type FlowOutcome =
  | { readonly code: string; readonly at?: string | undefined }
  | { readonly error: string; readonly description?: string | undefined; readonly at?: string | undefined };

/**
 * Where a sign-in keeps the client secret a person typed for it, until Slack has accepted it: by the Client ID it was
 * started with and the sign-in's own id. Moved under the app's id once the sign-in is saved, and deleted with the flow
 * however it ends — so a mistyped secret, on a first sign-in or a renewal, never stands where a working one is kept.
 *
 * Its own slot per sign-in, not one per Client ID: a sign-in that ends unfinished takes its secret with it, and one
 * started again for the same app before the first was over must keep its own.
 */
export function pendingClientSecretRefFor(clientId: string, flowId: string): string {
  return `slack/client-secret/pending/${clientId}/${flowId}`;
}

/**
 * The client secret this flow was given to keep until Slack accepted it, and nothing else names — or undefined. A flow
 * started before 0.37 kept it by the Client ID alone, and is recognised by that.
 */
export function stagedClientSecretRefOf(flow: SlackFlow): string | undefined {
  const ref = flow.clientSecretRef;
  if (ref === undefined) return undefined;
  return ref === pendingClientSecretRefFor(flow.clientId, flow.flowId) ||
    ref === `slack/client-secret/pending/${flow.clientId}`
    ? ref
    : undefined;
}

const BASE62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/**
 * `randomInt`, not `byte % 62`.
 *
 * 256 is not a multiple of 62, so reducing a random byte modulo 62 makes the first eight characters of the
 * alphabet a quarter likelier than the rest (5 chances in 256 against 4). Small, and a flow id is not what secures a sign-in —
 * the `state` and the PKCE verifier are — but it is the kind of small that code scanning is right to refuse, and
 * `randomInt` rejects the out-of-range values instead of folding them back in. `@agentcomms/core` does it this way
 * for challenges, and the Gmail package for its own flow ids.
 */
export function newFlowId(): string {
  let out = '';
  for (let i = 0; i < 22; i += 1) out += BASE62[randomInt(BASE62.length)];
  return `sfl_${out}`;
}

function flowDir(stateDir: string): string {
  return join(stateDir, 'slack', 'flows');
}

function flowPath(stateDir: string, flowId: string, suffix = '.json'): string {
  if (!FLOW_ID_PATTERN.test(flowId)) {
    // The id reaches this from a command line, and it is about to become a path. A pattern check here is what
    // stops `../` being one.
    throw new CommsError('USAGE', `${flowId} is not a sign-in id`, {
      hint: 'Use the id `workspace add --start` printed.',
    });
  }
  return join(flowDir(stateDir), `${flowId}${suffix}`);
}

/**
 * The file that asks a flow's detached listener to end (`askToStop`, from `@agentcomms/core`): beside its record. The
 * listener watches it, and its record, and ends itself when the one appears or the other goes. Nothing signals it.
 */
export function listenerStopFile(stateDir: string, flowId: string): string {
  return flowPath(stateDir, flowId, '.stop');
}

/** A flow's record, whose going also ends its listener. */
export function flowRecordFile(stateDir: string, flowId: string): string {
  return flowPath(stateDir, flowId);
}

/**
 * Writes a freshly created claim marker, and gives the claim back if that fails.
 *
 * The create is the claim; this is bookkeeping, and bookkeeping failing is not a reason to hold the claim. A write
 * that fails after the create has succeeded would otherwise leave a marker claiming the flow for nobody, so it
 * could never be finished.
 *
 * A failed **close** after a successful write is different, and deliberately kept: the marker exists and says who
 * holds it, which is everything a claim is. Releasing it there would open the flow to a second finisher while the
 * first is still exchanging its code.
 *
 * Its own function so both cases can be forced in a test. They cannot be reached through the filesystem.
 */
export async function fillMarker(
  handle: { writeFile(data: string): Promise<unknown>; close(): Promise<unknown> },
  release: () => Promise<unknown>,
  contents: string,
): Promise<void> {
  try {
    await handle.writeFile(contents);
  } catch (error) {
    await handle.close().catch(() => undefined);
    await release();
    throw error;
  }
  await handle.close().catch(() => undefined);
}

export interface FlowStore {
  save(flow: SlackFlow): Promise<void>;
  /** Reads without consuming. Used to report what is pending, never to complete one. */
  peek(flowId: string): Promise<SlackFlow | null>;
  /** Like `peek`, but a missing or expired flow is an error with the command that starts a new one. */
  get(flowId: string): Promise<SlackFlow>;
  /** Records what the listener learned once it bound — the port it actually got, and its own pid. */
  patch(flowId: string, patch: Partial<SlackFlow>): Promise<SlackFlow>;
  /** Written by the detached listener; read by `--finish`. */
  recordOutcome(flowId: string, outcome: FlowOutcome): Promise<void>;
  readOutcome(flowId: string): Promise<FlowOutcome | null>;
  /**
   * Takes the flow, so nothing else can.
   *
   * The claim is a separate file created with `O_EXCL`, which is the only part of this that is actually atomic.
   * Reading the record and then deleting it is not: two processes can both finish the read before either delete
   * runs, and both deletes then succeed — so both would exchange the same code. Slack refuses the second, and
   * the first has already written a credential, which reports a failure for a sign-in that worked.
   */
  claim(flowId: string, signal?: AbortSignal): Promise<SlackFlow>;
  discard(flowId: string): Promise<void>;
  /** Every flow that has not expired, newest first. */
  pending(): Promise<SlackFlow[]>;
}

/**
 * The sign-ins waiting in `stateDir`. `handoffs` make the command a refusal names — a sign-in started again — located
 * from the installation printing it (`SlackContext.handoffs`), or say why there is none here. `forget` deletes a secret
 * a discarded flow was keeping (`stagedClientSecretRefOf`): the secret store is the context's, not this file's.
 */
export function openFlowStore(
  stateDir: string,
  now: () => Date,
  handoffs: CliHandoffs,
  options: { forget?: ((ref: string) => Promise<void>) | undefined } = {},
): FlowStore {
  // The workspace's name is the person's to give again: the agent fills it in.
  const startAgain = (before: string): string =>
    handoffSentenceToFill(handoffs.own(['workspace', 'add']), ['<name>'], (command) => `${before} ${command}.`, {
      instead: `${before} slack_workspace_add from a chat.`,
    });
  return {
    async save(flow) {
      await mkdir(flowDir(stateDir), { recursive: true, mode: 0o700 });
      const safe = flow.profile
        ? {
            ...flow,
            profile: {
              ...flow.profile,
              label: safeSlackFailureText(flow.profile.label),
              workspaceName: safeSlackFailureText(flow.profile.workspaceName),
            },
          }
        : flow;
      await writeFile(flowPath(stateDir, flow.flowId), JSON.stringify(safe), { mode: 0o600 });
    },

    async peek(flowId) {
      let flow: SlackFlow;
      try {
        flow = JSON.parse(await readFile(flowPath(stateDir, flowId), 'utf8')) as SlackFlow;
      } catch {
        return null;
      }
      if (Date.parse(flow.expiresAt) > now().getTime()) return flow;
      /*
       * Swept, not merely reported as absent.
       *
       * A flow file holds a PKCE verifier. Saying "there is nothing there" while leaving it on disk means the
       * only thing that ever removes one is somebody calling `pending()`, and nothing in the product does.
       */
      await this.discard(flowId);
      return null;
    },

    async get(flowId) {
      const flow = await this.peek(flowId);
      if (!flow) {
        throw new CommsError('NOT_FOUND', 'that sign-in is not waiting to be finished', {
          hint: `It may have been completed already, or expired. ${startAgain('Start again with')}`,
        });
      }
      return flow;
    },

    async patch(flowId, patch) {
      const next = { ...(await this.get(flowId)), ...patch };
      await this.save(next);
      return next;
    },

    async recordOutcome(flowId, outcome) {
      const safe =
        'error' in outcome
          ? {
              ...outcome,
              error: safeSlackFailureText(outcome.error),
              ...(outcome.description ? { description: safeSlackFailureText(outcome.description) } : {}),
            }
          : outcome;
      await mkdir(flowDir(stateDir), { recursive: true, mode: 0o700 });
      await writeFile(
        flowPath(stateDir, flowId, '.outcome.json'),
        JSON.stringify({ ...safe, at: now().toISOString() }),
        { mode: 0o600 },
      );
    },

    async readOutcome(flowId) {
      try {
        return JSON.parse(await readFile(flowPath(stateDir, flowId, '.outcome.json'), 'utf8')) as FlowOutcome;
      } catch {
        return null;
      }
    },

    async claim(flowId, signal) {
      const path = flowPath(stateDir, flowId);
      const marker = flowPath(stateDir, flowId, '.claim');
      /*
       * Acquire first, read second — the order is the guarantee.
       *
       * `wx` is `O_EXCL`: the kernel creates the file for exactly one caller and fails for everybody else. But a
       * marker only helps if nothing is trusted before it exists. Reading the record first let a delayed caller
       * hold the flow in memory, wait while the winner finished and `discard` removed both files, then create a
       * fresh marker and exchange the same code with the copy it already had.
       *
       * Holding the marker before reading closes that: a caller arriving after the winner has discarded
       * acquires a marker for a flow that no longer exists, finds nothing, and lets the marker go. The record's
       * absence *is* the tombstone — which is also why `discard` removes the record before the marker.
       */
      await mkdir(flowDir(stateDir), { recursive: true, mode: 0o700 });
      // The preparation above yields. Until the atomic open below begins, cancellation owns no outcome.
      signal?.throwIfAborted();
      let handle: Awaited<ReturnType<typeof open>>;
      try {
        handle = await open(marker, 'wx', 0o600);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        throw new CommsError('NOT_FOUND', 'that sign-in has already been finished', {
          hint: `Each sign-in completes once. ${startAgain('Start another with')}`,
        });
      }
      /*
       * Acquired, so every failure from here on has to give the marker back.
       *
       * Creating the file and writing to it were one `try`, so a write or close that failed after the create
       * had succeeded threw straight out — leaving a marker that claimed the flow for nobody, and a flow that
       * could then never be finished. The create is the claim; what follows is bookkeeping, and bookkeeping
       * failing is not a reason to hold the claim.
       */
      await fillMarker(
        handle,
        () => rm(marker, { force: true }),
        JSON.stringify({ pid: process.pid, at: now().toISOString() }),
      );

      let flow: SlackFlow;
      try {
        flow = JSON.parse(await readFile(path, 'utf8')) as SlackFlow;
      } catch {
        // Nothing to claim after all — let the marker go, so it does not stand as a claim on nothing.
        await rm(marker, { force: true });
        throw new CommsError('NOT_FOUND', 'that sign-in is not waiting to be finished', {
          hint: `It may have been completed already, or expired. ${startAgain('Start again with')}`,
        });
      }
      if (Date.parse(flow.expiresAt) <= now().getTime()) {
        await this.discard(flowId);
        throw new CommsError('NOT_FOUND', 'that sign-in expired before it was finished', {
          hint: `Sign-ins last ten minutes. ${startAgain('Start again with')}`,
        });
      }
      return flow;
    },

    async discard(flowId) {
      /*
       * The client secret a person typed for this sign-in, read before the record goes: only the record names it.
       *
       * Every way a sign-in ends unfinished comes here — refused, cancelled in Slack or at the terminal, timed out, or
       * swept once expired — and a typed secret left behind would sit in the secret store with nothing to remove it.
       * Only a secret the flow kept in a slot of its own; the app's, which a renewal reuses, is not the flow's to take.
       */
      let staged: string | undefined;
      if (options.forget) {
        try {
          const record = JSON.parse(await readFile(flowPath(stateDir, flowId), 'utf8')) as SlackFlow;
          // By the id it is discarded by: a record whose contents disagree with its name names no secret of its own.
          staged = record.flowId === flowId ? stagedClientSecretRefOf(record) : undefined;
        } catch {
          // No record, or not readable: nothing here says which secret, so none is deleted.
        }
      }
      /*
       * Every trace, and **the record before the marker**. The listener's stop file too, last: the record's going has
       * already asked a listener still waiting to end.
       *
       * The order is load-bearing, not tidy. `claim` acquires the marker and then reads the record; if the marker
       * went first, a caller arriving between the two removals would acquire it, still find the record, and
       * exchange a code that has already been spent. Record first means the record's absence is what a late
       * caller finds.
       */
      for (const suffix of ['.json', '.outcome.json', '.claim', '.log', '.stop']) {
        await rm(flowPath(stateDir, flowId, suffix), { force: true });
      }
      // Last, once nothing can claim the flow and go looking for it.
      if (staged !== undefined) await options.forget?.(staged).catch(() => undefined);
    },

    async pending() {
      let names: string[];
      try {
        names = await readdir(flowDir(stateDir));
      } catch {
        return [];
      }
      const flows: SlackFlow[] = [];
      for (const name of names) {
        // `.outcome.json` also ends in `.json`, and parsing one as a flow yields a record with no `expiresAt`:
        // `Date.parse(undefined)` is NaN, every comparison against it is false, and the expired sweep below would
        // have listed it forever as a sign-in that can still be finished.
        if (!name.endsWith('.json') || name.endsWith('.outcome.json')) continue;
        try {
          const flow = JSON.parse(await readFile(join(flowDir(stateDir), name), 'utf8')) as SlackFlow;
          // Expired ones are swept rather than listed: a stale sign-in in a list is something to act on, and
          // there is nothing to do about one that can no longer be finished.
          if (Date.parse(flow.expiresAt) <= now().getTime()) {
            // `discard`, not `rm` of the record: removing only the `.json` left the claim, outcome and log behind
            // with nothing that would ever sweep them — the one routine that looks for dead flows cleaning up a
            // quarter of each.
            // The id from the file's name, not its contents: the name is what is on disk to be removed, and a
            // record whose contents disagree with its name would otherwise sweep a different flow's files.
            await this.discard(name.slice(0, -'.json'.length));
            continue;
          }
          flows.push(flow);
        } catch {
          // Unreadable: not this command's problem to report, and not safe to act on either.
        }
      }
      return flows.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    },
  };
}
