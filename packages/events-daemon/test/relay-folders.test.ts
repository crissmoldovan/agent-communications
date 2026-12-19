import assert from 'node:assert/strict';
import { mkdir, realpath, rm, symlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { CommsError } from '@agentcomms/core';
import type { FlowDocumentV1, FlowStep } from '@agentcomms/events';
import type { CanonicalFullRuleDocument } from '../src/domain/activation-documents.ts';
import { EventDomainError } from '../src/domain/lifecycle.ts';
import { ADD_WORKING_FOLDERS_LINKS, addWorkingFoldersLinkOf } from '../src/domain/working-folders-link.ts';
import { assertB3ControlContractVectorV1 } from '../src/operations/b3-contract.ts';
import { AgentSessionService, settingsFrom } from '../src/runtime/agent-sessions.ts';
import { RelayClient, RelayError, readRelayToken } from '../src/runtime/relay-client.ts';
import { startFolderCheck } from '../src/runtime/workflow/session-activation.ts';
import { createFindSessionExecutor } from '../src/runtime/workflow/steps/find-session.ts';
import { createStartSessionExecutor } from '../src/runtime/workflow/steps/start-session.ts';
import { type EventDatabase, openEventDatabase } from '../src/store/database.ts';
import { FakeRelay, type FakeRelayOptions } from './support/fake-relay.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';
import { standInSecrets } from './support/stand-ins.ts';
import { OWNER_EXAMPLE, stepContext } from './support/step-context.ts';

/*
 * Allowing folders through Claude Stream, and the folders no session works in (discover projects design 2026-11-18 §7.3,
 * and its security review's findings 3, 4 and 5, with the owner's answer of 2026-11-19: no whole-home allowance). Every
 * relay is the loopback fake with its fake token, in a temporary relay home; every home is a made-up one.
 */

const PERSON = 'person-setup:terminal';
const TICKET = { ticket: 'dGVzdC10aWNrZXQtbm90LXJlYWw', expiresAt: '2026-11-19T10:02:00.000Z' };

interface Sessions {
  readonly root: string;
  readonly home: string;
  readonly work: string;
  readonly own: string;
  readonly relay: FakeRelay;
  readonly store: EventDatabase;
  readonly service: AgentSessionService;
}

async function withSessions(
  options: (where: { readonly root: string; readonly home: string; readonly work: string }) => FakeRelayOptions,
  work: (sessions: Sessions) => Promise<void>,
): Promise<void> {
  const root = await realpath(await shortTempDir('aev-relay-folders-'));
  const home = join(root, 'home');
  const workFolder = join(home, 'work');
  const own = join(home, '.agentcomms');
  for (const folder of [workFolder, own]) await mkdir(folder, { recursive: true });
  const relay = await new FakeRelay(options({ root, home, work: workFolder })).start();
  const store = await openEventDatabase({ stateDir: join(root, 'state') });
  try {
    await standInSecrets(store.database);
    const relayHome = await relay.writeHome(root);
    const service = new AgentSessionService({ store, homeDirectory: home, deniedFolders: [own] });
    await service.set({ relayHome }, PERSON);
    await work({ root, home, work: workFolder, own, relay, store, service });
  } finally {
    store.close();
    await relay.stop();
    await rm(root, { recursive: true, force: true });
  }
}

test('the link is kept only when it is exactly one of Claude Stream’s two apps’ own', () => {
  for (const link of ADD_WORKING_FOLDERS_LINKS) assert.equal(addWorkingFoldersLinkOf(link), link);
  for (const bad of [
    'claude-stream-pilot://working-folders/add?folder=/etc',
    'claude-stream-pilot://working-folders/add#x',
    'claude-stream-pilot://working-folders/add/',
    'claude-stream-pilot://user@working-folders/add',
    'claude-stream-pilot://working-folders:80/add',
    'CLAUDE-STREAM-PILOT://working-folders/add',
    'claude-stream://working-folders/add',
    'claude-stream-dev://working-folders/remove',
    'https://working-folders/add',
    ' claude-stream-dev://working-folders/add',
    '',
    null,
    42,
    ['claude-stream-dev://working-folders/add'],
  ])
    assert.equal(addWorkingFoldersLinkOf(bad), null, String(bad));
});

test('integration show says the relay’s link, or null for anything else', { skip: WINDOWS_SKIP }, async () => {
  for (const [said, shown] of [
    ['claude-stream-dev://working-folders/add', 'claude-stream-dev://working-folders/add'],
    ['claude-stream-pilot://working-folders/add?folder=/', null],
    [undefined, null],
  ] as const)
    await withSessions(
      ({ work }) => ({ allowedRoots: [work], ...(said === undefined ? {} : { addWorkingFoldersLink: said }) }),
      async ({ service, work }) => {
        const shownNow = await service.show();
        assert.equal(shownNow.relay.addFoldersLink, shown, String(said));
        assert.deepEqual(shownNow.relay.allowedRoots, [work]);
        assert.equal(shownNow.relay.rootsIgnored, null);
        assertB3ControlContractVectorV1({
          name: 'integration-show-agent-sessions-result',
          request: { operation: 'integration-show', args: { integration: 'agent-sessions' } },
          result: shownNow,
        });
      },
    );
});

test('a relay root that is the home, holds it or leads to it confines nothing: every relay root is ignored, and show says so', {
  skip: WINDOWS_SKIP,
}, async () => {
  for (const which of ['home', 'above', 'link', 'root'] as const)
    await withSessions(
      ({ root, home, work }) => ({
        allowedRoots: [work, { home, above: dirname(home), link: join(root, 'home-link'), root: '/' }[which]],
      }),
      async ({ service, root, home }) => {
        await symlink(home, join(root, 'home-link')).catch(() => undefined);
        assert.equal(await service.relayAllowedRoots(), null, which);
        const shown = await service.show();
        assert.equal(shown.relay.allowedRoots, null, which);
        assert.equal(shown.relay.rootsIgnored, 'too-wide', which);
        // Only the person's folders count, and they have none: nothing may be worked in.
        assert.deepEqual(await service.sessionRoots(), []);
      },
    );
});

test('a folder of the person’s that is the home, holds it or leads to it is refused, and never used', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withSessions(
    () => ({ allowedRoots: null }),
    async ({ service, root, home, work }) => {
      const link = join(root, 'to-home');
      await symlink(home, link);
      for (const folder of [home, dirname(home), link])
        await assert.rejects(
          service.set({ allowFolders: [folder] }, PERSON),
          (error: unknown) => error instanceof CommsError && error.code === 'USAGE',
          folder,
        );
      assert.throws(
        () =>
          settingsFrom(
            { allowFolders: [dirname(home)] },
            { relayHome: null, relayPort: null, allowedFolders: [] },
            home,
          ),
        /never \/ or your home folder itself/u,
      );
      await service.set({ allowFolders: [work] }, PERSON);
      assert.deepEqual(await service.sessionRoots(), [work]);
      // A folder kept before it became a link to the home folder is not used either.
      const later = join(root, 'later');
      await mkdir(later);
      await service.set({ allowFolders: [later] }, PERSON);
      await rm(later, { recursive: true });
      await symlink(home, later);
      assert.deepEqual(await service.sessionRoots(), [work]);
      assert.deepEqual(await service.fileRoots(), [work]);
    },
  );
});

