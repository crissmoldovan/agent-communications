import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { gatedChange } from '../src/change-flow.ts';
import { activitySettingsChange } from '../src/operations/activity.ts';
import {
  PLACE_NOT_IN_WORKSPACE,
  type SearchAddRequest,
  type SearchOptions,
  type SearchPersonView,
  searchAdd,
  searchAka,
  searchApart,
  searchDeleteEverything,
  searchLabel,
  searchLink,
  searchPeople,
  searchPerson,
  searchUnlink,
} from '../src/operations/search.ts';
import {
  captureForSearch,
  providerOf,
  resetCaptureForTests,
  SEARCH_HANDLE,
  type SearchCapture,
} from '../src/search/capture.ts';
import { readSearchKey } from '../src/search/crypto.ts';
import { searchPaths } from '../src/search/folder.ts';
import { pruneSearchIndex, runSearchIndex } from '../src/search/indexer.ts';
import { loadSearchSqlite } from '../src/search/sqlite.ts';
import { openSearchStore, SEARCH_SCHEMA_VERSION } from '../src/search/store.ts';
import { UNTRUSTED_TAG } from '../src/untrusted.ts';
import { LINEAR_CONNECTIONS, MAIL, type SearchMachine, SLACK, searchMachine, WHATSAPP } from './helpers/search.ts';

/*
 * Search's store as profiles (discover people design 2026-11-20, §5, §7, §8; plan Track A): schema 3 and the upgrade
 * from 2, `search add` with its places, Also known as, and the pairs kept apart. Made-up people only — Dana Reyes, Mira
 * Okafor, Noor Hale — at `.example` addresses; a temporary home, a secret store in memory, no network.
 */

const ORG = '0f6c1a2e-3b4d-4c5e-8f90-a1b2c3d4e5f6';
const DANA_LINEAR = `linear:${ORG}/7a8b9c0d-1e2f-4a3b-9c4d-5e6f7a8b9c0d`;
const MIRA_LINEAR = `linear:${ORG}/1b2c3d4e-5f60-4718-8a9b-0c1d2e3f4a5b`;
const NOOR_LINEAR = `linear:${ORG}/2c3d4e5f-6071-4829-9bac-1d2e3f4a5b6c`;
const LINEAR_PLACE = 'lnc_AcmeLinear00000A';
/** The workspace the test machine's accounts are in, by their names' word, and where `LINEAR_PLACE` is connected. */
const ACME = 'acme';
const DANA_MAIL = 'email:dana@reyes.example';
const DANA_SLACK = `slack:${SLACK.workspace}/U0DANA`;
const MIRA_MAIL = 'email:mira@okafor.example';

function mail(sourceId: string, address: string, name: string, text: string): SearchCapture {
  return {
    channel: 'gmail',
    direction: 'in',
    sourceId,
    threadId: sourceId,
    from: { address, name },
    subject: 'Launch page',
    text,
    at: Date.now() - 60_000,
    partial: false,
  };
}

/** Dana by mail and on Slack — two people until the person joins them — and Mira by mail: each one message, kept. */
async function seeded(): Promise<SearchMachine> {
  const machine = searchMachine({ enabled: 'on', accounts: [MAIL.id, SLACK.id] });
  resetCaptureForTests();
  const keep = { secrets: machine.deps.secrets, warn: () => undefined };
  await captureForSearch(
    machine.core,
    MAIL,
    [
      mail('18c0000000000da1', 'dana@reyes.example', 'Dana Reyes', 'Can we move the review to Thursday?'),
      mail('18c0000000000ad1', 'mira@okafor.example', 'Mira Okafor', 'The copy is ready for a second pass.'),
    ],
    keep,
  );
  await captureForSearch(
    machine.core,
    SLACK,
    [
      {
        channel: 'slack',
        direction: 'in',
        sourceId: 'C0GENERAL/1700000101.000100',
        from: { userId: 'U0DANA', name: 'Dee Quillon' },
        text: 'Thursday works for the review',
        at: Date.now() - 30_000,
        partial: false,
      },
    ],
    keep,
  );
  await runSearchIndex(machine.core, { budgetMs: 1_000, waitMs: 2_000 }, machine.deps);
  return machine;
}

function options(machine: SearchMachine) {
  return { env: {}, deps: machine.deps };
}

function holding(people: readonly SearchPersonView[], handle: string): SearchPersonView {
  const found = people.find((person) => person.handles.some((each) => each.handle === handle));
  assert.ok(found, `someone holds ${handle}`);
  return found;
}

async function people(machine: SearchMachine): Promise<readonly SearchPersonView[]> {
  return (await searchPeople(machine.core, {}, options(machine))).people;
}

/** The rows of each table, read without the key: what a refusal must leave as it was. */
async function rowCounts(machine: SearchMachine): Promise<Record<string, number>> {
  const sqlite = await loadSearchSqlite();
  const db = new sqlite.DatabaseSync(searchPaths(machine.stateDir).database, { readOnly: true });
  try {
    const counts: Record<string, number> = {};
    for (const table of ['people', 'handles', 'handle_places', 'apart', 'messages']) {
      counts[table] = Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n);
    }
    return counts;
  } finally {
    db.close();
  }
}

function filesBelow(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesBelow(path) : [path];
  });
}

