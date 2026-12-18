import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { z } from 'zod';
import { type GatedChange, gatedChange } from '../src/change-flow.ts';
import type { PreparedChange } from '../src/changes.ts';
import type { ConfigV2, OrganisationRecord } from '../src/config.ts';
import { type Core, openCore } from '../src/core.ts';
import { CommsError } from '../src/errors.ts';
import { CORE_CALLER } from '../src/handoffs.ts';
import { doctor } from '../src/operations/maintenance.ts';
import {
  linearAppSecret,
  type OrgChangeResult,
  type OrgOptions,
  orgAddChange,
  orgRemoveChange,
  orgShow,
  orgUpdateChange,
} from '../src/operations/organisations.ts';
import { secretRefsOf } from '../src/operations/secrets-migrate.ts';
import { linearAppSecretRef, PROFILE_MAX_BYTES, parseProfile, readProfileFile } from '../src/organisations.ts';
import { VERSION } from '../src/version.ts';
import {
  readAgentAppAsReleased0200,
  readAsReleased0200,
  readUpdatesAsReleased0200,
} from './fixtures/profile-schema-0.20.0.ts';
import { coreInline } from './helpers/handoffs.ts';
import { tempDir } from './helpers/temp.ts';

/*
 * Organisation profile extensions (design 2026-10-19): the one door a version-1 profile has for what a later release
 * adds. An entry this release knows is held to its own schema and applied; one it does not know is skipped when it is
 * optional — and the record keeps what was skipped — and refuses the whole profile, changing nothing, when it is
 * required. A skipped entry a later release understands is a change it classifies, never a repair of drift.
 *
 * Every machine is a temporary home with the file secret store pinned and no keychain: no test touches a real
 * keychain, a real configuration or the network. Every registry here is injected: the release ships an empty one.
 */

const CLIENT_A = '111111111111-aaaaaaaaaaaa.apps.googleusercontent.com';
const SECRET_A = 'fake-ext-secret-a-not-real';

interface Machine {
  home: string;
  configDir: string;
  env: Record<string, string>;
  core: Core;
  files: string;
  configPath: string;
}

function machine(): Machine {
  const home = tempDir('comms-org-ext-');
  const configDir = join(home, 'config');
  mkdirSync(configDir);
  const configPath = join(configDir, 'config.json');
  writeFileSync(configPath, `${JSON.stringify({ version: 2, secrets: { store: 'file' } }, null, 2)}\n`);
  const files = join(home, 'profiles');
  mkdirSync(files);
  const env = {
    HOME: home,
    USERPROFILE: home,
    AGENT_COMMS_CONFIG_DIR: configDir,
    NO_COLOR: '1',
    AGENT_COMMS_CLIENT_CLI_DIRS: '',
    AGENT_COMMS_UPDATE_CHECK: 'off',
  };
  return { home, configDir, env, core: openCore({ env, caller: CORE_CALLER }), files, configPath };
}

function profile(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    agentcomms: 'organisation-profile',
    version: 1,
    organisation: 'acme',
    label: 'Acme Test Org',
    gmail: { clientId: CLIENT_A, clientSecret: SECRET_A, projectId: 'acme-agent-comms', serves: 'any' },
    slack: {
      workspace: 'TACME0001',
      workspaceName: 'Acme Test Org',
      redirectPort: 51234,
      apps: { read: { clientId: '1111.2222' } },
    },
    ...over,
  };
}

function writeProfile(m: Machine, document: unknown): string {
  const path = join(m.files, 'acme.agentcomms.json');
  writeFileSync(path, `${JSON.stringify(document, null, 2)}\n`);
  return path;
}

/** A registry as a later release's code would hold it: the extensions it knows, by name. */
type Registry = NonNullable<OrgOptions['extensions']>;
type Known = Registry extends ReadonlyMap<string, infer K> ? K : never;

function options(m: Machine, registry?: Registry): OrgOptions {
  return {
    env: m.env,
    platform: 'darwin',
    surface: 'mcp',
    keyring: null,
    cwd: m.files,
    ...(registry === undefined ? {} : { extensions: registry }),
  } as OrgOptions;
}

type Outcome<T> = { prepared: PreparedChange | null; result: T };

/** A change made as an agent makes it: the first call, and — if it asks — the call that brings the approval back. */
async function approved<T>(m: Machine, build: (approvalId?: string) => GatedChange<T>): Promise<Outcome<T>> {
  const first = await gatedChange(m.core, build(), { channel: 'core', surface: 'mcp' });
  if (first.status === 'applied') return { prepared: null, result: first.result };
  const { approvalId } = first.prepared;
  const second = await gatedChange(m.core, build(approvalId), { channel: 'core', surface: 'mcp', approvalId });
  assert.equal(second.status, 'applied');
  return { prepared: first.prepared, result: (second as { result: T }).result };
}

const add = (m: Machine, registry?: Registry) =>
  approved(m, (approvalId) => orgAddChange(m.core, { file: 'acme.agentcomms.json', approvalId }, options(m, registry)));
const update = (m: Machine, registry?: Registry) =>
  approved(m, (approvalId) => orgUpdateChange(m.core, { organisation: 'acme', approvalId }, options(m, registry)));

const record = async (m: Machine): Promise<OrganisationRecord | undefined> =>
  ((await m.core.config.load()) as ConfigV2).organisations?.acme;

function is(code: string, pattern?: RegExp) {
  return (error: unknown) => {
    assert.ok(error instanceof CommsError, String(error));
    assert.equal(error.code, code, `${error.code}: ${error.message}`);
    if (pattern) assert.match(`${error.message} ${error.hint ?? ''}`, pattern);
    return true;
  };
}

/** The SHA-256 of a value's canonical JSON — keys sorted at every level, no whitespace — written out here, not taken. */
function canonicalSha(value: unknown): string {
  const canonical = (v: unknown): string => {
    if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
    if (v !== null && typeof v === 'object') {
      return `{${Object.keys(v as object)
        .sort()
        .map((key) => `${JSON.stringify(key)}:${canonical((v as Record<string, unknown>)[key])}`)
        .join(',')}}`;
    }
    return JSON.stringify(v);
  };
  return createHash('sha256').update(canonical(value), 'utf8').digest('hex');
}

/**
 * A known extension for a test: `limit`, a number a later release could read as the most of something an app may do.
 * Whether a change of it tightens, loosens or changes who acts is the test's to say; it is applied to the record as
 * `extensionsApplied.<name>`, which is where this stand-in keeps it.
 */
function known(name: string, over: Partial<Known> = {}): Known {
  return {
    name,
    ignorable: true,
    schema: z.strictObject({ limit: z.number().int().min(0) }),
    classify: () => 'tightens',
    recorded: (rec: OrganisationRecord) =>
      (rec as { extensionsApplied?: Record<string, unknown> }).extensionsApplied?.[name],
    apply: (rec: OrganisationRecord, value: unknown) => {
      const applied = { ...((rec as { extensionsApplied?: Record<string, unknown> }).extensionsApplied ?? {}) };
      if (value === undefined) delete applied[name];
      else applied[name] = value;
      return { ...rec, extensionsApplied: applied } as OrganisationRecord;
    },
    describe: (value: unknown) =>
      value === undefined ? 'none' : `limit ${String((value as { limit?: unknown }).limit)}`,
    ...over,
  } as Known;
}

const registryOf = (...entries: Known[]): Registry => new Map(entries.map((entry) => [entry.name, entry]));

// ── X1: the shape ────────────────────────────────────────────────────────────────────────────────────────────────

test('a version-1 profile may carry extensions: each entry an object with required and since, its own fields kept', () => {
  const parsed = parseProfile(
    JSON.stringify(
      profile({
        extensions: {
          'some-feature': { required: true, since: '0.23.0', limit: 3, nested: { b: 1, a: [1, 2] } },
          'a-display-hint': { required: false, since: '0.24.0' },
        },
      }),
    ),
  );
  assert.deepEqual(parsed.extensions, {
    'some-feature': { required: true, since: '0.23.0', limit: 3, nested: { b: 1, a: [1, 2] } },
    'a-display-hint': { required: false, since: '0.24.0' },
  });
  // Without one, a profile parses exactly as it did.
  assert.equal(parseProfile(JSON.stringify(profile())).extensions, undefined);
});

