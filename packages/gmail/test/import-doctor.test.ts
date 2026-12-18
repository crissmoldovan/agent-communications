import assert from 'node:assert/strict';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  CommsError,
  commandText,
  externalCommand,
  findUngatedGmailServers,
  listRegisteredServers,
  managedRuntimeEntry,
  openCore,
  secretsStoreOf,
} from '@agentcomms/core';
import { buildAuthUrl, exchangeCode, newPkce } from '../src/auth/oauth.ts';
import { SCOPES } from '../src/auth/scopes.ts';
import { GMAIL_CALLER } from '../src/caller.ts';
import { GmailContext } from '../src/context.ts';
import { doctor } from '../src/operations/doctor.ts';
import { aliasFromCredentialsFile, importLegacy, parseLegacyCredentials } from '../src/operations/import-legacy.ts';
import { inboxList, inboxRemove, orphanedSecretsPath } from '../src/operations/inboxes.ts';
import { VERSION } from '../src/version.ts';
import { assertNoBareCommand, gmailCommand, gmailRetryWords } from './support/handoffs.ts';
import { type Harness, newHarness, TEST_CLIENT_ID, TEST_CLIENT_SECRET, tempDir } from './support/harness.ts';

const CLIENT = { clientId: TEST_CLIENT_ID, clientSecret: TEST_CLIENT_SECRET };

test('doctor quotes a loose directory repair for the selected shell', {
  // It sets POSIX permission bits on a real folder, which a Windows file system does not keep.
  skip: process.platform === 'win32' && 'Windows keeps no POSIX permission bits to find loose',
}, async () => {
  const root = tempDir('agent gmail doctor ');
  const configDir = join(root, 'config dir');
  await mkdir(configDir, { recursive: true });
  await chmod(configDir, 0o755);
  await writeFile(join(configDir, 'config.json'), `${JSON.stringify({ version: 2, secrets: { store: 'file' } })}\n`);
  const env = {
    AGENT_COMMS_CONFIG_DIR: configDir,
    HOME: root,
    USERPROFILE: root,
    AGENT_COMMS_CLIENT_CLI_DIRS: '',
    AGENT_COMMS_UPDATE_CHECK: 'off',
  };
  const context = new GmailContext({
    core: openCore({ env, platform: 'darwin', caller: GMAIL_CALLER }),
    env,
    platform: 'darwin',
  });

  const result = await doctor(context);
  const check = result.checks.find((candidate) => candidate.id === 'config-dir');
  // The system's own `chmod`, an external command, quoted for the shell the context prints for.
  const owner = externalCommand(['chmod', '700', configDir], 'the system command that sets permissions', 'darwin');
  assert.equal(check?.fix, commandText(owner));
});

/** A refresh token the fake Google will renew, as the legacy server's files would hold. */
async function mintToken(harness: Harness, options: { sub?: string; scopes?: string[] } = {}): Promise<string> {
  const pkce = newPkce();
  const authUrl = buildAuthUrl({
    client: CLIENT,
    endpoints: harness.endpoints,
    redirectUri: 'http://127.0.0.1:5123/',
    scopes: options.scopes ?? [SCOPES.gmailReadonly, SCOPES.gmailCompose],
    state: 'st',
    codeChallenge: pkce.challenge,
  });
  const code = new URL(harness.google.consent(authUrl, { sub: options.sub })).searchParams.get('code') ?? '';
  const tokens = await exchangeCode({
    client: CLIENT,
    endpoints: harness.endpoints,
    code,
    codeVerifier: pkce.verifier,
    redirectUri: 'http://127.0.0.1:5123/',
  });
  return tokens.refreshToken;
}

/** Recreates the other server's directory layout. */
async function legacyDirectory(files: Record<string, unknown>): Promise<string> {
  const directory = join(tempDir(), '.gmail-mcp');
  await mkdir(directory, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    await writeFile(join(directory, name), typeof content === 'string' ? content : JSON.stringify(content));
  }
  return directory;
}

