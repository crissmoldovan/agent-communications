import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { afterEach, test } from 'node:test';
import { EXIT_CODES, neutralise, resolveProfileSlackTarget } from '@agentcomms/core';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { FLOW_TTL_MS, newFlowId, openFlowStore, type SlackFlow } from '../src/auth/flow.ts';
import { run } from '../src/cli/program.ts';
import { renderConnected } from '../src/cli/render.ts';
import { SlackContext } from '../src/context.ts';
import { EMAIL_SCOPE, type InstallMode, scopesForMode } from '../src/manifest.ts';
import { createSlackMcpServer } from '../src/mcp/server.ts';
import { completeSignIn } from '../src/operations/signin.ts';
import { listWorkspaces, showWorkspace, type WorkspaceView } from '../src/operations/workspaces.ts';
import { slackHandoffs, slackInline, TEST_PATHS } from './support/handoffs.ts';
import { newHarness, slackOk, TEST_CLIENT_ID } from './support/harness.ts';
import { LISTENER_COMMAND, stopListeners } from './support/listener.ts';
import { newOrganisationHarness } from './support/organisation.ts';

/*
 * Slack's `users:read.email` (Discover people design 2026-11-20 §4; build plan, Track C): both manifests ask for it, a
 * workspace says whether its grant holds it, and a sign-in's finish says whether it came and, when not, why — by the
 * kind of app. Slack here is the harness's stand-in exchange and an injected fetch: nothing reaches Slack. Acme and RGC
 * are made-up workspaces.
 */

const HANDOFFS = slackHandoffs(TEST_PATHS, 'darwin');

/** What a grant was before the manifest asked for emails: the mode's scopes, without that one. */
const withoutEmails = (mode: InstallMode): string[] => scopesForMode(mode).filter((scope) => scope !== EMAIL_SCOPE);

/** Listeners a renewal below started, stopped after each test however it ended. */
let strays: number[] = [];
afterEach(async () => {
  const started = strays;
  strays = [];
  await stopListeners(started);
});

function pendingFlow(context: SlackContext, over: Partial<SlackFlow> = {}): SlackFlow {
  const at = context.now();
  return {
    flowId: newFlowId(),
    mode: 'read',
    alias: 'acme',
    clientId: TEST_CLIENT_ID,
    verifier: 'fake-verifier-not-a-real-one',
    state: 'fake-state',
    redirectUrl: 'http://localhost:1/slack/callback',
    port: 1,
    createdAt: at.toISOString(),
    expiresAt: new Date(at.getTime() + FLOW_TTL_MS).toISOString(),
    ...over,
  };
}

/** Signs `acme` in again through its own app, Slack granting `scopes`: the finish's result, and what is saved. */
async function renewOwnApp(scopes: readonly string[], mode: InstallMode = 'read') {
  const harness = await newHarness();
  const original = await harness.addWorkspace({ alias: 'acme', mode, grantedScopes: withoutEmails(mode) });
  harness.reply = () => slackOk({ scopes });
  const context = harness.context();
  const flow = pendingFlow(context, {
    mode,
    expect: {
      accountId: original.id,
      workspaceId: original.workspace,
      userId: original.userId,
      oauthClientId: original.oauthClientId,
      appId: original.appId,
      secretRef: original.secretRef,
    },
  });
  await context.flows.save(flow);
  const view = await completeSignIn(context, flow.flowId, 'fake-authorisation-code');
  return { harness, view, config: await harness.core.config.load() };
}

