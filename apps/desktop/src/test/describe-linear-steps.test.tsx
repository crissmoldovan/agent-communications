/*
 * The Linear steps' settings, palette and canvas (design 2026-11-22-describe-linear §6, §8, §12; plan Track A3; board
 * `workflows-describe-linear.html`, states team, issue, later, change, stale). The workflow is made up (Acme Studio, ACME,
 * CLI, Sam; every id is nobody's), every Linear read is a fake's, and nothing reaches Linear.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BridgeProvider } from '../bridge-context.tsx';
import { AppDataProvider } from '../data.tsx';
import { readLinearTeam } from '../integrations.ts';
import type { Call, CliResult } from '../ipc.ts';
import { canonical, type JsonObject } from '../rule-editor/model.ts';
import { linearView, setLinear } from '../rule-editor/targets.ts';
import type { VisualContext } from '../screens/events/RuleVisual.tsx';
import { TenantProvider } from '../screens/tenant/TenantProvider.tsx';
import { LINEAR_PREVIEW_COPY } from '../screens/workflows/LinearPreview.tsx';
import { changeStateItems } from '../screens/workflows/LinearStep.tsx';
import { type SettingsContext, SettingsPanel } from '../screens/workflows/StepSettings.tsx';
import { TENANT_VIEW_KEY } from '../tenants.ts';
import { toGraph } from '../workflows/canvas.ts';
import { designerChecks, problemsByStep } from '../workflows/checks.ts';
import type { WorkflowCaseInputV1 } from '../workflows/conversation-types.ts';
import { SETTINGS_COPY } from '../workflows/copy.ts';
import { type LinearReads, linearReadKey } from '../workflows/linear-gone.ts';
import { dropItem, PALETTE_GROUPS } from '../workflows/palette.ts';
import { createFakeBridge, EXAMPLE_INSTALLATION, type FakeBridge, ok } from './fake-bridge.ts';
import flow from './fixtures/describe-linear-flow.json';
import { renderApp } from './render.tsx';
import { DESIGNER_SLOW, polyfillCanvas, select, workflowService } from './workflow-bridge.ts';

beforeAll(polyfillCanvas);

const L = SETTINGS_COPY.linear;
const SLOW = { timeout: 60_000 };
const FIND = { timeout: 25_000 };
const DOCUMENT = flow as unknown as JsonObject;

const ORG_ACME = '8f14e45f-ceea-4f0e-9d2b-3b1c0d9a7e21';
const ORG_CLIENT = '9a25f56a-dfeb-4b1f-8e3e-4c2d0eaf8b32';
const ACME = { id: '0b6a6f0e-8a8e-4c55-9d7c-6a1c0f8b8c11', key: 'ACME', name: 'Acme Studio' };
const WEB = { id: '0b6a6f0e-8a8e-4c55-9d7c-6a1c0f8b8c12', key: 'WEB', name: 'Website' };
const CLI = { id: '1c7b7f1f-9b9f-4d66-8e8d-7b2d1f9c9d22', key: 'CLI', name: 'Client requests' };
/** A second team keyed ACME, in the other Linear workspace: two outcomes, acme and acme-2. */
const ACME_TOO = { id: '1c7b7f1f-9b9f-4d66-8e8d-7b2d1f9c9d33', key: 'ACME', name: 'Client ACME' };

const ACME_LINEAR = {
  id: 'lnc_acmeACMEacmeACME',
  name: 'Acme Linear',
  tenant: 'acme',
  organization: 'Acme',
  organizationId: ORG_ACME,
  organizationUrlKey: 'acme',
  teams: [ACME, WEB],
};
const CLIENT_LINEAR = {
  id: 'lnc_clientCLIclientC',
  name: 'Client Linear',
  tenant: 'acme',
  organization: 'Client',
  organizationId: ORG_CLIENT,
  organizationUrlKey: 'client',
  teams: [CLI, ACME_TOO],
};

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
// The fixture's own ids for what ACME's issue names.
const WEBSITE = '5d2c7e1a-3b4f-4c5d-9e6f-7a8b9c0d1e2f';
const TRIAGE = '7e3a9b4c-5d6e-4f7a-9b8c-9c0d1e2f3a4b';
const BUG = '3e1f8a52-7c1d-4a8e-9f00-2b6c1d4e5f60';
const SAM = '4d3c2b1a-0f9e-4d8c-8b7a-6a5f4e3d2c1b';