test('credentials are read in both shapes the other server has written', () => {
  const nested = parseLegacyCredentials(
    JSON.stringify({ tokens: { refresh_token: 'rt_1', access_token: 'at' }, scopes: [SCOPES.gmailModify] }),
  );
  assert.deepEqual(nested, { refreshToken: 'rt_1', scopes: [SCOPES.gmailModify] });
  const flat = parseLegacyCredentials(
    JSON.stringify({ refresh_token: 'rt_2', scope: `${SCOPES.gmailReadonly} ${SCOPES.gmailCompose}` }),
  );
  assert.deepEqual(flat, { refreshToken: 'rt_2', scopes: [SCOPES.gmailReadonly, SCOPES.gmailCompose] });
  assert.throws(
    () => parseLegacyCredentials('{}'),
    (error: unknown) => error instanceof CommsError,
  );
  assert.equal(aliasFromCredentialsFile('creds-work.json'), 'work');
  assert.equal(aliasFromCredentialsFile('credentials.json'), 'default');
});

test('importing copies the mailboxes, asks Google who they are, and leaves the old files alone', async () => {
  const harness = await newHarness({
    accounts: [
      { sub: 'sub-1', email: 'jo@example.test' },
      { sub: 'sub-2', email: 'sam@company.test' },
    ],
  });
  const directory = await legacyDirectory({
    'gcp-oauth.keys.json': { installed: { client_id: TEST_CLIENT_ID, client_secret: TEST_CLIENT_SECRET } },
    'creds-work.json': {
      tokens: { refresh_token: await mintToken(harness, { sub: 'sub-1' }) },
      scopes: [SCOPES.gmailReadonly, SCOPES.gmailCompose],
    },
    'creds-client.json': {
      tokens: { refresh_token: await mintToken(harness, { sub: 'sub-2' }) },
      scopes: [SCOPES.gmailModify],
    },
    'creds-broken.json': '{ not json',
  });
  const context = new GmailContext({ core: harness.core, env: harness.env, platform: 'darwin' });

  const dry = await importLegacy(context, { dir: directory, dryRun: true });
  assert.equal(dry.dryRun, true);
  assert.deepEqual(dry.imported.map((candidate) => candidate.alias).sort(), ['client', 'work']);
  assert.deepEqual(await inboxList(context), [], 'a dry run changes nothing');

  const result = await importLegacy(context, { dir: directory, store: 'file' });
  assert.deepEqual(
    result.imported.map((candidate) => `${candidate.alias}:${candidate.email}:${candidate.tier}`).sort(),
    ['client:sam@company.test:organize', 'work:jo@example.test:draft'],
  );
  assert.equal(result.skipped.length, 1);
  assert.match(result.skipped[0]?.problem ?? '', /not valid JSON/);

  const inboxes = await inboxList(context);
  assert.deepEqual(inboxes.map((inbox) => inbox.alias).sort(), ['client', 'work']);
  // Imported inboxes have no account id, so `doctor` and reauth know they still need one consent.
  assert.deepEqual(
    inboxes.map((inbox) => inbox.identity),
    ['legacy', 'legacy'],
  );
  // The one that can only draft is told how to reach organise.
  assert.ok(result.nextSteps.some((step) => step.includes('inbox reauth work')));

  // Importing twice does not duplicate anything.
  const again = await importLegacy(context, { dir: directory });
  assert.equal(again.imported.length, 0);
  assert.equal(again.skipped.filter((candidate) => candidate.duplicateOf).length, 2);
  assert.equal((await inboxList(context)).length, 2);
});

test('legacy import renders its re-authorisation step for the selected shell platform', async () => {
  const harness = await newHarness({ accounts: [{ sub: 'sub-7', email: 'seven@example.test' }] });
  const directory = await legacyDirectory({
    'gcp-oauth.keys.json': { installed: { client_id: TEST_CLIENT_ID, client_secret: TEST_CLIENT_SECRET } },
    'creds-7.json': {
      tokens: { refresh_token: await mintToken(harness, { sub: 'sub-7' }) },
      scopes: [SCOPES.gmailReadonly, SCOPES.gmailCompose],
    },
  });
  const context = new GmailContext({ core: harness.core, env: harness.env, platform: 'win32' });
  const result = await importLegacy(context, { dir: directory, store: 'file' });
  // This installation's own command, located and quoted for Windows (CUE-403).
  const reauth = gmailCommand(harness.core.paths, ['inbox', 'reauth', '7', '--start'], 'win32');
  assert.match(reauth, / inbox reauth "7" --start$/);
  assert.ok(
    result.nextSteps.some((step) => step.startsWith(reauth)),
    JSON.stringify(result.nextSteps),
  );
  for (const step of result.nextSteps) assertNoBareCommand(step);
});