test('no session works in the home folder or one that is, or holds, Agent Comms’ own, by words or where it leads', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withSessions(
    ({ work }) => ({ allowedRoots: [work] }),
    async ({ service, store, root, home, work, own }) => {
      const link = join(root, 'home-link');
      await symlink(home, link);
      assert.equal(await service.sessionFolderProblem(home), 'home');
      assert.equal(await service.sessionFolderProblem(link), 'home');
      assert.equal(await service.sessionFolderProblem(own), 'agent-comms');
      assert.equal(await service.sessionFolderProblem(join(own, 'state')), 'agent-comms');
      const ownLink = join(work, 'own-link');
      await symlink(own, ownLink);
      assert.equal(await service.sessionFolderProblem(ownLink), 'agent-comms');
      // A folder that holds one of Agent Comms' own is refused too.
      const holder = join(work, 'holder');
      await mkdir(join(holder, 'agentcomms'), { recursive: true });
      const holding = new AgentSessionService({
        store,
        homeDirectory: home,
        deniedFolders: [join(holder, 'agentcomms')],
      });
      assert.equal(await holding.sessionFolderProblem(holder), 'agent-comms');
      assert.equal(await service.sessionFolderProblem(join(work, 'site')), null);
    },
  );
});

test('the folders no session works in match core’s: Downloads, Claude’s and Codex’s, and the relay’s home', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withSessions(
    ({ work }) => ({ allowedRoots: [work] }),
    async ({ store, root, home, work }) => {
      const claudeElsewhere = join(root, 'claude-config');
      const codexElsewhere = join(root, 'codex-home');
      const saved = join(root, 'saved-here');
      const service = new AgentSessionService({
        store,
        homeDirectory: home,
        deniedFolders: [],
        environment: { HOME: home, CLAUDE_CONFIG_DIR: claudeElsewhere, CODEX_HOME: codexElsewhere },
        configuredDownloads: async () => saved,
      });
      const relayHome = service.settings().relayHome as string;
      for (const folder of [
        join(home, 'Downloads'),
        join(home, 'Downloads', 'invoice'),
        saved,
        join(home, '.claude', 'projects'),
        claudeElsewhere,
        join(home, '.codex'),
        join(codexElsewhere, 'sessions'),
        relayHome,
      ])
        assert.equal(await service.sessionFolderProblem(folder), 'agent-comms', folder);
      // A folder that holds one is refused too; one beside them is not.
      assert.equal(await service.sessionFolderProblem(dirname(relayHome)), 'agent-comms');
      assert.equal(await service.sessionFolderProblem(join(work, 'site')), null);
      // A project at the home folder never holds them either.
      assert.ok((await service.unheldFolders()).includes(saved));
    },
  );
});