/** What a person's page and the list show alike, before schema 3 added to them: compared across the upgrade. */
function kept(person: SearchPersonView) {
  return {
    id: person.id,
    linked: person.linked,
    label: person.label,
    handles: person.handles.map((handle) => handle.handle),
    names: person.handles.map((handle) => (handle.name ?? '').replace(/boundary="[^"]+"/gu, '')),
    count: person.count,
    accounts: person.accounts,
    sourceIds: person.sourceIds,
  };
}

// ── The handle ─────────────────────────────────────────────────────────────────────────────────────────────────

test('a Linear handle is linear:<organization>/<user>, two lowercase UUIDs; providerOf reads each prefix', () => {
  for (const handle of [DANA_LINEAR, MIRA_LINEAR]) assert.equal(SEARCH_HANDLE.test(handle), true, handle);
  for (const handle of [
    `linear:${ORG}`,
    `linear:${ORG}/`,
    `linear:${ORG.toUpperCase()}/7a8b9c0d-1e2f-4a3b-9c4d-5e6f7a8b9c0d`,
    `linear:${ORG}/7a8b9c0d1e2f4a3b9c4d5e6f7a8b9c0d`,
    `linear:${ORG}/7a8b9c0d-1e2f-4a3b-9c4d-5e6f7a8b9c0d/x`,
    'linear:acme/dana',
  ]) {
    assert.equal(SEARCH_HANDLE.test(handle), false, handle);
  }
  assert.equal(providerOf(DANA_MAIL), 'mail');
  assert.equal(providerOf(DANA_SLACK), 'slack');
  assert.equal(providerOf(DANA_LINEAR), 'linear');
  assert.equal(providerOf('linear:acme/dana'), null);
  assert.equal(providerOf('phone:+40700000000'), null);
});

// ── The upgrade, 2 → 3 ─────────────────────────────────────────────────────────────────────────────────────────

test('a store made at schema 2 opens as 3 with every person, handle, label, link and message kept; a second open upgrades nothing', async () => {
  const machine = await seeded();
  const before = await people(machine);
  const dana = holding(before, DANA_MAIL);
  await searchLabel(machine.core, dana.id, 'Dana R.', options(machine));
  await searchLink(machine.core, dana.id, holding(before, DANA_SLACK).id, options(machine));
  const snapshot = (await people(machine)).map(kept);
  assert.equal(snapshot.length, 2);

  // The file as schema 2 left it: no Also known as column, no seen-in or kept-apart table.
  const paths = searchPaths(machine.stateDir);
  const sqlite = await loadSearchSqlite();
  const old = new sqlite.DatabaseSync(paths.database);
  old.exec('DROP TABLE apart');
  old.exec('DROP TABLE handle_places');
  old.exec('ALTER TABLE people DROP COLUMN encrypted_aka');
  old.exec("UPDATE meta SET value = '2' WHERE key = 'schema'");
  old.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  old.close();
  const shape = () => {
    const db = new sqlite.DatabaseSync(paths.database, { readOnly: true });
    try {
      return {
        schema: String(db.prepare("SELECT value FROM meta WHERE key = 'schema'").get()?.value),
        version: Number(db.prepare('PRAGMA schema_version').get()?.schema_version),
        tables: (
          db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]
        )
          .map((row) => row.name)
          .filter((name) => !name.startsWith('words_')),
        columns: (db.prepare('PRAGMA table_info(people)').all() as { name: string }[]).map((row) => row.name),
      };
    } finally {
      db.close();
    }
  };
  const two = shape();
  assert.equal(two.schema, '2');
  assert.equal(two.columns.includes('encrypted_aka'), false);
  assert.equal(two.tables.includes('apart') || two.tables.includes('handle_places'), false);

  // Upkeep opens it first, with no key — a prune — and upgrades it.
  await pruneSearchIndex(machine.core, machine.deps);
  const three = shape();
  assert.equal(three.schema, String(SEARCH_SCHEMA_VERSION));
  assert.equal(SEARCH_SCHEMA_VERSION, 3);
  assert.ok(three.columns.includes('encrypted_aka'));
  assert.ok(three.tables.includes('apart') && three.tables.includes('handle_places'));

  // Everything kept: each person, their handles and names, the label, the link, the messages.
  assert.deepEqual((await people(machine)).map(kept), snapshot);
  const joined = await searchPerson(machine.core, dana.id, {}, options(machine));
  assert.equal(joined.person.label, 'Dana R.');
  assert.equal(joined.person.linked, true);
  assert.equal(joined.messages.length, 2);

  // A second open upgrades nothing: SQLite's own schema counter has not moved.
  const settled = shape();
  const master = await readSearchKey(machine.secrets);
  (await openSearchStore(paths, master, { create: false }))?.close();
  await pruneSearchIndex(machine.core, machine.deps);
  assert.deepEqual(shape(), settled);
});

// ── search add ─────────────────────────────────────────────────────────────────────────────────────────────────

test('search add keeps a person no message names: linked, listed with its places, and kept through every prune', async () => {
  const machine = await seeded();
  const added = await searchAdd(
    machine.core,
    {
      workspace: ACME,
      label: 'Noor Hale',
      identities: [
        { handle: 'email:Noor@Hale.example', name: 'Noor Hale', place: MAIL.id, count: 7 },
        { handle: NOOR_LINEAR, name: 'Noor', place: LINEAR_PLACE, count: 2 },
      ],
    },
    options(machine),
  );
  assert.equal(added.created, true);
  // The address made canonical, as a capture makes it.
  assert.deepEqual(added.added, ['email:noor@hale.example', NOOR_LINEAR]);
  assert.deepEqual(added.already, []);

  const listed = async () => (await people(machine)).find((person) => person.id === added.person);
  const noor = await listed();
  assert.ok(noor, 'search people lists someone with no kept message');
  assert.equal(noor.linked, true);
  assert.equal(noor.label, 'Noor Hale');
  assert.equal(noor.count, 0);
  assert.deepEqual(noor.accounts, [], 'accounts keeps its meaning: where their kept messages are');
  assert.deepEqual(noor.places, [LINEAR_PLACE, MAIL.id].sort());

  // Upkeep's prune, and a retention prune: neither takes a person the person kept.
  await pruneSearchIndex(machine.core, machine.deps);
  await gatedChange(machine.core, activitySettingsChange(machine.core, { retentionDays: 7 }, 'cli'), {
    surface: 'cli',
    channel: 'core',
  });
  await runSearchIndex(machine.core, { budgetMs: 0, waitMs: 2_000 }, machine.deps);
  const after = await listed();
  assert.deepEqual(after?.places, noor.places);
  assert.deepEqual(
    after?.handles.map((handle) => handle.handle),
    ['email:noor@hale.example', NOOR_LINEAR],
  );

  // The store says where they were seen from both: kept messages, and the places counted.
  const master = await readSearchKey(machine.secrets);
  const store = await openSearchStore(searchPaths(machine.stateDir), master, { create: false });
  assert.ok(store);
  try {
    assert.deepEqual(store.accountsOfPerson(added.person, { accounts: [MAIL.id, SLACK.id], keptFrom: 0 }), [
      MAIL.id,
      LINEAR_PLACE,
    ]);
  } finally {
    store.close();
  }

  // Their profile: identities by provider, each with its workspace, its name enveloped, and where it was seen.
  const profile = (await searchPerson(machine.core, added.person, {}, options(machine))).person;
  assert.deepEqual(
    profile.identities.map((identity) => [identity.provider, identity.handle, identity.workspace]),
    [
      ['mail', 'email:noor@hale.example', null],
      ['linear', NOOR_LINEAR, ORG],
    ],
  );
  assert.deepEqual(
    profile.identities.map((identity) => identity.seenIn.map((seen) => [seen.place, seen.count])),
    [[[MAIL.id, 7]], [[LINEAR_PLACE, 2]]],
  );
  for (const identity of profile.identities) {
    assert.ok(identity.name?.startsWith(`<${UNTRUSTED_TAG} `), 'a provider’s name is someone else’s words');
  }
});

