/*
 * A workflow run's view (0.36.0, plan F1, spec §11.2): opened from a workflow's Runs, it draws the version the run ran
 * — `workflow show <id> --version <n>`, never the newest — lit along the path it took, says each step's time and what it
 * waits for, the steps it did not take and why, the events it raised and who received them, and asks before Cancel.
 * While the run is live its record is read again every 2 seconds. Every answer is a fixture; nothing runs.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeAll, describe, expect, it } from 'vitest';
import { CLAUDE_STREAM_COPY } from '../claude-stream.ts';
import type { Call } from '../ipc.ts';
import type { JsonObject } from '../rule-editor/model.ts';
import { DIRECTION_COPY } from '../screens/workflows/DirectionSwitch.tsx';
import { RUN_POLL_MS } from '../screens/workflows/RunView.tsx';
import { runSteps } from '../workflows/run-graph.ts';
import type { RunShowResultV1 } from '../workflows/types.ts';
import { failed } from './fake-bridge.ts';
import { renderApp } from './render.tsx';
import { OWNER, polyfillCanvas, workflowService } from './workflow-bridge.ts';

beforeAll(polyfillCanvas);

const RUN = 'wfr_0123456789abcdefghjkmnpqrs';
const T = 1_792_915_200_000;

/** The owner's example as its version 4 ran: the same steps, Which project? labelled. */
const V4: Record<string, unknown> = (() => {
  const document = JSON.parse(JSON.stringify(OWNER)) as Record<string, unknown> & {
    flow: { steps: Record<string, Record<string, unknown>> };
  };
  document.version = 4;
  (document.flow.steps.route as Record<string, unknown>).label = 'Pick the project (v4)';
  return document;
})();

const step = (stepId: string, kind: string, more: Record<string, unknown>) => ({
  stepId,
  kind,
  state: 'done',
  outcome: null,
  attempts: 1,
  startedAt: null,
  settledAt: null,
  output: null,
  lastErrorCode: null,
  deliveryId: null,
  wait: null,
  ...more,
});

/** A run of client-asks version 4: routed to acme-site by its sender's domain, the issue made, its session busy. */
function liveRun(state: 'waiting' | 'done' = 'waiting') {
  const waiting = state === 'waiting';
  return {
    runId: RUN,
    ruleId: 'client-asks',
    ruleVersion: 4,
    state,
    startedAt: T,
    updatedAt: T + 62_000,
    endCode: waiting ? null : 'DONE',
    eventId: '0123456789abcdef0123456789abcdef',
    parentRunId: null,
    depth: 0,
    shadow: false,
    waiting: waiting
      ? { stepId: 'free', kind: 'session-idle', since: T + 62_000, ahead: 1, needsYouInClaudeStream: true }
      : null,
    path: ['route', 'found', 'issue', 'find', 'free'],
    notRaised: 0,
    steps: [
      step('route', 'route', {
        outcome: 'chosen',
        settledAt: T + 300,
        output: {
          project: 'acme-site',
          projectName: 'acme-site',
          reason: 'hint:sender-domain',
          score: null,
          profileHash: '0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f0',
        },
      }),
      step('found', 'raise', {
        outcome: 'raised',
        settledAt: T + 400,
        output: { event: 'wfe_0123456789abcdefghjkmnpqrt', name: 'project-found' },
      }),
      step('issue', 'deliver', {
        outcome: 'done',
        settledAt: T + 1_900,
        output: {
          delivery: '0f8b6c2e-4d1a-4b7e-9c3f-2a5d8e1f6b70',
          issue: { id: 'issue-1', identifier: 'ACME-123', url: 'https://linear.app/acme/issue/ACME-123' },
        },
        deliveryId: '0f8b6c2e-4d1a-4b7e-9c3f-2a5d8e1f6b70',
      }),
      step('find', 'find-session', {
        outcome: 'busy',
        settledAt: T + 2_100,
        output: { session: 'sess_3c5a7e91-2b4d-4f60-8a1c-9e0d7b6f5a42', provider: 'claude' },
      }),
      waiting
        ? step('free', 'wait', {
            state: 'waiting',
            startedAt: T + 62_000,
            wait: { kind: 'session-idle', since: T + 62_000, wakeAt: T + 7_262_000 },
          })
        : step('free', 'wait', { outcome: 'free', settledAt: T + 300_000, output: { for: 'session-idle' } }),
      step('another', 'find-session', { state: 'skipped' }),
      step('tree', 'worktree', { state: 'skipped' }),
      step('start', 'start-session', { state: 'skipped' }),
    ],
    events: [
      {
        eventId: 'wfe_0123456789abcdefghjkmnpqrs',
        type: 'acme.client-asks.issue.created',
        raisedAt: T + 1_900,
        state: 'done',
        deliveries: [{ subscriberId: 'events-dashboard', subscriberVersion: 2, state: 'delivered' }],
      },
      {
        eventId: 'wfe_0123456789abcdefghjkmnpqrv',
        type: 'acme.client-asks.route.matched',
        raisedAt: T + 300,
        state: 'done',
        deliveries: [],
      },
    ],
  };
}