test('extensions are refused with BAD_DATA naming the field: too many, a bad name, no required or since, a since that is not plain, an entry that is not an object', () => {
  const entry = { required: false, since: '0.30.0' };
  const seventeen = Object.fromEntries(Array.from({ length: 17 }, (_, index) => [`entry-${index}`, entry]));
  const sixteen = Object.fromEntries(Array.from({ length: 16 }, (_, index) => [`entry-${index}`, entry]));
  assert.equal(Object.keys(parseProfile(JSON.stringify(profile({ extensions: sixteen }))).extensions ?? {}).length, 16);
  for (const [extensions, words] of [
    [seventeen, /extensions: .*at most 16/],
    [{ Bad: entry }, /extensions\.Bad: .*name/],
    [{ '9lives': entry }, /extensions\.9lives: .*name/],
    [{ x: entry }, /extensions\.x: .*name/],
    [{ [`a${'b'.repeat(40)}`]: entry }, /name/],
    [{ ok: { since: '0.30.0' } }, /extensions\.ok\.required: /],
    [{ ok: { required: 'yes', since: '0.30.0' } }, /extensions\.ok\.required: /],
    [{ ok: { required: true } }, /extensions\.ok\.since: /],
    [{ ok: { required: true, since: '0.30' } }, /extensions\.ok\.since: .*MAJOR\.MINOR\.PATCH/],
    [{ ok: { required: true, since: '0.30.0-rc.1' } }, /extensions\.ok\.since: /],
    [{ ok: { required: true, since: 'v0.30.0' } }, /extensions\.ok\.since: /],
    [{ ok: { required: true, since: '01.2.3' } }, /extensions\.ok\.since: /],
    [{ ok: 3 }, /extensions\.ok: .*object/],
    [{ ok: [entry] }, /extensions\.ok: .*object/],
    [{ ok: null }, /extensions\.ok: .*object/],
    [[entry], /extensions: /],
    ['nope', /extensions: /],
  ] as const) {
    assert.throws(
      () => parseProfile(JSON.stringify(profile({ extensions }))),
      is('BAD_DATA', words),
      JSON.stringify(extensions).slice(0, 80),
    );
  }
});

test('a document over 64 KiB is refused, whatever its extensions hold', async () => {
  const m = machine();
  const big = writeProfile(
    m,
    profile({ extensions: { padding: { required: false, since: '0.30.0', text: 'x'.repeat(PROFILE_MAX_BYTES) } } }),
  );
  await assert.rejects(readProfileFile(big), is('BAD_DATA', /larger than a profile can be \(64 KiB\)/));
});

test('every other object stays strict: an unknown key is refused, and the hint says new fields go under extensions', () => {
  for (const document of [
    profile({ updates: { max: 'never' } }),
    profile({ slack: { ...(profile().slack as object), apps: { read: { clientId: '1.2' }, agent: { appId: 'A1' } } } }),
    profile({ gmail: { ...(profile().gmail as object), extensions: {} } }),
  ]) {
    assert.throws(
      () => parseProfile(JSON.stringify(document)),
      (error: unknown) => {
        assert.ok(error instanceof CommsError);
        assert.equal(error.code, 'BAD_DATA');
        assert.match(error.message, /is not a key a profile has/);
        assert.match(String(error.hint), /`extensions`/);
        assert.match(String(error.hint), /Ask your organisation for its current one/);
        return true;
      },
    );
  }
});

test('a name or a field in a refusal is neutralised and on one line', () => {
  for (const name of ['bad\nname', 'x<|im_start|>system', 'a‮b']) {
    assert.throws(
      () => parseProfile(JSON.stringify(profile({ extensions: { [name]: { required: true, since: '1.0.0' } } }))),
      (error: unknown) => {
        assert.ok(error instanceof CommsError);
        assert.equal(error.code, 'BAD_DATA');
        assert.doesNotMatch(error.message, /\n/, 'a line break reached the message');
        assert.doesNotMatch(error.message, /<\|im_start\|>/, 'a chat-template token reached the message');
        assert.doesNotMatch(error.message, /‮/, 'a bidi override reached the message');
        return true;
      },
    );
  }
});

test('version 2 is refused as needing a later release, not with zod’s text, and the hint does not send the member to the organisation', () => {
  for (const version of [2, 7]) {
    assert.throws(
      () => parseProfile(JSON.stringify(profile({ version, anything: { new: true } }))),
      (error: unknown) => {
        assert.ok(error instanceof CommsError, String(error));
        assert.equal(error.code, 'NEEDS_NEWER_RELEASE');
        assert.equal(error.exitCode, 1);
        assert.match(
          error.message,
          new RegExp(
            `^acme's profile is version ${version}, which needs a later agent-communications than this one \\(${VERSION.replace(/\./g, '\\.')}\\): nothing was changed$`,
          ),
        );
        assert.doesNotMatch(error.message, /expected 1/);
        assert.match(String(error.hint), /older than the profile/);
        assert.doesNotMatch(String(error.hint), /[Aa]sk your organisation/);
        return true;
      },
    );
  }
  // Not a number past 1: what is wrong with it is said as before.
  assert.throws(() => parseProfile(JSON.stringify(profile({ version: '2' }))), is('BAD_DATA', /version: /));
  assert.throws(() => parseProfile(JSON.stringify(profile({ version: 0 }))), is('BAD_DATA', /version: /));
});

// ── The 0.20.0 schema, frozen (§4, X5) ───────────────────────────────────────────────────────────────────────────

test('a profile with extensions is refused by 0.20.0, the one generation that pays; one without is read by both releases', () => {
  const plain = JSON.stringify(profile());
  assert.deepEqual(readAsReleased0200(plain), { ok: true });
  assert.equal(parseProfile(plain).organisation, 'acme');
  const extended = JSON.stringify(profile({ extensions: { later: { required: false, since: '0.30.0' } } }));
  const old = readAsReleased0200(extended);
  assert.equal(old.ok, false, 'a member on 0.20.0 reads a profile with extensions');
  assert.match(old.ok ? '' : old.issues.join('; '), /extensions is not a key/);
  assert.ok(parseProfile(extended).extensions, 'this release reads it');
});

test('the two files beside a profile are read exactly as 0.20.0 reads them', async () => {
  const m = machine();
  const path = writeProfile(m, profile());
  const agentApp = join(m.files, 'acme.agentcomms.agent-app.json');
  const updates = join(m.files, 'acme.agentcomms.updates.json');
  const agentApps: unknown[] = [
    {
      agentcomms: 'organisation-agent-app',
      version: 1,
      organisation: 'acme',
      slack: { workspace: 'TACME0001', appId: 'A0AGENT01' },
    },
    {
      agentcomms: 'organisation-agent-app',
      version: 2,
      organisation: 'acme',
      slack: { workspace: 'TACME0001', appId: 'A0AGENT01' },
    },
    {
      agentcomms: 'organisation-agent-app',
      version: 1,
      organisation: 'acme',
      slack: { workspace: 'TACME0001', appId: 'A0AGENT01' },
      extensions: {},
    },
    {
      agentcomms: 'organisation-agent-app',
      version: 1,
      organisation: 'acme',
      slack: { workspace: 'TACME0001', appId: 'A0AGENT01', extra: 1 },
    },
  ];
  for (const document of agentApps) {
    writeFileSync(agentApp, JSON.stringify(document));
    const here = await readProfileFile(path).then(
      () => true,
      () => false,
    );
    assert.equal(here, readAgentAppAsReleased0200(JSON.stringify(document)).ok, JSON.stringify(document));
  }
  writeFileSync(agentApp, JSON.stringify(agentApps[0]));
  const caps: unknown[] = [
    { organisation: 'acme' },
    { organisation: 'acme', max: 'never', background: false },
    { organisation: 'acme', max: 'every-14-days' },
    { organisation: 'acme', max: 'auto' },
    { organisation: 'acme', background: true },
    { organisation: 'acme', max: 'never', extensions: {} },
    { organisation: 'acme', version: 1 },
  ];
  for (const document of caps) {
    writeFileSync(updates, JSON.stringify(document));
    const here = await readProfileFile(path).then(
      () => true,
      () => false,
    );
    assert.equal(here, readUpdatesAsReleased0200(JSON.stringify(document)).ok, JSON.stringify(document));
  }
});

// ── X2: the registry ─────────────────────────────────────────────────────────────────────────────────────────────

test('the release knows the extensions it ships, and each says whether it can be skipped', async () => {
  const { KNOWN_EXTENSIONS } = await import('../src/organisations.ts');
  assert.deepEqual([...(KNOWN_EXTENSIONS as ReadonlyMap<string, unknown>).keys()], ['linear-app', 'suggests']);
  assert.equal(KNOWN_EXTENSIONS.get('linear-app')?.ignorable, true);
  assert.equal(KNOWN_EXTENSIONS.get('suggests')?.ignorable, true);
});

test('a known extension that must be understood is refused when marked optional, naming it; an ignorable one marked required is accepted', async () => {
  const m = machine();
  writeProfile(m, profile({ extensions: { 'app-limit': { required: false, since: '0.21.0', limit: 2 } } }));
  const mustUnderstand = registryOf(known('app-limit', { ignorable: false }));
  await assert.rejects(add(m, mustUnderstand), is('BAD_DATA', /"app-limit" .*must be marked required/));
  assert.equal(await record(m), undefined, 'nothing was added');

  writeProfile(m, profile({ extensions: { 'app-limit': { required: true, since: '0.21.0', limit: 2 } } }));
  const ignorable = registryOf(known('app-limit', { ignorable: true }));
  const { prepared, result } = await add(m, ignorable);
  assert.ok(prepared, 'adding is approved first');
  assert.deepEqual(result.extensions, { applied: ['app-limit'], ignored: [] });
  assert.deepEqual(((await record(m)) as { extensionsApplied?: unknown })?.extensionsApplied, {
    'app-limit': { limit: 2 },
  });
  assert.equal((await record(m))?.ignoredExtensions, undefined);
});