test('doctor renders a missing mailbox repair for the selected shell platform', async () => {
  const harness = await newHarness();
  const result = await doctor(new GmailContext({ core: harness.core, env: harness.env, platform: 'win32' }), {
    inbox: '7',
  });
  const add = gmailCommand(harness.core.paths, ['inbox', 'add', '7', '--start'], 'win32');
  assert.match(add, / inbox add "7" --start$/);
  assert.equal(result.checks.find((check) => check.id === 'inbox-known')?.fix, add);
});

test('an imported token Google will not renew is skipped with the reason, not written', async () => {
  const harness = await newHarness({ accounts: [{ sub: 'sub-1', email: 'jo@example.test' }] });
  const dead = await mintToken(harness, { sub: 'sub-1' });
  harness.google.revoke(dead);
  const directory = await legacyDirectory({
    'gcp-oauth.keys.json': { installed: { client_id: TEST_CLIENT_ID, client_secret: TEST_CLIENT_SECRET } },
    'creds-work.json': { tokens: { refresh_token: dead }, scopes: [SCOPES.gmailModify] },
  });
  const context = new GmailContext({ core: harness.core, env: harness.env });
  const result = await importLegacy(context, { dir: directory, store: 'file' });
  assert.equal(result.imported.length, 0);
  assert.match(result.skipped[0]?.problem ?? '', /will not renew/);
  assert.deepEqual(await inboxList(context), []);
});

test('a web OAuth client is refused with the fix, and a missing directory says so', async () => {
  const harness = await newHarness();
  const context = new GmailContext({ core: harness.core, env: harness.env });
  const webOnly = await legacyDirectory({
    'gcp-oauth.keys.json': { web: { client_id: TEST_CLIENT_ID, client_secret: 'x' } },
  });
  await assert.rejects(
    importLegacy(context, { dir: webOnly }),
    (error: unknown) => error instanceof CommsError && /Desktop app/.test(error.hint ?? ''),
  );
  await assert.rejects(
    importLegacy(context, { dir: join(tempDir(), 'nope') }),
    (error: unknown) => error instanceof CommsError && error.code === 'NOT_FOUND',
  );
});

test('other Gmail servers registered on this machine are found and reported as ungated send paths', async () => {
  const home = tempDir();
  await writeFile(
    join(home, '.claude.json'),
    JSON.stringify({
      mcpServers: {
        'gmail-old': { command: 'npx', args: ['-y', '@artymclabin/gmail-mcp'] },
        other: { command: 'node', args: ['server.js'] },
      },
      projects: {
        '/some/project': {
          mcpServers: { autoauth: { command: 'npx', args: ['@gongrzhe/server-gmail-autoauth-mcp'] } },
        },
      },
    }),
  );
  await mkdir(join(home, '.codex'), { recursive: true });
  await writeFile(
    join(home, '.codex', 'config.toml'),
    ['[mcp_servers.gmail]', 'command = "npx"', 'args = ["-y", "@shinzolabs/gmail-mcp"]', '', '[other]', 'x = 1'].join(
      '\n',
    ),
  );

  const servers = await listRegisteredServers({ HOME: home }, 'linux');
  assert.deepEqual(servers.map((server) => server.name).sort(), ['autoauth', 'gmail', 'gmail-old', 'other']);
  const findings = findUngatedGmailServers(servers);
  // `name` is what the client calls the entry; `packageName` is what makes it a finding.
  assert.deepEqual(findings.map((finding) => finding.name).sort(), ['autoauth', 'gmail', 'gmail-old']);
  assert.deepEqual(findings.map((finding) => finding.packageName).sort(), [
    '@artymclabin/gmail-mcp',
    '@gongrzhe/server-gmail-autoauth-mcp',
    '@shinzolabs/gmail-mcp',
  ]);
  assert.match(findings.find((finding) => finding.client === 'claude-code')?.removal ?? '', /claude mcp remove/);
  assert.match(findings.find((finding) => finding.client === 'codex')?.removal ?? '', /codex mcp remove/);
});

