import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  isCloudModelName,
  JUDGE_LOCAL_ROUTE,
  JUDGE_ROUTE_ENDPOINTS,
  JUDGE_ROUTE_PROVIDERS,
  JUDGE_ROUTES,
  JUDGE_SUBSCRIPTION_ROUTES,
  judgeRouteById,
  judgeRouteFor,
  judgeRouteHosts,
} from '../src/domain/judge-routes.ts';
import { JEV_PROVIDERS } from '../src/domain/judges.ts';
import { JUDGE_KINDS } from '../src/domain/lifecycle.ts';
import { EVENT_SECRET_PROVIDERS } from '../src/domain/providers.ts';
import { judgeRoutes } from '../src/operations/judges.ts';

/*
 * J1's lockstep: what cannot derive from the routes table is checked against it. The Rust allow-list keeps its own
 * explicit lists, as a boundary should, and the control schema and the app their own; any of them drifting fails here.
 */

const ROOT = join(import.meta.dirname, '..', '..', '..');
const read = (file: string) => readFile(join(ROOT, file), 'utf8');
const sorted = (values: readonly string[]) => [...values].sort();

/** The words a Rust enum's `word()` returns, read from the enum's own `impl`. */
function rustWords(source: string, name: string): string[] {
  const block = new RegExp(`impl ${name} \\{[\\s\\S]*?pub fn word\\(self\\)[\\s\\S]*?\\n    \\}`, 'u').exec(
    source,
  )?.[0];
  assert.ok(block, `${name} has its word()`);
  return [...block.matchAll(/=> "([a-z-]+)"/gu)].flatMap((match) => (match[1] === undefined ? [] : [match[1]]));
}

function tsList(source: string, name: string): string[] {
  const list = new RegExp(`export const ${name} = \\[([^\\]]*)\\] as const`, 'u').exec(source)?.[1];
  assert.ok(list, `${name} is listed`);
  return [...list.matchAll(/'([a-z-]+)'/gu)].flatMap((match) => (match[1] === undefined ? [] : [match[1]]));
}

test('J1: the Rust allow-list’s provider lists are the table’s, and its key list the event service’s', async () => {
  const allowlist = await read('apps/desktop/src-tauri/src/allowlist.rs');
  assert.deepEqual(sorted(rustWords(allowlist, 'AiProvider')), sorted(JUDGE_ROUTE_PROVIDERS));
  assert.deepEqual(sorted(rustWords(allowlist, 'KeyProvider')), sorted(EVENT_SECRET_PROVIDERS));
  assert.deepEqual(
    sorted(rustWords(allowlist, 'EndpointJudgeKind')),
    sorted(JUDGE_KINDS.filter((kind) => kind !== 'laya')),
  );
});

test('J1: the app’s provider lists are the table’s, and every route id passes its grammar', async () => {
  const ipc = await read('apps/desktop/src/ipc.ts');
  assert.deepEqual(sorted(tsList(ipc, 'AI_PROVIDERS')), sorted(JUDGE_ROUTE_PROVIDERS));
  assert.deepEqual(sorted(tsList(ipc, 'KEY_PROVIDERS')), sorted(EVENT_SECRET_PROVIDERS));
  const grammar = JSON.parse(await read('apps/desktop/grammar.json')) as { readonly judgeRoute: string };
  const route = new RegExp(grammar.judgeRoute, 'u');
  for (const row of JUDGE_ROUTES) assert.match(row.id, route);
});

test('J1: the control schema admits exactly the table’s judges, providers and kinds', async () => {
  const schema = JSON.parse(
    await read('packages/events-daemon/src/operations/contracts/b3-control-v1.schema.json'),
  ) as {
    readonly $defs: {
      readonly aiProvider: { readonly enum: readonly string[] };
      readonly jevProvider: { readonly enum: readonly string[] };
      readonly judgeDocument: {
        readonly oneOf: readonly {
          readonly properties: Readonly<Record<string, { readonly const?: string }>>;
        }[];
      };
    };
  };
  assert.deepEqual(sorted(schema.$defs.aiProvider.enum), sorted(EVENT_SECRET_PROVIDERS));
  assert.deepEqual(sorted(schema.$defs.jevProvider.enum), sorted(JEV_PROVIDERS));
  const hosted = schema.$defs.judgeDocument.oneOf
    .map((branch) => branch.properties)
    .filter((properties) => properties.endpoint?.const !== undefined)
    .map(
      (properties) =>
        `${properties.kind?.const} ${properties.provider?.const} ${properties.model?.const} ${properties.endpoint?.const}`,
    );
  assert.deepEqual(
    sorted(hosted),
    sorted(
      [...JUDGE_ROUTES, ...JUDGE_SUBSCRIPTION_ROUTES].map(
        (row) => `${row.kind} ${row.provider} ${row.model} ${row.endpoint}`,
      ),
    ),
  );
});

