import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  closeSync,
  constants,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { type GatedChange, gatedChange } from '../src/change-flow.ts';
import type { ConfigV2 } from '../src/config.ts';
import { type Core, openCore } from '../src/core.ts';
import { CORE_CALLER } from '../src/handoffs.ts';
import { clientSecretRef } from '../src/oauth-client-records.ts';
import {
  type OrgOptions,
  orgAddChange,
  orgCheck,
  orgRemoveChange,
  orgShow,
  orgUpdateChange,
} from '../src/operations/organisations.ts';
import { readProfileFile } from '../src/organisations.ts';
import { keptProfilePath, readKeptProfile, writeKeptProfile } from '../src/profile-copy.ts';
import { tempDir } from './helpers/temp.ts';

/*
 * The private copy of a profile (design 2026-11-06-workspaces WS37): written beside the record, with no secret in it, so
 * update and drift checks keep working when the original has gone. Every machine is a temporary home with the file secret
 * store pinned and no keychain: nothing reaches a real configuration.
 */

const CLIENT_A = '111111111111-aaaaaaaaaaaa.apps.googleusercontent.com';
const CLIENT_B = '222222222222-bbbbbbbbbbbb.apps.googleusercontent.com';
const FAKE_SECRET = 'fake-org-secret-a-not-real';
const OTHER_SECRET = 'fake-org-secret-b-not-real';

interface Machine {
  configDir: string;
  env: Record<string, string>;
  core: Core;
  files: string;
}

function machine(): Machine {
  const home = tempDir('comms-copy-');
  const configDir = join(home, 'config');
  mkdirSync(configDir);
  writeFileSync(join(configDir, 'config.json'), `${JSON.stringify({ version: 2, secrets: { store: 'file' } })}\n`);
  const files = join(home, 'downloads');
  mkdirSync(files);
  const env = {
    HOME: home,
    USERPROFILE: home,
    AGENT_COMMS_CONFIG_DIR: configDir,
    NO_COLOR: '1',
    AGENT_COMMS_CLIENT_CLI_DIRS: '',
    AGENT_COMMS_UPDATE_CHECK: 'off',
  };
  return { configDir, env, core: openCore({ env, caller: CORE_CALLER }), files };
}

function profile(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    agentcomms: 'organisation-profile',
    version: 1,
    organisation: 'acme',
    label: 'Acme Test Org',
    gmail: { clientId: CLIENT_A, clientSecret: FAKE_SECRET, projectId: 'acme-agent-comms', serves: 'any' },
    slack: {
      workspace: 'TACME0001',
      workspaceName: 'Acme Test Org',
      redirectPort: 51234,
      apps: { read: { clientId: '1111.2222' }, send: { clientId: '1111.3333' } },
    },
    ...over,
  };
}

function writeProfile(m: Machine, document: Record<string, unknown>, name = 'acme profile (1) é.json'): string {
  const path = join(m.files, name);
  writeFileSync(path, `${JSON.stringify(document, null, 2)}\n`);
  return path;
}

function options(m: Machine): OrgOptions {
  return { env: m.env, platform: 'darwin', surface: 'mcp', keyring: null, cwd: m.files } as OrgOptions;
}

async function approved<T>(m: Machine, build: (approvalId?: string) => GatedChange<T>) {
  const first = await gatedChange(m.core, build(), { channel: 'core', surface: 'mcp' });
  if (first.status === 'applied') return { prepared: null, result: first.result };
  const { approvalId } = first.prepared;
  const second = await gatedChange(m.core, build(approvalId), { channel: 'core', surface: 'mcp', approvalId });
  assert.equal(second.status, 'applied');
  return { prepared: first.prepared, result: (second as { result: T }).result };
}

const add = (m: Machine, file: string) =>
  approved(m, (approvalId) => orgAddChange(m.core, { file, approvalId }, options(m)));
const update = (m: Machine, source?: string) =>
  approved(m, (approvalId) =>
    orgUpdateChange(m.core, { organisation: 'acme', approvalId, ...(source ? { source } : {}) }, options(m)),
  );
const record = async (m: Machine) => ((await m.core.config.load()) as ConfigV2).organisations?.acme;
const copyPath = (m: Machine) => keptProfilePath(m.configDir, 'acme');

async function added(document = profile()): Promise<{ m: Machine; path: string }> {
  const m = machine();
  const path = writeProfile(m, document);
  await add(m, path);
  return { m, path };
}