test('a token that could not be deleted is remembered and reported, not forgotten', async () => {
  const harness = await newHarness({ accounts: [{ sub: 'sub-1', email: 'jo@example.test' }] });
  const context = new GmailContext({ core: harness.core, env: harness.env });
  await harness.addInbox({ alias: 'work', email: 'jo@example.test', sub: 'sub-1', refreshToken: 'rt_x' });

  // A secret store that refuses to delete: the inbox still goes, and the leftover token is recorded.
  const secrets = await harness.core.secrets('file');
  const original = secrets.delete.bind(secrets);
  secrets.delete = async () => {
    throw new Error('the keychain is locked');
  };
  const removed = await inboxRemove(context, 'work');
  secrets.delete = original;

  assert.equal(removed.orphanedSecret, `gmail:refresh:${removed.id}`);
  assert.deepEqual(await inboxList(context), []);
  const recorded = await readFile(orphanedSecretsPath(context), 'utf8');
  assert.match(recorded, /the keychain is locked/);
  // The audit says what happened to the token, not what should have.
  const audit = await harness.core.audit.tail({ inbox: 'work' });
  const entry = audit.find((row) => row.operation === 'inbox.remove');
  assert.match(entry?.reason ?? '', /local token could not be deleted/);

  const checks = await doctor(context);
  const orphans = checks.checks.find((check) => check.id === 'orphaned-secrets');
  assert.equal(orphans?.status, 'warn');
  // The advice names the reference to delete, from whichever store is in use.
  assert.ok(orphans?.fix?.includes(`gmail:refresh:${removed.id}`), orphans?.fix);
  assert.match(orphans?.fix ?? '', /secret store/);
});

test('doctor reports what is missing with the command that fixes it, and finds ungated servers', async () => {
  const harness = await newHarness({ accounts: [{ sub: 'sub-1', email: 'jo@example.test' }] });
  const context = new GmailContext({ core: harness.core, env: harness.env });

  const empty = await doctor(context);
  const byId = (checks: typeof empty.checks, id: string) => checks.find((check) => check.id === id);
  assert.equal(byId(empty.checks, 'oauth-client')?.status, 'fail');
  assert.equal(byId(empty.checks, 'inboxes')?.status, 'warn');
  assert.equal(empty.healthy, false);
  assert.equal(byId(empty.checks, 'node-version')?.status, 'ok');

  // A working inbox: the token renews and Gmail agrees who it is.
  const refreshToken = await mintToken(harness, { sub: 'sub-1', scopes: [SCOPES.gmailModify] });
  await harness.addInbox({ alias: 'work', email: 'jo@example.test', sub: 'sub-1', refreshToken });
  const healthy = await doctor(context, { inbox: 'work' });
  assert.equal(byId(healthy.checks, 'inbox-token')?.status, 'ok');
  assert.equal(byId(healthy.checks, 'inbox-profile')?.status, 'ok');

  // A revoked grant is a failure with the reauth command, not a mystery.
  harness.google.revoke(refreshToken);
  const broken = await doctor(new GmailContext({ core: harness.core, env: harness.env }), { inbox: 'work' });
  const token = byId(broken.checks, 'inbox-token');
  assert.equal(token?.status, 'fail');
  assert.match(token?.fix ?? '', /reauth work/);
  // The same fix as the app's own call, a sign-in again it runs itself (screens rework §9).
  assert.deepEqual(token?.actions, [{ kind: 'signInStart', channel: 'gmail', account: 'work', again: true }]);
  assert.equal(byId(healthy.checks, 'inbox-token')?.actions, undefined, 'nothing to do, nothing offered');
  assert.equal(broken.healthy, false);

  // And another Gmail server on the machine is a failure, because it would be an ungated way to send.
  await writeFile(
    join(harness.configDir, '.claude.json'),
    JSON.stringify({ mcpServers: { '7/gmail': { command: 'npx', args: ['@artymclabin/gmail-mcp'] } } }),
  );
  const scanned = await doctor(
    new GmailContext({
      core: harness.core,
      env: { ...harness.env, HOME: harness.configDir, USERPROFILE: harness.configDir },
      platform: 'win32',
    }),
  );
  const others = byId(scanned.checks, 'other-gmail-servers');
  assert.equal(others?.status, 'fail');
  assert.match(others?.detail ?? '', /@artymclabin\/gmail-mcp/);
  assert.match(others?.fix ?? '', /claude mcp remove "7\/gmail"/);
});