test('J10: judge routes lists every row, says where it goes and what is kept, and carries no key', async () => {
  const { routes } = await judgeRoutes();
  assert.deepEqual(
    routes.map((row) => row.id),
    [...JUDGE_ROUTES.map((row) => row.id), ...JUDGE_SUBSCRIPTION_ROUTES.map((row) => row.id), JUDGE_LOCAL_ROUTE.id],
  );
  for (const row of routes) {
    if (row.kind === 'local-endpoint') continue;
    assert.ok(row.keeps.length > 0, row.id);
    // A subscription's program chooses its own host: the route names the company and the plan instead.
    if (row.family === 'subscription') {
      assert.equal(row.host, null, row.id);
      assert.match(row.destination, /on your (?:Claude|ChatGPT) plan/u, row.id);
      assert.match(row.notice ?? '', /^Every message judged uses your (?:Claude|ChatGPT) plan\.$/u, row.id);
      continue;
    }
    assert.ok(row.host !== null && row.destination.includes(row.host), row.id);
    assert.equal(row.notice, undefined, row.id);
  }
  for (const row of routes)
    assert.equal(/key|token|secret|hold|only/iu.test(Object.keys(row).join(' ')), false, row.id);
});

test('J2: this Mac is a route a workspace’s Judging can name, and no hosted route', async () => {
  const { routes } = await judgeRoutes();
  const local = routes.find((row) => row.id === JUDGE_LOCAL_ROUTE.id);
  assert.ok(local, 'judge routes lists this Mac');
  // The person's model, at the person's loopback address: the route fixes neither, and names no host to send to.
  assert.deepEqual(
    { kind: local.kind, provider: local.provider, aiAccount: local.aiAccount, model: local.model, host: local.host },
    { kind: 'local-endpoint', provider: 'ollama', aiAccount: 'ollama', model: null, host: null },
  );
  assert.match(local.destination, /this Mac/u);
  assert.match(local.destination, /never leave/u);
  assert.equal(isCloudModelName(local.modelName), false);
  assert.deepEqual(local.keeps, [JUDGE_LOCAL_ROUTE.keeps]);
  // Nothing derived from the hosted table sees it: not the network pinning, the providers, the hosts a kind discloses,
  // nor `judge setup --route`, which finds only a hosted row.
  assert.equal(judgeRouteById(JUDGE_LOCAL_ROUTE.id), undefined);
  assert.equal(
    JUDGE_ROUTES.some((row) => row.id === JUDGE_LOCAL_ROUTE.id),
    false,
  );
  assert.equal((JUDGE_ROUTE_PROVIDERS as readonly string[]).includes('ollama'), false);
  assert.ok(JUDGE_ROUTE_ENDPOINTS.every((endpoint) => endpoint.startsWith('https://')));
  assert.deepEqual(judgeRouteHosts('typesafe').concat(judgeRouteHosts('decision-model')).includes('this Mac'), false);
  assert.ok(Object.isFrozen(JUDGE_LOCAL_ROUTE));
});

test('a subscription route stands beside the table: nothing derived from it sees one', () => {
  assert.deepEqual(
    JUDGE_SUBSCRIPTION_ROUTES.map((row) => [row.id, row.provider, row.program, row.model, row.endpoint]),
    [
      ['subscription-claude', 'claude', 'claude', 'default', 'cli:claude'],
      ['subscription-codex', 'codex', 'codex', 'default', 'cli:codex'],
    ],
  );
  for (const row of JUDGE_SUBSCRIPTION_ROUTES) {
    assert.equal(row.kind, 'decision-model', row.id);
    // Not a hosted row: no setup by `--provider`, no network pin, no key slot, no host a kind discloses.
    assert.equal(judgeRouteById(row.id), undefined, row.id);
    assert.equal(judgeRouteFor(row.provider, row.model, row.endpoint), undefined, row.id);
    assert.equal((JUDGE_ROUTE_PROVIDERS as readonly string[]).includes(row.provider), false, row.id);
    assert.equal((EVENT_SECRET_PROVIDERS as readonly string[]).includes(row.provider), false, row.id);
    assert.equal(JUDGE_ROUTE_ENDPOINTS.includes(row.endpoint), false, row.id);
    // Its endpoint is no address any network check could admit.
    assert.equal(/^https?:/u.test(row.endpoint), false, row.id);
    assert.equal(row.notice.split('\n').length, 1, row.id);
    assert.ok(Object.isFrozen(row), row.id);
  }
  assert.equal(judgeRouteHosts('decision-model').includes('cli:claude'), false);
});