test('a known extension is held to its own schema', async () => {
  const m = machine();
  writeProfile(m, profile({ extensions: { 'app-limit': { required: true, since: '0.21.0', limit: -1 } } }));
  await assert.rejects(add(m, registryOf(known('app-limit'))), is('BAD_DATA', /extensions\.app-limit\.limit/));
  writeProfile(m, profile({ extensions: { 'app-limit': { required: true, since: '0.21.0', limit: 1, more: 1 } } }));
  await assert.rejects(
    add(m, registryOf(known('app-limit'))),
    is('BAD_DATA', /extensions\.app-limit: "more" is not a key/),
  );
  assert.equal(await record(m), undefined);
});

// ── X3: an entry this release does not know ───────────────────────────────────────────────────────────────────

test('an unknown optional entry is not applied, the rest is, and the record keeps it with the SHA-256 of its canonical JSON', async () => {
  const m = machine();
  const entry = { since: '99.0.0', required: false, zeta: { b: [2, 1], a: 'x' }, alpha: true };
  writeProfile(m, profile({ extensions: { 'future-thing': entry } }));
  const { prepared, result } = await add(m);
  assert.ok(prepared);
  const rec = await record(m);
  assert.equal(rec?.label, 'Acme Test Org', 'the rest of the profile is applied');
  assert.equal(rec?.gmail?.active, 'acme-1');
  assert.equal(rec?.slack?.workspace, 'TACME0001');
  assert.deepEqual(rec?.ignoredExtensions, { 'future-thing': { since: '99.0.0', sha256: canonicalSha(entry) } });
  assert.equal(
    canonicalSha(entry),
    createHash('sha256')
      .update('{"alpha":true,"required":false,"since":"99.0.0","zeta":{"a":"x","b":[2,1]}}')
      .digest('hex'),
  );
  assert.deepEqual(result.extensions, {
    applied: [],
    ignored: [{ name: 'future-thing', since: '99.0.0', reason: 'needs-newer' }],
  });
});

test('the preview, the result and org show say what is not applied here, in both wordings', async () => {
  const m = machine();
  writeProfile(
    m,
    profile({
      extensions: {
        'future-thing': { required: false, since: '99.0.0' },
        'typo-thing': { required: false, since: '0.1.0' },
      },
    }),
  );
  const newer = 'not applied here: future-thing (needs 99.0.0 or later)';
  const unknown = 'not applied here: typo-thing is not an extension this release knows';
  const { prepared, result } = await add(m);
  assert.ok(prepared?.preview.includes(newer), prepared?.preview);
  assert.ok(prepared?.preview.includes(unknown), prepared?.preview);
  assert.ok(result.reported.includes(newer), JSON.stringify(result.reported));
  assert.ok(result.reported.includes(unknown), JSON.stringify(result.reported));
  assert.deepEqual(result.extensions.ignored, [
    { name: 'future-thing', since: '99.0.0', reason: 'needs-newer' },
    { name: 'typo-thing', since: '0.1.0', reason: 'unknown' },
  ]);
  const shown = await orgShow(m.core, 'acme', 'darwin');
  assert.deepEqual(shown.extensions, result.extensions);
  assert.ok(shown.notes.includes(newer), JSON.stringify(shown.notes));
  assert.ok(shown.notes.includes(unknown), JSON.stringify(shown.notes));
  // The same bytes again: nothing to change, and the result still says it.
  const again = await update(m);
  assert.equal(again.prepared, null);
  assert.equal(again.result.changed, false);
  assert.ok(again.result.reported.includes(newer));
});

test('an entry gone from the profile is dropped from the record; a changed one is a changed profile, approved first', async () => {
  const m = machine();
  writeProfile(m, profile({ extensions: { 'future-thing': { required: false, since: '99.0.0', v: 1 } } }));
  await add(m);
  writeProfile(m, profile({ extensions: { 'future-thing': { required: false, since: '99.0.0', v: 2 } } }));
  const changed = await update(m);
  assert.ok(changed.prepared, 'a changed entry is a changed profile');
  assert.equal(
    ((await record(m))?.ignoredExtensions as Record<string, { sha256?: string }> | undefined)?.['future-thing']?.sha256,
    canonicalSha({ required: false, since: '99.0.0', v: 2 }),
  );
  writeProfile(m, profile());
  const gone = await update(m);
  assert.ok(gone.prepared);
  assert.equal((await record(m))?.ignoredExtensions, undefined, 'the entry gone from the profile is dropped');
  assert.deepEqual(gone.result.extensions, { applied: [], ignored: [] });
});

test('doctor’s organisation row says how many extensions are not applied here, and stays ok', async () => {
  const m = machine();
  writeProfile(
    m,
    profile({
      extensions: {
        'future-thing': { required: false, since: '99.0.0' },
        'typo-thing': { required: false, since: '0.1.0' },
      },
    }),
  );
  await add(m);
  const report = await doctor(m.core, m.env, { keyring: null, platform: 'darwin' });
  const rows = report.checks.filter((check) => check.name === 'organisation acme');
  const line = rows.find((check) => /not applied here/.test(check.detail));
  assert.ok(line, JSON.stringify(rows));
  assert.equal(line.ok, true);
  assert.equal(line.warn, undefined, 'information, not something to look at');
  assert.equal(
    line.detail,
    '2 extensions not applied here: future-thing (needs 99.0.0 or later); typo-thing is not an extension this release knows',
  );
  // None ignored: nothing said.
  const plain = machine();
  writeProfile(plain, profile());
  await add(plain);
  const quiet = await doctor(plain.core, plain.env, { keyring: null, platform: 'darwin' });
  assert.ok(!quiet.checks.some((check) => /not applied here/.test(check.detail)));
});

test('an unknown required entry changes nothing: refused with its own code and exit 1, the configuration byte-identical', async () => {
  // Added: nothing is written.
  const fresh = machine();
  writeProfile(fresh, profile({ extensions: { 'must-have': { required: true, since: '99.0.0' } } }));
  const before = readFileSync(fresh.configPath);
  await assert.rejects(add(fresh), (error: unknown) => {
    assert.ok(error instanceof CommsError, String(error));
    assert.equal(error.code, 'NEEDS_NEWER_RELEASE');
    assert.equal(error.exitCode, 1);
    assert.equal(
      error.message,
      `acme's profile needs agent-communications 99.0.0 or later for "must-have": nothing was changed`,
    );
    return true;
  });
  assert.deepEqual(readFileSync(fresh.configPath), before, 'the configuration file was written');

  // Updated: the last approved record stays exactly as it was, and the hint names both commands, located.
  const m = machine();
  writeProfile(m, profile());
  await add(m);
  writeProfile(
    m,
    profile({
      label: 'Acme Renamed',
      extensions: {
        'must-have': { required: true, since: '99.0.0' },
        'optional-one': { required: false, since: '99.0.0' },
      },
    }),
  );
  const approvedBytes = readFileSync(m.configPath);
  const first = orgUpdateChange(m.core, { organisation: 'acme' }, options(m));
  await assert.rejects(gatedChange(m.core, first, { channel: 'core', surface: 'mcp' }), (error: unknown) => {
    assert.ok(error instanceof CommsError, String(error));
    assert.equal(error.code, 'NEEDS_NEWER_RELEASE');
    assert.equal(
      error.message,
      `acme's profile needs agent-communications 99.0.0 or later for "must-have": nothing was changed`,
    );
    const hint = String(error.hint);
    assert.ok(hint.includes(coreInline(m.core.paths, ['update'], 'darwin')), hint);
    assert.ok(hint.includes(coreInline(m.core.paths, ['org', 'update', 'acme'], 'darwin')), hint);
    assert.ok(hint.indexOf(coreInline(m.core.paths, ['update'], 'darwin')) < hint.indexOf('org update'), hint);
    return true;
  });
  assert.deepEqual(readFileSync(m.configPath), approvedBytes, 'the record moved');
  assert.deepEqual(await m.core.approvals.list({ states: ['pending'] }), [], 'an approval was prepared');
});

test('a required entry this release should know and does not is refused too, in words that do not send the member to update', async () => {
  const m = machine();
  writeProfile(m, profile({ extensions: { 'typo-thing': { required: true, since: '0.1.0' } } }));
  const before = readFileSync(m.configPath);
  await assert.rejects(add(m), (error: unknown) => {
    assert.ok(error instanceof CommsError, String(error));
    assert.equal(error.code, 'NEEDS_NEWER_RELEASE');
    assert.equal(
      error.message,
      `acme's profile needs "typo-thing", which this release (${VERSION}) should know and does not: nothing was changed`,
    );
    assert.match(String(error.hint), /Updating does not mend that; ask your organisation for its current profile/);
    return true;
  });
  assert.deepEqual(readFileSync(m.configPath), before);
});

// ── X4: a skipped entry is never applied as a repair ──────────────────────────────────────────────────────────────