test('search add to someone kept adds what is new, updates the places of what they had, and links them', async () => {
  const machine = await seeded();
  const mira = holding(await people(machine), MIRA_MAIL);
  assert.equal(mira.linked, false);
  const result = await searchAdd(
    machine.core,
    {
      workspace: ACME,
      to: mira.id,
      identities: [
        { handle: MIRA_MAIL, place: MAIL.id, count: 12 },
        { handle: MIRA_LINEAR, name: 'Mira Okafor', place: LINEAR_PLACE, count: 3 },
      ],
    },
    options(machine),
  );
  assert.deepEqual(result, { person: mira.id, created: false, added: [MIRA_LINEAR], already: [MIRA_MAIL] });
  const profile = (await searchPerson(machine.core, mira.id, {}, options(machine))).person;
  assert.equal(profile.linked, true, 'a handle no message names is never pruned from them');
  // The address's place: its one kept message, and the twelve Discover counted — the larger.
  assert.deepEqual(
    profile.identities.find((identity) => identity.provider === 'mail')?.seenIn.map((seen) => [seen.place, seen.count]),
    [[MAIL.id, 12]],
  );
  // Counted again later: the count is the newest, not a sum.
  await searchAdd(
    machine.core,
    { workspace: ACME, to: mira.id, identities: [{ handle: MIRA_LINEAR, place: LINEAR_PLACE, count: 5 }] },
    options(machine),
  );
  const again = (await searchPerson(machine.core, mira.id, {}, options(machine))).person;
  assert.deepEqual(
    again.identities.find((identity) => identity.provider === 'linear')?.seenIn.map((seen) => seen.count),
    [5],
  );
  await assert.rejects(
    searchAdd(
      machine.core,
      {
        workspace: ACME,
        to: 'p_0000000000000000000000000A',
        identities: [{ handle: NOOR_LINEAR, place: LINEAR_PLACE, count: 1 }],
      },
      options(machine),
    ),
    { code: 'NOT_FOUND' },
  );
});

test('search add refuses, as USAGE and before anything is written, a handle, place, label or count that is not one, and 0 or 21 identities', async () => {
  const machine = await seeded();
  const before = await rowCounts(machine);
  const one = (over: Record<string, unknown>) => ({ handle: NOOR_LINEAR, place: LINEAR_PLACE, count: 1, ...over });
  const refused: unknown[] = [
    { identities: [] },
    { identities: Array.from({ length: 21 }, (_, index) => one({ handle: `email:noor${index}@hale.example` })) },
    { identities: 'email:noor@hale.example' },
    {},
    { identities: [one({ handle: 'email:not an address' })] },
    { identities: [one({ handle: 'slack:t0acme/u0noor' })] },
    { identities: [one({ handle: 'linear:acme/noor' })] },
    { identities: [one({ handle: `linear:${ORG.toUpperCase()}/2c3d4e5f-6071-4829-9bac-1d2e3f4a5b6c` })] },
    { identities: [one({ handle: 'phone:+40700000000' })] },
    { identities: [one({ place: 'acc_' })] },
    { identities: [one({ place: 'lnc_short' })] },
    { identities: [one({ place: 'C0GENERAL' })] },
    { identities: [one({ place: 'ibx_bad!' })] },
    { identities: [one({ count: -1 })] },
    { identities: [one({ count: 1.5 })] },
    { identities: [one({ count: 1_000_001 })] },
    { identities: [one({ count: '3' })] },
    { identities: [one({ name: 42 })] },
    { identities: [one({}), one({})] },
    { identities: [one({ extra: true })] },
    { label: '', identities: [one({})] },
    { label: 'Noor\u0007', identities: [one({})] },
    { label: 'Noor‮Hale', identities: [one({})] },
    { label: 'n'.repeat(81), identities: [one({})] },
    { to: 'p_bad', identities: [one({})] },
    { person: 'p_0000000000000000000000000A', identities: [one({})] },
  ];
  for (const request of refused) {
    await assert.rejects(
      searchAdd(machine.core, { workspace: ACME, ...(request as object) } as SearchAddRequest, options(machine)),
      { code: 'USAGE' },
      JSON.stringify(request).slice(0, 120),
    );
  }
  // Twenty is the most, and one handle may be seen in two places.
  const twenty = await searchAdd(
    machine.core,
    {
      workspace: ACME,
      identities: [
        ...Array.from({ length: 19 }, (_, index) => one({ handle: `email:noor${index}@hale.example`, place: MAIL.id })),
        one({}),
      ],
    },
    options(machine),
  );
  assert.equal(twenty.added.length, 20);
  const both = await searchAdd(
    machine.core,
    { workspace: ACME, to: twenty.person, identities: [one({}), one({ place: 'lnc_OtherLinear0000B' })] },
    options(machine),
  );
  assert.deepEqual(both.already, [NOOR_LINEAR]);
  assert.deepEqual(
    (await rowCounts(machine)).people,
    (before.people ?? 0) + 1,
    'the refusals wrote nothing; the two adds, one person',
  );
});