test('doctor says when the registered MCP server is an older version than this one', async () => {
  const harness = await newHarness({ accounts: [] });
  const env = { ...harness.env, HOME: harness.configDir, USERPROFILE: harness.configDir };
  const byId = <T extends { id: string }>(checks: readonly T[], id: string) => checks.find((check) => check.id === id);

  // `mcp install` pins an exact version into the path, so that upgrading the package elsewhere cannot change what
  // an agent runs. The silent half of that trade is what this check exists to say out loud.
  //
  // Built with core's `managedRuntimeEntry`, the function the installer itself uses — never a hand-written `join`.
  // This test once built `runtime/<version>/…` by hand after the installer had moved to `runtime/<version>-gmail/…`,
  // and went on passing while doctor called every real install stale. The old layout is still on people's
  // machines, so it is kept as a case of its own below.
  const runtimeEntry = (version: string) =>
    managedRuntimeEntry(harness.core.paths.dataDir, '@agentcomms/gmail', version);
  const oldLayout = (version: string) =>
    join(harness.core.paths.dataDir, 'runtime', version, 'node_modules', '@agentcomms', 'gmail', 'dist', 'cli.mjs');
  const stalePath = runtimeEntry('0.0.1');
  await writeFile(
    join(harness.configDir, '.claude.json'),
    JSON.stringify({ mcpServers: { gmail: { command: 'node', args: [stalePath, 'mcp'] } } }),
  );

  const stale = await doctor(new GmailContext({ core: harness.core, env }));
  const check = byId(stale.checks, 'registered-server-version');
  assert.equal(check?.status, 'warn', 'an old registered runtime is worth saying');
  assert.match(check?.detail ?? '', /runs 0\.0\.1/);
  // A plain substring, not a RegExp built by escaping VERSION: that escape handled dots and not backslashes,
  // which is the incomplete-sanitisation shape even where the input happens to be a semver string.
  assert.ok(check?.detail?.includes(`this release is ${VERSION}`), check?.detail);
  // Remove-then-install: the client CLIs refuse to overwrite an entry that already exists, so --force is the fix.
  assert.match(check?.fix ?? '', /mcp install --client claude-code --standalone --force/);
  // A warning, not a failure: an old server still works, it just is not the one that was published.
  assert.notEqual(check?.status, 'fail');

  // The current version is not reported as stale.
  await writeFile(
    join(harness.configDir, '.claude.json'),
    JSON.stringify({ mcpServers: { gmail: { command: 'node', args: [runtimeEntry(VERSION), 'mcp'] } } }),
  );
  const current = await doctor(new GmailContext({ core: harness.core, env }));
  assert.equal(
    byId(current.checks, 'registered-server-version')?.status,
    'ok',
    byId(current.checks, 'registered-server-version')?.detail,
  );

  // Both layouts are read: an old-layout install of an old version is stale, and of this version is not.
  await writeFile(
    join(harness.configDir, '.claude.json'),
    JSON.stringify({ mcpServers: { gmail: { command: 'node', args: [oldLayout('0.0.1'), 'mcp'] } } }),
  );
  const staleOld = byId(
    (await doctor(new GmailContext({ core: harness.core, env }))).checks,
    'registered-server-version',
  );
  assert.equal(staleOld?.status, 'warn');
  assert.match(staleOld?.detail ?? '', /runs 0\.0\.1 as "gmail"/);
  await writeFile(
    join(harness.configDir, '.claude.json'),
    JSON.stringify({ mcpServers: { gmail: { command: 'node', args: [oldLayout(VERSION), 'mcp'] } } }),
  );
  const currentOld = await doctor(new GmailContext({ core: harness.core, env }));
  assert.equal(byId(currentOld.checks, 'registered-server-version')?.status, 'ok');
});