function editConfig(m: Machine, change: (config: ConfigV2) => void): void {
  const path = join(m.configDir, 'config.json');
  const raw = JSON.parse(readFileSync(path, 'utf8')) as ConfigV2;
  change(raw);
  writeFileSync(path, `${JSON.stringify(raw, null, 2)}\n`);
}

test('the copy holds no secret', async () => {
  const { m } = await added();
  const text = readFileSync(copyPath(m), 'utf8');
  assert.ok(!text.includes(FAKE_SECRET));
  assert.ok(text.includes(CLIENT_A));
  assert.equal((JSON.parse(text) as { gmail: Record<string, unknown> }).gmail.clientSecret, undefined);
});

test('folder 0700, files 0600', { skip: process.platform === 'win32' }, async () => {
  const { m } = await added();
  assert.equal(statSync(join(m.configDir, 'profiles')).mode & 0o777, 0o700);
  assert.equal(statSync(copyPath(m)).mode & 0o777, 0o600);
});

test('companions go with it, and go when the original no longer has them', async () => {
  const m = machine();
  const path = writeProfile(m, profile(), 'acme.json');
  writeFileSync(join(m.files, 'acme.updates.json'), JSON.stringify({ organisation: 'acme', max: 'every-14-days' }));
  writeFileSync(
    join(m.files, 'acme.agent-app.json'),
    JSON.stringify({
      agentcomms: 'organisation-agent-app',
      version: 1,
      organisation: 'acme',
      slack: { workspace: 'TACME0001', appId: 'AAGENT1' },
    }),
  );
  await add(m, path);
  const updates = join(m.configDir, 'profiles', 'acme.updates.json');
  const agentApp = join(m.configDir, 'profiles', 'acme.agent-app.json');
  assert.match(readFileSync(updates, 'utf8'), /every-14-days/);
  assert.match(readFileSync(agentApp, 'utf8'), /AAGENT1/);
  assert.equal(statSync(updates).mode & 0o777, process.platform === 'win32' ? statSync(updates).mode & 0o777 : 0o600);
  // The original gone, the copy brings what was beside it: no cap is lifted by losing the file.
  rmSync(path);
  rmSync(join(m.files, 'acme.updates.json'));
  rmSync(join(m.files, 'acme.agent-app.json'));
  const { result, prepared } = await update(m);
  assert.equal(prepared, null);
  assert.equal(result.changed, false);
  const kept = await record(m);
  assert.equal(kept?.updates?.max, 'every-14-days');
  assert.equal(kept?.slack?.apps.agent?.appId, 'AAGENT1');
  // Beside a file that has them no longer, the copy loses them too.
  writeProfile(m, profile({ label: 'Acme Test Org, again' }), 'acme.json');
  await update(m);
  assert.equal(existsSync(updates), false);
  assert.equal(existsSync(agentApp), false);
});

test('org add writes it in the locked step, with one effect line', async () => {
  const m = machine();
  const path = writeProfile(m, profile());
  const first = await gatedChange(m.core, orgAddChange(m.core, { file: path }, options(m)), {
    channel: 'core',
    surface: 'mcp',
  });
  assert.equal(first.status, 'approval-required');
  const effects = first.status === 'approval-required' ? first.prepared.preview : '';
  assert.equal(effects.split('keeps a private copy, without its secret, in').length, 2, effects);
  // Nothing is kept until it is approved.
  assert.equal(existsSync(copyPath(m)), false);
  await add(m, path);
  assert.equal(existsSync(copyPath(m)), true);
});

test('source and sha256 stay the original', async () => {
  const { m, path } = await added();
  const stored = await record(m);
  assert.ok(stored);
  const { sha256 } = await readProfileFile(path);
  const kept = stored.kept as { sha256: string };
  assert.equal(stored.source.path, path);
  assert.equal(stored.sha256, sha256);
  assert.notEqual(kept.sha256, sha256);
  assert.equal((await orgShow(m.core, 'acme', 'darwin')).kept?.sha256, kept.sha256);
});

/** `comms_org_update`'s own path, one call: no approval id, as an agent would make it. */
const agentUpdate = (m: Machine, over: Record<string, unknown> = {}) =>
  gatedChange(m.core, orgUpdateChange(m.core, { organisation: 'acme', ...over }, options(m)), {
    channel: 'core',
    surface: 'mcp',
  });

const configBytes = (m: Machine) => readFileSync(join(m.configDir, 'config.json'));