test('search add refuses a handle another person holds, and handles the person keeps apart — CONFLICT, nothing written', async () => {
  const machine = await seeded();
  const everyone = await people(machine);
  const mira = holding(everyone, MIRA_MAIL);

  // Mira's address is hers: a new person may not take it, nor may Dana's.
  const before = await rowCounts(machine);
  const taken = await searchAdd(
    machine.core,
    {
      workspace: ACME,
      identities: [
        { handle: NOOR_LINEAR, place: LINEAR_PLACE, count: 1 },
        { handle: MIRA_MAIL, place: MAIL.id, count: 4 },
      ],
    },
    options(machine),
  ).then(
    () => assert.fail('it was kept'),
    (error: { code: string; details: Record<string, unknown> }) => error,
  );
  assert.equal(taken.code, 'CONFLICT');
  assert.deepEqual(taken.details, { reason: 'HANDLE_TAKEN', handle: MIRA_MAIL, person: mira.id });
  await assert.rejects(
    searchAdd(
      machine.core,
      {
        workspace: ACME,
        to: holding(everyone, DANA_MAIL).id,
        identities: [{ handle: MIRA_MAIL, place: MAIL.id, count: 1 }],
      },
      options(machine),
    ),
    { code: 'CONFLICT' },
  );
  assert.deepEqual(await rowCounts(machine), before);

  // Not them: Dana's and Mira's Linear users are kept apart, and so are Mira's address and Dana's Linear user.
  await searchApart(machine.core, { a: DANA_LINEAR, b: MIRA_LINEAR, why: 'not-them' }, options(machine));
  await searchApart(machine.core, { a: MIRA_MAIL, b: DANA_LINEAR, why: 'not-them' }, options(machine));
  const kept = await rowCounts(machine);
  const apart = await searchAdd(
    machine.core,
    {
      workspace: ACME,
      identities: [
        { handle: DANA_LINEAR, place: LINEAR_PLACE, count: 1 },
        { handle: MIRA_LINEAR, place: LINEAR_PLACE, count: 1 },
      ],
    },
    options(machine),
  ).then(
    () => assert.fail('it was kept'),
    (error: { code: string; details: { reason: string; pairs: unknown[] } }) => error,
  );
  assert.equal(apart.code, 'CONFLICT');
  assert.equal(apart.details.reason, 'KEPT_APART');
  assert.deepEqual(apart.details.pairs, [
    {
      a: MIRA_LINEAR,
      b: DANA_LINEAR,
      aKey: MIRA_LINEAR,
      bKey: DANA_LINEAR,
      why: 'not-them',
      at: (apart.details.pairs[0] as { at: number }).at,
    },
  ]);
  // A new handle kept apart from one the person already has.
  const intoMira = await searchAdd(
    machine.core,
    { workspace: ACME, to: mira.id, identities: [{ handle: DANA_LINEAR, place: LINEAR_PLACE, count: 1 }] },
    options(machine),
  ).then(
    () => assert.fail('it was kept'),
    (error: { code: string; details: { reason: string } }) => error,
  );
  assert.equal(intoMira.details.reason, 'KEPT_APART');
  assert.deepEqual(await rowCounts(machine), kept);
});

// ── Also known as ──────────────────────────────────────────────────────────────────────────────────────────────

test('Also known as: providers’ names enveloped, the person’s own plain; add, remove, hide and show; sealed on disk', async () => {
  const machine = await seeded();
  const everyone = await people(machine);
  const dana = holding(everyone, DANA_MAIL);
  await searchLink(machine.core, dana.id, holding(everyone, DANA_SLACK).id, options(machine));
  const aka = (request: Record<string, string>) =>
    searchAka(machine.core, { person: dana.id, ...request } as Parameters<typeof searchAka>[1], options(machine));
  const words = (list: readonly { name: string }[]) =>
    list.map((entry) => entry.name.replace(/^<[^>]+>\n/u, '').replace(/\n<\/[^>]+>$/u, ''));

  const listed = await aka({});
  assert.equal(listed.person, dana.id);
  assert.deepEqual(
    listed.aka.map((entry) => [entry.from, entry.hidden]),
    [
      ['mail', false],
      ['slack', false],
    ],
  );
  assert.deepEqual(words(listed.aka), ['Dana Reyes', 'Dee Quillon']);
  for (const entry of listed.aka) assert.ok(entry.name.startsWith(`<${UNTRUSTED_TAG} `), entry.name);

  // Their own: plain, as the person typed it.
  const added = await aka({ add: '  Dana from Harbor ' });
  assert.deepEqual(added.aka.at(-1), { name: 'Dana from Harbor', from: 'you', hidden: false });
  assert.equal((await aka({ add: 'Dana from Harbor' })).aka.length, 3, 'a name added twice is there once');

  // A provider's name is hidden, never deleted: still on the profile, gone from the list's names.
  const hidden = await aka({ hide: 'Dee Quillon' });
  assert.deepEqual(
    hidden.aka.map((entry) => [entry.from, entry.hidden]),
    [
      ['mail', false],
      ['slack', true],
      ['you', false],
    ],
  );
  const shown = (await people(machine)).find((person) => person.id === dana.id);
  assert.deepEqual(
    (shown?.aka ?? []).map((name) => name.replace(/^<[^>]+>\n/u, '').replace(/\n<\/[^>]+>$/u, '')),
    ['Dana Reyes', 'Dana from Harbor'],
  );
  assert.ok(shown?.aka[0]?.startsWith(`<${UNTRUSTED_TAG} `));
  assert.equal(shown?.aka[1], 'Dana from Harbor');
  const page = (await searchPerson(machine.core, dana.id, {}, options(machine))).person;
  assert.deepEqual(
    page.aka.map((entry) => [entry.from, entry.hidden]),
    hidden.aka.map((entry) => [entry.from, entry.hidden]),
  );

  // Sealed: neither the name the person added nor the one they hid is in any file under state.
  for (const file of filesBelow(machine.stateDir)) {
    const bytes = readFileSync(file);
    for (const marker of ['from Harbor', 'Quillon']) {
      assert.equal(bytes.includes(Buffer.from(marker, 'utf8')), false, `${file} holds ${marker}`);
    }
  }

  // Shown again, and the person's own removed.
  assert.equal((await aka({ show: 'Dee Quillon' })).aka[1]?.hidden, false);
  assert.deepEqual(
    (await aka({ remove: 'Dana from Harbor' })).aka.map((entry) => entry.from),
    ['mail', 'slack'],
  );

  // Each kind of name is changed only its own way, and one change at a time.
  await assert.rejects(aka({ remove: 'Dana Reyes' }), { code: 'USAGE' });
  await aka({ add: 'Dana R.' });
  await assert.rejects(aka({ hide: 'Dana R.' }), { code: 'USAGE' });
  for (const request of [{ hide: 'Mira Okafor' }, { show: 'Dana Reyes' }, { remove: 'Nobody' }]) {
    await assert.rejects(aka(request), { code: 'NOT_FOUND' }, JSON.stringify(request));
  }
  for (const request of [
    { add: 'Dana', hide: 'Dee Quillon' },
    { add: '' },
    { add: 'x\u0007' },
    { add: 'd'.repeat(81) },
  ]) {
    await assert.rejects(aka(request), { code: 'USAGE' }, JSON.stringify(request));
  }
  await assert.rejects(searchAka(machine.core, { person: 'p_0000000000000000000000000A' }, options(machine)), {
    code: 'NOT_FOUND',
  });
  // Twenty of their own at most.
  for (let index = 1; index < 20; index += 1) await aka({ add: `Dana ${index}` });
  await assert.rejects(aka({ add: 'Dana 20' }), { code: 'USAGE' });
});