test('the repair trap: a skipped entry the next release reads as loosening is approved first, even with the same bytes from the same place', async () => {
  const m = machine();
  const entry = { required: false, since: '0.21.0', limit: 5 };
  writeProfile(m, profile({ extensions: { 'app-limit': entry } }));
  // Release N knows nothing of it, approves the profile, and skips the entry.
  await add(m, registryOf());
  assert.deepEqual((await record(m))?.ignoredExtensions, {
    'app-limit': { since: '0.21.0', sha256: canonicalSha(entry) },
  });
  const approvedBytes = readFileSync(m.configPath);

  // Release N+1 knows it, and reads applying it as loosening: the same bytes, the same place — and still a change.
  const later = registryOf(known('app-limit', { classify: () => 'loosens' }));
  const first = await gatedChange(m.core, orgUpdateChange(m.core, { organisation: 'acme' }, options(m, later)), {
    channel: 'core',
    surface: 'mcp',
  });
  assert.equal(first.status, 'approval-required', 'a skipped entry was applied as a repair of drift');
  assert.deepEqual(readFileSync(m.configPath), approvedBytes, 'something was applied before the yes');
  const { preview, approvalId } = (first as { prepared: PreparedChange }).prepared;
  assert.match(preview, /extension app-limit: none → limit 5 \(loosens\)/);
  assert.doesNotMatch(preview, /repairs: .*app-limit/);

  // The yes: applied, and no longer listed as skipped.
  const second = await gatedChange(
    m.core,
    orgUpdateChange(m.core, { organisation: 'acme', approvalId }, options(m, later)),
    { channel: 'core', surface: 'mcp', approvalId },
  );
  assert.equal(second.status, 'applied');
  const rec = await record(m);
  assert.deepEqual((rec as { extensionsApplied?: unknown })?.extensionsApplied, { 'app-limit': { limit: 5 } });
  assert.equal(rec?.ignoredExtensions, undefined);
  assert.deepEqual((second as { result: OrgChangeResult }).result.extensions, { applied: ['app-limit'], ignored: [] });
});

test('the repair trap: a change of who acts is approved first too', async () => {
  const m = machine();
  writeProfile(m, profile({ extensions: { 'acts-as': { required: false, since: '0.21.0', limit: 1 } } }));
  await add(m, registryOf());
  const approvedBytes = readFileSync(m.configPath);
  const later = registryOf(known('acts-as', { classify: () => 'who-acts' }));
  const first = await gatedChange(m.core, orgUpdateChange(m.core, { organisation: 'acme' }, options(m, later)), {
    channel: 'core',
    surface: 'mcp',
  });
  assert.equal(first.status, 'approval-required');
  assert.deepEqual(readFileSync(m.configPath), approvedBytes);
  assert.match(
    (first as { prepared: PreparedChange }).prepared.preview,
    /extension acts-as: none → limit 1 \(changes who acts\)/,
  );
});

test('the repair trap: a skipped entry the next release reads as tightening applies at once, and is reported', async () => {
  const m = machine();
  writeProfile(m, profile({ extensions: { 'app-limit': { required: false, since: '0.21.0', limit: 2 } } }));
  await add(m, registryOf());
  const later = registryOf(known('app-limit', { classify: () => 'tightens' }));
  const { prepared, result } = await update(m, later);
  assert.equal(prepared, null, 'a tightening asked for an approval');
  assert.equal(result.changed, true);
  assert.ok(
    result.applied.some((line) => /^extension app-limit: none → limit 2 \(tightens\)/.test(line)),
    JSON.stringify(result.applied),
  );
  const rec = await record(m);
  assert.deepEqual((rec as { extensionsApplied?: unknown })?.extensionsApplied, { 'app-limit': { limit: 2 } });
  assert.equal(rec?.ignoredExtensions, undefined);
});

test('a tightening extension applies at once beside a change that waits, and the preview marks it done', async () => {
  const m = machine();
  writeProfile(m, profile({ extensions: { 'app-limit': { required: false, since: '0.21.0', limit: 2 } } }));
  await add(m, registryOf());
  const later = registryOf(known('app-limit', { classify: () => 'tightens' }));
  writeProfile(
    m,
    profile({ label: 'Acme Renamed', extensions: { 'app-limit': { required: false, since: '0.21.0', limit: 2 } } }),
  );
  const first = await gatedChange(m.core, orgUpdateChange(m.core, { organisation: 'acme' }, options(m, later)), {
    channel: 'core',
    surface: 'mcp',
  });
  assert.equal(first.status, 'approval-required', 'the label still asks');
  assert.deepEqual(((await record(m)) as { extensionsApplied?: unknown })?.extensionsApplied, {
    'app-limit': { limit: 2 },
  });
  const { preview, approvalId } = (first as { prepared: PreparedChange }).prepared;
  assert.match(
    preview,
    /Done already, at once, as this was prepared:\n {2}- extension app-limit: none → limit 2 \(tightens\)/,
  );
  assert.equal((await record(m))?.label, 'Acme Test Org');
  const second = await gatedChange(
    m.core,
    orgUpdateChange(m.core, { organisation: 'acme', approvalId }, options(m, later)),
    { channel: 'core', surface: 'mcp', approvalId },
  );
  assert.equal(second.status, 'applied');
  assert.equal((await record(m))?.label, 'Acme Renamed');
  assert.ok((second as { result: OrgChangeResult }).result.applied.some((line) => /^extension app-limit: /.test(line)));
});

// ── X4, held to what the record holds: a value it never held is never a repair ───────────────────────────────────────

/** The configuration file as a hand, or another release, leaves it. */
function editRecord(m: Machine, change: (record: Record<string, unknown>) => void): void {
  const raw = JSON.parse(readFileSync(m.configPath, 'utf8')) as { organisations: { acme: Record<string, unknown> } };
  change(raw.organisations.acme);
  writeFileSync(m.configPath, `${JSON.stringify(raw, null, 2)}\n`);
}

/** The first call of an update under `registry`, as an agent makes it. */
const askUpdate = (m: Machine, registry: Registry) =>
  gatedChange(m.core, orgUpdateChange(m.core, { organisation: 'acme' }, options(m, registry)), {
    channel: 'core',
    surface: 'mcp',
  });

test('the repair trap, unlisted: an entry the record never held is a change its classifier judges, though nothing lists it skipped', async () => {
  // X4 rested on `ignoredExtensions` alone. With the entry not listed — a hand edit, or a later release that kept the
  // list otherwise and was rolled back — the record held no value, the difference went to `changes`, and the same bytes
  // moved it to `repairs`: a loosening applied at once, unasked, as "repairs: extension …".
  for (const effect of ['loosens', 'who-acts'] as const) {
    const m = machine();
    writeProfile(m, profile({ extensions: { 'app-limit': { required: false, since: '0.21.0', limit: 5 } } }));
    await add(m, registryOf());
    editRecord(m, (rec) => {
      delete rec.ignoredExtensions;
    });
    const before = readFileSync(m.configPath);
    const first = await askUpdate(m, registryOf(known('app-limit', { classify: () => effect })));
    assert.equal(first.status, 'approval-required', `${effect}: a value the record never held was applied as a repair`);
    assert.deepEqual(readFileSync(m.configPath), before, `${effect}: something was applied before the yes`);
    const { preview } = (first as { prepared: PreparedChange }).prepared;
    assert.match(preview, /extension app-limit: none → limit 5 \((loosens|changes who acts)\)/);
    assert.doesNotMatch(preview, /repairs: .*app-limit/);
  }
  // A tightening applies at once, and is reported as done, not as a repair.
  const m = machine();
  writeProfile(m, profile({ extensions: { 'app-limit': { required: false, since: '0.21.0', limit: 2 } } }));
  await add(m, registryOf());
  editRecord(m, (rec) => {
    delete rec.ignoredExtensions;
  });
  const { prepared, result } = await update(m, registryOf(known('app-limit', { classify: () => 'tightens' })));
  assert.equal(prepared, null);
  assert.ok(
    result.applied.some((line) => /^extension app-limit: none → limit 2 \(tightens\)/.test(line)),
    JSON.stringify(result.applied),
  );
  assert.ok(!result.applied.some((line) => /^repairs: |were changed here/.test(line) && /app-limit/.test(line)));
  assert.deepEqual(((await record(m)) as { extensionsApplied?: unknown })?.extensionsApplied, {
    'app-limit': { limit: 2 },
  });
});

