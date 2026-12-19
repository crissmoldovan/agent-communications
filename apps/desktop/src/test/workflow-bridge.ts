/**
 * A fake event service at 0.36.0 for the designer's tests: the rule editor's (`rule-editor-bridge.ts`) — 0.32.0's rules
 * and deliveries, the editor's reads, its steps stored from the documents they are given — with workflows beside them:
 * the spec's owner example (§4.4) as `client-asks`, and any others a test adds. Every call is recorded; nothing runs.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import owner from '../../../../packages/events/test/fixtures/flows/owner-example.json';
import type { Call } from '../ipc.ts';
import type { Fixture } from './fake-bridge.ts';
import shows from './fixtures/events-rule-show.v032.json';
import rules from './fixtures/events-rules.v032.json';
import { type EditorService, editorBridge } from './rule-editor-bridge.ts';

/** The owner's example, as the event service holds it. */
export const OWNER = owner as unknown as Record<string, unknown>;

/** A small workflow with no events yet: wait an hour, then tell me, on acme's Slack. */
export const REMINDERS: Record<string, unknown> = {
  ruleId: 'reminders',
  version: 1,
  source: {
    channel: 'slack',
    accountIds: ['acme/slack'],
    options: { channel: 'slack', conversations: ['C0123'] },
  },
  event: { type: 'slack.message.posted', version: 1 },
  condition: { path: '/text', op: 'exists' },
  mapping: { text: { $path: '/text' } },
  targets: [],
  subscribers: [],
  judges: [],
  deliveryRateCap: 60,
  retention: (owner as unknown as { retention: Record<string, unknown> }).retention,
  flow: {
    flowVersion: 1,
    start: 'wait',
    steps: {
      wait: { kind: 'wait', for: { time: { afterMs: 3600000 } }, timeoutMs: 3600000, next: { elapsed: 'tell' } },
      tell: { kind: 'notify', text: 'Time to look at it again', next: {} },
    },
    limits: (owner as unknown as { flow: { limits: Record<string, unknown> } }).flow.limits,
  },
};

const row = (ruleId: string, version: number) => ({
  ...(rules[0] as Record<string, unknown>),
  rule_id: ruleId,
  version,
  state: 'active',
});

const show = (document: Record<string, unknown>) => [
  {
    ...((shows as Record<string, Record<string, unknown>[]>).invoices?.[1] ?? {}),
    document,
    summary: null,
  },
];

/** The rule editor's fake service with the event service at 0.36.0, and `workflows` beside the rules. */
export function workflowService(
  workflows: readonly Record<string, unknown>[] = [OWNER, REMINDERS],
  fixtures: Partial<Record<Call['kind'], Fixture>> = {},
): EditorService {
  const held = new Map(workflows.map((document) => [String(document.ruleId), document]));
  return editorBridge({
    fixtures: {
      version: (call: Call) => (call.kind === 'version' && call.product === 'events-daemon' ? '0.36.0' : '0.33.0'),
      eventsRules: [...rules, ...workflows.map((document) => row(String(document.ruleId), Number(document.version)))],
      eventsRuleShow: (call: Call) => {
        const { ruleId } = call as Extract<Call, { kind: 'eventsRuleShow' }>;
        const document = held.get(ruleId);
        return document === undefined ? ((shows as Record<string, unknown[]>)[ruleId] ?? []) : show(document);
      },
      eventsProjectsList: { projects: [] },
      ...fixtures,
    },
  });
}

/**
 * How long a test waits for the designer: it is the app's lazy chunk — React Flow, the flow check and its Unicode
 * tables — which a test file's first open transforms cold, and a loaded machine took longer than a find's 5 s for it.
 * Since 0.37 round 4 the chunk also carries Describe it's conversation and cue-ui's elements barrel, run through Vite
 * (`vite.config.ts`): at a load of 70 the barrel alone took 9 s cold, and at 100 and more the first open took 12–60 s.
 */
const DESIGNER_WAIT = { timeout: 45_000 };

/** A test that opens the designer: room for the cold chunk above, inside its own limit. */
export const DESIGNER_SLOW = { timeout: 90_000 };

/** Opens the workflow's page from Workflows' list, then Edit…, and gives the designer's region. */
export async function openDesigner(ruleId: string): Promise<HTMLElement> {
  const card = await waitFor(() => {
    const found = document.querySelector<HTMLElement>(`[data-rule="${ruleId}"]`);
    if (found === null) throw new Error(`no card for ${ruleId}`);
    return found;
  });
  fireEvent.click(card);
  const page = await screen.findByRole('region', {
    name: new RegExp(`^(?:Rule|Workflow) ${ruleId.replace('.', '\\.')}$`),
  });
  fireEvent.click(await within(page).findByRole('button', { name: 'Edit…' }));
  return screen.findByRole('region', { name: `Edit ${ruleId}` }, DESIGNER_WAIT);
}