/** ACME as Linear has it now; `stale` leaves out the issue's status (Triage) and its label (Bug). */
function acmeRead(stale = false) {
  return {
    integration: 'linear',
    connected: true,
    workspace: 'Acme',
    teams: [ACME, WEB],
    projects: [
      { id: WEBSITE, name: 'Website', state: 'started' },
      { id: uuid(11), name: 'Billing', state: 'planned' },
    ],
    states: [
      ...(stale ? [] : [{ id: TRIAGE, name: 'Triage', type: 'triage', position: 0 }]),
      { id: uuid(21), name: 'Backlog', type: 'backlog', position: 1 },
      { id: uuid(22), name: 'Todo', type: 'unstarted', position: 2 },
      { id: uuid(24), name: 'In Review', type: 'started', position: 4 },
      { id: uuid(23), name: 'In Progress', type: 'started', position: 3 },
      { id: uuid(25), name: 'Done', type: 'completed', position: 5 },
      { id: uuid(26), name: 'Canceled', type: 'canceled', position: 6 },
      { id: uuid(27), name: 'Duplicate', type: 'canceled', position: 7 },
    ],
    labels: [...(stale ? [] : [{ id: BUG, name: 'Bug' }]), { id: uuid(31), name: 'Client' }],
    members: [
      { id: SAM, name: 'Sam', active: true },
      { id: uuid(41), name: 'Noor', active: true },
      { id: uuid(42), name: 'Gone', active: false },
    ],
  };
}

const TENANTS = [
  {
    word: 'acme',
    label: 'Acme Studio',
    implied: false,
    hasProfile: false,
    accounts: [{ name: 'acme/slack', id: 'acme/slack', platform: 'slack' }],
    jobs: {},
  },
];

function service(read = acmeRead()): FakeBridge {
  const bridge = createFakeBridge({ installation: async () => ({ ...EXAMPLE_INSTALLATION, version: '0.37.0' }) }, {
    version: '0.37.0',
    tenantsList: TENANTS,
    accounts: [],
    eventsAiList: { accounts: [] },
    judgeRoutes: { routes: [] },
    eventsLinearList: { connections: [ACME_LINEAR, CLIENT_LINEAR] },
  } as Parameters<typeof createFakeBridge>[1]);
  const { cli } = bridge;
  bridge.cli = async (call: Call): Promise<CliResult> => {
    if (call.kind !== 'integrationShow') return cli(call);
    bridge.calls.push({ command: 'cli', args: call });
    return ok(call.team === ACME.id ? read : { ...read, states: [], labels: [], projects: [], members: [] });
  };
  return bridge;
}

function context(examples: readonly WorkflowCaseInputV1[] = []): SettingsContext {
  const none = () => undefined;
  const visual = {
    names: new Map(),
    judges: [],
    onChooseJudge: none,
    judgeReading: false,
    judgeProblem: null,
    linear: null,
    takenTargetIds: new Set<string>(),
    onEditAsText: none,
    onIntegrations: null,
  } as unknown as VisualContext;
  return {
    names: new Map(),
    judges: [],
    readJudge: async () => null,
    linear: null,
    tenant: 'acme',
    webhooks: [],
    visual,
    onEditAsText: none,
    examples,
  };
}

/** A step's settings alone, on a document each change is kept in: what it last wrote is `latest()`. */
function settings(
  selected: string,
  document = DOCUMENT,
  bridge = service(),
  examples: readonly WorkflowCaseInputV1[] = [],
) {
  const written: JsonObject[] = [];
  function Harness() {
    const [doc, setDoc] = useState(document);
    return (
      <SettingsPanel
        document={doc}
        selected={selected}
        problems={designerChecks(doc)}
        onChange={(next) => {
          written.push(next);
          setDoc(next);
        }}
        onSelect={() => undefined}
        context={context(examples)}
      />
    );
  }
  localStorage.setItem(TENANT_VIEW_KEY, 'acme');
  render(
    <BridgeProvider bridge={bridge}>
      <AppDataProvider>
        <TenantProvider>
          <Harness />
        </TenantProvider>
      </AppDataProvider>
    </BridgeProvider>,
  );
  const root = () => document_.querySelector<HTMLElement>(`[data-settings="${selected}"]`) as HTMLElement;
  return { bridge, written, latest: () => written.at(-1) as JsonObject, root };
}
const document_ = globalThis.document;

const stepOf = (doc: JsonObject, id: string) =>
  (doc.flow as { steps: Record<string, JsonObject> }).steps[id] as JsonObject;
