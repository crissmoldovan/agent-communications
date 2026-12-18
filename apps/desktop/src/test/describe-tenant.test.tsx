/*
 * Describe it held to a workspace (design 2026-11-06-workspaces WS13, §5.2): the app names the workspace on every turn, so a
 * Mac with accounts in two gets a draft and not USAGE; it offers what is enabled there, the workspace's job first; and it
 * looks only in that workspace's accounts. New workflow asks which workspace in All, which acts on nothing. No model is
 * asked: the streaming call is held by the test.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Call } from '../ipc.ts';
import { ADOPT_ANSWERED_KEY, EVENTS_ADOPT_ANSWERED_KEY } from '../screens/tenant/AdoptSheet.tsx';
import { WORKSPACE_COPY } from '../screens/tenant/WorkspacePage.tsx';
import { ALREADY_COPY, START_COPY } from '../screens/workflows/conversation/copy.ts';
import { forgetConversations } from '../screens/workflows/conversation/use-conversation.ts';
import { DESCRIBE_COPY } from '../screens/workflows/Describe.tsx';
import { NEW_WORKFLOW_COPY } from '../screens/workflows/NewWorkflow.tsx';
import { TENANT_VIEW_KEY } from '../tenants.ts';
import { holdStreams } from './describe-stream.ts';
import { EXAMPLE_INSTALLATION, type Fixture } from './fake-bridge.ts';
import { renderApp } from './render.tsx';
import {
  DESIGNER_SLOW,
  openDesigner,
  openDrafts,
  openLookups,
  polyfillCanvas,
  REMINDERS,
  workflowService,
} from './workflow-bridge.ts';

beforeAll(polyfillCanvas);
beforeEach(() => {
  forgetConversations();
  localStorage.removeItem(TENANT_VIEW_KEY);
  localStorage.setItem(ADOPT_ANSWERED_KEY, 'yes');
  localStorage.setItem(EVENTS_ADOPT_ANSWERED_KEY, 'yes');
});

const TENANTS = [
  {
    word: 'acme',
    label: 'Acme',
    implied: false,
    hasProfile: false,
    accounts: [
      { name: 'acme/slack', id: 'acme/slack', platform: 'slack' },
      { name: 'acme/gmail', id: 'ibx_ACME', platform: 'gmail' },
    ],
    jobs: { describe: 'claude' },
  },
  {
    word: 'northwind',
    label: 'northwind',
    implied: true,
    hasProfile: false,
    accounts: [{ name: 'northwind/gmail', id: 'ibx_NORTHWIND', platform: 'gmail' }],
    jobs: {},
  },
];

const AI = {
  accounts: [
    { id: 'claude', kind: 'subscription', hasCredential: null, in: ['acme'] },
    { id: 'openrouter', kind: 'key', hasCredential: true, in: ['northwind'] },
    { id: 'anthropic', kind: 'key', hasCredential: true, in: [] },
  ],
};

function service(fixtures: Partial<Record<Call['kind'], Fixture>> = {}) {
  const fake = workflowService(undefined, {
    tenantsList: TENANTS,
    eventsAiList: AI,
    tenantAdopt: { dryRun: true, records: [], stamps: [], disagreements: [], next: null },
    eventsTenantAdopt: { dryRun: true, aiAccounts: [], offers: [], jobs: [], linear: null },
    ...fixtures,
  });
  fake.bridge.installation = async () => ({ ...EXAMPLE_INSTALLATION, version: '0.37.0' });
  return fake;
}

const WORDS = 'When a reminder comes in, wait an hour and then tell me to look at it again.';

describe('Describe it in a workspace', () => {
  it('on a Mac with accounts in two workspaces, a turn names its draft’s, from All', DESIGNER_SLOW, async () => {
    const fake = service();
    const streams = holdStreams(fake.bridge);
    renderApp(fake.bridge, { screen: 'workflows' });
    const editor = await openDesigner(String(REMINDERS.ruleId));
    fireEvent.click(within(editor).getByRole('button', { name: DESCRIBE_COPY.open }));
    const panel = await within(editor).findByRole('region', { name: DESCRIBE_COPY.title });
    fireEvent.change(within(panel).getByRole('textbox', { name: /message/iu }), { target: { value: WORDS } });
    fireEvent.click(within(panel).getByRole('button', { name: /send/iu }));
    const turn = await streams.turn(1);
    expect(turn.call).toMatchObject({ kind: 'eventsWorkflowDescribe', tenant: 'acme' });
  });

  it('New workflow asks which workspace in All, and offers what is enabled there', DESIGNER_SLOW, async () => {
    const fake = service();
    const streams = holdStreams(fake.bridge);
    renderApp(fake.bridge, { screen: 'workflows' });
    fireEvent.click(await screen.findByRole('button', { name: NEW_WORKFLOW_COPY.newWorkflow }, DESIGNER_SLOW));
    const dialog = await screen.findByRole('dialog', { name: NEW_WORKFLOW_COPY.whichWorkspace }, DESIGNER_SLOW);
    const go = within(dialog).getByRole('button', { name: NEW_WORKFLOW_COPY.go }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: 'northwind' }));
    await waitFor(() => expect(go.disabled).toBe(false));
    fireEvent.click(go);
    const editor = await screen.findByRole('region', { name: 'New workflow' }, DESIGNER_SLOW);
    // Only OpenRouter is enabled in northwind, and it is chosen: the line says it; it is chosen in the workspace (S2).
    await waitFor(
      () =>
        expect(editor.querySelector('[data-slot="drafts-button"]')?.textContent).toBe(
          DESCRIBE_COPY.providerNames.openrouter,
        ),
      DESIGNER_SLOW,
    );
    expect(within(editor).queryByRole('group', { name: DESCRIBE_COPY.who })).toBeNull();
    fireEvent.change(within(editor).getByRole('textbox', { name: 'What should happen' }), { target: { value: WORDS } });
    await waitFor(() =>
      expect((within(editor).getByRole('button', { name: 'Start' }) as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(within(editor).getByRole('button', { name: 'Start' }));
    const turn = await streams.turn(1);
    expect(turn.call).toMatchObject({ provider: 'openrouter', tenant: 'northwind' });
  });

  it('in a workspace it asks nothing, takes its job, and looks only in its accounts', DESIGNER_SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    const fake = service();
    const streams = holdStreams(fake.bridge);
    renderApp(fake.bridge, { screen: 'workflows' });
    fireEvent.click(await screen.findByRole('button', { name: NEW_WORKFLOW_COPY.newWorkflow }, DESIGNER_SLOW));
    const editor = await screen.findByRole('region', { name: 'New workflow' }, DESIGNER_SLOW);
    expect(screen.queryByRole('dialog', { name: NEW_WORKFLOW_COPY.whichWorkspace })).toBeNull();
    fireEvent.change(await within(editor).findByRole('textbox', { name: 'What should happen' }, DESIGNER_SLOW), {
      target: { value: WORDS },
    });
    await waitFor(
      () =>
        expect(editor.querySelector('[data-slot="drafts-button"]')?.textContent).toBe(
          DESCRIBE_COPY.providerNames['claude-cli'],
        ),
      DESIGNER_SLOW,
    );
    // In a workspace, what drafts it is changed in the workspace's AI part, linked from its popover; not chosen here.
    const drafts = await openDrafts(editor);
    expect(within(drafts).getByRole('link', { name: /^Change in .* settings ›$/u })).toBeTruthy();
    expect(within(drafts).queryByRole('group', { name: DESCRIBE_COPY.who })).toBeNull();
    fireEvent.keyDown(drafts, { key: 'Escape' });
    expect(within(editor).queryByRole('group', { name: DESCRIBE_COPY.who })).toBeNull();
    fireEvent.click(within(editor).getByRole('button', { name: 'Start' }));
    // Acme already has a workflow in these words (REMINDERS): Start shows it first, and Build a new one goes on.
    await waitFor(() => expect(editor.querySelector('[data-slot="describe-peek"]')).not.toBeNull(), DESIGNER_SLOW);
    fireEvent.click(within(editor).getByRole('button', { name: ALREADY_COPY.different }));
    const turn = await streams.turn(1);
    expect(turn.call).toMatchObject({ provider: 'claude-cli', tenant: 'acme' });
    const lookups = (turn.request as unknown as { lookups?: { accounts: string[] } }).lookups?.accounts ?? [];
    expect(lookups.some((alias) => alias.startsWith('northwind/'))).toBe(false);
  });

  it('in a workspace, it offers only that workspace’s accounts to look things up in', DESIGNER_SLOW, async () => {
    // The app lists a Gmail inbox in each workspace and Acme's Slack (made-up accounts).
    const accounts = (call: Call) => {
      if (call.kind !== 'accounts') return [];
      if (call.product === 'gmail')
        return [
          { alias: 'acme/gmail', id: 'ibx_ACME', email: 'jo@acme.example' },
          { alias: 'northwind/gmail', id: 'ibx_NORTHWIND', email: 'jo@northwind.example' },
        ];
      if (call.product === 'slack') return [{ alias: 'acme/slack', accountId: 'acme/slack', workspaceId: 'T0ACME' }];
      return { accounts: [] };
    };
    const offered = async () => {
      const fake = service({ accounts });
      const rendered = renderApp(fake.bridge, { screen: 'workflows' });
      fireEvent.click(await screen.findByRole('button', { name: NEW_WORKFLOW_COPY.newWorkflow }, DESIGNER_SLOW));
      const editor = await screen.findByRole('region', { name: 'New workflow' }, DESIGNER_SLOW);
      const group = await within(await openLookups(editor)).findByRole(
        'group',
        { name: START_COPY.lookIn },
        DESIGNER_SLOW,
      );
      const each = () =>
        [...group.querySelectorAll<HTMLElement>('[data-account]')].map((toggle) => toggle.dataset.account).sort();
      // Once every list is read: Acme's two, at least.
      await waitFor(() => expect(each()).toEqual(expect.arrayContaining(['acme/gmail', 'acme/slack'])), DESIGNER_SLOW);
      const found = each();
      rendered.unmount();
      return found;
    };
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    // Screen audit 2026-11-16: inside Acme it offered acme/gmail · northwind/gmail · acme/slack.
    expect(await offered()).toEqual(['acme/gmail', 'acme/slack']);
  });

  it('with nothing enabled here it says so, and Start waits', DESIGNER_SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    const fake = service({
      eventsAiList: { accounts: [{ id: 'claude', kind: 'subscription', hasCredential: null, in: [] }] },
    });
    renderApp(fake.bridge, { screen: 'workflows' });
    fireEvent.click(await screen.findByRole('button', { name: NEW_WORKFLOW_COPY.newWorkflow }, DESIGNER_SLOW));
    const editor = await screen.findByRole('region', { name: 'New workflow' }, DESIGNER_SLOW);
    await waitFor(() => {
      if (editor.querySelector('[data-slot="nothing-available"]') === null) throw new Error('not yet');
    }, DESIGNER_SLOW);
    fireEvent.change(within(editor).getByRole('textbox', { name: 'What should happen' }), { target: { value: WORDS } });
    expect((within(editor).getByRole('button', { name: 'Start' }) as HTMLButtonElement).disabled).toBe(true);
    // Nothing to choose from: no Who drafts it.
    expect(within(editor).queryByRole('group', { name: DESCRIBE_COPY.who })).toBeNull();
    // Who drafts is chosen in the workspace's AI part (N14): its link opens it, in this workspace.
    const none = editor.querySelector('[data-slot="nothing-available"]') as HTMLElement;
    fireEvent.click(within(none).getByRole('link', { name: START_COPY.chooseOne }));
    await screen.findByRole('heading', { level: 1, name: 'Acme' }, DESIGNER_SLOW);
    expect(await screen.findByRole('region', { name: WORKSPACE_COPY.ai }, DESIGNER_SLOW)).toBeTruthy();
  });

  it('from All, its link opens the AI part of the workspace the draft is for', DESIGNER_SLOW, async () => {
    const fake = service({
      eventsAiList: { accounts: [{ id: 'claude', kind: 'subscription', hasCredential: null, in: ['acme'] }] },
    });
    renderApp(fake.bridge, { screen: 'workflows' });
    fireEvent.click(await screen.findByRole('button', { name: NEW_WORKFLOW_COPY.newWorkflow }, DESIGNER_SLOW));
    const dialog = await screen.findByRole('dialog', { name: NEW_WORKFLOW_COPY.whichWorkspace }, DESIGNER_SLOW);
    fireEvent.click(within(dialog).getByRole('button', { name: 'northwind' }));
    fireEvent.click(within(dialog).getByRole('button', { name: NEW_WORKFLOW_COPY.go }));
    const editor = await screen.findByRole('region', { name: 'New workflow' }, DESIGNER_SLOW);
    const none = await waitFor(() => {
      const found = editor.querySelector<HTMLElement>('[data-slot="nothing-available"]');
      if (found === null) throw new Error('not yet');
      return found;
    }, DESIGNER_SLOW);
    fireEvent.click(within(none).getByRole('link', { name: START_COPY.chooseOne }));
    await screen.findByRole('heading', { level: 1, name: 'northwind' }, DESIGNER_SLOW);
    expect(localStorage.getItem(TENANT_VIEW_KEY)).toBe('northwind');
    expect(await screen.findByRole('region', { name: WORKSPACE_COPY.ai }, DESIGNER_SLOW)).toBeTruthy();
  });
});