test('joining two people joins the names each was also known as', async () => {
  const machine = await seeded();
  const everyone = await people(machine);
  const byMail = holding(everyone, DANA_MAIL);
  const bySlack = holding(everyone, DANA_SLACK);
  await searchAka(machine.core, { person: byMail.id, add: 'Dana R.' }, options(machine));
  await searchAka(machine.core, { person: bySlack.id, add: 'D.' }, options(machine));
  await searchAka(machine.core, { person: bySlack.id, hide: 'Dee Quillon' }, options(machine));
  await searchLink(machine.core, byMail.id, bySlack.id, options(machine));
  const joined = await searchAka(machine.core, { person: byMail.id }, options(machine));
  assert.deepEqual(
    joined.aka.map((entry) => [entry.from, entry.hidden]),
    [
      ['mail', false],
      ['slack', true],
      ['you', false],
      ['you', false],
    ],
  );
  assert.deepEqual(
    joined.aka.filter((entry) => entry.from === 'you').map((entry) => entry.name),
    ['Dana R.', 'D.'],
  );
});

// ── Kept apart ─────────────────────────────────────────────────────────────────────────────────────────────────

test('pairs kept apart: stored a < b, written by unlink, forgotten by link, kept through a prune, gone with Delete everything', async () => {
  const machine = await seeded();
  const sqlite = await loadSearchSqlite();
  const stored = () => {
    const db = new sqlite.DatabaseSync(searchPaths(machine.stateDir).database, { readOnly: true });
    try {
      return (
        db.prepare('SELECT a, b, why FROM apart ORDER BY a, b').all() as { a: string; b: string; why: string }[]
      ).map((row) => ({ ...row }));
    } finally {
      db.close();
    }
  };

  // Named in either order, kept once, smaller first.
  const kept = await searchApart(machine.core, { a: MIRA_LINEAR, b: DANA_LINEAR, why: 'not-them' }, options(machine));
  assert.deepEqual(
    kept.pairs.map((pair) => [pair.a, pair.b, pair.why]),
    [[MIRA_LINEAR, DANA_LINEAR, 'not-them']],
  );
  assert.ok(MIRA_LINEAR < DANA_LINEAR);
  await searchApart(machine.core, { a: DANA_LINEAR, b: MIRA_LINEAR, why: 'separated' }, options(machine));
  assert.deepEqual(stored(), [{ a: MIRA_LINEAR, b: DANA_LINEAR, why: 'separated' }]);
  for (const row of stored()) assert.ok(row.a < row.b);

  // Unlink: the handle is kept apart from each its person still has.
  const everyone = await people(machine);
  const dana = holding(everyone, DANA_MAIL);
  const onSlack = holding(everyone, DANA_SLACK);
  await searchLink(machine.core, dana.id, onSlack.id, options(machine));
  const separated = await searchUnlink(machine.core, DANA_SLACK, options(machine));
  const ofDana = await searchApart(machine.core, { list: true, person: dana.id }, options(machine));
  assert.deepEqual(
    ofDana.pairs.map((pair) => [pair.a, pair.b, pair.why]),
    [[DANA_MAIL, DANA_SLACK, 'separated']],
  );
  const page = (await searchPerson(machine.core, dana.id, {}, options(machine))).person;
  assert.deepEqual(
    page.apart.map((pair) => [pair.a, pair.b]),
    [[DANA_MAIL, DANA_SLACK]],
  );

  // Kept through a prune: someone who comes back is still kept apart.
  await pruneSearchIndex(machine.core, machine.deps);
  assert.equal(stored().length, 2);

  // Link asks first (review of 2026-11-20): refused, and nothing changed, until the person says to forget the pairs.
  await assert.rejects(searchLink(machine.core, dana.id, separated.person, options(machine)), { code: 'KEPT_APART' });
  assert.equal(stored().length, 2);
  // Link, anyway: the person says they are one after all, and the pairs between the two are forgotten.
  await searchLink(machine.core, dana.id, separated.person, { ...options(machine), forgetApart: true });
  assert.deepEqual(stored(), [{ a: MIRA_LINEAR, b: DANA_LINEAR, why: 'separated' }]);

  // Forget, by either order; a pair not kept is not found; every pair is listed.
  assert.equal((await searchApart(machine.core, { list: true }, options(machine))).pairs.length, 1);
  const forgot = await searchApart(machine.core, { a: DANA_LINEAR, b: MIRA_LINEAR, forget: true }, options(machine));
  assert.deepEqual(forgot.pairs, []);
  await assert.rejects(searchApart(machine.core, { a: DANA_LINEAR, b: MIRA_LINEAR, forget: true }, options(machine)), {
    code: 'NOT_FOUND',
  });
  for (const request of [
    { a: DANA_LINEAR, b: DANA_LINEAR, why: 'not-them' },
    { a: 'linear:acme/dana', b: DANA_LINEAR, why: 'not-them' },
    { a: MIRA_MAIL, b: DANA_LINEAR, why: 'maybe' },
    { a: MIRA_MAIL, b: DANA_LINEAR, forget: true, why: 'not-them' },
    { list: true, a: MIRA_MAIL },
    { a: MIRA_MAIL, b: DANA_LINEAR, person: dana.id },
  ]) {
    await assert.rejects(
      searchApart(machine.core, request as Parameters<typeof searchApart>[1], options(machine)),
      { code: 'USAGE' },
      JSON.stringify(request),
    );
  }

  // Delete everything clears them with the rest: what is kept from now on starts with none.
  await searchApart(machine.core, { a: MIRA_MAIL, b: DANA_MAIL, why: 'not-them' }, options(machine));
  await searchDeleteEverything(machine.core, { all: true, confirm: true }, 'cli', options(machine));
  assert.deepEqual((await searchApart(machine.core, { list: true }, options(machine))).pairs, []);
  resetCaptureForTests();
  await captureForSearch(
    machine.core,
    MAIL,
    [mail('18c0000000000da2', 'dana@reyes.example', 'Dana Reyes', 'One more question.')],
    { secrets: machine.deps.secrets, warn: () => undefined },
  );
  await runSearchIndex(machine.core, { budgetMs: 0, waitMs: 2_000 }, machine.deps);
  assert.deepEqual(stored(), []);
  assert.deepEqual((await searchApart(machine.core, { list: true }, options(machine))).pairs, []);
});