const targetNamed = (doc: JsonObject, id: string) =>
  (doc.targets as JsonObject[]).find((each) => each.targetId === id) as JsonObject;

/** Chooses `option` in the select named `name`, as a pointer does. */
async function choose(name: string | RegExp, option: string | RegExp): Promise<void> {
  fireEvent.click(await screen.findByRole('combobox', { name }, FIND));
  const item = await screen.findByRole('option', { name: option }, FIND);
  fireEvent.pointerMove(item);
  fireEvent.mouseMove(item);
  fireEvent.click(item);
  await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
}

/** The options a select offers, by their words, then closed again. */
async function optionsOf(name: string): Promise<{ name: string; disabled: boolean }[]> {
  fireEvent.click(await screen.findByRole('combobox', { name }, FIND));
  const list = await screen.findByRole('listbox', {}, FIND);
  const options = within(list)
    .getAllByRole('option')
    .map((option) => ({
      name: option.textContent ?? '',
      disabled: option.getAttribute('aria-disabled') === 'true' || option.hasAttribute('data-disabled'),
    }));
  fireEvent.keyDown(list, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
  return options;
}

const slot = (name: string, root: ParentNode = document_) =>
  waitFor(() => {
    const found = root.querySelector<HTMLElement>(`[data-slot="${name}"]`);
    if (found === null) throw new Error(`no ${name} yet`);
    return found;
  }, FIND);

beforeEach(() => localStorage.removeItem(TENANT_VIEW_KEY));

describe('the palette and the canvas (§6, §12)', () => {
  it('under Linear, Which team? and Find the thread’s issue join the four', () => {
    const linear = PALETTE_GROUPS.find((group) => group.name === 'Linear')?.items.map((each) => each.label);
    expect(linear).toEqual([
      'Which team?',
      'Create an issue',
      'Find the thread’s issue',
      'Update the issue',
      'Comment on the issue',
      'Close the issue',
    ]);
  });

  it('a dropped Which team? looks at what the workflow keeps; a dropped find looks where its issues are made', () => {
    const team = dropItem(DOCUMENT, 'team', { takenTargetIds: new Set(), webhooks: [] });
    const made = team === null ? null : stepOf(team.document, team.stepId);
    expect(made).toMatchObject({ kind: 'team', candidates: [], inputs: ['/author/name', '/text'], next: {} });
    expect((made === null ? null : (made.judge as JsonObject))?.inputs).toEqual(['/author/name', '/text']);
    const find = dropItem(DOCUMENT, 'find-issue', { takenTargetIds: new Set(), webhooks: [] });
    const found = find === null ? null : stepOf(find.document, find.stepId);
    // The last Create an issue (issue-cli): its connection and team, and the 90 days it looks back by default.
    expect(found).toMatchObject({
      kind: 'find-issue',
      in: { connection: { id: CLIENT_LINEAR.id, organization: ORG_CLIENT }, team: { id: CLI.id, key: 'CLI' } },
      withinDays: 90,
    });
  });

  it('a Which team? box has an outcome for each team, by its key, then none and unsure', () => {
    const graph = toGraph(DOCUMENT, {}, {});
    const pick = graph.nodes.find((node) => node.id === 'pick');
    if (pick === undefined) throw new Error('no box for pick');
    const handles = (pick.data as unknown as { handles: readonly { id: string; words: string }[] }).handles;
    expect(handles.map((handle) => [handle.id, handle.words])).toEqual([
      ['acme', 'ACME'],
      ['cli', 'CLI'],
      ['none', 'none'],
      ['unsure', 'unsure'],
      ['otherwise', 'otherwise'],
    ]);
    const wire = graph.edges.find((edge) => edge.id === 'pick:acme->issue-acme');
    expect(wire?.label).toBe('ACME');
  });
});

describe('what is gone from Linear (§12, board stale)', () => {
  const reads = (stale: boolean): LinearReads => {
    const read = readLinearTeam(acmeRead(stale));
    return new Map([
      [linearReadKey(ACME_LINEAR.id, ACME.id), { state: 'read' as const, read: read as NonNullable<typeof read> }],
    ]);
  };

  it('a status and a label ACME no longer has are two to fix, on its box; they keep it from approval only', () => {
    const problems = designerChecks(DOCUMENT, { linear: reads(true) }).filter((each) => each.gone === true);
    expect(problems.map((each) => [each.stepId, each.message])).toEqual([
      ['issue-acme', 'Triage is gone from ACME'],
      ['issue-acme', 'Bug is gone from ACME'],
    ]);
    expect(problemsByStep(problems).get('issue-acme')).toBe(2);
  });

  it('nothing is gone while it is not read, or when Linear still has it', () => {
    expect(designerChecks(DOCUMENT).some((each) => each.gone === true)).toBe(false);
    expect(designerChecks(DOCUMENT, { linear: reads(false) }).some((each) => each.gone === true)).toBe(false);
  });
});

describe('the straight line keeps the new slots (§8)', () => {
  it('editing a target’s title in the rule editor keeps its project, state, priority and due byte for byte', () => {
    const target = targetNamed(DOCUMENT, 'client-acme');
    const view = linearView(target);
    if (view === null) throw new Error('not a Linear target');
    const next = setLinear(target, { ...view, title: { kind: 'text', text: 'A new title' } });
    expect(next.title).toEqual({ text: 'A new title' });
    for (const slot of ['project', 'state', 'priority', 'due', 'assignee', 'connection'])
      expect(canonical(next[slot])).toBe(canonical(target[slot]));
  });
});

describe('a change’s status menu (§8.2, board change)', () => {
  it('only the started, completed and canceled statuses, grouped, in Linear’s order', () => {
    const items = changeStateItems(readLinearTeam(acmeRead()));
    expect(items.map((item) => [item.label, item.disabled === true])).toEqual([
      ['Started', true],
      ['In Progress', false],
      ['In Review', false],
      ['Completed', true],
      ['Done', false],
      ['Canceled', true],
      ['Canceled', false],
      ['Duplicate', false],
    ]);
  });
});

describe('Which team?’s settings (§6.1, board team)', () => {
  it('its teams with their about words, each its own arrow in Goes on to', SLOW, async () => {
    const { root } = settings('pick');
    const teams = await slot('team-candidates');
    await waitFor(() => expect(teams.textContent).toContain('ACME · Acme Linear'), FIND);
    expect(teams.textContent).toContain('CLI · Client Linear');
    expect(
      (within(teams).getByRole('textbox', { name: SETTINGS_COPY.team.about('ACME') }) as HTMLInputElement).value,
    ).toBe('Bugs in the website and the app');
    const rows = [...root().querySelectorAll<HTMLElement>('[data-goes-to]')].map((row) => [
      row.dataset.goesTo,
      row.querySelector('span')?.textContent,
    ]);
    expect(rows).toEqual([
      ['acme', 'ACME'],
      ['cli', 'CLI'],
      ['none', SETTINGS_COPY.team.none],
      ['unsure', SETTINGS_COPY.team.unsure],
      ['otherwise', SETTINGS_COPY.otherwiseLabel],
    ]);
  });

  it(
    'a team added gets its outcome from its key: a second ACME is acme-2; about and taking out write',
    SLOW,
    async () => {
      const { latest } = settings('pick');
      await slot('team-candidates');
      await choose(SETTINGS_COPY.team.add, 'ACME · Client Linear');
      const added = (stepOf(latest(), 'pick').candidates as JsonObject[]).at(-1);
      expect(added).toEqual({
        outcome: 'acme-2',
        connection: { id: CLIENT_LINEAR.id, organization: ORG_CLIENT },
        team: { id: ACME_TOO.id, key: 'ACME' },
        about: '',
      });
      expect(Object.keys(added ?? {})).not.toContain('name');
      fireEvent.change(screen.getAllByRole('textbox', { name: SETTINGS_COPY.team.about('ACME') })[1] as HTMLElement, {
        target: { value: 'The client’s own bugs' },
      });
      expect((stepOf(latest(), 'pick').candidates as JsonObject[]).at(-1)?.about).toBe('The client’s own bugs');
      // Taken out, its arrow goes with it.
      fireEvent.click(screen.getByRole('button', { name: SETTINGS_COPY.team.takeOut('CLI') }));
      const pick = stepOf(latest(), 'pick');
      expect((pick.candidates as JsonObject[]).map((each) => each.outcome)).toEqual(['acme', 'acme-2']);
      expect(pick.next).toEqual({ acme: 'issue-acme', otherwise: 'tell' });
    },
  );
});

describe('Find the thread’s issue’s settings (§6.2, board later)', () => {
  it('writes how far back it looks, and where', SLOW, async () => {
    const { latest } = settings('find');
    await choose(SETTINGS_COPY.findIssue.within, '7 days');
    expect(stepOf(latest(), 'find').withinDays).toBe(7);
    await choose(SETTINGS_COPY.findIssue.linear, 'CLI · Client Linear');
    expect(stepOf(latest(), 'find').in).toEqual({
      connection: { id: CLIENT_LINEAR.id, organization: ORG_CLIENT },
      team: { id: CLI.id, key: 'CLI' },
    });
  });
});

describe('Create a Linear issue, mapped from the message (§8.1, board issue)', () => {
  it('opening it reads its team; Project, Status, Due and the assignee write the pinned shapes', SLOW, async () => {
    const { bridge, latest } = settings('issue-acme');
    await waitFor(() =>
      expect(
        bridge.calls.some(
          (call) =>
            (call.args as Call)?.kind === 'integrationShow' && (call.args as { team?: string }).team === ACME.id,
        ),
      ).toBe(true),
    );
    expect((await slot('linear-project')).textContent).toContain(L.readFrom('ACME'));
    await choose(L.project, 'Billing');
    expect(targetNamed(latest(), 'client-acme').project).toEqual({ id: uuid(11), name: 'Billing' });
    await choose(L.status, 'In Review');
    expect(targetNamed(latest(), 'client-acme').state).toEqual({ id: uuid(24), name: 'In Review', type: 'started' });
    await choose(L.due, L.dueAfter(5));
    expect(targetNamed(latest(), 'client-acme').due).toEqual({ afterDays: 5 });
    await choose(L.assignee, 'Noor');
    expect(targetNamed(latest(), 'client-acme').assignee).toEqual({ id: uuid(41), name: 'Noor' });
    // Only active people are offered.
    expect((await optionsOf(L.assignee)).map((each) => each.name)).toEqual(['Me', 'Nobody', 'Sam', 'Noor']);
    await choose(L.project, L.noProject);
    expect(Object.keys(targetNamed(latest(), 'client-acme'))).not.toContain('project');
  });

  it(
    'priority: at most four rules, each a priority when a kept field says something, and otherwise',
    SLOW,
    async () => {
      const { latest, root } = settings('issue-acme');
      const rules = await slot('priority-rules');
      // The fixture's two: urgent, broken.
      expect(rules.querySelectorAll('[data-rule]')).toHaveLength(2);
      fireEvent.click(within(rules).getByRole('button', { name: L.addRule }));
      fireEvent.change(await screen.findByRole('textbox', { name: L.ruleWords(3) }, FIND), {
        target: { value: 'asap' },
      });
      await choose(L.ruleValue(3), 'High');
      const priority = targetNamed(latest(), 'client-acme').priority as JsonObject;
      expect((priority.rules as JsonObject[])[2]).toEqual({
        when: { path: '/fields/author/name', op: 'contains', value: 'asap', caseSensitive: false },
        value: 2,
      });
      fireEvent.click(within(rules).getByRole('button', { name: L.addRule }));
      const add = within(rules).getByRole('button', { name: L.addRule }) as HTMLButtonElement;
      await waitFor(() => expect(add.disabled).toBe(true));
      expect((targetNamed(latest(), 'client-acme').priority as { rules: unknown[] }).rules).toHaveLength(4);
      // An empty rule is one to fix before it may be saved.
      expect(root().textContent).toContain(L.ruleEmpty);
      await choose(L.otherwiseLabel, 'Low');
      expect((targetNamed(latest(), 'client-acme').priority as JsonObject).otherwise).toBe(4);
      fireEvent.click(within(rules).getByRole('button', { name: L.takeOutRule(1) }));
      const left = (targetNamed(latest(), 'client-acme').priority as { rules: JsonObject[] }).rules;
      expect(left.map((rule) => rule.value)).toEqual([2, 2, 1]);
    },
  );

  it('a status and a label gone from ACME are marked on their fields', SLOW, async () => {
    settings('issue-acme', DOCUMENT, service(acmeRead(true)));
    const status = await slot('linear-status');
    await waitFor(() => expect(status.dataset.gone).toBe('true'), FIND);
    expect(status.querySelector('[data-slot="gone"]')?.textContent).toBe(L.gone('ACME'));
    const labels = await slot('linear-labels');
    expect(labels.querySelector('[data-slot="gone"]')?.textContent).toBe(L.goneNamed('Bug', 'ACME'));
    // What is still there is not marked.
    expect((await slot('linear-project')).dataset.gone).toBeUndefined();
    expect((await slot('linear-assignee')).dataset.gone).toBeUndefined();
  });
});

describe('the issue it would make, in the step’s settings (§9, board issue)', () => {
  it('with a real example kept, the issue step shows the issue it would make', SLOW, async () => {
    const kept: WorkflowCaseInputV1 = {
      name: 'jo',
      message: {
        type: 'slack.message.posted',
        from: 'Jo',
        where: '#support',
        subject: null,
        text: 'It is broken',
        attachments: [],
        account: null,
      },
      answers: {},
      realJudges: false,
      expect: { kind: 'not-started' },
      source: {
        kind: 'real',
        channel: 'slack',
        account: 'acme/slack',
        sourceId: 'C0123/1',
        at: '2026-11-17T10:42:00Z',
      },
    };
    const { bridge } = settings('issue-acme', DOCUMENT, service(), [kept]);
    expect(await screen.findByRole('region', { name: LINEAR_PREVIEW_COPY.region }, FIND)).toBeTruthy();
    await waitFor(
      () => expect(bridge.calls.some((call) => (call.args as Call)?.kind === 'eventsWorkflowCasesRun')).toBe(true),
      FIND,
    );
  });
});

describe('Update the issue (§8.2, board change)', () => {
  it(
    'its issue may be the one a find found; its status is one of the team’s, and its priority fixed',
    SLOW,
    async () => {
      const { latest } = settings('close');
      const issues = await optionsOf(L.issue);
      expect(issues.map((each) => each.name)).toContain(L.found('Find the thread’s issue'));
      const status = await optionsOf(L.status);
      expect(status.map((each) => each.name)).toEqual([
        L.leave,
        'Started',
        'In Progress',
        'In Review',
        'Completed',
        'Done',
        'Canceled',
        'Canceled',
        'Duplicate',
      ]);
      await choose(L.status, 'Done');
      expect(targetNamed(latest(), 'client-done').state).toEqual({ id: uuid(25), name: 'Done', type: 'completed' });
      await choose(L.priority, 'Urgent');
      expect(targetNamed(latest(), 'client-done').priority).toBe(1);
      await choose(L.priority, L.leave);
      expect(Object.keys(targetNamed(latest(), 'client-done'))).not.toContain('priority');
    },
  );
});

describe('in the editor (board stale)', () => {
  it(
    'opening a Linear step reads its team: what is gone is on its box and the toolbar too',
    DESIGNER_SLOW,
    async () => {
      const fake = workflowService([flow as unknown as Record<string, unknown>], {
        tenantsList: TENANTS,
        eventsAiList: { accounts: [] },
        tenantAdopt: { dryRun: true, records: [], stamps: [], disagreements: [], next: null },
        eventsTenantAdopt: { dryRun: true, aiAccounts: [], offers: [], jobs: [], linear: null },
        eventsLinearList: { connections: [ACME_LINEAR, CLIENT_LINEAR] },
        integrationShow: (call: Call) => {
          const { team } = call as Extract<Call, { kind: 'integrationShow' }>;
          return team === ACME.id
            ? acmeRead(true)
            : { integration: 'linear', connected: true, workspace: 'x', teams: [] };
        },
      });
      fake.bridge.installation = async () => ({ ...EXAMPLE_INSTALLATION, version: '0.37.0' });
      localStorage.setItem(TENANT_VIEW_KEY, 'acme');
      renderApp(fake.bridge, { screen: 'workflows' });
      const card = await waitFor(() => {
        const found = document_.querySelector<HTMLElement>('[data-rule="client-linear"]');
        if (found === null) throw new Error('no card');
        return found;
      }, FIND);
      fireEvent.click(card);
      const page = await screen.findByRole('region', { name: 'Workflow client-linear' }, FIND);
      fireEvent.click(await within(page).findByRole('button', { name: 'Edit…' }, FIND));
      const editor = await screen.findByRole('region', { name: 'Edit client-linear' }, { timeout: 45_000 });
      const count = () => {
        const words = editor.querySelector('[data-slot="problems"]')?.textContent ?? '';
        return Number(/(\d+) to fix/u.exec(words)?.[1] ?? 0);
      };
      const before = count();
      const step = await select(editor, 'issue-acme');
      await waitFor(
        () => expect(step.querySelector('[data-slot="linear-status"]')?.getAttribute('data-gone')).toBe('true'),
        FIND,
      );
      await waitFor(() => expect(count()).toBe(before + 2), FIND);
      // Its box carries the mark.
      expect(editor.querySelector('[data-step="issue-acme"] [data-slot="step-problems"]')).not.toBeNull();
      // Each is listed in its words, the step's to fix.
      expect(step.textContent).toContain('Triage is gone from ACME');
      expect(step.textContent).toContain('Bug is gone from ACME');
    },
  );
});