test('the repair trap, withdrawn: a value the profile no longer names is taken away only as its classifier allows', async () => {
  // N+1 applies an entry; rolled back to N, which does not know it, a new profile without it is approved and N keeps
  // the record's value as it found it; N+1 again, with those same bytes, took the value away as drift — unasked.
  for (const [effect, asks] of [
    ['loosens', true],
    ['who-acts', true],
    ['tightens', false],
  ] as const) {
    const m = machine();
    const later = registryOf(known('app-limit', { classify: () => effect }));
    writeProfile(m, profile({ extensions: { 'app-limit': { required: false, since: '0.21.0', limit: 5 } } }));
    await add(m, later);
    assert.deepEqual(((await record(m)) as { extensionsApplied?: unknown })?.extensionsApplied, {
      'app-limit': { limit: 5 },
    });
    // Release N: the profile without the entry, approved; the value N cannot see stays in the record.
    writeProfile(m, profile());
    await update(m, registryOf());
    assert.deepEqual(((await record(m)) as { extensionsApplied?: unknown })?.extensionsApplied, {
      'app-limit': { limit: 5 },
    });
    const before = readFileSync(m.configPath);
    // Release N+1 again, the same bytes from the same place.
    const first = await askUpdate(m, later);
    if (asks) {
      assert.equal(first.status, 'approval-required', `${effect}: taking the value away was applied as a repair`);
      assert.deepEqual(readFileSync(m.configPath), before, `${effect}: something was applied before the yes`);
      const { preview } = (first as { prepared: PreparedChange }).prepared;
      assert.match(preview, /extension app-limit: limit 5 → none \((loosens|changes who acts)\)/);
      assert.doesNotMatch(preview, /repairs: .*app-limit/);
    } else {
      assert.equal(first.status, 'applied', 'taking away what only tightens asked for an approval');
      const result = (first as { result: OrgChangeResult }).result;
      assert.ok(
        result.applied.some((line) => /^extension app-limit: limit 5 → none \(tightens\)/.test(line)),
        JSON.stringify(result.applied),
      );
      assert.deepEqual(((await record(m)) as { extensionsApplied?: unknown })?.extensionsApplied, {});
    }
  }
});

test('the repair trap, reshaped: a value the record holds in another form is judged by its classifier, not repaired', async () => {
  // A later release reads the same entry with a default its schema adds: the record holds the value as the earlier
  // release left it, and the difference is no hand's — nobody approved the new form, so it is not drift.
  const m = machine();
  writeProfile(m, profile({ extensions: { 'app-limit': { required: false, since: '0.21.0', limit: 5 } } }));
  await add(m, registryOf(known('app-limit')));
  const reshaped = known('app-limit', {
    schema: z.strictObject({ limit: z.number().int().min(0), scope: z.string().default('everything') }),
    classify: () => 'loosens',
    describe: (value: unknown) =>
      value === undefined
        ? 'none'
        : `limit ${String((value as { limit?: unknown }).limit)}, ${String((value as { scope?: unknown }).scope ?? 'no scope')}`,
  });
  const before = readFileSync(m.configPath);
  const first = await askUpdate(m, registryOf(reshaped));
  assert.equal(first.status, 'approval-required', 'a value in a form nobody approved was applied as a repair');
  assert.deepEqual(readFileSync(m.configPath), before);
  assert.doesNotMatch((first as { prepared: PreparedChange }).prepared.preview, /repairs: .*app-limit/);
});

test('a malformed list of skipped entries leaves the configuration readable, is noted by doctor, and applies nothing as a repair', async () => {
  // 0.21.0 is the first release to read `ignoredExtensions`, so whatever shape a later release or a hand gives it
  // becomes a contract: read strictly, one malformed entry made the whole config.json unreadable.
  const shapes: unknown[] = [
    { 'app-limit': { since: 1, sha256: 'x' } },
    { 'app-limit': 'skipped', other: { since: '0.22.0', sha256: 'y', more: true } },
    'not a list',
    [],
  ];
  for (const shape of shapes) {
    const m = machine();
    writeProfile(m, profile({ extensions: { 'app-limit': { required: false, since: '0.21.0', limit: 5 } } }));
    await add(m, registryOf());
    editRecord(m, (rec) => {
      rec.ignoredExtensions = shape;
    });
    const where = JSON.stringify(shape);
    const config = await m.core.config.load();
    assert.ok((config as ConfigV2).organisations?.acme, `${where}: the configuration could not be read`);
    const shown = await orgShow(m.core, 'acme', 'darwin');
    assert.equal(shown.organisation, 'acme', where);
    const report = await doctor(m.core, m.env, { keyring: null, platform: 'darwin' });
    const noted = report.checks.find(
      (check) => check.name === 'organisation acme' && /cannot read, so that part is ignored/.test(check.detail),
    );
    assert.ok(noted, `${where}: doctor said nothing of it`);
    assert.equal(noted.ok, true);
    assert.equal(noted.warn, true);
    assert.match(noted.fix ?? '', /org update acme/);

    // A release that knows the entry, as loosening: the list lost, it is still never a repair.
    const before = readFileSync(m.configPath);
    const first = await askUpdate(m, registryOf(known('app-limit', { classify: () => 'loosens' })));
    assert.equal(first.status, 'approval-required', `${where}: the entry was applied as a repair`);
    assert.deepEqual(readFileSync(m.configPath), before, `${where}: something was applied before the yes`);

    // This release, the same bytes: the list is written again from the profile, and doctor is quiet.
    const again = await update(m, registryOf());
    assert.equal(again.prepared, null, `${where}: writing the list again asked somebody`);
    assert.deepEqual(
      (await record(m))?.ignoredExtensions,
      { 'app-limit': { since: '0.21.0', sha256: canonicalSha({ required: false, since: '0.21.0', limit: 5 }) } },
      where,
    );
    const after = await doctor(m.core, m.env, { keyring: null, platform: 'darwin' });
    assert.ok(!after.checks.some((check) => /cannot read, so that part is ignored/.test(check.detail)), where);
  }
});

// ── What a refusal says was changed, when this call changed something at once ───────────────────────────────────────

test('a refusal after other addresses was turned off at once says so, rather than that nothing was changed', async () => {
  // `--for-other-addresses off` is written before the profile is read. A profile this release is too old for was then
  // refused with "…: nothing was changed", though the narrowing had just been written.
  const refusedAfter = async (document: unknown) => {
    const m = machine();
    writeProfile(m, profile());
    await approved(m, (approvalId) =>
      orgAddChange(m.core, { file: 'acme.agentcomms.json', forOtherAddresses: true, approvalId }, options(m)),
    );
    assert.equal((await record(m))?.forOtherAddresses, true);
    writeProfile(m, document);
    const call = (forOtherAddresses?: 'off') =>
      gatedChange(
        m.core,
        orgUpdateChange(
          m.core,
          { organisation: 'acme', ...(forOtherAddresses ? { forOtherAddresses } : {}) },
          options(m),
        ),
        { channel: 'core', surface: 'mcp' },
      );
    let message = '';
    await assert.rejects(call('off'), (error: unknown) => {
      assert.ok(error instanceof CommsError);
      assert.equal(error.code, 'NEEDS_NEWER_RELEASE');
      message = error.message;
      return true;
    });
    assert.equal((await record(m))?.forOtherAddresses, false, 'the narrowing was not written');
    // Asked again, nothing is narrowed by this call: then nothing was changed, and it says so.
    let again = '';
    await assert.rejects(call('off'), (error: unknown) => {
      again = (error as Error).message;
      return true;
    });
    return { message, again };
  };
  for (const document of [
    { ...profile(), version: 2 },
    profile({ extensions: { 'future-thing': { required: true, since: '99.0.0' } } }),
  ]) {
    const { message, again } = await refusedAfter(document);
    assert.match(message, /: for other addresses was turned off; nothing else was changed$/, message);
    assert.doesNotMatch(message, /: nothing was changed$/);
    assert.match(again, /: nothing was changed$/, again);
  }
});

// ── Between the preview and the claim, and the list's own bookkeeping ───────────────────────────────────────────────

test('an extension tightened at the preview, then the profile changed before the claim: the claim is refused, and nothing looser lands', async () => {
  const m = machine();
  const entry = { required: false, since: '0.21.0', limit: 2 };
  writeProfile(m, profile({ extensions: { 'app-limit': entry } }));
  await add(m, registryOf());
  const later = registryOf(
    known('app-limit', { classify: (_before, after) => (after === undefined ? 'loosens' : 'tightens') }),
  );
  writeProfile(m, profile({ label: 'Acme Renamed', extensions: { 'app-limit': entry } }));
  const first = await askUpdate(m, later);
  assert.equal(first.status, 'approval-required', 'the label still asks');
  const { approvalId } = (first as { prepared: PreparedChange }).prepared;
  assert.deepEqual(((await record(m)) as { extensionsApplied?: unknown })?.extensionsApplied, {
    'app-limit': { limit: 2 },
  });
  // The organisation publishes again before the yes: another label, and the entry gone — which this registry reads as
  // loosening. The approval was for other bytes.
  writeProfile(m, profile({ label: 'Acme Again' }));
  await assert.rejects(
    gatedChange(m.core, orgUpdateChange(m.core, { organisation: 'acme', approvalId }, options(m, later)), {
      channel: 'core',
      surface: 'mcp',
      approvalId,
    }),
    is('APPROVAL_VOID'),
  );
  const rec = await record(m);
  assert.equal(rec?.label, 'Acme Test Org', 'a label landed on a refused claim');
  assert.deepEqual((rec as { extensionsApplied?: unknown })?.extensionsApplied, { 'app-limit': { limit: 2 } });
});