test('a setting that names the home folder keeps nothing out, rather than every session (review of 03543e7ba, 5)', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withSessions(
    ({ work }) => ({ allowedRoots: [work] }),
    async ({ store, home, work }) => {
      const service = new AgentSessionService({
        store,
        homeDirectory: home,
        deniedFolders: [],
        environment: { HOME: home, CLAUDE_CONFIG_DIR: '/', CODEX_HOME: dirname(home) },
        configuredDownloads: async () => '~',
      });
      const kept = await service.keptOutFolders();
      for (const wide of [home, '/', dirname(home)]) assert.ok(!kept.includes(wide), wide);
      assert.equal(await service.sessionFolderProblem(join(work, 'site')), null);
      // The ones that confine something stay.
      assert.ok(kept.includes(join(home, '.claude')));
      assert.equal(await service.sessionFolderProblem(join(home, '.claude', 'x')), 'agent-comms');
    },
  );
});

test('a file part, and a folder the person allows, is never in a folder kept from sessions (review of 03543e7ba, 4)', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withSessions(
    ({ work }) => ({ allowedRoots: [work] }),
    async ({ service, home, work }) => {
      const site = join(work, 'site');
      await mkdir(site);
      const target = (file: string) => ({
        targetId: 't',
        version: 1,
        kind: 'session',
        find: { folder: site },
        ifNone: 'start',
        provider: 'claude',
        context: [{ file }],
      });
      await assert.rejects(
        service.assertActivation({
          ...OWNER_EXAMPLE,
          targets: [target(join(home, '.claude', 'CLAUDE.md'))],
        } as unknown as CanonicalFullRuleDocument),
        (error: unknown) => error instanceof EventDomainError && /never reads/u.test(error.message),
      );
      const downloads = join(home, 'Downloads', 'statements');
      await mkdir(downloads, { recursive: true });
      await assert.rejects(
        service.set({ allowFolders: [downloads] }, PERSON),
        (error: unknown) => error instanceof CommsError && /no session works in/u.test(error.message),
      );
    },
  );
});

test('a session target, a start step and a find step at the home folder are refused, and nothing is started there', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withSessions(
    ({ home }) => ({ allowedRoots: [home] }),
    async ({ service, relay, home, work }) => {
      // The relay's root at the home folder is ignored, so the person's folder is what counts.
      await service.set({ allowFolders: [work] }, PERSON);
      const target = {
        targetId: 't',
        version: 1,
        kind: 'session',
        find: { folder: home },
        ifNone: 'start',
        provider: 'claude',
      };
      await assert.rejects(
        service.assertActivation({ ...OWNER_EXAMPLE, targets: [target] } as unknown as CanonicalFullRuleDocument),
        (error: unknown) => error instanceof EventDomainError && /your home folder itself/u.test(error.message),
      );
      const { flow } = OWNER_EXAMPLE as unknown as { readonly flow: FlowDocumentV1 };
      const steps = (start: unknown, find: unknown) =>
        ({
          ...OWNER_EXAMPLE,
          flow: {
            ...flow,
            steps: {
              ...flow.steps,
              start: { ...(flow.steps.start as object), in: start },
              find: { ...(flow.steps.find as object), in: find },
            },
          },
        }) as unknown as CanonicalFullRuleDocument;
      const check = startFolderCheck({
        sessionRoots: () => service.sessionRoots(),
        deniedFolders: () => service.deniedFolders(),
        sessionFolderProblem: (folder) => service.sessionFolderProblem(folder),
      });
      const refused = (pattern: RegExp) => (error: unknown) =>
        error instanceof EventDomainError && pattern.test(error.message);
      const site = join(work, 'site');
      await mkdir(site);
      await assert.doesNotReject(async () => check(steps({ folder: site }, { folder: site }), {} as DatabaseSync));
      await assert.rejects(
        async () => check(steps({ folder: site }, { folder: home }), {} as DatabaseSync),
        refused(/looks for a session in .*, your home folder itself/u),
      );
      await assert.rejects(
        async () => check(steps({ folder: home }, { folder: site }), {} as DatabaseSync),
        refused(/your home folder itself|not inside the relay's allowed roots/u),
      );
      // At run time: a start in the home folder is refused, and a session already there is not found.
      const client = new RelayClient({
        url: relay.url,
        token: await readRelayToken((await service.relay()).location.home),
        attestListener: async () => ({ kind: 'unattested', platform: 'test' }),
      });
      const deps = {
        relay: async () => ({ client }),
        sessionRoots: async () => [home],
        deniedFolders: () => service.deniedFolders(),
        sessionFolderProblem: (folder: string) => service.sessionFolderProblem(folder),
        laneBinding: () => null,
      };
      const startStep = { kind: 'start-session', in: { folder: home }, provider: 'claude', mode: 'manual', next: {} };
      const started = await createStartSessionExecutor(deps).run(
        stepContext({ rule: OWNER_EXAMPLE, stepId: 'start', step: startStep as unknown as FlowStep }),
      );
      assert.equal(started.kind === 'settled' && started.output.refusal, 'SESSION_FOLDER_HOME');
      relay.addSession({ cwd: home });
      const findStep = { kind: 'find-session', in: { folder: home }, provider: 'claude', next: {} };
      const found = await createFindSessionExecutor(deps).run(
        stepContext({ rule: OWNER_EXAMPLE, stepId: 'find', step: findStep as unknown as FlowStep }),
      );
      assert.equal(found.kind === 'settled' && found.outcome, 'none');
      // By a lane: the bound window's session works in the home folder itself, so the step fails, saying why.
      const native = '3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f';
      relay.addSession({ cwd: home, nativeSessionId: native });
      const byLane = await createFindSessionExecutor({
        ...deps,
        laneBinding: () => ({ sessionId: native, since: 0 }),
      }).run(
        stepContext({
          rule: OWNER_EXAMPLE,
          stepId: 'find',
          step: { kind: 'find-session', in: { lane: 'david' }, provider: 'claude', next: {} } as unknown as FlowStep,
        }),
      );
      assert.deepEqual(byLane, { kind: 'failed', code: 'SESSION_FOLDER_HOME' });
      assert.equal(
        relay.requests.filter((request) => request.method === 'POST' && request.path === '/v1/sessions').length,
        0,
        'nothing was started',
      );
    },
  );
});