test('doctor with nothing registered says so, as something to look at — not as this release', async () => {
  /*
   * With no entry at all nothing was stale, so the check said ok — "this release, 0.7.1" — beside "Other Gmail MCP
   * servers: none registered", on a machine where no client could reach the server. People read that as "ours is
   * registered".
   */
  const harness = await newHarness({ accounts: [] });
  const env = { ...harness.env, HOME: harness.configDir, USERPROFILE: harness.configDir };
  const byId = <T extends { id: string }>(checks: readonly T[], id: string) => checks.find((check) => check.id === id);

  const bare = byId(
    (await doctor(new GmailContext({ core: harness.core, env, platform: 'darwin' }))).checks,
    'registered-server-version',
  );
  assert.equal(bare?.status, 'warn', bare?.detail);
  assert.match(bare?.detail ?? '', /^none registered: /);
  assert.doesNotMatch(bare?.detail ?? '', /this release/);
  // This installation's own help, which reads no folder: nothing pinned (CUE-403).
  assert.equal(bare?.fix, gmailCommand(harness.core.paths, ['mcp', 'install', '--help'], 'darwin', { uses: [] }));
  assert.equal(gmailRetryWords(bare?.fix ?? '').join(' '), 'mcp install --help');

  // Scoped to one mailbox, an entry pinned to another is not one that serves it — and is not named.
  await harness.addInbox({ alias: 'work', email: 'jo@example.test', refreshToken: 'rt_work' });
  await harness.addInbox({ alias: 'home', email: 'sam@example.test', refreshToken: 'rt_home' });
  const pinned = managedRuntimeEntry(harness.core.paths.dataDir, '@agentcomms/gmail', VERSION);
  await writeFile(
    join(harness.configDir, '.claude.json'),
    JSON.stringify({ mcpServers: { 'gmail-home': { command: 'node', args: [pinned, 'mcp', '--inbox', 'home'] } } }),
  );
  const context = new GmailContext({ core: harness.core, env });
  const scoped = byId((await doctor(context, { inbox: 'work' })).checks, 'registered-server-version');
  assert.equal(scoped?.status, 'warn', scoped?.detail);
  assert.match(scoped?.detail ?? '', /^none registered that serves work: /);
  // The other mailbox's entry is not named — by its name, its mailbox or its pin. (Not a bare `home`: the fix is this
  // installation's command, whose path can run through a /home folder.)
  assert.doesNotMatch(`${scoped?.detail} ${scoped?.fix}`, /gmail-home|--inbox home\b|"home"|\bhome\/gmail\b/);
  // Unscoped, that entry is ours and current.
  const all = byId((await doctor(context)).checks, 'registered-server-version');
  assert.equal(all?.status, 'ok', all?.detail);
  assert.equal(all?.detail, `this release, ${VERSION}`);
});

test('doctor says when a registered entry’s runtime is gone, and recognises entries the installer really writes', async () => {
  /*
   * This check looked for `agent-gmail` in the command line, which neither a managed nor an npx entry contains —
   * so it skipped every real registration and could only ever pass. A runtime deleted by hand leaves an entry
   * that looks right and a client that says only "failed".
   */
  const harness = await newHarness({ accounts: [] });
  const env = { ...harness.env, HOME: harness.configDir, USERPROFILE: harness.configDir };
  const gone = managedRuntimeEntry(harness.core.paths.dataDir, '@agentcomms/gmail', VERSION);
  await writeFile(
    join(harness.configDir, '.claude.json'),
    JSON.stringify({ mcpServers: { gmail: { command: process.execPath, args: [gone, 'mcp', '--read-only'] } } }),
  );
  const result = await doctor(new GmailContext({ core: harness.core, env }));
  const check = result.checks.find((entry) => entry.id === 'mcp-command');
  assert.equal(check?.status, 'fail', JSON.stringify(result.checks.map((entry) => entry.id)));
  assert.ok(check?.detail.includes(gone), check?.detail);
  // The repair keeps what the entry was, as the version check's does.
  assert.match(check?.fix ?? '', /mcp install --client claude-code --standalone --read-only --force/);
});

test('doctor’s tests never reach the real keychain: the harness starts on the file store', async () => {
  /*
   * `doctor` proves a keychain works by writing, reading and deleting an item in it. On a harness with no
   * mailbox the store defaulted to the keychain, so every doctor test here did that to the login keychain of
   * whoever ran the suite. The store is checked *before* doctor runs, so that if the pin is ever lost this test
   * fails without touching the keychain itself.
   */
  const harness = await newHarness({ accounts: [] });
  assert.equal(secretsStoreOf(await harness.core.config.load()), 'file', 'the harness must pin the file store');
  const result = await doctor(
    new GmailContext({
      core: harness.core,
      env: { ...harness.env, HOME: harness.configDir, USERPROFILE: harness.configDir },
    }),
  );
  const store = result.checks.find((check) => check.id === 'secret-store');
  assert.equal(store?.detail, 'owner-only files in the config directory');
});