// ── The review of 2026-11-20 ───────────────────────────────────────────────────────────────────────────────────

test('search link asks before it forgets pairs kept apart: KEPT_APART with how many, no handle shown, nothing written; forgetApart joins', async () => {
  const machine = await seeded();
  const everyone = await people(machine);
  const dana = holding(everyone, DANA_MAIL);
  const onSlack = holding(everyone, DANA_SLACK);
  const mira = holding(everyone, MIRA_MAIL);
  // Two pairs between Dana and Mira, and one that is neither's: only theirs count.
  await searchApart(machine.core, { a: DANA_MAIL, b: MIRA_MAIL, why: 'not-them' }, options(machine));
  await searchApart(machine.core, { a: MIRA_MAIL, b: DANA_SLACK, why: 'separated' }, options(machine));
  await searchApart(machine.core, { a: MIRA_LINEAR, b: DANA_LINEAR, why: 'not-them' }, options(machine));
  // No pair between two people: joined as before, with nothing to ask.
  await searchLink(machine.core, dana.id, onSlack.id, options(machine));

  const before = await rowCounts(machine);
  const refused = await searchLink(machine.core, dana.id, mira.id, options(machine)).then(
    () => assert.fail('they were joined'),
    (error: { code: string; message: string; hint?: string; details?: Record<string, unknown> }) => error,
  );
  assert.equal(refused.code, 'KEPT_APART');
  assert.deepEqual(refused.details, { reason: 'KEPT_APART', count: 2 });
  assert.match(refused.message, /2 pairs/u);
  assert.match(refused.hint ?? '', /--forget-apart/u);
  for (const said of [refused.message, refused.hint ?? '']) {
    for (const handle of ['dana', 'mira', '@', 'email:', 'slack:', 'U0DANA']) {
      assert.equal(said.includes(handle), false, `${said} shows ${handle}`);
    }
  }
  // Either way round, and nothing changed: both people, every pair.
  await assert.rejects(searchLink(machine.core, mira.id, dana.id, options(machine)), { code: 'KEPT_APART' });
  assert.deepEqual(await rowCounts(machine), before);
  assert.ok((await searchPerson(machine.core, mira.id, {}, options(machine))).person);

  // Joined anyway: one person, and the pairs between them forgotten; the pair that was neither's stays.
  const joined = await searchLink(machine.core, dana.id, mira.id, { ...options(machine), forgetApart: true });
  assert.deepEqual([...joined.handles].sort(), [DANA_MAIL, MIRA_MAIL, DANA_SLACK].sort());
  assert.deepEqual(
    (await searchApart(machine.core, { list: true }, options(machine))).pairs.map((pair) => [pair.aKey, pair.bKey]),
    [[MIRA_LINEAR, DANA_LINEAR]],
  );
  await assert.rejects(searchPerson(machine.core, mira.id, {}, options(machine)), { code: 'NOT_FOUND' });
});

test('pairs and identities carry their handles as stored — keys to match by — while a, b and handle stay as shown', async () => {
  const machine = await seeded();
  // An address whose local part is not plain ASCII: shown enveloped, kept as it is.
  const odd = 'email:dána@reyes.example';
  const added = await searchAdd(
    machine.core,
    { workspace: ACME, identities: [{ handle: odd, name: 'Dána Reyes', place: MAIL.id, count: 1 }] },
    options(machine),
  );
  assert.ok(added.added[0]?.startsWith(`<${UNTRUSTED_TAG} `), 'the handle is shown enveloped');
  const kept = await searchApart(machine.core, { a: MIRA_MAIL, b: odd, why: 'not-them' }, options(machine));
  const [pair] = kept.pairs;
  assert.ok(pair);
  assert.ok(pair.a?.startsWith(`<${UNTRUSTED_TAG} `), 'a stays as shownHandle gives it');
  assert.equal(pair.b, MIRA_MAIL);
  assert.equal(pair.aKey, odd);
  assert.equal(pair.bKey, MIRA_MAIL);
  const listed = (await searchApart(machine.core, { list: true }, options(machine))).pairs[0];
  assert.deepEqual([listed?.aKey, listed?.bKey], [odd, MIRA_MAIL]);

  const profile = (await searchPerson(machine.core, added.person, {}, options(machine))).person;
  const [identity] = profile.identities;
  assert.ok(identity?.handle?.startsWith(`<${UNTRUSTED_TAG} `), 'handle stays as shownHandle gives it');
  assert.equal(identity?.key, odd);
  // What the app matches a pair with an identity by.
  assert.equal(profile.apart[0]?.aKey, identity?.key);
  for (const each of (
    await searchPerson(machine.core, holding(await people(machine), MIRA_MAIL).id, {}, options(machine))
  ).person.identities) {
    assert.equal(each.key, MIRA_MAIL);
    assert.equal(each.handle, MIRA_MAIL);
  }
});