test('with the file gone, a repair from the copy asks the person first, and changes nothing until they say', async () => {
  const { m, path } = await added();
  rmSync(path);
  editConfig(m, (config) => {
    delete config.clients['acme-1'];
  });
  const before = configBytes(m);
  const asked = await agentUpdate(m);
  assert.equal(asked.status, 'approval-required');
  assert.deepEqual(configBytes(m), before, 'nothing at once');
  // The person's yes still repairs it, and the secret comes from the store.
  const { result } = await update(m);
  assert.ok(result.applied.some((line) => line.includes('recreates "acme-1"')));
  const config = (await m.core.config.load()) as ConfigV2;
  assert.equal(config.clients['acme-1']?.clientId, CLIENT_A);
  assert.equal(await (await m.core.secrets('file')).get(clientSecretRef('acme-1')), FAKE_SECRET);
  // The path is still the one the person chose.
  assert.equal((await record(m))?.source.path, path);
});

test('with the file gone and nothing to repair, an update says so and changes nothing', async () => {
  const { m, path } = await added();
  rmSync(path);
  const before = configBytes(m);
  const { result, prepared } = await update(m);
  assert.equal(prepared, null);
  assert.equal(result.changed, false);
  assert.deepEqual(configBytes(m), before);
  assert.ok(
    result.reported.some((line) => line.includes('private copy')),
    'it says what it read',
  );
});

test('with the file gone, caps the organisation tightened are not undone at once', async () => {
  // Approved at every-14-days; a new file says never, which applies as it is prepared; the person keeps what they have.
  const m = machine();
  const path = writeProfile(m, profile(), 'acme.json');
  const side = join(m.files, 'acme.updates.json');
  writeFileSync(side, JSON.stringify({ organisation: 'acme', max: 'every-14-days' }));
  await add(m, path);
  writeProfile(m, profile({ label: 'Acme, renamed' }), 'acme.json');
  writeFileSync(side, JSON.stringify({ organisation: 'acme', max: 'never' }));
  const prepared = await agentUpdate(m);
  assert.equal(prepared.status, 'approval-required');
  assert.equal((await record(m))?.updates?.max, 'never', 'the tightening applied as it was prepared');
  rmSync(path);
  rmSync(side);
  const before = configBytes(m);
  const asked = await agentUpdate(m);
  assert.equal(asked.status, 'approval-required', 'loosening them back is the person’s to say');
  assert.deepEqual(configBytes(m), before);
  assert.equal((await record(m))?.updates?.max, 'never');
  const preview = asked.status === 'approval-required' ? asked.prepared.preview : '';
  assert.match(preview, /every-14-days/);
  assert.doesNotMatch(preview, /were changed here/, 'it is a loosening to agree to, not drift to put back');
});

test('with the file gone, nothing the copy says applies at once, a tightening included', async () => {
  const m = machine();
  const path = writeProfile(m, profile(), 'acme.json');
  writeFileSync(join(m.files, 'acme.updates.json'), JSON.stringify({ organisation: 'acme', max: 'never' }));
  await add(m, path);
  rmSync(path);
  rmSync(join(m.files, 'acme.updates.json'));
  editConfig(m, (config) => {
    const held = config.organisations?.acme as { updates?: { max?: string } };
    if (held.updates) held.updates.max = 'every-14-days';
  });
  const before = configBytes(m);
  assert.equal((await agentUpdate(m)).status, 'approval-required');
  assert.deepEqual(configBytes(m), before);
});

test('with the file gone, what the call itself asks to narrow still applies at once', async () => {
  const { m, path } = await added();
  await approved(m, (approvalId) =>
    orgUpdateChange(m.core, { organisation: 'acme', forOtherAddresses: 'on', approvalId }, options(m)),
  );
  assert.equal((await record(m))?.forOtherAddresses, true);
  rmSync(path);
  await agentUpdate(m, { forOtherAddresses: 'off' });
  assert.equal((await record(m))?.forOtherAddresses, false);
});