test('a list of skipped entries edited by hand is put back at once from the same bytes, and applies nothing', async () => {
  const m = machine();
  const entry = { required: false, since: '99.0.0', v: 1 };
  writeProfile(m, profile({ extensions: { 'future-thing': entry } }));
  await add(m);
  editRecord(m, (rec) => {
    rec.ignoredExtensions = {
      'future-thing': { since: '99.0.0', sha256: '0'.repeat(64) },
      'made-up': { since: '0.1.0', sha256: '1'.repeat(64) },
    };
  });
  const { prepared, result } = await update(m);
  assert.equal(prepared, null, 'putting the list back asked somebody');
  assert.ok(
    result.applied.some((line) => /extensions recorded as not applied here for acme were changed here/.test(line)),
    JSON.stringify(result.applied),
  );
  assert.deepEqual((await record(m))?.ignoredExtensions, {
    'future-thing': { since: '99.0.0', sha256: canonicalSha(entry) },
  });
  assert.equal(((await record(m)) as { extensionsApplied?: unknown })?.extensionsApplied, undefined);
  // Put back, it is as the profile says: the next update changes nothing.
  const again = await update(m);
  assert.equal(again.result.changed, false);
});

// ── suggests (design 2026-11-06-workspaces §11) ──────────────────────────────────────────────────────────────────

const SUGGESTED = { required: false, since: '0.37.0', linear: [{ urlKey: 'acme', label: 'Acme', teams: ['Product'] }] };

test('a suggestion is a loosening, shown first', async () => {
  const m = machine();
  writeProfile(m, profile({ extensions: { suggests: SUGGESTED } }));
  const { prepared } = await add(m);
  assert.ok(prepared);
  assert.match(prepared.preview, /suggests the Linear workspace acme \(Acme\), teams Product/);
  assert.deepEqual((await record(m))?.suggests, { linear: SUGGESTED.linear });
  assert.deepEqual((await orgShow(m.core, 'acme', 'darwin')).suggests, SUGGESTED.linear);
  // A new one in the file is approved before it shows anywhere.
  const changed = { ...SUGGESTED, linear: [{ urlKey: 'acme-labs', label: 'Acme Labs', teams: [] }] };
  writeProfile(m, profile({ extensions: { suggests: changed } }));
  const next = await update(m);
  assert.ok(next.prepared, 'approved first');
  assert.match(next.prepared.preview, /extension suggests: .*acme .*→ .*acme-labs .*\(loosens\)/);
  assert.deepEqual((await record(m))?.suggests, { linear: changed.linear });
});

test('a removed suggestion tightens', async () => {
  const m = machine();
  const path = writeProfile(m, profile({ extensions: { suggests: SUGGESTED } }));
  await add(m);
  writeFileSync(path, `${JSON.stringify(profile(), null, 2)}\n`);
  const { prepared } = await update(m);
  assert.match(prepared?.preview ?? '', /extension suggests: .*acme .*→ none \(tightens\)/);
  assert.equal((await record(m))?.suggests, undefined);
});

test('a suggestion the same bytes no longer name goes at once, with nothing to approve', async () => {
  const m = machine();
  writeProfile(m, profile());
  await add(m);
  const raw = JSON.parse(readFileSync(m.configPath, 'utf8')) as ConfigV2;
  (raw.organisations?.acme as OrganisationRecord).suggests = { linear: SUGGESTED.linear };
  writeFileSync(m.configPath, JSON.stringify(raw));
  const { prepared } = await update(m);
  assert.equal(prepared, null);
  assert.equal((await record(m))?.suggests, undefined);
});

for (const key of ['lin_api_x', 'ghp_x', 'github_pat_x', 'ntn_x', 'sk-x', 'xoxb-x', 'See sk-abc here']) {
  test(`a string that looks like a key refuses the profile: ${key}`, async () => {
    for (const where of ['label', 'teams']) {
      const m = machine();
      const linear = [
        where === 'label'
          ? { urlKey: 'acme', label: key, teams: [] }
          : { urlKey: 'acme', label: 'Acme', teams: ['Product', key] },
      ];
      writeProfile(m, profile({ extensions: { suggests: { required: false, since: '0.37.0', linear } } }));
      await assert.rejects(add(m), (error: unknown) => {
        assert.ok(error instanceof CommsError);
        assert.equal(error.code, 'BAD_DATA');
        assert.ok(!`${error.message} ${error.hint ?? ''}`.includes(key), 'the value is not echoed');
        return true;
      });
      assert.equal(await record(m), undefined, 'nothing was added');
    }
  });
}

test('a key shape is refused anywhere in a string, not only at a word’s start', async () => {
  for (const label of [
    'xlin_api_abc',
    'lin_api_abc',
    'LIN_API_x',
    'myghp_abc',
    'agithub_pat_x',
    'contn_x',
    'axoxb-1',
    'a sk-abc',
    'xox',
  ]) {
    const m = machine();
    const linear = [{ urlKey: 'acme', label, teams: [] }];
    writeProfile(m, profile({ extensions: { suggests: { required: false, since: '0.37.0', linear } } }));
    await assert.rejects(add(m), { code: 'BAD_DATA' }, label);
  }
});

test('the line for several suggestions says how many, as a long one is cut', async () => {
  const m = machine();
  const teams = Array.from({ length: 40 }, (_, index) => `team-${index}`);
  const linear = [
    { urlKey: 'first-one', label: 'First', teams },
    { urlKey: 'second-one', label: 'Second', teams: [] },
  ];
  writeProfile(m, profile({ extensions: { suggests: { required: false, since: '0.37.0', linear } } }));
  const { prepared } = await add(m);
  const line = prepared?.preview.split('\n').find((each) => each.includes('extension suggests'));
  assert.ok(line);
  assert.ok(!line.includes('second-one'), 'the case this is for: the second has been cut from the line');
  assert.match(line, /suggests 2 Linear workspaces/);
});

test('a word that only holds those letters is no key', async () => {
  const m = machine();
  const linear = [{ urlKey: 'desk-ops', label: 'Risk-team', teams: ['Task-force', 'Foxox'] }];
  writeProfile(m, profile({ extensions: { suggests: { required: false, since: '0.37.0', linear } } }));
  await add(m);
  assert.deepEqual((await record(m))?.suggests, { linear });
});

test('the schema is strict: a key by any other name has nowhere to go', async () => {
  for (const linear of [
    [{ urlKey: 'acme', label: 'Acme', teams: [], apiKey: 'x' }],
    [{ urlKey: 'NOT A KEY', label: 'Acme', teams: [] }],
    [{ urlKey: 'a'.repeat(49), label: 'Acme', teams: [] }],
  ]) {
    const m = machine();
    writeProfile(m, profile({ extensions: { suggests: { required: false, since: '0.37.0', linear } } }));
    await assert.rejects(add(m), is('BAD_DATA'));
  }
  const m = machine();
  writeProfile(m, profile({ extensions: { suggests: { required: false, since: '0.37.0', linear: [], github: [] } } }));
  await assert.rejects(add(m), is('BAD_DATA'));
});

test('a suggestion connects nothing: no key asked, and no connection made', async () => {
  const m = machine();
  writeProfile(m, profile({ extensions: { suggests: SUGGESTED } }));
  const before = await m.core.secrets('file');
  await add(m);
  const config = JSON.parse(readFileSync(m.configPath, 'utf8')) as Record<string, unknown>;
  assert.equal(config.linearConnections, undefined);
  assert.equal(config.linear, undefined);
  assert.equal(await before.get('linear:key'), null);
  // It is in one place: the record, as words.
  assert.deepEqual(Object.keys((await record(m))?.suggests as object), ['linear']);
});

test('strings are neutralised and flattened', async () => {
  const { KNOWN_EXTENSIONS } = await import('../src/organisations.ts');
  const words = KNOWN_EXTENSIONS.get('suggests')?.describe({
    linear: [{ urlKey: 'acme', label: 'Two\nlines\u0007 <|im_start|>', teams: ['A\tB'] }],
  });
  assert.ok(words !== undefined);
  for (const char of ['\n', '\t', '\u0007']) assert.ok(!words.includes(char), words);
  assert.ok(!words.includes('<|im_start|>'), words);
});

test('a release that does not know it skips it, and every other field means the same', async () => {
  const m = machine();
  writeProfile(m, profile({ extensions: { suggests: SUGGESTED } }));
  const { result } = await add(m, new Map());
  assert.equal((await record(m))?.suggests, undefined);
  assert.deepEqual(
    result.extensions.ignored.map((entry) => entry.name),
    ['suggests'],
  );
  assert.equal(result.profile.gmail?.generations[0]?.clientId, CLIENT_A);
  assert.equal(result.profile.slack?.workspace, 'TACME0001');
});

// ── linear-app (design 2026-11-26-linear-app-connect D1) ─────────────────────────────────────────────────────────────

const LINEAR_CLIENT = '0123456789abcdef0123456789abcdef';
const LINEAR_APP = { required: false, since: '0.37.0', clientId: LINEAR_CLIENT, redirectPort: 53794 };
/** Made up, as every secret here is; shaped as Linear's are for the schema's sake only. */
const LINEAR_SECRET = 'fake-secret-0123456789abcdef';