test('search add ties each place to its identity: a Slack user to a Slack account here, of any team, a Linear user to a connection, an address to a mailbox or where a member gave it', async () => {
  const machine = await seeded();
  const before = await rowCounts(machine);
  const noorSlack = `slack:${SLACK.workspace}/U0NOOR`;
  for (const [handle, place] of [
    [noorSlack, MAIL.id],
    // Another team's user is still never seen in a mailbox or a Linear connection.
    ['slack:T0OTHER/U0NOOR', MAIL.id],
    ['slack:T0OTHER/U0NOOR', LINEAR_PLACE],
    [noorSlack, WHATSAPP.id],
    [noorSlack, LINEAR_PLACE],
    [noorSlack, 'acc_NotConfigured00'],
    [NOOR_LINEAR, MAIL.id],
    [NOOR_LINEAR, SLACK.id],
    ['email:noor@hale.example', WHATSAPP.id],
    ['email:noor@hale.example', 'ibx_NotConfigured00'],
    ['email:noor@hale.example', 'acc_NotConfigured00'],
  ] as const) {
    const refused = await searchAdd(
      machine.core,
      { workspace: ACME, identities: [{ handle, place, count: 1 }] },
      options(machine),
    ).then(
      () => assert.fail(`${handle} in ${place} was kept`),
      (error: { code: string; message: string }) => error,
    );
    assert.equal(refused.code, 'USAGE', `${handle} in ${place}`);
    assert.equal(refused.message.includes('noor'), false, 'the refusal names the place, never the handle');
  }
  // One identity that does not fit refuses the whole request.
  await assert.rejects(
    searchAdd(
      machine.core,
      {
        workspace: ACME,
        identities: [
          { handle: NOOR_LINEAR, place: LINEAR_PLACE, count: 1 },
          { handle: noorSlack, place: MAIL.id, count: 1 },
        ],
      },
      options(machine),
    ),
    { code: 'USAGE' },
  );
  assert.deepEqual(await rowCounts(machine), before);

  // What fits: each source's own place, and an address where a Slack member or a Linear user gave it.
  const fits = await searchAdd(
    machine.core,
    {
      workspace: ACME,
      identities: [
        { handle: noorSlack, name: 'Noor', place: SLACK.id, count: 2 },
        { handle: 'email:noor@hale.example', place: SLACK.id, count: 2 },
        { handle: 'email:noor@hale.example', place: MAIL.id, count: 5 },
        { handle: 'email:noor@hale.example', place: LINEAR_PLACE, count: 1 },
        { handle: NOOR_LINEAR, place: LINEAR_PLACE, count: 1 },
      ],
    },
    options(machine),
  );
  assert.deepEqual(fits.added, [noorSlack, 'email:noor@hale.example', NOOR_LINEAR]);

  // A member of another team, seen through this account — Enterprise Grid, or a Slack Connect member that Slack gives
  // its own team's id (the re-review of 2026-11-20): the place says through which account, not whose team.
  const otherTeam = 'slack:T0OTHER/U0MIRA';
  const grid = await searchAdd(
    machine.core,
    { workspace: ACME, identities: [{ handle: otherTeam, name: 'Mira Okafor', place: SLACK.id, count: 3 }] },
    options(machine),
  );
  assert.deepEqual(grid.added, [otherTeam]);
  const seen = (await searchPerson(machine.core, grid.person, {}, options(machine))).person.identities[0];
  assert.equal(seen?.workspace, 'T0OTHER', 'the identity keeps its own team');
  assert.deepEqual(
    seen?.seenIn.map((place) => [place.place, place.count]),
    [[SLACK.id, 3]],
  );
});

/** The machine with a second workspace, `northwind`: a mailbox and a Slack account of its own, made up. */
const NORTH_MAIL = 'ibx_NNNNNNNNNNNNNNNN';
const NORTH_SLACK = 'acc_NNNNNNNNNNNNNNNN';
const NORTH_LINEAR = 'lnc_NorthLinear0000C';

function withNorthwind(machine: SearchMachine): void {
  const file = join(machine.configDir, 'config.json');
  const config = JSON.parse(readFileSync(file, 'utf8')) as {
    inboxes: Record<string, Record<string, unknown>>;
    accounts: Record<string, Record<string, unknown>>;
  };
  const mailbox = config.inboxes[MAIL.alias] as Record<string, unknown>;
  const slack = config.accounts[SLACK.alias] as Record<string, unknown>;
  config.inboxes['northwind/gmail'] = {
    ...mailbox,
    id: NORTH_MAIL,
    email: 'jo@northwind.test',
    secretRef: `gmail:refresh:${NORTH_MAIL}`,
  };
  config.accounts['northwind/slack'] = {
    ...slack,
    id: NORTH_SLACK,
    workspace: 'T0NORTH',
    secretRef: `slack:token:${NORTH_SLACK}`,
  };
  const staged = `${file}.${process.pid}.north`;
  writeFileSync(staged, `${JSON.stringify(config, null, 2)}\n`);
  renameSync(staged, file);
}