test('a copy older than the record is not trusted: nothing moves, and it says to pick the file again', async () => {
  // The record moved on to client B and `kept` and the copy did not: what an older release's own update leaves.
  const { m, path } = await added();
  const keptOfA = (await record(m))?.kept;
  const folder = join(m.configDir, 'profiles');
  cpSync(folder, `${folder}.v1`, { recursive: true });
  writeProfile(m, profile({ gmail: { clientId: CLIENT_B, clientSecret: OTHER_SECRET, serves: 'any' } }));
  await update(m);
  const onB = await record(m);
  assert.equal(onB?.gmail?.active, 'acme-2');
  editConfig(m, (config) => {
    (config.organisations?.acme as { kept?: unknown }).kept = keptOfA;
  });
  rmSync(folder, { recursive: true });
  cpSync(`${folder}.v1`, folder, { recursive: true });
  rmSync(path);
  const before = configBytes(m);
  await assert.rejects(agentUpdate(m), (error: { code: string; message: string; hint?: string }) => {
    assert.equal(error.code, 'BAD_DATA');
    assert.match(error.message, /isn’t the profile approved here/);
    assert.match(error.hint ?? '', /Add the file again/);
    return true;
  });
  assert.deepEqual(configBytes(m), before);
  assert.equal(await (await m.core.secrets('file')).get(clientSecretRef('acme-1')), FAKE_SECRET, 'A’s secret is A’s');
  assert.equal(await (await m.core.secrets('file')).get(clientSecretRef('acme-2')), OTHER_SECRET);
  const check = await orgCheck(m.core, 'acme', 'darwin');
  assert.equal(check.state, 'file-gone');
  assert.equal(check.copy, 'not-trusted');
});

test('a row that now holds another client gets no secret back: nothing moves, and giving the file is what asks', async () => {
  // The person replaced the row with their own client, as `gmail client add --name acme-1 --replace` leaves it.
  const { m, path } = await added();
  const store = await m.core.secrets('file');
  editConfig(m, (config) => {
    const row = config.clients['acme-1'] as { clientId: string; organisation?: string };
    row.clientId = CLIENT_B;
    delete row.organisation;
  });
  await store.set(clientSecretRef('acme-1'), OTHER_SECRET);
  const original = readFileSync(path);
  rmSync(path);
  const before = configBytes(m);
  let opened = 0;
  const openStore = m.core.secrets;
  m.core.secrets = async (kind) => {
    opened += 1;
    return openStore(kind);
  };
  await assert.rejects(agentUpdate(m), (error: { code: string; message: string; hint?: string }) => {
    assert.equal(error.code, 'BAD_DATA');
    assert.match(error.message, /holds another client/);
    assert.match(error.hint ?? '', /Add the file again/);
    assert.ok(!`${error.message} ${error.hint}`.includes(OTHER_SECRET));
    return true;
  });
  m.core.secrets = openStore;
  assert.equal(opened, 0, 'the secret under that name is never read for the copy');
  assert.deepEqual(configBytes(m), before);
  assert.equal(await store.get(clientSecretRef('acme-1')), OTHER_SECRET, 'the person’s own secret stays');
  assert.equal(await store.get(clientSecretRef('acme-2')), null, 'nothing pairs the organisation’s client with it');
  writeFileSync(path, original);
  assert.equal((await agentUpdate(m, { source: path })).status, 'approval-required');
});

const FAKE_KEY = 'fake-key-held-in-an-extension';
const WITH_UNKNOWN = {
  extensions: {
    'acme-tools': {
      required: false,
      since: '9.9.9',
      apiKey: FAKE_KEY,
      clientSecret: 'fake-extension-secret',
      nested: { token: 'fake-nested-token' },
    },
    suggests: { required: false, since: '0.37.0', linear: [{ urlKey: 'acme-eng', label: 'Acme Eng', teams: ['Ops'] }] },
  },
};

test('the copy keeps an unknown extension’s name and none of its values', async () => {
  const { m } = await added(profile(WITH_UNKNOWN));
  const text = readFileSync(copyPath(m), 'utf8');
  for (const secret of [FAKE_KEY, 'fake-extension-secret', 'fake-nested-token', FAKE_SECRET]) {
    assert.ok(!text.includes(secret), secret);
  }
  const held = (JSON.parse(text) as { extensions: Record<string, Record<string, unknown>> }).extensions;
  assert.equal(held['acme-tools']?.since, '9.9.9');
  assert.equal(held['acme-tools']?.required, false);
  assert.deepEqual(held.suggests?.linear, [{ urlKey: 'acme-eng', label: 'Acme Eng', teams: ['Ops'] }]);
});