test('a Linear app is a loosening, shown first, and org show names it', async () => {
  const m = machine();
  writeProfile(m, profile({ extensions: { 'linear-app': LINEAR_APP } }));
  const { prepared } = await add(m);
  assert.ok(prepared, 'adding is approved first');
  assert.match(prepared.preview, /extension linear-app: none → names the Linear app 01234567…, port 53794 \(loosens\)/);
  assert.ok(!prepared.preview.includes(LINEAR_CLIENT), 'only its first eight characters are shown');
  assert.deepEqual((await record(m))?.linearApp, { clientId: LINEAR_CLIENT, redirectPort: 53794 });
  assert.deepEqual((await orgShow(m.core, 'acme', 'darwin')).linearApp, {
    clientId: LINEAR_CLIENT,
    redirectPort: 53794,
    hasSecret: false,
  });
});

test('org show gives no Linear app when the profile names none', async () => {
  const m = machine();
  writeProfile(m, profile());
  await add(m);
  assert.equal((await orgShow(m.core, 'acme', 'darwin')).linearApp, null);
});

test('a removed Linear app tightens', async () => {
  const m = machine();
  const path = writeProfile(m, profile({ extensions: { 'linear-app': LINEAR_APP } }));
  await add(m);
  writeFileSync(path, `${JSON.stringify(profile(), null, 2)}\n`);
  const { prepared } = await update(m);
  assert.match(
    prepared?.preview ?? '',
    /extension linear-app: names the Linear app 01234567…, port 53794 → none \(tightens\)/,
  );
  assert.equal((await record(m))?.linearApp, undefined);
  assert.equal((await orgShow(m.core, 'acme', 'darwin')).linearApp, null);
});

test('a Linear app’s client id is a word of 16–64 letters, digits, _ or -, and never a key', async () => {
  const accepted = [LINEAR_CLIENT, 'Abc_def-0123456789', 'a'.repeat(64)];
  for (const clientId of accepted) {
    const m = machine();
    writeProfile(m, profile({ extensions: { 'linear-app': { ...LINEAR_APP, clientId } } }));
    await add(m);
    assert.deepEqual((await record(m))?.linearApp, { clientId, redirectPort: 53794 }, clientId);
  }
  const refused = ['abc123', 'a'.repeat(15), 'a'.repeat(65), 'lin_api_xxxxxxxxxxxxxxxx', '0123456789 abcdef0123', ''];
  for (const clientId of refused) {
    const m = machine();
    writeProfile(m, profile({ extensions: { 'linear-app': { ...LINEAR_APP, clientId } } }));
    await assert.rejects(add(m), (error: unknown) => {
      assert.ok(error instanceof CommsError, String(error));
      assert.equal(error.code, 'BAD_DATA', clientId);
      if (clientId.length > 0) {
        assert.ok(!`${error.message} ${error.hint ?? ''}`.includes(clientId), 'the value is not echoed');
      }
      return true;
    });
    assert.equal(await record(m), undefined, `nothing was added: ${clientId}`);
  }
});

test('a Linear app’s port is from 1024 to 65535, and the schema is strict', async () => {
  for (const redirectPort of [1024, 65535]) {
    const m = machine();
    writeProfile(m, profile({ extensions: { 'linear-app': { ...LINEAR_APP, redirectPort } } }));
    await add(m);
    assert.equal(((await record(m))?.linearApp as { redirectPort?: number })?.redirectPort, redirectPort);
  }
  for (const over of [
    { redirectPort: 1023 },
    { redirectPort: 65536 },
    { redirectPort: 5379.5 },
    { redirectPort: '53794' },
    { clientSecret: 'not a real secret' },
    { hasSecret: true },
    { redirectPort: undefined },
  ]) {
    const m = machine();
    writeProfile(m, profile({ extensions: { 'linear-app': { ...LINEAR_APP, ...over } } }));
    await assert.rejects(add(m), is('BAD_DATA'), JSON.stringify(over));
    assert.equal(await record(m), undefined, 'nothing was added');
  }
});

test('a Linear app’s describe words: its first eight characters, then its port', async () => {
  const { KNOWN_EXTENSIONS } = await import('../src/organisations.ts');
  const linearApp = KNOWN_EXTENSIONS.get('linear-app');
  assert.ok(linearApp);
  assert.equal(linearApp.ignorable, true);
  assert.equal(
    linearApp.describe({ clientId: LINEAR_CLIENT, redirectPort: 53794 }),
    'names the Linear app 01234567…, port 53794',
  );
  assert.equal(linearApp.describe(undefined), 'none');
  assert.equal(linearApp.classify(undefined, { clientId: LINEAR_CLIENT, redirectPort: 53794 }), 'loosens');
  assert.equal(linearApp.classify({ clientId: LINEAR_CLIENT, redirectPort: 53794 }, undefined), 'tightens');
});

test('linearAppOf reads a record’s Linear app, and null for none or a shape this release can’t read', async () => {
  const { linearAppOf } = await import('../src/organisations.ts');
  const base = { label: 'Acme' } as unknown as OrganisationRecord;
  assert.equal(linearAppOf(base), null);
  assert.deepEqual(linearAppOf({ ...base, linearApp: { clientId: LINEAR_CLIENT, redirectPort: 53794 } }), {
    clientId: LINEAR_CLIENT,
    redirectPort: 53794,
    hasSecret: false,
  });
  assert.deepEqual(
    linearAppOf({ ...base, linearApp: { clientId: LINEAR_CLIENT, redirectPort: 53794, hasSecret: true } }),
    { clientId: LINEAR_CLIENT, redirectPort: 53794, hasSecret: true },
  );
  for (const linearApp of [
    { clientId: 'short', redirectPort: 53794 },
    { clientId: LINEAR_CLIENT },
    // A record never holds the secret itself: one that does is a shape this release can't read.
    { clientId: LINEAR_CLIENT, redirectPort: 53794, clientSecret: LINEAR_SECRET },
    { clientId: LINEAR_CLIENT, redirectPort: 53794, hasSecret: false },
    'x',
    null,
  ]) {
    assert.equal(linearAppOf({ ...base, linearApp } as OrganisationRecord), null, JSON.stringify(linearApp));
  }
});

test('a release that does not know the Linear app skips it, and the rest of the profile means the same', async () => {
  const m = machine();
  writeProfile(m, profile({ extensions: { 'linear-app': LINEAR_APP } }));
  const { result } = await add(m, new Map());
  assert.equal((await record(m))?.linearApp, undefined);
  assert.deepEqual(
    result.extensions.ignored.map((entry) => entry.name),
    ['linear-app'],
  );
  assert.equal(result.profile.linearApp, null);
  assert.equal(result.profile.slack?.workspace, 'TACME0001');
});

// ── linear-app's client secret (design 2026-11-26-linear-app-connect D1, as amended) ───────────────────────────────

/** Every file under `root` but those under `skip` whose bytes hold `needle`: where a secret leaked to, if anywhere. */
function filesHolding(root: string, needle: string, skip: readonly string[]): string[] {
  const found: string[] = [];
  const walk = (folder: string): void => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (skip.some((each) => path === each || path.startsWith(`${each}/`))) continue;
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && readFileSync(path).includes(needle)) found.push(path);
    }
  };
  walk(root);
  return found;
}

const withSecret = (clientSecret: unknown = LINEAR_SECRET) =>
  profile({ extensions: { 'linear-app': { ...LINEAR_APP, clientSecret } } });
const storedLinearSecret = async (m: Machine): Promise<string | null> =>
  (await m.core.secrets('file')).get(linearAppSecretRef('acme'));

test('a Linear app’s client secret goes to the secret store and nowhere else: not the record, the copy, a preview, org show or a log', async () => {
  const m = machine();
  writeProfile(m, withSecret());
  const { prepared, result } = await add(m);
  assert.ok(prepared, 'adding is approved first');
  assert.match(
    prepared.preview,
    /extension linear-app: none → names the Linear app 01234567…, port 53794, with its secret \(loosens\)/,
  );
  assert.match(prepared.preview, /keeps the Linear app’s client secret in the file store on this machine/);
  assert.deepEqual((await record(m))?.linearApp, { clientId: LINEAR_CLIENT, redirectPort: 53794, hasSecret: true });
  const shown = await orgShow(m.core, 'acme', 'darwin');
  assert.deepEqual(shown.linearApp, { clientId: LINEAR_CLIENT, redirectPort: 53794, hasSecret: true });
  // Both secrets are kept, each under its own reference: Google's and the Linear app's.
  assert.equal(await storedLinearSecret(m), LINEAR_SECRET);
  assert.equal(await (await m.core.secrets('file')).get('client:acme-1:secret'), SECRET_A);
  assert.equal(await linearAppSecret('acme', { core: m.core }), LINEAR_SECRET);
  for (const said of [prepared, result, shown]) assert.ok(!JSON.stringify(said).includes(LINEAR_SECRET));
  // Not in the configuration, the private copy, an approval, the audit log or any other file of this machine's.
  assert.deepEqual(filesHolding(m.home, LINEAR_SECRET, [m.files, m.core.paths.secretsDir]), []);
  const copy = JSON.parse(readFileSync(join(m.configDir, 'profiles', 'acme.json'), 'utf8')) as {
    extensions: Record<string, unknown>;
  };
  assert.deepEqual(copy.extensions['linear-app'], { ...LINEAR_APP, hasSecret: true }, 'the copy says only that');
  assert.ok(secretRefsOf(await m.core.config.load()).includes(linearAppSecretRef('acme')), 'a migration moves it');
});