test('`workspace show` and `workspace list` say whether the grant gives people’s emails', async () => {
  const harness = await newHarness();
  await harness.addWorkspace({ alias: 'acme', grantedScopes: withoutEmails('read') });
  await harness.addWorkspace({ alias: 'zed', workspaceId: 'T0002', grantedScopes: scopesForMode('read') });
  const config = await harness.core.config.load();

  assert.equal(showWorkspace(config, 'acme', HANDOFFS).emails, false);
  assert.equal(showWorkspace(config, 'zed', HANDOFFS).emails, true);
  assert.deepEqual(
    listWorkspaces(config).map((view) => [view.alias, view.emails]),
    [
      ['acme', false],
      ['zed', true],
    ],
  );
  // `workspace show` is about the grant, not a sign-in: it never gives a reason.
  assert.equal('emailsReason' in showWorkspace(config, 'acme', HANDOFFS), false);

  // And the command's JSON, which the app reads, carries it.
  let stdout = '';
  const out = new PassThrough();
  out.on('data', (chunk) => {
    stdout += String(chunk);
  });
  const code = await run(['--json', 'workspace', 'show', 'acme'], {
    core: harness.core,
    env: harness.env,
    platform: 'darwin',
    exchange: (params) => harness.exchange(params),
    streams: {
      stdout: Object.assign(out, { isTTY: false }),
      stderr: Object.assign(new PassThrough(), { isTTY: false }),
      stdin: Object.assign(new PassThrough(), { isTTY: false }),
    },
    openBrowser: () => undefined,
    listenerCommand: LISTENER_COMMAND,
    read: async () => new Response(JSON.stringify({ ok: false, error: 'unknown_method' })),
  });
  assert.equal(code, EXIT_CODES.OK, stdout);
  assert.equal((JSON.parse(stdout) as { data: WorkspaceView }).data.emails, false);
});

test('an own app not yet updated still signs in again: saved, with emails false and APP_NOT_UPDATED', async () => {
  for (const mode of ['read', 'send'] as const) {
    const { view, config } = await renewOwnApp(withoutEmails(mode), mode);
    assert.equal(view.emails, false, mode);
    assert.equal(view.emailsReason, 'APP_NOT_UPDATED', mode);
    assert.equal(view.mode, mode);
    // Nothing else changes: the renewal is saved, and the workspace reads (and posts) as before.
    assert.deepEqual(config.accounts.acme?.grantedScopes, withoutEmails(mode));
    assert.equal(showWorkspace(config, 'acme', HANDOFFS).emails, false);
  }
});

test('an own app saved with the new manifest: the finish says emails came, with no reason', async () => {
  const { view, config } = await renewOwnApp(scopesForMode('read'));
  assert.equal(view.emails, true);
  assert.equal('emailsReason' in view, false);
  assert.ok(config.accounts.acme?.grantedScopes.includes(EMAIL_SCOPE));
  assert.equal(showWorkspace(config, 'acme', HANDOFFS).emails, true);
});

test('a new workspace connected through an app without the scope is connected, and its finish says why there are no emails', async () => {
  const harness = await newHarness();
  harness.reply = () => slackOk({ scopes: withoutEmails('read') });
  const context = harness.context();
  const flow = pendingFlow(context);
  await context.flows.save(flow);
  const view = await completeSignIn(context, flow.flowId, 'fake-authorisation-code');
  assert.equal(view.alias, 'acme');
  assert.equal(view.emails, false);
  assert.equal(view.emailsReason, 'APP_NOT_UPDATED');
});

test("an organisation profile's app without the scope: emails false, with ORGANISATION_APP", async () => {
  for (const [scopes, emails] of [
    [withoutEmails('read'), false],
    [scopesForMode('read'), true],
  ] as const) {
    const harness = await newOrganisationHarness({ port: 46_500, readAppId: 'A0READ' });
    const context = new SlackContext({
      core: harness.core,
      env: harness.env,
      exchange: async () => slackOk({ team: { id: 'TRGC0001', name: 'RGC' }, app_id: 'A0READ', scopes }),
    });
    const target = resolveProfileSlackTarget(await harness.core.config.load(), 'rgc', 'read', context.handoffs);
    const profile = {
      ...target,
      label: neutralise(target.label).text,
      workspaceName: neutralise(target.workspaceName).text,
    };
    const flow = pendingFlow(context, {
      alias: 'rgc/slack',
      clientId: profile.clientId,
      profile,
      redirectUrl: `http://localhost:${profile.redirectPort}/slack/callback`,
      port: profile.redirectPort,
    });
    await context.flows.save(flow);
    const view = await completeSignIn(context, flow.flowId, 'fake-authorisation-code');
    assert.equal(view.organisation, 'rgc');
    assert.equal(view.emails, emails);
    if (emails) assert.equal('emailsReason' in view, false);
    else assert.equal(view.emailsReason, 'ORGANISATION_APP');
  }
});

