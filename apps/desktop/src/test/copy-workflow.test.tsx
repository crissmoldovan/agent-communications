/*
 * A workflow copied to another workspace (design 2026-11-06-workspaces WS23): a draft in the editor, unsaved, with only that
 * workspace's accounts offered. Nothing is stored until Save, which needs one of them. There is no Move, and no copy command.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeAll, describe, expect, it } from 'vitest';
import { EDITOR_COPY } from '../rule-editor/copy.ts';
import { RULE_COPY } from '../screens/events/RuleDetail.tsx';
import {
  COPY_WORKFLOW_COPY,
  CopyWorkflow,
  leftOutWords,
  workspaceOfAccounts,
} from '../screens/tenant/CopyWorkflow.tsx';
import { WORKFLOW_MENU_COPY } from '../screens/workflows/WorkflowMenu.tsx';
import { TENANT_VIEW_KEY, type TenantViewV1 } from '../tenants.ts';
import { draftCopyForTenant } from '../workflows/flow.ts';
import { EXAMPLE_INSTALLATION } from './fake-bridge.ts';
import { renderApp } from './render.tsx';
import { DESIGNER_SLOW, polyfillCanvas, REMINDERS, workflowService } from './workflow-bridge.ts';

beforeAll(polyfillCanvas);

const ACME = { name: 'acme/gmail', id: 'ibx_ACME', platform: 'gmail' };
const NORTHWIND = { name: 'northwind/gmail', id: 'ibx_NORTHWIND', platform: 'gmail' };
const TENANTS = [
  { word: 'acme', label: 'Acme', implied: false, hasProfile: false, accounts: [ACME], jobs: {} },
  { word: 'northwind', label: 'Northwind', implied: false, hasProfile: false, accounts: [NORTHWIND], jobs: {} },
  { word: 'personal', label: 'Personal', implied: true, hasProfile: false, accounts: [], jobs: {} },
];

describe('copy to another workspace', () => {
  it('the flow function is the library’s own', () => {
    const copy = draftCopyForTenant({ ruleId: 'a', source: { channel: 'gmail', accountIds: ['x'] } } as never, 'b');
    expect(copy.ruleId).toBe('b');
    expect((copy.source as { accountIds: string[] }).accountIds).toEqual([]);
  });

  it('a workflow’s workspace is its accounts’, and none when they span two', () => {
    expect(workspaceOfAccounts(TENANTS, [ACME.id])?.word).toBe('acme');
    expect(workspaceOfAccounts(TENANTS, [ACME.id, NORTHWIND.id])).toBeNull();
    expect(workspaceOfAccounts(TENANTS, [])).toBeNull();
    expect(workspaceOfAccounts(TENANTS, ['ibx_UNKNOWN'])).toBeNull();
  });

  it('what a copy left out is said by its kind and where it was, never the id', () => {
    expect(
      leftOutWords(
        [
          { at: '/condition/value', kind: 'slack-conversation' },
          { at: '/mapping/to', kind: 'slack-person' },
          { at: '/flow/steps/ask~1x/when/value', kind: 'account' },
          { at: '/condition/all/0/value', kind: 'slack-conversation' },
        ],
        (stepId) => (stepId === 'ask/x' ? 'Ask a judge' : stepId),
      ),
    ).toBe(
      COPY_WORKFLOW_COPY.leftOutList(
        'a Slack conversation in which messages it takes, a Slack person in what it keeps and an account in Ask a judge',
      ),
    );
    expect(leftOutWords([], (stepId) => stepId)).toBeNull();
  });

  it('the draft says what was left out for the person to fill in', DESIGNER_SLOW, async () => {
    const watched = {
      ...REMINDERS,
      ruleId: 'watched',
      condition: { path: '/conversation', op: 'equals', value: 'C0123ABCDE' },
    };
    const service = workflowService([watched], { tenantsList: TENANTS });
    Object.assign(service.bridge, { installation: async () => ({ ...EXAMPLE_INSTALLATION, version: '0.37.0' }) });
    renderApp(service.bridge, { screen: 'workflows' });
    fireEvent.click(await screen.findByRole('button', { name: WORKFLOW_MENU_COPY.more('watched') }));
    fireEvent.click(await screen.findByRole('menuitem', { name: COPY_WORKFLOW_COPY.menu }));
    const dialog = await screen.findByRole('dialog', { name: COPY_WORKFLOW_COPY.title('watched') });
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Northwind' }));
    fireEvent.click(within(dialog).getByRole('button', { name: COPY_WORKFLOW_COPY.action('Northwind') }));
    const editor = await screen.findByRole('region', { name: /New workflow/u }, { timeout: 15_000 });
    const said = await waitFor(() => {
      const found = editor.querySelector<HTMLElement>('[data-slot="copy-left-out"]');
      if (found === null) throw new Error('not said yet');
      return found;
    });
    expect(said.textContent).toBe(COPY_WORKFLOW_COPY.leftOutList('a Slack conversation in which messages it takes'));
    expect(editor.textContent).not.toContain('C0123ABCDE');
  });

  it('with one other workspace there is nothing to choose: the button names it (N14)', () => {
    const [acme, northwind] = TENANTS as unknown as [TenantViewV1, TenantViewV1];
    render(
      <CopyWorkflow source="watched" from={acme} tenants={[acme, northwind]} onClose={() => {}} onDraft={() => {}} />,
    );
    const dialog = screen.getByRole('dialog', { name: COPY_WORKFLOW_COPY.title('watched') });
    expect(within(dialog).queryByRole('radiogroup')).toBeNull();
    expect(within(dialog).getByRole('button', { name: COPY_WORKFLOW_COPY.action(northwind.label) })).toBeTruthy();
  });

  it('there is no workflow move, and no workflow copy command', () => {
    const capabilities = JSON.parse(readFileSync(join(process.cwd(), '../../capabilities.json'), 'utf8')) as {
      capabilities: { id: string; cli: string | null }[];
    };
    const named = capabilities.capabilities.map(({ cli }) => cli ?? '');
    expect(named).toContain('workflow check');
    expect(named.filter((cli) => /^workflow (copy|move)/u.test(cli))).toEqual([]);
  });

  it(
    'the menu says Copy to another workspace…, and no Move; the draft stores nothing, and Save needs an account of the workspace',
    DESIGNER_SLOW,
    async () => {
      const service = workflowService(undefined, { tenantsList: TENANTS });
      Object.assign(service.bridge, { installation: async () => ({ ...EXAMPLE_INSTALLATION, version: '0.37.0' }) });
      renderApp(service.bridge, { screen: 'workflows' });
      fireEvent.click(await screen.findByRole('button', { name: WORKFLOW_MENU_COPY.more('reminders') }));
      const item = await screen.findByRole('menuitem', { name: COPY_WORKFLOW_COPY.menu });
      expect(screen.queryByRole('menuitem', { name: /Move/u })).toBeNull();
      fireEvent.click(item);
      const dialog = await screen.findByRole('dialog', { name: COPY_WORKFLOW_COPY.title('reminders') });
      fireEvent.click(within(dialog).getByRole('radio', { name: 'Northwind' }));
      fireEvent.click(within(dialog).getByRole('button', { name: COPY_WORKFLOW_COPY.action('Northwind') }));
      const editor = await screen.findByRole('region', { name: /New workflow/u }, { timeout: 15_000 });
      // On the editor's one quiet line (board `designer.html`), after its version.
      await waitFor(() =>
        expect(editor.querySelector('[data-slot="editor-version"]')?.textContent).toContain(
          COPY_WORKFLOW_COPY.draftFor('Northwind'),
        ),
      );
      await within(editor).findByText(COPY_WORKFLOW_COPY.needsAccount('Northwind'));
      for (const kind of ['eventsRuleCreate', 'eventsRuleUpdate', 'eventsTargetAdd', 'eventsTargetUpdate'] as const)
        expect(service.calls(kind), kind).toEqual([]);
      await waitFor(() =>
        expect((within(editor).getByRole('button', { name: 'Save draft' }) as HTMLButtonElement).disabled).toBe(true),
      );
    },
  );

  it('only that workspace’s accounts are offered, and the draft names none of the first’s', DESIGNER_SLOW, async () => {
    const IN_NORTHWIND = { name: 'example/gmail', id: 'in_01EXAMPLE0000000000000000', platform: 'gmail' };
    const tenants = TENANTS.map((each) => (each.word === 'northwind' ? { ...each, accounts: [IN_NORTHWIND] } : each));
    const service = workflowService(undefined, { tenantsList: tenants });
    Object.assign(service.bridge, { installation: async () => ({ ...EXAMPLE_INSTALLATION, version: '0.37.0' }) });
    renderApp(service.bridge, { screen: 'workflows' });
    fireEvent.click(await screen.findByRole('button', { name: WORKFLOW_MENU_COPY.more('reminders') }));
    fireEvent.click(await screen.findByRole('menuitem', { name: COPY_WORKFLOW_COPY.menu }));
    const dialog = await screen.findByRole('dialog', { name: COPY_WORKFLOW_COPY.title('reminders') });
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Northwind' }));
    fireEvent.click(within(dialog).getByRole('button', { name: COPY_WORKFLOW_COPY.action('Northwind') }));
    const editor = await screen.findByRole('region', { name: /New workflow/u }, { timeout: 15_000 });
    const gate = await waitFor(() => {
      const found = editor.querySelector<HTMLElement>('[data-gate="trigger"]');
      if (found === null) throw new Error('the trigger is not drawn yet');
      return found;
    }, DESIGNER_SLOW);
    fireEvent.click(gate.closest('.react-flow__node') ?? gate);
    const settings = await waitFor(() => {
      const found = editor.querySelector<HTMLElement>('[data-settings="gate:trigger"]');
      if (found === null) throw new Error('its settings are not open');
      return found;
    });
    fireEvent.click(within(settings).getByRole('combobox', { name: EDITOR_COPY.account }));
    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual(['example/gmail']);
    fireEvent.click(options[0] as HTMLElement);
    await waitFor(() => expect(within(editor).queryByText(COPY_WORKFLOW_COPY.needsAccount('Northwind'))).toBeNull());
  });
});

describe('a workflow’s page names its workspace once', () => {
  const inAcme = {
    ...REMINDERS,
    ruleId: 'acme-mail',
    source: { ...(REMINDERS.source as object), accountIds: [ACME.id] },
  };

  async function openPage(view: string | null): Promise<HTMLElement> {
    if (view === null) localStorage.removeItem(TENANT_VIEW_KEY);
    else localStorage.setItem(TENANT_VIEW_KEY, view);
    const service = workflowService([inAcme], { tenantsList: TENANTS });
    Object.assign(service.bridge, { installation: async () => ({ ...EXAMPLE_INSTALLATION, version: '0.37.0' }) });
    renderApp(service.bridge, { screen: 'workflows' });
    fireEvent.click(
      await waitFor(() => {
        const found = document.querySelector<HTMLElement>('[data-rule="acme-mail"]');
        if (found === null) throw new Error('no card yet');
        return found;
      }, DESIGNER_SLOW),
    );
    return screen.findByRole('region', { name: 'Workflow acme-mail' }, DESIGNER_SLOW);
  }

  it('in All, among several workspaces, under its parts', DESIGNER_SLOW, async () => {
    await openPage(null);
    // Its header's quiet line names the workspace, whether its parts are a rail or tabs (the owner, 2026-11-14).
    const page = await screen.findByRole('region', { name: 'Workflow acme-mail' }, DESIGNER_SLOW);
    await waitFor(
      () => expect(page.querySelector('[data-slot="detail-header"]')?.textContent).toContain('In Acme'),
      DESIGNER_SLOW,
    );
    localStorage.removeItem(TENANT_VIEW_KEY);
  });

  it('in its own workspace not at all: the switcher says it', DESIGNER_SLOW, async () => {
    await openPage('acme');
    const page = await screen.findByRole('tablist', { name: RULE_COPY.partsLabel }, DESIGNER_SLOW);
    await within(page).findByRole('tab', { name: /^Versions/u }, DESIGNER_SLOW);
    expect(document.querySelector('[data-slot="detail-header"]')?.textContent).not.toContain('In Acme');
    localStorage.removeItem(TENANT_VIEW_KEY);
  });
});
