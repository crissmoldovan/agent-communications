import assert from 'node:assert/strict';
import { mkdir, realpath, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { FlowStep } from '@agentcomms/events';
import { assertLoopbackSeal } from '../../../test/helpers/loopback-seal-preload.mjs';
import type { CanonicalFullRuleDocument } from '../src/domain/activation-documents.ts';
import { NativeSessionStore } from '../src/runtime/native-sessions.ts';
import { claudeProjectFolder } from '../src/runtime/native-turns.ts';
import type { ProjectionCipher } from '../src/runtime/projections.ts';
import { threadTakerOf } from '../src/runtime/workflow/compose-native.ts';
import type { RunMessage } from '../src/runtime/workflow/contracts.ts';
import {
  createNativeFindSessionExecutor,
  personSessionsIn,
} from '../src/runtime/workflow/steps/native-find-session.ts';
import { openEventDatabase } from '../src/store/database.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';
import { OWNER_EXAMPLE, STEP_CONTEXT_NOW, stepContext } from './support/step-context.ts';

assertLoopbackSeal();

/*
 * Find a session, natively (design 2026-11-21 §5.2): started sessions only of the same workflow, workspace and thread
 * from the same verified sender; the person's own Claude Code sessions in the place from their records, bounded; and the
 * closed outcomes. Made-up records under a throwaway home; nothing is started or prompted.
 */

const PLAIN: ProjectionCipher = {
  encrypt: async (_location: unknown, plaintext: Uint8Array) => Buffer.from(plaintext),
  decrypt: async (_location: unknown, stored: unknown) => Buffer.from(stored as Uint8Array),
} as unknown as ProjectionCipher;

const ID = (n: number) => `0f0e0d0c-0b0a-4908-8706-0504030201${String(n).padStart(2, '0')}`;

async function record(home: string, folder: string, id: string, cwd: string, ageMs = 60_000): Promise<string> {
  const where = claudeProjectFolder(home, folder);
  await mkdir(where, { recursive: true });
  const path = join(where, `${id}.jsonl`);
  await writeFile(
    path,
    `${JSON.stringify({ type: 'summary' })}\n${JSON.stringify({ cwd, sessionId: id, message: 'never read' })}\n`,
  );
  const when = new Date(STEP_CONTEXT_NOW - ageMs);
  await utimes(path, when, when);
  return path;
}

test('the person’s sessions in a folder: by real path, the last hour only, never through a link', {
  skip: WINDOWS_SKIP,
}, async () => {
  const root = await realpath(await shortTempDir('aev-nfind-'));
  try {
    const home = join(root, 'home');
    const folder = join(home, 'work', 'acme-site');
    await mkdir(folder, { recursive: true });
    await record(home, folder, ID(1), folder);
    await record(home, folder, ID(2), folder, 2 * 3_600_000);
    // Claude Code's folder names are lossy: `/work/acme-site` and `/work/acme/site` share one.
    await mkdir(join(home, 'work', 'acme', 'site'), { recursive: true });
    await record(home, folder, ID(3), join(home, 'work', 'acme', 'site'));
    await record(home, folder, ID(4), folder);
    const where = claudeProjectFolder(home, folder);
    await symlink(join(root, 'elsewhere.jsonl'), join(where, `${ID(5)}.jsonl`));
    await writeFile(join(root, 'elsewhere.jsonl'), JSON.stringify({ cwd: folder, sessionId: ID(5) }));
    const found = await personSessionsIn(home, folder, STEP_CONTEXT_NOW, new Set([ID(4)]));
    assert.deepEqual(
      found.map((session) => session.id),
      [ID(1)],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('Find returns this run’s started session, busy while a turn runs, and the person’s as watched', {
  skip: WINDOWS_SKIP,
}, async () => {
  const root = await realpath(await shortTempDir('aev-nfind-'));
  const store = await openEventDatabase({ stateDir: join(root, 'state') });
  try {
    const home = join(root, 'home');
    const folder = join(home, 'work', 'acme-site');
    await mkdir(folder, { recursive: true });
    const sessions = new NativeSessionStore(store, PLAIN);
    const route = OWNER_EXAMPLE.flow.steps.route as Extract<FlowStep, { kind: 'route' }>;
    const rule = {
      ...OWNER_EXAMPLE,
      flow: {
        ...OWNER_EXAMPLE.flow,
        steps: {
          ...OWNER_EXAMPLE.flow.steps,
          route: {
            ...route,
            candidates: [{ projectId: 'acme-site', name: 'acme-site', folders: [folder], worktreeRoot: null }],
          },
        },
      },
    } as unknown as CanonicalFullRuleDocument;
    const step = OWNER_EXAMPLE.flow.steps.find as FlowStep;
    const ctx = (only?: 'idle') =>
      stepContext({
        rule,
        stepId: 'find',
        step: only === undefined ? step : ({ ...step, only } as FlowStep),
        outputs: {
          route: { project: 'acme-site', projectName: 'acme-site', reason: 'judge', score: 0.9, profileHash: 'x' },
        },
      });
    const runId = ctx().run.id;
    const deps = {
      sessions,
      home,
      workspaceOf: () => 'acme',
      laneBinding: () => null,
      sessionFolderProblem: async () => null,
      startedIds: () => new Set<string>(),
    };
    const executor = createNativeFindSessionExecutor(deps);
    const outcome = async (only?: 'idle') => {
      const result = await executor.run(ctx(only));
      return result.kind === 'settled' ? [result.outcome, result.output.session] : [result.kind, null];
    };
    assert.deepEqual(await outcome(), ['none', null]);
    await record(home, folder, ID(7), folder);
    assert.deepEqual(await outcome(), ['watched', ID(7)]);
    assert.deepEqual(await outcome('idle'), ['none', null], 'only idle passes over watched');
    const made = sessions.recordSession(
      {
        runId,
        stepId: 'start',
        ruleId: rule.ruleId,
        ruleVersion: rule.version,
        accountId: 'acme/slack',
        workspace: 'acme',
        projectId: 'acme-site',
        checkout: folder,
        worktree: join(home, 'work', 'acme-site-wt', 'ns-x'),
        worktreeKind: 'detached',
        mode: 'plan',
        threadKey: null,
        senderHash: null,
        senderVerified: false,
      },
      STEP_CONTEXT_NOW,
    );
    sessions.sessionReady(made.id, { walkAll: 'w', walkGuarded: 'g', instructions: 'i' }, STEP_CONTEXT_NOW);
    assert.deepEqual(await outcome('idle'), ['idle', made.id]);
    sessions.recordTurn(
      {
        deliveryId: 'dlv_1',
        sessionId: made.id,
        runId,
        stepId: 'give',
        ruleId: rule.ruleId,
        senderHash: null,
        report: null,
      },
      0,
    );
    assert.ok(sessions.startTurn('dlv_1', STEP_CONTEXT_NOW));
    assert.deepEqual(await outcome(), ['busy', made.id]);
    assert.deepEqual(await outcome('idle'), ['none', null]);
    assert.deepEqual(
      await executor
        .run(stepContext({ rule, stepId: 'find', step: { ...step, provider: 'codex' } as FlowStep }))
        .then((r) => r.kind === 'settled' && r.outcome),
      'none',
    );
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('Find in this conversation: the session that took an earlier message of the thread, by core’s take store, where it worked', {
  skip: WINDOWS_SKIP,
}, async () => {
  const root = await realpath(await shortTempDir('aev-nfind-'));
  const store = await openEventDatabase({ stateDir: join(root, 'state') });
  try {
    const home = join(root, 'home');
    const work = join(home, 'work');
    const folder = join(work, 'acme-site');
    await mkdir(folder, { recursive: true });
    const taker = ID(9);
    const asked: unknown[] = [];
    let holder: { sessionId: string; state: 'taken' | 'done'; at: string; folder: string | null } | null = {
      sessionId: taker,
      state: 'taken',
      at: '2026-11-21T09:00:00.000Z',
      folder,
    };
    let refuses = false;
    const takes = {
      threadHolder: async (input: unknown) => {
        asked.push(input);
        if (refuses) throw new Error('a take store that cannot be read');
        return holder;
      },
    };
    let problem: 'home' | 'agent-comms' | null = null;
    const threadTaker = threadTakerOf({
      takes,
      sessionRoots: async () => [work],
      keptOutFolders: async () => [join(work, 'agent-comms-state')],
      sessionFolderProblem: async () => problem,
    });
    const executor = createNativeFindSessionExecutor({
      sessions: new NativeSessionStore(store, PLAIN),
      home,
      workspaceOf: () => 'acme',
      laneBinding: () => null,
      sessionFolderProblem: async () => null,
      startedIds: () => new Set<string>(),
      threadTaker,
    });
    const step = {
      kind: 'find-session',
      in: { thread: true },
      provider: 'claude',
      next: { idle: 'give', busy: 'free', watched: 'give', none: 'another' },
    } as unknown as FlowStep;
    const message: RunMessage = { id: 'C0123/1793000000.000200', thread: 'C0123/1793000000.000100', sender: null };
    const outcome = async (parts: { only?: 'idle'; message?: RunMessage | null } = {}) => {
      const result = await executor.run(
        stepContext({
          stepId: 'find',
          step: parts.only === undefined ? step : ({ ...step, only: parts.only } as FlowStep),
          message: parts.message === undefined ? message : parts.message,
        }),
      );
      return result.kind === 'settled' ? [result.outcome, result.output.session] : [result.kind, null];
    };
    assert.deepEqual(await outcome(), ['watched', taker], 'a session the person runs: work reaches it through a lane');
    assert.deepEqual(asked[0], {
      channel: 'slack',
      accountId: 'acme/slack',
      thread: message.thread,
      except: { channel: 'slack', accountId: 'acme/slack', id: message.id },
    });
    assert.deepEqual(await outcome({ only: 'idle' }), ['none', null], 'only idle passes over watched');
    // Only where it worked is a folder a session may work in (security review of 0.36.0, M2).
    holder = { ...holder, folder: join(root, 'elsewhere') };
    assert.deepEqual(await outcome(), ['none', null], 'outside the folders a session may work in');
    holder = { ...holder, folder: join(work, 'agent-comms-state', 'inside') };
    assert.deepEqual(await outcome(), ['none', null], 'inside a folder kept from sessions');
    holder = { ...holder, folder };
    problem = 'home';
    assert.deepEqual(await outcome(), ['none', null], 'the home folder');
    problem = null;
    holder = { ...holder, folder: null };
    assert.deepEqual(await outcome(), ['none', null], 'a take that recorded no folder');
    holder = null;
    assert.deepEqual(await outcome(), ['none', null], 'nobody took it');
    refuses = true;
    assert.deepEqual(await outcome(), ['none', null], 'a take store that cannot be read names no one');
    refuses = false;
    const before = asked.length;
    assert.deepEqual(await outcome({ message: { ...message, thread: null } }), ['none', null]);
    assert.equal(asked.length, before, 'a message in no thread asks nothing');
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('Find sees a started session opened since Agent Comms’ last turn as handed over, with every step of it', {
  skip: WINDOWS_SKIP,
}, async () => {
  const root = await realpath(await shortTempDir('aev-nfind-'));
  const store = await openEventDatabase({ stateDir: join(root, 'state') });
  try {
    const home = join(root, 'home');
    const worktree = join(home, 'work', 'acme-site-wt', 'ns-01234567');
    await mkdir(worktree, { recursive: true });
    const sessions = new NativeSessionStore(store, PLAIN);
    const ctx = stepContext({ stepId: 'find' });
    const made = sessions.recordSession(
      {
        runId: ctx.run.id,
        stepId: 'start',
        ruleId: ctx.rule.ruleId,
        ruleVersion: ctx.rule.version,
        accountId: 'acme/slack',
        workspace: 'acme',
        projectId: 'acme-site',
        checkout: join(home, 'work', 'acme-site'),
        worktree,
        worktreeKind: 'detached',
        mode: 'plan',
        threadKey: null,
        senderHash: null,
        senderVerified: false,
      },
      STEP_CONTEXT_NOW,
    );
    sessions.sessionReady(made.id, { walkAll: 'w', walkGuarded: 'g', instructions: 'i' }, STEP_CONTEXT_NOW);
    // Agent Comms' last turn ended on one transcript; the person has since carried on in it.
    store.database
      .prepare("UPDATE native_sessions SET transcript = 'the-hash-at-the-last-turn' WHERE id = ?")
      .run(made.id);
    const where = claudeProjectFolder(home, worktree);
    await mkdir(where, { recursive: true });
    await writeFile(join(where, `${made.id}.jsonl`), `${JSON.stringify({ cwd: worktree, sessionId: made.id })}\n`);
    const handedOver: string[] = [];
    const executor = createNativeFindSessionExecutor({
      sessions,
      home,
      workspaceOf: () => 'acme',
      laneBinding: () => null,
      sessionFolderProblem: async () => null,
      startedIds: () => new Set([made.id]),
      handOver: async (id) => {
        handedOver.push(id);
        throw new Error('a hand-off that could not be written does not fail a Find');
      },
    });
    const result = await executor.run(ctx);
    assert.deepEqual(result.kind === 'settled' ? [result.outcome, result.output.session] : [result.kind], [
      'watched',
      made.id,
    ]);
    assert.deepEqual(handedOver, [made.id], 'handed over with every step: its waiting work to you, its hand-off');
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});