test('doctor’s repair for a stale server preserves what that server was, not the defaults', async () => {
  const harness = await newHarness({ accounts: [] });
  const env = { ...harness.env, HOME: harness.configDir, USERPROFILE: harness.configDir };
  const byId = <T extends { id: string }>(checks: readonly T[], id: string) => checks.find((check) => check.id === id);

  // A server someone deliberately narrowed: its own name, one mailbox, read-only, and pinned through npx rather
  // than the managed runtime. A generic `mcp install --client claude-code --force` would replace all four with
  // the defaults — every mailbox, every tool, under another name. That is a widening, not a repair.
  await writeFile(
    join(harness.configDir, '.claude.json'),
    JSON.stringify({
      mcpServers: {
        work: {
          command: 'npx',
          args: ['-y', '@agentcomms/gmail-mcp@0.0.1', '--inbox', 'personal', '--read-only'],
        },
        archive: {
          command: 'npx',
          args: ['-y', '@agentcomms/gmail-mcp@0.0.2', '--inbox', 'archive'],
        },
      },
    }),
  );

  const result = await doctor(new GmailContext({ core: harness.core, env }));
  const check = byId(result.checks, 'registered-server-version');
  assert.equal(
    check?.status,
    'warn',
    'an npx-pinned old version is stale too; only the managed path was checked before',
  );
  assert.match(check?.detail ?? '', /runs 0\.0\.1 as "work"/);

  const fix = check?.fix ?? '';
  for (const flag of ['--name work', '--inbox personal', '--read-only', '--launcher npx', '--force']) {
    assert.ok(fix.includes(flag), `the repair dropped ${flag}: ${fix}`);
  }
  assert.doesNotMatch(fix, / && /, 'each repair is its own portable command');
  assert.equal(fix.split('\n').length, 2, fix);
});

test('a registered entry’s env is read back, because --force has to be able to put it back', async () => {
  const home = tempDir();
  await writeFile(
    join(home, '.claude.json'),
    JSON.stringify({
      mcpServers: {
        gmail: {
          command: 'node',
          args: ['/somewhere/cli.mjs', 'mcp'],
          env: { AGENT_COMMS_CONFIG_DIR: '/cfg/agent-communications', PATH: '/usr/bin' },
        },
        plain: { command: 'node', args: ['other.js'] },
      },
    }),
  );

  const servers = await listRegisteredServers({ HOME: home }, 'linux');
  const gmail = servers.find((server) => server.name === 'gmail');

  // `--force` removes an entry before adding its replacement, and restores this one if the add fails. Restoring
  // command and args alone would hand back a server pointed at the wrong config directory: it starts, finds no
  // mailboxes, and explains nothing. That is worse than the missing entry it was replacing.
  assert.deepEqual(gmail?.env, {
    AGENT_COMMS_CONFIG_DIR: '/cfg/agent-communications',
    PATH: '/usr/bin',
  });
  assert.equal(servers.find((server) => server.name === 'plain')?.env, undefined, 'and absent when there is none');
});

test('a codex entry’s env is read back too, from both TOML spellings', async () => {
  const home = tempDir();
  await mkdir(join(home, '.codex'), { recursive: true });
  await writeFile(
    join(home, '.codex', 'config.toml'),
    [
      '[mcp_servers.sectioned]',
      'command = "node"',
      'args = ["a.mjs", "mcp"]',
      '',
      '[mcp_servers.sectioned.env]',
      'AGENT_COMMS_CONFIG_DIR = "/cfg/one"',
      'PATH = "/usr/bin"',
      '',
      '[mcp_servers.inline]',
      'command = "node"',
      'args = ["b.mjs"]',
      'env = { AGENT_COMMS_CONFIG_DIR = "/cfg/two" }',
      '',
      '[mcp_servers.bare]',
      'command = "node"',
      'args = ["c.mjs"]',
    ].join('\n'),
  );

  const servers = await listRegisteredServers({ HOME: home }, 'linux');
  const by = (name: string) => servers.find((server) => server.name === name);

  // The env subsection belongs to the server above it, not to a new one — and `--force` restores a codex entry
  // with `--env KEY=VALUE`, so an env it cannot see is an env it cannot put back.
  assert.deepEqual(by('sectioned')?.env, { AGENT_COMMS_CONFIG_DIR: '/cfg/one', PATH: '/usr/bin' });
  assert.deepEqual(by('inline')?.env, { AGENT_COMMS_CONFIG_DIR: '/cfg/two' });
  assert.equal(by('bare')?.env, undefined);
  // And the subsection did not become a fourth server.
  assert.deepEqual(servers.map((server) => server.name).sort(), ['bare', 'inline', 'sectioned']);
});