test('search add keeps a person in the workspace in view: each place is that workspace’s own mailbox, Slack account or Linear connection', async () => {
  const machine = await seeded();
  withNorthwind(machine);
  const asked: string[] = [];
  const counted = (): SearchOptions => ({
    env: {},
    deps: {
      ...machine.deps,
      linearConnections: async () => {
        asked.push('linear list');
        return LINEAR_CONNECTIONS;
      },
    },
  });
  const noorSlack = 'slack:T0NORTH/U0NOOR';
  const kept = await searchAdd(
    machine.core,
    {
      workspace: 'northwind',
      label: 'Noor Hale',
      identities: [
        { handle: 'email:noor@hale.example', name: 'Noor Hale', place: NORTH_MAIL, count: 3 },
        { handle: noorSlack, name: 'Noor', place: NORTH_SLACK, count: 1 },
        { handle: NOOR_LINEAR, name: 'Noor', place: NORTH_LINEAR, count: 2 },
      ],
    },
    counted(),
  );
  assert.equal(kept.created, true);
  assert.deepEqual(kept.added, ['email:noor@hale.example', noorSlack, NOOR_LINEAR]);
  assert.deepEqual(asked, ['linear list'], 'the event service is asked once, for the Linear connection');
  // Mail and Slack alone: the event service is not asked.
  const mira = holding(await people(machine), MIRA_MAIL);
  const acmeOnly = await searchAdd(
    machine.core,
    { workspace: ACME, to: mira.id, identities: [{ handle: MIRA_MAIL, place: MAIL.id, count: 2 }] },
    counted(),
  );
  assert.deepEqual(acmeOnly.already, [MIRA_MAIL]);
  assert.deepEqual(asked, ['linear list']);

  const before = await rowCounts(machine);
  for (const [workspace, identities] of [
    // Another workspace's mailbox, Slack account or Linear connection, for each kind of identity it can hold.
    [ACME, [{ handle: 'email:mira@okafor.example', place: NORTH_MAIL, count: 1 }]],
    [ACME, [{ handle: 'slack:T0NORTH/U0MIRA', place: NORTH_SLACK, count: 1 }]],
    [ACME, [{ handle: 'email:mira@okafor.example', place: NORTH_SLACK, count: 1 }]],
    [ACME, [{ handle: MIRA_LINEAR, place: NORTH_LINEAR, count: 1 }]],
    [ACME, [{ handle: 'email:mira@okafor.example', place: NORTH_LINEAR, count: 1 }]],
    ['northwind', [{ handle: 'email:mira@okafor.example', place: MAIL.id, count: 1 }]],
    ['northwind', [{ handle: MIRA_LINEAR, place: LINEAR_PLACE, count: 1 }]],
    // `personal` holds no account here; a connection the event service does not list is in no workspace.
    ['personal', [{ handle: 'email:mira@okafor.example', place: MAIL.id, count: 1 }]],
    [ACME, [{ handle: MIRA_LINEAR, place: 'lnc_UnknownLinear000', count: 1 }]],
    // One outside refuses the whole request, whatever fits beside it.
    [
      ACME,
      [
        { handle: 'email:mira@okafor.example', place: MAIL.id, count: 1 },
        { handle: MIRA_LINEAR, place: NORTH_LINEAR, count: 1 },
      ],
    ],
  ] as const) {
    const said = `${workspace}: ${identities.map((each) => each.place).join(', ')}`;
    const refused = await searchAdd(machine.core, { workspace, identities }, counted()).then(
      () => assert.fail(`${said} was kept`),
      (error: { code: string; message: string; details: Record<string, unknown> }) => error,
    );
    assert.equal(refused.code, 'USAGE', said);
    assert.equal(refused.details.reason, PLACE_NOT_IN_WORKSPACE, said);
    assert.equal(refused.details.workspace, workspace, said);
    assert.equal(typeof refused.details.place, 'string', said);
    assert.match(refused.message, new RegExp(`outside the ${workspace} workspace`, 'u'), said);
    for (const word of ['ibx_', 'acc_', 'lnc_', 'mira', 'linear:', 'slack:']) {
      assert.equal(refused.message.includes(word), false, `${said}: the message names no id and no handle`);
    }
  }
  assert.deepEqual(await rowCounts(machine), before, 'nothing was written');

  // The workspace is named, by a word, and is one of them.
  const one = [{ handle: 'email:mira@okafor.example', place: MAIL.id, count: 1 }];
  for (const workspace of [undefined, '', 'Acme Corp', 'acme/gmail', 7]) {
    await assert.rejects(
      searchAdd(machine.core, { workspace, identities: one } as unknown as SearchAddRequest, counted()),
      { code: 'USAGE' },
      String(workspace),
    );
  }
  await assert.rejects(searchAdd(machine.core, { workspace: 'nowhere', identities: one }, counted()), {
    code: 'NOT_FOUND',
  });

  // No event service here: no Linear connection is any workspace's. One that can't say keeps nothing, and says so.
  const linearOnly = [{ handle: MIRA_LINEAR, place: LINEAR_PLACE, count: 1 }];
  const none = await searchAdd(
    machine.core,
    { workspace: ACME, identities: linearOnly },
    { env: {}, deps: { ...machine.deps, linearConnections: async () => 'no-service' } },
  ).then(
    () => assert.fail('it was kept'),
    (error: { code: string; details: Record<string, unknown> }) => error,
  );
  assert.equal(none.code, 'USAGE');
  assert.equal(none.details.reason, PLACE_NOT_IN_WORKSPACE);
  const unknown = await searchAdd(
    machine.core,
    { workspace: ACME, identities: linearOnly },
    { env: {}, deps: { ...machine.deps, linearConnections: async () => 'unreadable' } },
  ).then(
    () => assert.fail('it was kept'),
    (error: { code: string; details: Record<string, unknown> }) => error,
  );
  assert.equal(unknown.code, 'TRANSIENT');
  assert.equal(unknown.details.reason, 'EVENT_SERVICE_UNREADABLE');
  assert.deepEqual(await rowCounts(machine), before, 'still nothing written');
});

test('joining keeps every name the person added or hid, past twenty; adding more waits until some are removed', async () => {
  const machine = await seeded();
  const everyone = await people(machine);
  const byMail = holding(everyone, DANA_MAIL);
  const bySlack = holding(everyone, DANA_SLACK);
  const aka = (person: string, request: Record<string, string>) =>
    searchAka(machine.core, { person, ...request } as Parameters<typeof searchAka>[1], options(machine));
  for (let index = 1; index <= 15; index += 1) await aka(byMail.id, { add: `Dana ${index}` });
  for (let index = 1; index <= 15; index += 1) await aka(bySlack.id, { add: `Dee ${index}` });
  await aka(bySlack.id, { hide: 'Dee Quillon' });
  await searchLink(machine.core, byMail.id, bySlack.id, options(machine));

  const joined = await aka(byMail.id, {});
  const own = joined.aka.filter((entry) => entry.from === 'you').map((entry) => entry.name);
  assert.equal(own.length, 30, 'none of the names the person added is dropped');
  for (let index = 1; index <= 15; index += 1) {
    assert.ok(own.includes(`Dana ${index}`));
    assert.ok(own.includes(`Dee ${index}`));
  }
  assert.deepEqual(
    joined.aka.filter((entry) => entry.from !== 'you').map((entry) => [entry.from, entry.hidden]),
    [
      ['mail', false],
      ['slack', true],
    ],
    'the providers’ names stay, and the one the person hid stays hidden',
  );
  // Past the cap: no more is added until some are removed; removing works.
  await assert.rejects(aka(byMail.id, { add: 'Dana 16' }), { code: 'USAGE' });
  assert.equal((await aka(byMail.id, { remove: 'Dee 1' })).aka.filter((entry) => entry.from === 'you').length, 29);
});
