import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { callersIn } from '../../../test/helpers/desktop-origin-callers.mjs';
import { MAY, type StartedApp, startedBy } from '../../../test/helpers/desktop-origins.mjs';
import { desktopAppOrigin, SESSION_BOARD_REFUSED } from '../src/desktop-origin.ts';
import { CommsError } from '../src/errors.ts';
import { type MainRun, runMain } from './helpers/main-in-process.ts';
import { tempDir } from './helpers/temp.ts';

/*
 * Each of core's commands that asks which app started it, run as Agent Comms' own app and as Session Board's would start
 * it (0.39.0, #126): `desktop-origin-callers.mjs` says which may. The check is the real one over a stand-in for `ps` and
 * `codesign`. A run that may is stopped the moment the app is taken, so nothing here installs, updates or restores.
 */

const mailbox = {
  id: 'ibx_AAAAAAAAAAAAAAAA',
  provider: 'gmail',
  email: 'jo@acme.test',
  identity: 'oidc',
  client: 'desktop',
  tier: 'send',
  contacts: false,
  grantedScopes: [],
  secretRef: 'gmail:refresh:ibx_AAAAAAAAAAAAAAAA',
  internalDomains: ['acme.test'],
  createdAt: '2026-09-20T00:00:00.000Z',
};

function machine() {
  const home = tempDir('comms-origin-callers-');
  const configDir = join(home, 'config');
  mkdirSync(configDir);
  const body = { version: 2, defaults: { changePolicy: 'confirm' }, inboxes: { 'acme/gmail': mailbox }, accounts: {} };
  writeFileSync(join(configDir, 'config.json'), `${JSON.stringify(body)}\n`);
  const env = {
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, 'AppData', 'Roaming'),
    PATH: join(home, 'bin'),
    AGENT_COMMS_CONFIG_DIR: configDir,
    NO_COLOR: '1',
    AGENT_COMMS_CLIENT_CLI_DIRS: '',
    AGENT_COMMS_UPDATE_CHECK: 'off',
  };
  return async (words: readonly string[], app: StartedApp): Promise<MainRun & { asked: number }> => {
    let asked = 0;
    const origin = startedBy(app, desktopAppOrigin, () => new CommsError('NOT_FOUND', MAY));
    const run = await runMain([...words, '--json'], env, 'darwin', {
      appOrigin: async (question) => {
        asked += 1;
        return await origin(question);
      },
      backup: { restoreAvailable: true },
    });
    return { ...run, asked };
  };
}

interface Failed {
  readonly error?: { readonly code: string; readonly message: string; readonly details?: { readonly reason?: string } };
}

for (const row of callersIn('core').filter((one) => one.runs.length > 0 && one.leavesOut !== true)) {
  test(`${row.what || row.check}: Agent Comms may, Session Board ${row.sessionBoard}`, async () => {
    for (const words of row.runs) {
      const run = machine();
      for (const app of ['agent-comms', 'session-board'] as const) {
        const ran = await run(words, app);
        const said = `${words.join(' ')}, started by ${app}: ${ran.stdout}${ran.stderr}`;
        const error = (ran.json() as Failed).error;
        assert.equal(ran.asked, 1, said);
        if (app === 'agent-comms' || row.sessionBoard === 'yes') {
          assert.equal(error?.message, MAY, said);
          continue;
        }
        assert.equal(ran.code, 10, said);
        assert.equal(error?.code, 'APPROVAL_REQUIRED', said);
        assert.equal(error?.details?.reason, SESSION_BOARD_REFUSED, said);
        assert.match(error?.message ?? '', /Agent Comms app/u, said);
        assert.match(error?.message ?? '', /Session Board app/u, said);
      }
    }
  });
}