test('an unknown extension’s values gone from the copy read as no change, with the file gone', async () => {
  const { m, path } = await added(profile(WITH_UNKNOWN));
  const stored = await record(m);
  rmSync(path);
  const before = configBytes(m);
  const asked = await agentUpdate(m);
  assert.equal(asked.status, 'applied', 'the digest of what it skipped is as the record says');
  assert.deepEqual(configBytes(m), before);
  assert.deepEqual((await record(m))?.ignoredExtensions, stored?.ignoredExtensions);
  assert.ok(stored);
  const config = (await m.core.config.load()) as ConfigV2;
  const read = await readKeptProfile(m.configDir, 'acme', stored, config.clients, async () => FAKE_SECRET);
  assert.deepEqual(await writeKeptProfile(m.configDir, 'acme', read), stored.kept, 'the next write is the same bytes');
});

test('an extension this release has come to know, whose values the copy left out, asks for the file', async () => {
  const { m, path } = await added(profile(WITH_UNKNOWN));
  rmSync(path);
  const stored = await record(m);
  assert.ok(stored);
  const config = (await m.core.config.load()) as ConfigV2;
  const later = new Map([['acme-tools', {}]]) as unknown as Parameters<typeof readKeptProfile>[5];
  await assert.rejects(
    readKeptProfile(m.configDir, 'acme', stored, config.clients, async () => FAKE_SECRET, later),
    (error: { code: string; hint?: string }) => {
      assert.equal(error.code, 'BAD_DATA');
      assert.match(error.hint ?? '', /Add the file again/);
      return true;
    },
  );
});

test('a FIFO at the copy’s path doesn’t hang an update or a check', {
  skip: process.platform === 'win32',
}, async (t) => {
  for (const name of ['acme.json', 'acme.updates.json', 'acme.agent-app.json']) {
    await t.test(name, async () => {
      const { m, path } = await added();
      rmSync(path);
      const fifo = join(m.configDir, 'profiles', name);
      rmSync(fifo, { force: true });
      execFileSync('mkfifo', [fifo]);
      const within = async <T>(work: Promise<T>): Promise<T | 'hung'> => {
        let timer: NodeJS.Timeout | undefined;
        const result = await Promise.race([
          work,
          new Promise<'hung'>((resolve) => {
            timer = setTimeout(() => resolve('hung'), 8000);
          }),
        ]);
        clearTimeout(timer);
        return result;
      };
      try {
        const refused = await within(agentUpdate(m).catch((error: { code: string }) => error.code));
        assert.equal(refused, 'BAD_DATA');
        const check = await within(orgCheck(m.core, 'acme', 'darwin'));
        assert.notEqual(check, 'hung');
        assert.equal((check as { copy: string }).copy, 'not-trusted');
      } finally {
        // Whatever is still waiting on it is let go, so a failing run ends.
        closeSync(openSync(fifo, constants.O_RDWR | constants.O_NONBLOCK));
      }
    });
  }
});

test('a copy edited by hand is refused', async () => {
  const { m, path } = await added();
  rmSync(path);
  writeFileSync(copyPath(m), readFileSync(copyPath(m), 'utf8').replace('Acme Test Org', 'Acme Test Orh'));
  await assert.rejects(update(m), (error: { code: string; hint?: string }) => {
    assert.equal(error.code, 'BAD_DATA');
    assert.match(error.hint ?? '', /Add the file again/);
    return true;
  });
});

test('a file beside the copy edited by hand is refused too', async () => {
  const m = machine();
  const path = writeProfile(m, profile(), 'acme.json');
  writeFileSync(join(m.files, 'acme.updates.json'), JSON.stringify({ organisation: 'acme', max: 'never' }));
  await add(m, path);
  rmSync(path);
  const beside = join(m.configDir, 'profiles', 'acme.updates.json');
  writeFileSync(beside, readFileSync(beside, 'utf8').replace('never', 'every-14-days'));
  await assert.rejects(update(m), { code: 'BAD_DATA' });
});

test('a store that lost the secret says add the file again', async () => {
  const { m, path } = await added();
  rmSync(path);
  await (await m.core.secrets('file')).delete(clientSecretRef('acme-1'));
  await assert.rejects(update(m), (error: { code: string; hint?: string; message: string }) => {
    assert.equal(error.code, 'BAD_DATA');
    assert.match(error.hint ?? '', /Add the file again/);
    assert.ok(!`${error.message} ${error.hint}`.includes(FAKE_SECRET));
    return true;
  });
  const stored = await record(m);
  assert.ok(stored);
  await assert.rejects(
    readKeptProfile(m.configDir, 'acme', stored, {}, async () => null),
    { code: 'BAD_DATA' },
  );
});