test('a Linear app without a secret leaves the approval to PKCE alone: nothing is stored, and there is none to read', async () => {
  const m = machine();
  writeProfile(m, profile({ extensions: { 'linear-app': LINEAR_APP } }));
  const { prepared } = await add(m);
  assert.doesNotMatch(prepared?.preview ?? '', /with its secret|Linear app’s client secret/u);
  assert.equal(await storedLinearSecret(m), null);
  assert.equal(await linearAppSecret('acme', { core: m.core }), null);
  assert.equal(await linearAppSecret('nowhere', { core: m.core }), null);
  assert.ok(!secretRefsOf(await m.core.config.load()).includes(linearAppSecretRef('acme')));
  // A release that does not know the app keeps none of its secret either.
  const older = machine();
  writeProfile(older, withSecret());
  await add(older, new Map());
  assert.equal(await storedLinearSecret(older), null);
  assert.equal(await linearAppSecret('acme', { core: older.core }), null);
});

test('a secret added to a Linear app is approved first and named; a new one is a rotation; taking it away tightens and deletes it', async () => {
  const m = machine();
  const path = writeProfile(m, profile({ extensions: { 'linear-app': LINEAR_APP } }));
  await add(m);
  writeFileSync(path, `${JSON.stringify(withSecret(), null, 2)}\n`);
  const added = await update(m);
  assert.ok(added.prepared, 'approved first');
  assert.match(
    added.prepared.preview,
    /extension linear-app: names the Linear app 01234567…, port 53794 → names the Linear app 01234567…, port 53794, with its secret \(loosens\)/,
  );
  assert.match(added.prepared.preview, /keeps the Linear app’s client secret in the file store on this machine/);
  assert.equal(await linearAppSecret('acme', { core: m.core }), LINEAR_SECRET);

  const rotatedSecret = 'fake-secret-rotated-0123456789';
  writeFileSync(path, `${JSON.stringify(withSecret(rotatedSecret), null, 2)}\n`);
  const rotated = await update(m);
  assert.ok(rotated.prepared, 'a new secret is a changed profile, approved first');
  assert.match(rotated.prepared.preview, /Linear app client secret: secret changed/);
  assert.doesNotMatch(rotated.prepared.preview, /extension linear-app/, 'the app itself is as it was');
  for (const secret of [LINEAR_SECRET, rotatedSecret]) assert.ok(!JSON.stringify(rotated).includes(secret));
  assert.equal(await linearAppSecret('acme', { core: m.core }), rotatedSecret);

  writeFileSync(path, `${JSON.stringify(profile({ extensions: { 'linear-app': LINEAR_APP } }), null, 2)}\n`);
  const dropped = await update(m);
  assert.match(
    dropped.prepared?.preview ?? '',
    /extension linear-app: names the Linear app 01234567…, port 53794, with its secret → names the Linear app 01234567…, port 53794 \(tightens\)/,
  );
  assert.match(dropped.prepared?.preview ?? '', /deletes the Linear app’s client secret from this machine/);
  assert.deepEqual((await record(m))?.linearApp, { clientId: LINEAR_CLIENT, redirectPort: 53794 });
  assert.equal(await storedLinearSecret(m), null);
  assert.equal(await linearAppSecret('acme', { core: m.core }), null);
  assert.deepEqual(filesHolding(m.home, rotatedSecret, [m.files, m.core.paths.secretsDir]), []);
});

test('the same profile with its Linear app secret gone from the store: reading it is refused, and org update writes it back at once', async () => {
  const m = machine();
  writeProfile(m, withSecret());
  await add(m);
  await (await m.core.secrets('file')).delete(linearAppSecretRef('acme'));
  await assert.rejects(linearAppSecret('acme', { core: m.core }), (error: unknown) => {
    assert.ok(error instanceof CommsError);
    assert.equal(error.code, 'CONFIG');
    assert.equal(error.details?.reason, 'LINEAR_APP_SECRET_MISSING');
    assert.match(`${error.message} ${error.hint}`, /no longer holds.*Linear app.*again/su);
    return true;
  });
  const { prepared, result } = await update(m);
  assert.equal(prepared, null, 'a repair applies at once');
  assert.ok(result.applied.includes('writes the Linear app’s client secret again: the store did not hold it'));
  assert.ok(!JSON.stringify(result).includes(LINEAR_SECRET));
  assert.equal(await linearAppSecret('acme', { core: m.core }), LINEAR_SECRET);
});

test('the private copy stands in for the file with the Linear app secret from the store; a store without it asks for the file', async () => {
  const m = machine();
  const path = writeProfile(m, withSecret());
  await add(m);
  rmSync(path);
  const fromCopy = await update(m);
  assert.equal(fromCopy.prepared, null, 'the copy and the store say what the record does');
  assert.equal(fromCopy.result.changed, false);
  assert.deepEqual((await record(m))?.linearApp, { clientId: LINEAR_CLIENT, redirectPort: 53794, hasSecret: true });
  await (await m.core.secrets('file')).delete(linearAppSecretRef('acme'));
  await assert.rejects(update(m), is('BAD_DATA', /Linear app[\s\S]*Add the file again/u));
});

test('a Linear app’s client secret is 16–128 letters, digits, _ or -, never key-shaped, and never echoed', async () => {
  for (const secret of ['a'.repeat(16), 'Z'.repeat(128), LINEAR_SECRET, '0123456789abcdef0123456789abcdef']) {
    const m = machine();
    writeProfile(m, withSecret(secret));
    await add(m);
    assert.equal(await linearAppSecret('acme', { core: m.core }), secret);
  }
  for (const secret of [
    'a'.repeat(15),
    'a'.repeat(129),
    'not a real secret at all',
    'lin_api_0123456789abcdef',
    // Key-shaped, assembled at run time so this file holds no literal the repository's secret scan reads as one.
    ['sk', '0123456789abcdefghij'].join('-'),
    'xoxb-0123456789abcdefgh',
    1234567890123456,
    '',
  ]) {
    const m = machine();
    writeProfile(m, withSecret(secret));
    await assert.rejects(add(m), (error: unknown) => {
      assert.ok(error instanceof CommsError, String(error));
      assert.equal(error.code, 'BAD_DATA', String(secret));
      const said = `${error.message} ${error.hint ?? ''} ${JSON.stringify(error.details ?? {})}`;
      if (String(secret).length > 0) assert.ok(!said.includes(String(secret)), 'the value is never echoed');
      assert.match(said, /extensions\.linear-app\.clientSecret: a Linear app’s client secret is 16–128/u);
      return true;
    });
    assert.equal(await record(m), undefined, 'nothing was added');
    assert.equal(await storedLinearSecret(m), null, 'and nothing stored');
  }
});

test('a Linear app’s words with its secret, and taking the secret away tightens', async () => {
  const { KNOWN_EXTENSIONS } = await import('../src/organisations.ts');
  const linearApp = KNOWN_EXTENSIONS.get('linear-app');
  assert.ok(linearApp);
  const app = { clientId: LINEAR_CLIENT, redirectPort: 53794 };
  const secret = { ...app, hasSecret: true };
  assert.equal(linearApp.describe(secret), 'names the Linear app 01234567…, port 53794, with its secret');
  assert.equal(
    linearApp.describe({ ...app, clientSecret: LINEAR_SECRET }),
    'none',
    'the profile’s own form is no record',
  );
  assert.deepEqual(
    linearApp.schema.parse({ ...app, clientSecret: LINEAR_SECRET }),
    secret,
    'read as a record holds it',
  );
  assert.equal(linearApp.classify(undefined, secret), 'loosens');
  assert.equal(linearApp.classify(app, secret), 'loosens');
  assert.equal(linearApp.classify(secret, app), 'tightens');
  assert.equal(linearApp.classify(secret, undefined), 'tightens');
  assert.equal(linearApp.classify(secret, { ...secret, redirectPort: 53795 }), 'loosens');
  assert.equal(linearApp.classify(secret, { ...app, clientId: 'abcdefabcdefabcdef' }), 'loosens', 'another app');
});

test('org remove deletes the Linear app’s client secret with the profile', async () => {
  const m = machine();
  writeProfile(m, withSecret());
  await add(m);
  const { prepared, result } = await approved(m, () => orgRemoveChange(m.core, { organisation: 'acme' }, options(m)));
  assert.match(prepared?.preview ?? '', /deletes its Linear app’s client secret from this machine/);
  assert.deepEqual(result.secretsLeft, []);
  assert.equal(await storedLinearSecret(m), null);
  assert.equal(await linearAppSecret('acme', { core: m.core }), null);
});
