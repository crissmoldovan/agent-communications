/*
 * Approve… (0.36.0, plan E5, spec §7.7, §10.2, §11.3, W18, W20; 0.37 round 3 §2.5). Approve… lists describeFlow's
 * numbered effects — the event service's own words for the document the activation binds — beside the graph laid out
 * afresh, every kept position ignored, with what changed since the version that runs, and a line saying how many test
 * cases pass on that version; the person types the workflow's id to approve. A case's run lights the wires it took.
 * Every answer is a fixture; nothing is sent.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { BridgeProvider } from '../bridge-context.tsx';
import type { JsonObject } from '../rule-editor/model.ts';
import { FlowApproval } from '../screens/workflows/Approve.tsx';
import { approvalLines, flowChanges } from '../workflows/approve.ts';
import { applyDelete, applyEmit, applyNodeDrop, toGraph } from '../workflows/canvas.ts';
import { casesService, ran, written } from './cases-bridge.ts';
import { createFakeBridge } from './fake-bridge.ts';
import { renderApp } from './render.tsx';
import { APPROVAL, DIGEST } from './rule-editor-bridge.ts';
import {
  box,
  DESIGNER_SLOW,
  OWNER,
  openDesigner,
  openEvents,
  polyfillCanvas,
  REMINDERS,
  select,
  workflowService,
} from './workflow-bridge.ts';

// The app attests the person in the app only on macOS; these tests run as macOS.
const platform = vi.hoisted(() => ({ mac: true }));
vi.mock('../platform.ts', () => ({ isMac: () => platform.mac }));
afterEach(() => {
  platform.mac = true;
});

beforeAll(polyfillCanvas);

/** Where React Flow put a box: its translate, in the canvas's units. */
const placeOf = (within: HTMLElement, id: string) =>
  within.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`)?.style.transform ?? '';

/** client-asks with one change — find raises busy — reviewed: the page in the editor's frame (L7). */
async function review(service: ReturnType<typeof workflowService>, open?: HTMLElement): Promise<HTMLElement> {
  if (open === undefined) renderApp(service.bridge, { screen: 'workflows' });
  const editor = open ?? (await openDesigner('client-asks'));
  const settings = await select(editor, 'find');
  openEvents(settings);
  fireEvent.click(settings.querySelector('[data-event="busy"]') as HTMLElement);
  const approve = within(editor).getByRole('button', { name: 'Review and approve…' }) as HTMLButtonElement;
  await waitFor(() => expect(approve.disabled).toBe(false));
  fireEvent.click(approve);
  return screen.findByRole('region', { name: 'Approve version 6 of client-asks' }, { timeout: 15_000 });
}

describe('Approve…', () => {
  it(
    "Approve… shows describeFlow's numbered lines, folded, beside a fresh layout, ignoring kept positions",
    DESIGNER_SLOW,
    async () => {
      const service = workflowService();
      await service.bridge.setWorkflowPositions('client-asks', 'down', { route: { x: 4321, y: 7 } });
      renderApp(service.bridge, { screen: 'workflows' });
      const editor = await openDesigner('client-asks');
      await box(editor, 'route');
      // In the designer, route is where the person kept it.
      await waitFor(() => expect(placeOf(editor, 'route')).toContain('4321'));
      const dialog = await review(service, editor);
      const saved = service.stored.filter((each) => each.kind === 'eventsRuleUpdate').at(-1)?.document as JsonObject;
      const expected = approvalLines(saved);
      // Everything it does is folded under what changed (J2), and numbered when opened.
      fireEvent.click(within(dialog).getByRole('button', { name: 'Everything it does' }));
      const effects = dialog.querySelector<HTMLElement>('[data-slot="review-everything"]') as HTMLElement;
      const lines = [...effects.querySelectorAll<HTMLElement>('li[data-line]')];
      expect(lines).toHaveLength(expected.length);
      expect(effects.tagName).toBe('OL');
      // The start line names where the find before it looked, by the step's title (W1).
      expect(effects.textContent).toContain(
        'If no session is idle in the project Which project? chose, start a Claude Code session',
      );
      // Laid out afresh: the kept place is not used.
      const drawn = within(dialog).getByRole('region', { name: 'The workflow, as it would switch on' });
      await waitFor(() => expect(drawn.querySelector('[data-step="route"]')).not.toBeNull(), { timeout: 15_000 });
      expect(placeOf(drawn, 'route')).not.toContain('4321');
    },
  );

  it('it shows what changed since the last version', DESIGNER_SLOW, async () => {
    const dialog = await review(workflowService());
    // What changed comes first, down the left: each step by its title, and what about it.
    const changed = dialog.querySelector<HTMLElement>('[data-changed="find"]') as HTMLElement;
    expect(changed.textContent).toContain('Find a session');
    expect(changed.textContent).toContain('The events it raises');
    expect(within(dialog).getByRole('heading', { name: 'What changed since version 5' })).toBeTruthy();
    // Pure: a step added and one removed, by id.
    const before = OWNER as JsonObject;
    const after = applyEmit(before, 'find', 'busy', true);
    expect(flowChanges(before, after).map((line) => line.map((part) => part.text).join(''))).toEqual([
      'Changes the events find raises',
    ]);
    const words = (lines: ReturnType<typeof flowChanges>) =>
      lines.map((each) => each.map((part) => part.text).join(''));
    expect(words(flowChanges(before, applyDelete(before, 'tell')))).toContain('Removes the step tell');
    expect(words(flowChanges(before, applyNodeDrop(before, 'notify')))).toEqual(['Adds the step notify-1: Notify me']);
    // A new workflow has no version before it to compare with.
    expect(flowChanges(null, before)).toEqual([]);
  });

  it(
    'a version that starts a session shows the approval view’s own lines for it before Approve',
    DESIGNER_SLOW,
    async () => {
      // The event service's view of the activation, as Rust hands it to the window, with the session part it adds (M3).
      const lines = [
        'Claude Code, on your Claude subscription. Runs unattended on your subscription.',
        'It reads no instruction files: not the project’s, not yours in ~/.claude. A change to the project’s (CLAUDE.md) needs this approval again, as your own sessions there read them.',
      ];
      const service: ReturnType<typeof workflowService> = workflowService(undefined, {
        eventsApprovalView: () => ({
          kind: 'READY',
          approvalId: APPROVAL,
          digest: DIGEST,
          preview: {
            documentVersion: 1,
            kind: 'rule',
            rule: service.stored.filter((each) => each.kind === 'eventsRuleUpdate').at(-1)?.document,
          },
          nativeSessions: { steps: [{ step: 'start', lines }] },
          pendingTargetSelectors: [],
          challenge: { approvalId: APPROVAL, digest: DIGEST, expiresAt: 1793001434137 },
        }),
      });
      const dialog = await review(service);
      const part = dialog.querySelector<HTMLElement>('[data-slot="review-session"]') as HTMLElement;
      expect(within(part).getByRole('heading', { name: 'The session it starts' })).toBeTruthy();
      expect([...part.querySelectorAll('li')].map((line) => line.textContent)).toEqual(lines);
    },
  );

  it('approving types the workflow id; a mistyped id keeps the button off', DESIGNER_SLOW, async () => {
    const service = workflowService();
    const dialog = await review(service);
    const typed = within(dialog).getByRole('textbox', { name: 'Type client-asks to approve' });
    const approve = within(dialog).getByRole('button', { name: 'Approve and switch on' }) as HTMLButtonElement;
    fireEvent.change(typed, { target: { value: 'client-ask' } });
    expect(approve.disabled).toBe(true);
    fireEvent.click(approve);
    expect(service.calls('eventsRuleApprove')).toEqual([]);
    fireEvent.change(typed, { target: { value: 'client-asks' } });
    await waitFor(() => expect(approve.disabled).toBe(false));
    fireEvent.click(approve);
    await waitFor(() =>
      expect(service.calls('eventsRuleApprove')).toEqual([
        { kind: 'eventsRuleApprove', approvalId: APPROVAL, digest: DIGEST },
      ]),
    );
  });

  it('the review says how many test cases pass on the version it would switch on', DESIGNER_SLOW, async () => {
    const service = casesService(
      [
        { ...written('Asks for a change', 'tell'), ruleId: 'client-asks' },
        { ...written('Not for us', null), ruleId: 'client-asks' },
      ],
      { run: (input) => ran(input.name, [], { passed: input.expect.kind === 'not-started' }) },
    );
    const dialog = await review(service);
    expect(dialog.querySelector('[data-slot="review-cases"]')?.textContent).toBe(
      '1 of 2 test cases pass on this version',
    );
    // Run on the version saved for the review, every kept case, no judge asked for real.
    const saved = service.stored.filter((each) => each.kind === 'eventsRuleUpdate').at(-1)?.document as JsonObject;
    expect(service.runs).toHaveLength(1);
    expect(service.runs[0]).toMatchObject({
      ruleId: 'client-asks',
      request: { caseIds: null, cases: null, realJudges: false, keep: true, document: { version: saved.version } },
    });
  });

  it(
    'a workflow with no test cases is reviewed saying so, and Add one › opens the test cases',
    DESIGNER_SLOW,
    async () => {
      const service = casesService();
      const dialog = await review(service);
      const line = dialog.querySelector<HTMLElement>('[data-slot="review-cases"]') as HTMLElement;
      expect(line.firstChild?.textContent).toBe('No test cases');
      // "Add one ›" (board `workflow-review.html`): the review is left as Back leaves it, the approval revoked, and the
      // editor shows its test cases beside the canvas.
      fireEvent.click(within(line).getByRole('button', { name: 'Add one ›' }));
      await waitFor(() =>
        expect(
          service.bridge.calls.filter((each) => each.command === 'revokePreview').map((each) => each.args),
        ).toEqual([APPROVAL]),
      );
      const editor = await screen.findByRole('region', { name: 'Edit client-asks' });
      expect(await within(editor).findByRole('region', { name: 'Test cases' })).toBeTruthy();
      expect(screen.queryByRole('region', { name: 'Approve version 6 of client-asks' })).toBeNull();
      expect(service.calls('eventsRuleApprove')).toEqual([]);
    },
  );

  it('opens on the change: the step that changed is marked and ringed on the canvas', DESIGNER_SLOW, async () => {
    const page = await review(workflowService());
    const canvas = within(page).getByRole('region', { name: 'The workflow, as it would switch on' });
    const find = await waitFor(() => {
      const found = canvas.querySelector<HTMLElement>('[data-step="find"]');
      if (found === null) throw new Error('no box yet');
      return found;
    });
    // The change the page shows first is the one ringed, all round (H1: never a stripe down one edge).
    expect(find.dataset.change).toBe('changed');
    expect(find.dataset.picked).toBe('true');
    expect(find.className).toContain('outline-dashed');
    expect(find.className).not.toMatch(/border-l-|shadow-\[inset/);
    expect(canvas.querySelectorAll('[data-picked="true"]')).toHaveLength(1);
    const marks = find.parentElement?.querySelector('[data-slot="step-marks"]');
    expect(marks?.textContent).toContain('Changed');
  });

  it(
    'the review is a page in the editor’s frame: what changed, the canvas, what leaves; the exact change folded',
    DESIGNER_SLOW,
    async () => {
      const page = await review(workflowService());
      expect(page.dataset.slot).toBe('frame-review');
      expect(within(page).getByRole('complementary', { name: 'What changes' })).toBeTruthy();
      const leaves = within(page).getByRole('complementary', { name: 'What leaves this Mac' });
      const exact = leaves.querySelector('details[data-slot="exact-change"]') as HTMLDetailsElement;
      expect(exact.open).toBe(false);
      // The fingerprint is behind ⋯, never on the page (W1); no challenge reaches the window.
      expect(page.textContent).not.toContain(DIGEST);
      expect(page.textContent?.toLowerCase()).not.toContain('challenge');
      expect(within(page).getByRole('button', { name: 'More for this approval' })).toBeTruthy();
    },
  );

  it(
    'Back revokes the approval and returns to the editor as it was; nothing is switched on',
    DESIGNER_SLOW,
    async () => {
      const service = workflowService();
      const page = await review(service);
      fireEvent.click(within(page).getByRole('button', { name: 'Back to editing' }));
      await waitFor(() =>
        expect(
          service.bridge.calls.filter((each) => each.command === 'revokePreview').map((each) => each.args),
        ).toEqual([APPROVAL]),
      );
      expect(await screen.findByRole('region', { name: 'Edit client-asks' })).toBeTruthy();
      expect(screen.queryByRole('region', { name: 'Approve version 6 of client-asks' })).toBeNull();
      expect(service.calls('eventsRuleApprove')).toEqual([]);
    },
  );

  it(
    'off macOS the page offers Approve in Terminal: the terminal takes the challenge, the app none',
    DESIGNER_SLOW,
    async () => {
      platform.mac = false;
      const service = workflowService();
      const page = await review(service);
      expect(within(page).queryByRole('textbox', { name: 'Type client-asks to approve' })).toBeNull();
      expect(within(page).queryByRole('button', { name: 'Approve and switch on' })).toBeNull();
      fireEvent.click(within(page).getByRole('button', { name: 'Approve in Terminal' }));
      await waitFor(() =>
        expect(
          service.bridge.calls.filter((each) => each.command === 'openInTerminal').map((each) => each.args),
        ).toEqual([{ kind: 'ruleApprove', approvalId: APPROVAL }]),
      );
      expect(service.calls('eventsRuleApprove')).toEqual([]);
    },
  );

  it("a case's run is lit on the canvas: the wires it took are live", () => {
    // On the canvas, the wires a run took are live: from the gate into route, and none route never took.
    const { edges } = toGraph(
      OWNER as JsonObject,
      {},
      { lit: { path: ['route', 'issue'], taken: { route: 'chosen' } } },
    );
    expect(edges.find((edge) => edge.target === 'route')?.data?.live).toBe(true);
    expect(edges.find((edge) => edge.id === 'route:none->tell')?.data?.live).toBeUndefined();
  });

  it('a preview over 20 lines says to split the workflow', () => {
    const steps: Record<string, JsonObject> = {};
    for (let n = 1; n <= 21; n += 1)
      steps[`tell-${n}`] = { kind: 'notify', text: `Notice ${n}`, next: n < 21 ? { otherwise: `tell-${n + 1}` } : {} };
    const long = {
      ...(REMINDERS as JsonObject),
      flow: { ...((REMINDERS as JsonObject).flow as JsonObject), start: 'tell-1', steps },
    } as JsonObject;
    expect(approvalLines(long).length).toBeGreaterThan(20);
    render(
      <BridgeProvider bridge={createFakeBridge()}>
        <FlowApproval rule={long} before={null} beforeVersion={null} names={new Map()} />
      </BridgeProvider>,
    );
    expect(screen.getByRole('alert').textContent).toMatch(/^This workflow does 2\d things/);
    expect(screen.getByRole('alert').textContent).toContain('Split it into smaller workflows');
  });
});