test('a profile added before this release gets its copy on update, same bytes', async () => {
  const { m } = await added();
  rmSync(join(m.configDir, 'profiles'), { recursive: true });
  editConfig(m, (config) => {
    delete config.organisations?.acme?.kept;
  });
  const { result, prepared } = await update(m);
  assert.equal(prepared, null);
  assert.equal(result.changed, true);
  assert.ok(result.applied.some((line) => line.includes('keeps a private copy')));
  assert.ok((await record(m))?.kept);
  assert.equal(existsSync(copyPath(m)), true);
});

test('a copy deleted by hand is put back by the next update, the file still there', async () => {
  const { m } = await added();
  rmSync(copyPath(m));
  const { result, prepared } = await update(m);
  assert.equal(prepared, null);
  assert.equal(result.changed, true);
  assert.equal(existsSync(copyPath(m)), true);
});

test('a changed file is approved and replaces the copy', async () => {
  const { m, path } = await added();
  const was = (await record(m))?.kept;
  writeFileSync(
    path,
    JSON.stringify(profile({ gmail: { clientId: CLIENT_B, clientSecret: OTHER_SECRET, serves: 'any' } })),
  );
  const { prepared } = await update(m);
  assert.ok(prepared, 'approved first');
  assert.match(prepared?.preview ?? '', /replaces its private copy, without its secret, in/);
  assert.notDeepEqual((await record(m))?.kept, was);
  const text = readFileSync(copyPath(m), 'utf8');
  assert.ok(text.includes(CLIENT_B));
  assert.ok(!text.includes(OTHER_SECRET));
});

test('--source gives a new file and replaces the copy', async () => {
  const { m, path } = await added();
  rmSync(path);
  const fresh = writeProfile(
    m,
    profile({ gmail: { clientId: CLIENT_B, clientSecret: OTHER_SECRET, serves: 'any' } }),
    'newer.json',
  );
  const { prepared } = await update(m, fresh);
  assert.ok(prepared, 'approved first');
  assert.equal((await record(m))?.source.path, fresh);
  assert.ok(readFileSync(copyPath(m), 'utf8').includes(CLIENT_B));
});

test('org remove takes the copy, as an effect line', async () => {
  const { m } = await added();
  const first = await gatedChange(m.core, orgRemoveChange(m.core, { organisation: 'acme' }, options(m)), {
    channel: 'core',
    surface: 'mcp',
  });
  assert.equal(first.status, 'approval-required');
  assert.match(first.status === 'approval-required' ? first.prepared.preview : '', /removes its private copy, in/);
  await approved(m, () => orgRemoveChange(m.core, { organisation: 'acme' }, options(m)));
  assert.equal(existsSync(copyPath(m)), false);
});

test('org check says the file has gone, and that a copy is kept', async () => {
  const { m, path } = await added();
  rmSync(path);
  const check = await orgCheck(m.core, 'acme', 'darwin');
  assert.equal(check.state, 'file-gone');
  assert.ok(check.kept);
  assert.equal(check.copy, 'trusted');
});

test('a value it cannot read means no copy, and the configuration still reads', async () => {
  const { m, path } = await added();
  editConfig(m, (config) => {
    (config.organisations?.acme as { kept?: unknown }).kept = 7;
  });
  assert.equal((await orgShow(m.core, 'acme', 'darwin')).kept, null);
  // With no copy to stand in, a file that has gone says what it always said.
  rmSync(path);
  await assert.rejects(update(m), { code: 'NOT_FOUND' });
});

test('older release: the record still parses and its path is read', async () => {
  const { m, path } = await added();
  const released = await import('./fixtures/released-0.13.0/core/dist/index.mjs');
  const config = released.parseConfig(readFileSync(join(m.configDir, 'config.json'), 'utf8')) as ConfigV2;
  assert.equal(config.organisations?.acme?.source.path, path);
  // It keeps the digest through its own writes, as the record is loose.
  assert.ok(config.organisations?.acme?.kept);
});

test('the copy read back is the file it stands in for, its bytes the same on the next write', async () => {
  const { m, path } = await added();
  const stored = await record(m);
  assert.ok(stored);
  const read = await readKeptProfile(m.configDir, 'acme', stored, {}, async () => FAKE_SECRET);
  const original = await readProfileFile(path);
  assert.deepEqual(read.profile, original.profile);
  assert.equal(read.sha256, original.sha256);
  assert.equal(read.path, path);
  assert.deepEqual(await writeKeptProfile(m.configDir, 'acme', read), stored.kept);
});