test('a folders ticket: Claude Stream’s own link and a ticket of the right shape, or refused', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withSessions(
    () => ({ addWorkingFoldersLink: 'claude-stream-pilot://working-folders/add', foldersTicket: TICKET }),
    async ({ service, relay }) => {
      const result = await service.foldersTicket();
      assert.deepEqual(result, { link: 'claude-stream-pilot://working-folders/add', ...TICKET });
      assertB3ControlContractVectorV1({
        name: 'integration-folders-ticket-result',
        request: { operation: 'integration-folders-ticket', args: { integration: 'agent-sessions' } },
        result,
      });
      const asked = relay.requests.filter((request) => request.path === '/v1/workspace/add-folders-ticket');
      assert.equal(asked.length, 1);
      assert.equal(asked[0]?.authorised, true, 'asked with the control token');
    },
  );
  // A relay that says no link, or another one, gives no ticket, and is not asked for one.
  for (const link of [undefined, 'claude-stream-pilot://working-folders/add?x=1'])
    await withSessions(
      () => ({ ...(link === undefined ? {} : { addWorkingFoldersLink: link }), foldersTicket: TICKET }),
      async ({ service, relay }) => {
        await assert.rejects(
          service.foldersTicket(),
          (error: unknown) =>
            error instanceof CommsError && (error.details as { reason?: string }).reason === 'NO_ADD_FOLDERS_LINK',
        );
        assert.equal(relay.requests.filter((request) => request.path === '/v1/workspace/add-folders-ticket').length, 0);
      },
    );
  // A ticket of another shape is refused, and the error does not carry it.
  for (const bad of [
    { ticket: 'short', expiresAt: TICKET.expiresAt },
    { ticket: 'has spaces in it, not base64url!!', expiresAt: TICKET.expiresAt },
    { ticket: TICKET.ticket, expiresAt: 'soon' },
    { ticket: TICKET.ticket },
  ])
    await withSessions(
      () => ({ addWorkingFoldersLink: 'claude-stream-dev://working-folders/add', foldersTicket: bad }),
      async ({ service }) => {
        await assert.rejects(service.foldersTicket(), (error: unknown) => {
          assert.ok(error instanceof RelayError && error.reason === 'RELAY_BAD_RESPONSE', String(error));
          assert.ok(
            !JSON.stringify({ message: (error as Error).message, details: (error as CommsError).details }).includes(
              String(bad.ticket),
            ),
          );
          return true;
        });
      },
    );
  // A relay from before §7.3 has no such route: refused, by the relay.
  await withSessions(
    () => ({ addWorkingFoldersLink: 'claude-stream-dev://working-folders/add' }),
    async ({ service }) => {
      await assert.rejects(service.foldersTicket(), (error: unknown) => error instanceof RelayError);
    },
  );
});