/**
 * New workflow… (0.37 round 4 §1.1): the start page, no name asked, and gives the editor's region. With `words`, they
 * are typed and Start pressed; with `'scratch'`, Start from scratch instead opens the empty designer.
 */
export async function newWorkflow(start: { words: string } | 'scratch' | null = null): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole('button', { name: 'New workflow…' }));
  const editor = await screen.findByRole('region', { name: 'New workflow' }, DESIGNER_WAIT);
  await waitFor(() => {
    if (editor.querySelector('[data-slot="describe-start"]') === null) throw new Error('no start page yet');
  });
  if (start === 'scratch') fireEvent.click(within(editor).getByRole('button', { name: 'Start from scratch' }));
  else if (start !== null) {
    fireEvent.change(within(editor).getByRole('textbox', { name: 'What should happen' }), {
      target: { value: start.words },
    });
    fireEvent.click(within(editor).getByRole('button', { name: 'Start' }));
  }
  return editor;
}

/** Names a workflow at its first save (round 4 §1.1): the name typed over what is offered, then Save. */
export async function nameIt(name?: string): Promise<void> {
  const dialog = await screen.findByRole('dialog', { name: 'Name this workflow' });
  if (name !== undefined)
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Name' }), { target: { value: name } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
}

/** A box on the canvas, once it is drawn. */
export async function box(editor: HTMLElement, stepId: string): Promise<HTMLElement> {
  return waitFor(() => {
    const found = editor.querySelector<HTMLElement>(`[data-step="${stepId}"]`);
    if (found === null) throw new Error(`${stepId} is not drawn yet`);
    return found;
  }, DESIGNER_WAIT);
}

/** Selects a box, as a click on it does, and gives its settings. */
export async function select(editor: HTMLElement, stepId: string): Promise<HTMLElement> {
  const drawn = await box(editor, stepId);
  fireEvent.click(drawn.closest('.react-flow__node') ?? drawn);
  return waitFor(() => {
    const found = editor.querySelector<HTMLElement>(`[data-settings="${stepId}"]`);
    if (found === null) throw new Error(`${stepId}'s settings are not open`);
    return found;
  });
}

/**
 * A step's events, folded under "Raises … events" (screens rework, board `designer.html`): opened, and its ticks
 * given back.
 */
export function openEvents(settings: HTMLElement): HTMLElement {
  const toggle = settings.querySelector<HTMLElement>('[data-slot="raises"] > button');
  if (toggle !== null && toggle.getAttribute('aria-expanded') !== 'true') fireEvent.click(toggle);
  return settings;
}

/** Removes the step whose settings are open, from their ⋯ menu. */
export async function removeStep(settings: HTMLElement): Promise<void> {
  fireEvent.click(within(settings).getByRole('button', { name: /^More for / }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove this step' }));
}

/**
 * Describe it's start page (board `describe.html`): what it looks things up in, and what drafts it, are each a popover
 * of its one quiet line. Opened, each gives its popover, drawn outside the editor.
 */
export async function openLookups(editor: HTMLElement): Promise<HTMLElement> {
  fireEvent.click(
    await waitFor(() => {
      const found = editor.querySelector<HTMLElement>('[data-slot="lookups-button"]');
      if (found === null) throw new Error('no look-ups yet');
      return found;
    }, DESIGNER_WAIT),
  );
  return screen.findByRole('dialog');
}

export async function openDrafts(editor: HTMLElement): Promise<HTMLElement> {
  fireEvent.click(
    await waitFor(() => {
      const found = editor.querySelector<HTMLElement>('[data-slot="drafts-button"]');
      if (found === null) throw new Error('no drafts line yet');
      return found;
    }, DESIGNER_WAIT),
  );
  return screen.findByRole('dialog');
}

/** What React Flow reads of the page, which jsdom does not have: call it before rendering a canvas. */
export function polyfillCanvas(): void {
  globalThis.DOMMatrixReadOnly ??= class {
    m22 = 1;
  } as unknown as typeof DOMMatrixReadOnly;
  // jsdom has no DragEvent, so a drop would carry no pointer: one that is a mouse event, as a browser's is.
  globalThis.DragEvent ??= class extends MouseEvent {} as unknown as typeof DragEvent;
}