/** The designer's fake event service, with client-asks' version 4 to show and its run. */
function service(run: () => unknown = () => liveRun()) {
  return workflowService(undefined, {
    eventsRuleShowVersion: (call: Call) => {
      const { version } = call as Extract<Call, { kind: 'eventsRuleShowVersion' }>;
      return version === 4 ? [{ document: V4, state: 'superseded', summary: null }] : [];
    },
    eventsRunShow: run,
  });
}

const cliCalls = (fake: ReturnType<typeof service>): Call[] =>
  fake.bridge.calls.filter((call) => call.command === 'cli').map((call) => call.args as Call);

/** Opens one of a workflow's tabs (L3, board `workflows.html`). */
async function openPart(page: HTMLElement, name: string): Promise<HTMLElement> {
  const tabs = await within(page).findByRole('tablist', { name: 'Parts of this workflow' });
  fireEvent.click(within(tabs).getByRole('tab', { name: new RegExp(`^${name}`) }));
  return within(page).findByRole('region', { name });
}

/** Opens client-asks' page from Workflows' list, and the run from its Runs; gives the run's region. */
/** The run's issue step, once its steps have loaded: on a slow runner they can come a moment after the run. */
function issueStep(view: HTMLElement): Promise<HTMLElement> {
  return waitFor(() => {
    const step = within(view)
      .getByRole('complementary', { name: 'Its steps' })
      .querySelector<HTMLElement>('[data-run-step="issue"]');
    if (step === null) throw new Error('no issue step yet');
    return step;
  });
}

async function openRun(): Promise<HTMLElement> {
  const card = await waitFor(() => {
    const found = document.querySelector<HTMLElement>('[data-rule="client-asks"]');
    if (found === null) throw new Error('no card yet');
    return found;
  });
  fireEvent.click(card);
  const page = await screen.findByRole('region', { name: 'Workflow client-asks' });
  const runs = await openPart(page, 'Runs');
  fireEvent.click(
    await waitFor(() => {
      const row = runs.querySelector<HTMLElement>(`[data-run="${RUN}"]`);
      if (row === null) throw new Error('no run yet');
      return row;
    }),
  );
  // The run's view loads with its own chunk, as the designer does: give it the time a loaded machine takes.
  return screen.findByRole('region', { name: 'A run of client-asks' }, { timeout: 10_000 });
}

/** A box on the run's canvas, once it is drawn. */
async function box(view: HTMLElement, stepId: string): Promise<HTMLElement> {
  return waitFor(() => {
    const found = view.querySelector<HTMLElement>(`.react-flow [data-step="${stepId}"]`);
    if (found === null) throw new Error(`${stepId} is not drawn yet`);
    return found;
  });
}