test('renewing in the same mode still starts at once, with no approval, and asks Slack for emails', async () => {
  const harness = await newHarness();
  await harness.addWorkspace({ alias: 'acme', redirectPort: 42_500, grantedScopes: withoutEmails('read') });
  const { server } = await createSlackMcpServer({
    core: harness.core,
    env: harness.env,
    exchange: (params) => harness.exchange(params),
    listenerCommand: LISTENER_COMMAND,
    // Nothing here reads Slack, and anything that tried would be answered by this rather than by slack.com.
    fetch: async () => new Response(JSON.stringify({ ok: false, error: 'unknown_method' })),
    platform: 'darwin',
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0' });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  try {
    const result = (await client.callTool({ name: 'slack_workspace_reauth', arguments: { workspace: 'acme' } })) as {
      isError?: boolean;
      structuredContent?: Record<string, unknown>;
    };
    assert.notEqual(result.isError, true, JSON.stringify(result.structuredContent));
    const data = result.structuredContent as {
      applied: boolean;
      approvalRequired?: boolean;
      result: { flowId: string; mode: string; reauth: boolean; authUrl: string };
    };
    const flow = await openFlowStore(harness.core.paths.stateDir, () => new Date(), HANDOFFS).peek(data.result.flowId);
    if (flow?.listenerPid) strays.push(flow.listenerPid);

    assert.equal(data.applied, true, 'a renewal asked for an approval');
    assert.equal(data.approvalRequired, undefined);
    assert.equal(data.result.reauth, true);
    assert.equal(data.result.mode, 'read');
    const asked = new URL(data.result.authUrl).searchParams.get('user_scope')?.split(',') ?? [];
    assert.ok(asked.includes(EMAIL_SCOPE), `the sign-in does not ask for ${EMAIL_SCOPE}: ${asked.join(',')}`);
    assert.ok(asked.includes('users:read'));
  } finally {
    await Promise.all([client.close(), server.close()]);
  }
});

test('the command’s finish says when emails did not come, and what brings them, by the kind of app', () => {
  const base: WorkspaceView = {
    alias: 'acme',
    accountId: 'acc_0000000000000000',
    workspaceId: 'T0001',
    workspaceName: 'Acme',
    userId: 'U0001',
    mode: 'read',
    grantedScopes: withoutEmails('read'),
    emails: false,
    appId: 'A0001',
    createdAt: '2026-11-20T12:00:00.000Z',
  };
  const own = renderConnected({ ...base, emailsReason: 'APP_NOT_UPDATED' }, true, false, HANDOFFS);
  assert.match(own, /^ {2}emails +off$/m);
  assert.match(own, /Slack gave no emails: the app's manifest does not ask for users:read\.email yet/);
  assert.ok(own.includes('https://api.slack.com/apps/A0001/app-manifest'), own);
  assert.ok(
    own.includes(slackInline(TEST_PATHS, ['manifest', '--workspace', 'acme', '--mode', 'read'], 'darwin')),
    own,
  );
  assert.ok(own.includes(slackInline(TEST_PATHS, ['workspace', 'reauth', 'acme'], 'darwin')), own);

  const organisation = renderConnected(
    { ...base, alias: 'rgc/slack', organisation: 'rgc', profileApp: 'read', emailsReason: 'ORGANISATION_APP' },
    true,
    false,
    HANDOFFS,
  );
  assert.match(organisation, /the organisation's app does not ask for them yet/);
  assert.match(organisation, /administrator/);
  assert.doesNotMatch(organisation, /app-manifest|app update/);

  const on = renderConnected({ ...base, grantedScopes: scopesForMode('read'), emails: true }, true, false, HANDOFFS);
  assert.match(on, /^ {2}emails +on$/m);
  assert.doesNotMatch(on, /Slack gave no emails/);
});

test('a workspace that signs in with its app’s client secret signs in again with it, at once, asking for its bot scopes', async () => {
  /*
   * The sheet's Sign in again, for an own app that never turned PKCE on (`workspace add --with-client-secret`): the same
   * renewal, which reuses the client secret this machine keeps for that app — no PKCE parameter, the send app's bot
   * scopes asked for, and the email scope with the rest. Started at once, with no approval, as every renewal is.
   */
  const harness = await newHarness();
  await harness.addWorkspace({
    alias: 'acme',
    mode: 'send',
    appId: 'A0SECRET1',
    redirectPort: 42_501,
    grantedScopes: withoutEmails('send'),
  });
  await harness.core.config.update((config) => {
    const account = config.accounts.acme;
    assert.ok(account);
    return {
      ...config,
      accounts: {
        ...config.accounts,
        acme: { ...account, clientSecretRef: 'slack/client-secret/A0SECRET1', botUserId: 'U0BOT0001' },
      },
    };
  });
  const { server } = await createSlackMcpServer({
    core: harness.core,
    env: harness.env,
    exchange: (params) => harness.exchange(params),
    listenerCommand: LISTENER_COMMAND,
    fetch: async () => new Response(JSON.stringify({ ok: false, error: 'unknown_method' })),
    platform: 'darwin',
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0' });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  try {
    const result = (await client.callTool({ name: 'slack_workspace_reauth', arguments: { workspace: 'acme' } })) as {
      isError?: boolean;
      structuredContent?: Record<string, unknown>;
    };
    assert.notEqual(result.isError, true, JSON.stringify(result.structuredContent));
    const data = result.structuredContent as {
      applied: boolean;
      result: { flowId: string; mode: string; authUrl: string };
    };
    const flow = await openFlowStore(harness.core.paths.stateDir, () => new Date(), HANDOFFS).peek(data.result.flowId);
    if (flow?.listenerPid) strays.push(flow.listenerPid);

    assert.equal(data.applied, true, 'a renewal asked for an approval');
    assert.equal(data.result.mode, 'send');
    assert.equal(flow?.clientSecretRef, 'slack/client-secret/A0SECRET1', 'the renewal does not use its client secret');
    const url = new URL(data.result.authUrl);
    assert.equal(url.searchParams.has('code_challenge'), false, 'a client-secret sign-in carried a PKCE parameter');
    assert.deepEqual(url.searchParams.get('scope')?.split(','), [
      'chat:write',
      'chat:write.customize',
      'chat:write.public',
      'reactions:write',
    ]);
    assert.ok(url.searchParams.get('user_scope')?.split(',').includes(EMAIL_SCOPE));
  } finally {
    await Promise.all([client.close(), server.close()]);
  }
});

test('the no-emails hint names the workspace’s own mode, so the manifest it points at is that app’s, PKCE as it is', () => {
  const view: WorkspaceView = {
    alias: 'acme',
    accountId: 'acc_0000000000000000',
    workspaceId: 'T0001',
    workspaceName: 'Acme',
    userId: 'U0001',
    mode: 'send',
    grantedScopes: withoutEmails('send'),
    emails: false,
    emailsReason: 'APP_NOT_UPDATED',
    appId: 'A0SECRET1',
    createdAt: '2026-11-20T12:00:00.000Z',
  };
  const text = renderConnected(view, true, false, HANDOFFS);
  // `manifest --workspace` and `app update` build the manifest for this workspace's app: PKCE off for one that signs
  // in with its client secret (manifest-setup.test.ts and app.test.ts pin both), on for the others.
  assert.ok(
    text.includes(slackInline(TEST_PATHS, ['manifest', '--workspace', 'acme', '--mode', 'send'], 'darwin')),
    text,
  );
  assert.ok(text.includes(slackInline(TEST_PATHS, ['app', 'update', 'acme', '--mode', 'send'], 'darwin')), text);
  assert.doesNotMatch(text, /manifest --mode send --port|--with-client-secret/);
});