describe('a workflow run', () => {
  it("the run view draws the run's version (workflow show --version), not the newest", async () => {
    const fake = service();
    renderApp(fake.bridge, { screen: 'workflows' });
    const view = await openRun();
    await waitFor(() =>
      expect(cliCalls(fake)).toContainEqual({ kind: 'eventsRuleShowVersion', ruleId: 'client-asks', version: 4 }),
    );
    // Version 4's own words are on its canvas: the newest version, 5, has no label on Which project?.
    const route = await box(view, 'route');
    expect(route.textContent).toContain('Pick the project (v4)');
    expect(cliCalls(fake)).not.toContainEqual({ kind: 'eventsRuleShowVersion', ruleId: 'client-asks', version: 5 });
  });

  it("a run's page is in the editor's frame: the window below the bar, the workflow hidden behind it until Back", async () => {
    renderApp(service().bridge, { screen: 'workflows' });
    const view = await openRun();
    const workspace = view.closest<HTMLElement>('[data-workspace]');
    expect(workspace?.dataset.workspace).toBe('fill');
    expect(workspace?.closest('[data-slot="workspace"]')).not.toBeNull();
    // Its steps, its canvas and the step: three panes under one toolbar (L7).
    expect(view.dataset.slot).toBe('frame-run');
    expect(within(view).getByRole('complementary', { name: 'Its steps' })).toBeTruthy();
    expect(within(view).getByRole('complementary', { name: 'The step' })).toBeTruthy();
    expect(view.closest('[data-slot="app-shell-scroller"]')).toBeNull();
    const scroller = document.querySelector<HTMLElement>('[data-slot="app-shell-scroller"]') as HTMLElement;
    expect(scroller.hidden).toBe(true);
    fireEvent.click(within(view).getByRole('button', { name: 'client-asks' }));
    await screen.findByRole('region', { name: 'Workflow client-asks' });
    expect(scroller.hidden).toBe(false);
  });

  it('the taken path is lit and said once; a step not taken says why, and no step id is on the page', async () => {
    renderApp(service().bridge, { screen: 'workflows' });
    const view = await openRun();
    for (const id of ['route', 'found', 'issue', 'find'])
      expect((await box(view, id)).getAttribute('data-run'), id).toBe('taken');
    expect((await box(view, 'free')).getAttribute('data-run')).toBe('now');
    for (const id of ['another', 'tree', 'start'])
      expect((await box(view, id)).getAttribute('data-run'), id).toBe('not-taken');
    // Steps it may still reach are not yet taken, nor passed over.
    expect((await box(view, 'give')).getAttribute('data-run')).toBe('not-yet');
    // Its steps down the left: the gate it passed first, then each step's line in closed words.
    const steps = within(view).getByRole('complementary', { name: 'Its steps' });
    const order = [...steps.querySelectorAll<HTMLElement>('[data-run-step]')].map((each) => each.dataset.runStep);
    expect(order.slice(0, 3)).toEqual(['gate:trigger', 'gate:condition', 'gate:judge']);
    expect(steps.querySelector('[data-run-step="route"]')?.textContent).toContain(
      'acme-site, because its sender’s domain is one acme-site lists',
    );
    expect(steps.querySelector('[data-run-step="issue"]')?.textContent).toContain('Made ACME-123');
    expect(steps.querySelector('[data-run-step="give"]')?.textContent).toContain('not reached');
    // It opens on the step it waits at; a step not taken, pressed, says why on the right.
    const step = within(view).getByRole('complementary', { name: 'The step' });
    expect(steps.querySelector('[data-run-step="free"]')?.getAttribute('aria-current')).toBe('true');
    fireEvent.click(steps.querySelector('[data-run-step="another"]') as HTMLElement);
    await waitFor(() => expect(step.textContent).toContain('Find a session came out busy.'));
    // The path is said once, on the canvas: no line of arrows.
    expect(view.textContent).not.toContain('→');
    // No step's id anywhere but on its own box's label (W1).
    expect(steps.textContent).not.toMatch(/\b(?:another|tree|give)\b/u);
  });

  it("a worktree refused for its repository's own config says why, with the key and its scope (0.37)", () => {
    const ended = liveRun('done');
    const refusedWith = (output: Record<string, unknown>) =>
      ({
        ...ended,
        steps: ended.steps.map((each) =>
          each.stepId === 'tree'
            ? step('tree', 'worktree', { outcome: 'refused', settledAt: T + 400_000, output })
            : each,
        ),
      }) as unknown as RunShowResultV1;
    const lineOf = (output: Record<string, unknown>) =>
      runSteps(V4 as JsonObject, refusedWith(output), { time: () => '11:20', home: '/example/home' }).find(
        (each) => each.stepId === 'tree',
      )?.line;
    const refused = { branch: 'ac/acme-123', path: null };
    expect(
      lineOf({ ...refused, refusal: 'REPO_CONFIG_UNSAFE', configKey: 'filter.x.process', configScope: 'local' }),
    ).toBe('Refused: the repository’s own config names a program git would run (filter.x.process, local)');
    // An attempt that lost its output keeps the words, without a key to name.
    expect(lineOf({ ...refused, refusal: 'REPO_CONFIG_UNSAFE' })).toBe(
      'Refused: the repository’s own config names a program git would run',
    );
    expect(lineOf({ ...refused, refusal: 'REPO_CONFIG_UNREADABLE' })).toBe(
      'Refused: the repository’s git config could not be read',
    );
    expect(lineOf({ ...refused, refusal: 'BRANCH_EXISTS' })).toBe('Refused: BRANCH_EXISTS');
  });

  it("its graph reads the way the app's graphs do, switched in the run's banner, connectors and places with it", async () => {
    const fake = service();
    await fake.bridge.setWorkflowPositions('client-asks', 'right', { route: { x: 4321, y: 7 } });
    renderApp(fake.bridge, { screen: 'workflows' });
    const view = await openRun();
    const side = (stepId: string, handle: string) =>
      view.querySelector<HTMLElement>(`.react-flow__node[data-id="${stepId}"] [data-handleid="${handle}"]`)?.dataset
        .handlepos ?? null;
    // The switch is in the frame's toolbar, with the run's title, not under the graph.
    const title = within(view).getByRole('heading', { name: /^client-asks · run of / });
    // It shows once the workflow's document is read, which can come after the run's page.
    const group = await within(view).findByRole('group', { name: DIRECTION_COPY.label });
    expect(title.closest('[data-slot="frame-toolbar"]')?.contains(group)).toBe(true);
    // A run's toolbar has the room for the switch's words beside its arrows (board `workflow-run.html`).
    expect(within(group).getByRole('button', { name: DIRECTION_COPY.down }).textContent).toBe(DIRECTION_COPY.down);
    const canvas = view.querySelector<HTMLElement>('[data-slot="run-canvas"]') as HTMLElement;
    expect(group.compareDocumentPosition(canvas) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Top to bottom: in on the top, each outcome out of the bottom under its own words.
    await box(view, 'find');
    expect(canvas.dataset.direction).toBe('down');
    expect(side('find', 'in')).toBe('top');
    const busy = view.querySelector<HTMLElement>(
      '.react-flow__node[data-id="find"] [data-slot="step-outcomes"] [data-outcome="busy"]',
    );
    expect(busy?.textContent).toBe('busy');
    expect(side('find', 'busy')).toBe('bottom');
    expect(side('gate:keep', 'out')).toBe('bottom');
    // Left to right: in on the left, out on the right, with the places kept for left to right.
    fireEvent.click(within(group).getByRole('button', { name: DIRECTION_COPY.right }));
    await waitFor(() => expect(side('find', 'in')).toBe('left'));
    expect(canvas.dataset.direction).toBe('right');
    expect(side('find', 'busy')).toBe('right');
    expect(side('gate:keep', 'out')).toBe('right');
    await waitFor(() =>
      expect(view.querySelector<HTMLElement>('.react-flow__node[data-id="route"]')?.style.transform ?? '').toContain(
        '4321',
      ),
    );
    // The places are read for each way it reads, by the run's canvas and the workflow's Overview under it alike.
    const read = fake.bridge.calls.filter((call) => call.command === 'workflowPositions').map((call) => call.args);
    expect(read).toContainEqual(['client-asks', 'down']);
    expect(read).toContainEqual(['client-asks', 'right']);
    expect(read.every((args) => (args as string[])[0] === 'client-asks')).toBe(true);
    expect(globalThis.localStorage.getItem('agentcomms.workflow-direction.v1')).toBe('right');
  });

  it('the step it waits at says since when, the runs ahead of it, its session, and Needs you in claude-stream', async () => {
    renderApp(service().bridge, { screen: 'workflows' });
    const view = await openRun();
    const step = within(view).getByRole('complementary', { name: 'The step' });
    await waitFor(() => {
      if (!/Ahead of it/.test(step.textContent ?? '')) throw new Error('not yet');
    });
    expect(step.textContent).toContain('1 other run');
    expect(step.textContent).toContain('acme-site · Claude Code');
    expect(step.textContent).toContain('Needs you in claude-stream');
    expect(within(view).getByText('now · 1 ahead')).toBeTruthy();
  });

  it('the events it raised are not on its page: their names carry step ids (W1)', async () => {
    renderApp(service().bridge, { screen: 'workflows' });
    const view = await openRun();
    await box(view, 'issue');
    expect(view.textContent).not.toContain('acme.client-asks.issue.created');
    expect(within(view).queryByRole('region', { name: 'Events it raised' })).toBeNull();
  });

  it('it polls runs show every 2 seconds while live and stops when the run ends', { timeout: 20_000 }, async () => {
    let state: 'waiting' | 'done' = 'waiting';
    const fake = service(() => liveRun(state));
    renderApp(fake.bridge, { screen: 'workflows' });
    const view = await openRun();
    const reads = () => cliCalls(fake).filter((call) => call.kind === 'eventsRunShow').length;
    const first = reads();
    expect(first).toBeGreaterThanOrEqual(1);
    await waitFor(() => expect(reads()).toBeGreaterThan(first), { timeout: RUN_POLL_MS * 2 });
    // The run ends: the next read says so, and nothing reads it after that.
    state = 'done';
    await waitFor(() => expect(within(view).getAllByText('Done').length).toBeGreaterThan(0), {
      timeout: RUN_POLL_MS * 2,
    });
    const settled = reads();
    await new Promise((resolve) => setTimeout(resolve, RUN_POLL_MS + 600));
    expect(reads()).toBe(settled);
    // An ended run offers no Cancel.
    expect(within(view).queryByRole('button', { name: 'Cancel run…' })).toBeNull();
  });

  it('Cancel asks, then calls eventsRunCancel', async () => {
    const fake = service();
    renderApp(fake.bridge, { screen: 'workflows' });
    const view = await openRun();
    fireEvent.click(within(view).getByRole('button', { name: 'Cancel run…' }));
    // It asks first: nothing is cancelled by the press alone.
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('Nothing it already did is undone.');
    expect(cliCalls(fake).filter((call) => call.kind === 'eventsRunCancel')).toEqual([]);
    // The run waits for a session to be free, not for a turn: there is no turn to stop.
    expect(within(dialog).queryByRole('checkbox')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel the run' }));
    await waitFor(() =>
      expect(cliCalls(fake).filter((call) => call.kind === 'eventsRunCancel')).toEqual([
        { kind: 'eventsRunCancel', runId: RUN, interrupt: false },
      ]),
    );
    expect(await within(view).findByText('Cancelled. 1 delivery and 0 events were cancelled.')).toBeTruthy();
  });

  it("an ended run's ⋯ copies its id through the app, the id never on the page", async () => {
    const fake = service(() => liveRun('done'));
    renderApp(fake.bridge, { screen: 'workflows' });
    const view = await openRun();
    expect(view.textContent).not.toContain(RUN);
    fireEvent.click(within(view).getByRole('button', { name: 'More for this run' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Copy the run’s id' }));
    await waitFor(() =>
      expect(fake.bridge.calls.filter((call) => call.command === 'copyText').map((call) => call.args)).toEqual([RUN]),
    );
  });

  it("a workflow's Runs say each run's version, project and issue on its quiet line", async () => {
    renderApp(service().bridge, { screen: 'workflows' });
    // Its row says when its last run started; the story is its Runs' (the owner, 2026-11-14: rows "difficult to read").
    const card = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-rule="client-asks"]');
      if (found?.querySelector('[data-slot="row-when"] time') == null) throw new Error('no last run yet');
      return found;
    });
    expect(card.querySelector('[data-slot="last-run-summary"]')).toBeNull();
    fireEvent.click(card);
    const page = await screen.findByRole('region', { name: 'Workflow client-asks' });
    const runs = await openPart(page, 'Runs');
    const row = await waitFor(() => {
      const found = runs.querySelector<HTMLElement>(`[data-run="${RUN}"]`);
      if (found === null) throw new Error('no run yet');
      return found;
    });
    expect(row.querySelector('[data-slot="row-meta"]')?.textContent).toBe('version 4 · acme-site · ACME-123');
  });

  it('a run that cannot be read says so, and asks nothing else', async () => {
    const fake = workflowService(undefined, { eventsRunShow: { runId: RUN, state: 'paused' } });
    renderApp(fake.bridge, { screen: 'workflows' });
    fireEvent.click(
      await waitFor(() => {
        const found = document.querySelector<HTMLElement>('[data-rule="client-asks"]');
        if (found === null) throw new Error('no card yet');
        return found;
      }),
    );
    const page = await screen.findByRole('region', { name: 'Workflow client-asks' });
    const runs = await openPart(page, 'Runs');
    fireEvent.click(
      await waitFor(() => {
        const row = runs.querySelector<HTMLElement>(`[data-run="${RUN}"]`);
        if (row === null) throw new Error('no run yet');
        return row;
      }),
    );
    expect(await screen.findByText('This run could not be read.')).toBeTruthy();
    expect(fake.bridge.calls.some((call) => (call.args as Call)?.kind === 'eventsRuleShowVersion')).toBe(false);
  });

  it('a delivery a run made opens that run from Deliveries', async () => {
    const fake = workflowService(undefined, {
      eventsRuleShowVersion: [{ document: V4, state: 'superseded', summary: null }],
      eventsRunShow: () => liveRun(),
      eventsDeliveries: [
        {
          deliveryId: '0f8b6c2e-4d1a-4b7e-9c3f-2a5d8e1f6b70',
          ruleId: 'client-asks',
          ruleVersion: 4,
          targetId: 'client-issues',
          targetVersion: 1,
          accountId: 'in_01EXAMPLE0000000000000000',
          attempts: 1,
          nextAt: null,
          expiresAt: T + 604_800_000,
          state: 'delivered',
          targetKind: 'linear',
          lastErrorCode: null,
          lastStatus: null,
          decisionId: 'dec_1',
          eventId: '0123456789abcdef0123456789abcdef',
          deliveredAt: T + 1_900,
          deadLetteredAt: null,
        },
      ],
    });
    // Deliveries is a screen of its own (0.37 test round 3, spec §5.2): the run's page opens over it, and Back
    // comes back to it.
    renderApp(fake.bridge, { screen: 'deliveries' });
    const open = await screen.findByRole('button', { name: 'Open the run that made this delivery' });
    fireEvent.click(open);
    const view = await screen.findByRole('region', { name: 'A run of client-asks' }, { timeout: 10_000 });
    expect(screen.getByRole('heading', { level: 1, name: 'Deliveries', hidden: true })).toBeTruthy();
    fireEvent.click(within(view).getByRole('button', { name: 'Deliveries' }));
    expect(await screen.findByRole('region', { name: 'Deliveries' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'A run of client-asks' })).toBeNull();
  });

  it('an events service before 0.36.0 shows no Runs and reads none', async () => {
    const fake = workflowService(undefined, {
      version: (call: Call) => (call.kind === 'version' && call.product === 'events-daemon' ? '0.35.0' : '0.33.0'),
      eventsRunsList: failed('APP_REFUSED', 'should not be asked'),
    });
    renderApp(fake.bridge, { screen: 'workflows' });
    fireEvent.click(
      await waitFor(() => {
        const found = document.querySelector<HTMLElement>('[data-rule="invoices"]');
        if (found === null) throw new Error('no card yet');
        return found;
      }),
    );
    const page = await screen.findByRole('region', { name: 'Workflow invoices' });
    // Its parts have no Runs (sub-navigation design): Versions is there, Runs is not.
    const tabs = await within(page).findByRole('tablist', { name: 'Parts of this workflow' });
    expect(within(tabs).getByRole('tab', { name: /^Versions/ })).toBeTruthy();
    expect(within(tabs).queryByRole('tab', { name: /^Runs/ })).toBeNull();
    expect(within(page).queryByRole('region', { name: 'Runs' })).toBeNull();
    expect(
      cliCalls({ bridge: fake.bridge } as ReturnType<typeof service>).some((call) => call.kind === 'eventsRunsList'),
    ).toBe(false);
  });
});

const RELAY = 'sess_3c5a7e91-2b4d-4f60-8a1c-9e0d7b6f5a42';
const NATIVE = '0f8b6c2e-4d1a-4b7e-9c3f-2a5d8e1f6b71';
const said = (text: string) =>
  `<untrusted-content boundary="s7Rk2QaB" field="session-said">\n${text}\n</untrusted-content boundary="s7Rk2QaB">`;
const RELAY_SESSION = {
  session: RELAY,
  provider: 'claude',
  nativeSession: NATIVE,
  state: 'busy',
  folder: '/example/home/work/acme-site',
  title: said('acme-site'),
  createdAt: '2026-11-16T09:00:00.000Z',
};

/** client-asks' run with an event service that has phase 8's session reads, and the relay holding its session or not. */
function sessionService(listed: boolean, run: () => unknown = () => liveRun()) {
  return workflowService(undefined, {
    version: (call: Call) => (call.kind === 'version' && call.product === 'events-daemon' ? '0.37.0' : '0.37.0'),
    eventsRuleShowVersion: (call: Call) => {
      const { version } = call as Extract<Call, { kind: 'eventsRuleShowVersion' }>;
      return version === 4 ? [{ document: V4, state: 'superseded', summary: null }] : [];
    },
    eventsRunShow: run,
    eventsSessionsList: { relay: { ready: true, problem: null }, sessions: listed ? [RELAY_SESSION] : [], more: false },
    eventsSessionEvents: {
      session: RELAY_SESSION,
      turn: { run: 'run_7c9e6679-7425-40de-944b-e07fc1f90ae7', status: 'running', startedAt: null, endedAt: null },
      waitingForYou: 0,
      lines: [{ key: 'said-1', at: '2026-11-16T09:01:00.000Z', kind: 'said', text: said('<b>Moving</b> the form up') }],
      partial: false,
    },
  });
}

describe('a run’s links: the session it ran in, and the issue it made', () => {
  it('Open the session › opens the session’s own area, read by its relay id; its words are text', async () => {
    const fake = sessionService(true);
    renderApp(fake.bridge, { screen: 'workflows' });
    const view = await openRun();
    const pane = within(view).getByRole('complementary', { name: 'The step' });
    // The step it waits at runs on the session Find a session found: its project, app and how it stands.
    const open = await within(pane).findByRole('button', { name: 'Open the session ›' });
    expect(pane.textContent).toContain('acme-site · Claude Code · busy');
    fireEvent.click(open);
    const area = await within(pane).findByRole('region', { name: 'Session' });
    await waitFor(() => expect(area.textContent).toContain('<b>Moving</b> the form up'));
    expect(area.querySelector('b')).toBeNull();
    // The relay gives no link that opens a session (screens rework §10): no Open session.
    expect(within(area).queryByRole('button', { name: 'Open session' })).toBeNull();
    // Phase 8's reads only: the relay's list, then that session's events, by the id its list gave.
    expect(cliCalls(fake)).toContainEqual({ kind: 'eventsSessionsList' });
    expect(cliCalls(fake)).toContainEqual({ kind: 'eventsSessionEvents', session: RELAY });
    expect(cliCalls(fake).some((call) => call.kind === 'activityTranscript')).toBe(false);
  });

  it('where the relay has no such session, or the event service no session reads, there is no link', async () => {
    const gone = sessionService(false);
    renderApp(gone.bridge, { screen: 'workflows' });
    const view = await openRun();
    const pane = within(view).getByRole('complementary', { name: 'The step' });
    await waitFor(() => expect(cliCalls(gone)).toContainEqual({ kind: 'eventsSessionsList' }));
    expect(pane.textContent).toContain('acme-site · Claude Code');
    expect(within(pane).queryByRole('button', { name: 'Open the session ›' })).toBeNull();
  });

  it('with Claude Stream off, the session says so in one line, with no link and no Needs you', async () => {
    const off = workflowService(undefined, {
      version: () => '0.37.0',
      eventsRuleShowVersion: (call: Call) => {
        const { version } = call as Extract<Call, { kind: 'eventsRuleShowVersion' }>;
        return version === 4 ? [{ document: V4, state: 'superseded', summary: null }] : [];
      },
      eventsRunShow: () => liveRun(),
      eventsSessionsList: { relay: { ready: false, problem: 'CLAUDE_STREAM_OFF' }, sessions: [], more: false },
    });
    renderApp(off.bridge, { screen: 'workflows' });
    const view = await openRun();
    const pane = within(view).getByRole('complementary', { name: 'The step' });
    await waitFor(() =>
      expect(pane.querySelector('[data-slot="stream-off"]')?.textContent).toBe(CLAUDE_STREAM_COPY.off),
    );
    expect(pane.textContent).toContain('acme-site · Claude Code');
    expect(pane.textContent).not.toContain('Needs you in claude-stream');
    expect(pane.textContent).not.toContain('CLAUDE_STREAM_OFF');
    expect(within(pane).queryByRole('button', { name: 'Open the session ›' })).toBeNull();
    expect(cliCalls(off).some((call) => call.kind === 'eventsSessionEvents')).toBe(false);
  });

  it('a step stopped because Claude Stream is off says so in its line, never the code', () => {
    const ended = liveRun('done');
    const stopped = {
      ...ended,
      state: 'failed',
      endCode: 'STEP_FAILED',
      steps: ended.steps.map((each) =>
        each.stepId === 'find'
          ? step('find', 'find-session', { state: 'failed', settledAt: T + 2_100, lastErrorCode: 'CLAUDE_STREAM_OFF' })
          : each,
      ),
    } as unknown as RunShowResultV1;
    const line = runSteps(V4 as JsonObject, stopped, { time: () => '11:20', home: '/example/home' }).find(
      (each) => each.stepId === 'find',
    )?.line;
    expect(line).toBe(`Failed: ${CLAUDE_STREAM_COPY.off}`);
  });

  it('Open in Linear ↗ opens the issue only when the run keeps its address in Linear’s own shape', async () => {
    const fake = service();
    renderApp(fake.bridge, { screen: 'workflows' });
    const view = await openRun();
    fireEvent.click(await issueStep(view));
    const pane = within(view).getByRole('complementary', { name: 'The step' });
    fireEvent.click(await within(pane).findByRole('button', { name: 'Open in Linear ↗' }));
    expect(fake.bridge.calls.filter((call) => call.command === 'openLink').map((call) => call.args)).toEqual([
      'https://linear.app/acme/issue/ACME-123',
    ]);
  });

  it('an issue whose address is not one the app opens is named, with no link', async () => {
    const elsewhere = () => {
      const run = liveRun();
      const issue = run.steps.find((each) => each.stepId === 'issue') as unknown as {
        output: { issue: { url: string } };
      };
      issue.output.issue.url = 'https://linear.example/acme/issue/ACME-123';
      return run;
    };
    renderApp(service(elsewhere).bridge, { screen: 'workflows' });
    const view = await openRun();
    fireEvent.click(await issueStep(view));
    const pane = within(view).getByRole('complementary', { name: 'The step' });
    await waitFor(() => expect(pane.textContent).toContain('ACME-123'));
    expect(within(pane).queryByRole('button', { name: 'Open in Linear ↗' })).toBeNull();
  });
});
