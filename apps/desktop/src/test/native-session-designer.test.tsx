/*
 * Native sessions in the designer (design 2026-11-21 §9.1; board `native-sessions.html`, `#step`, `#step-fix`,
 * `#step-info`, `#find`): Start a session says where it works — the project Which project? chose or the worktree Make a
 * worktree made, its ⓘ saying every session works in a fresh worktree — with Claude Code, the one choice; what it runs
 * on, the AI account Claude, with who it is signed in as, AI accounts › and Not enabled here; and what it may do, Plan
 * only, Ask first or Edit files, with an ⓘ for each. Edit files where no Make a worktree step of the run made the
 * worktree marks the field and the step, says so in the toolbar's list and keeps Save off. Find a session goes on to
 * "When it’s one you run" for a session the person runs. Every answer is a fixture; no session starts.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { BridgeProvider } from '../bridge-context.tsx';
import type { Call } from '../ipc.ts';
import { NavigationProvider } from '../navigation.tsx';
import type { JsonObject } from '../rule-editor/model.ts';
import type { VisualContext } from '../screens/events/RuleVisual.tsx';
import { type SettingsContext, SettingsPanel } from '../screens/workflows/StepSettings.tsx';
import { toGraph } from '../workflows/canvas.ts';
import { designerChecks, editsOutsideRunWorktree, SESSION_CHECK_COPY } from '../workflows/checks.ts';
import { SETTINGS_COPY, wireWords } from '../workflows/copy.ts';
import { createFakeBridge } from './fake-bridge.ts';
import { renderApp } from './render.tsx';
import { DESIGNER_SLOW, OWNER, openDesigner, polyfillCanvas, select, workflowService } from './workflow-bridge.ts';

beforeAll(polyfillCanvas);

const C = SETTINGS_COPY.place;
const STEPS = (OWNER as { flow: { steps: Record<string, JsonObject> } }).flow.steps;

/** `ai list`: Claude signed in as a made-up person, enabled only in Northwind; the plain read says no identity. */
function aiList(enabledIn: readonly string[]) {
  return (call: Call) => {
    const checked = call.kind === 'eventsAiList' && call.check === true;
    return {
      accounts: [
        {
          id: 'claude',
          kind: 'subscription',
          hasCredential: checked ? true : null,
          in: enabledIn,
          ...(checked ? { identity: { email: 'jo@example.com', organisation: null, plan: null } } : {}),
        },
      ],
    };
  };
}

/** What the settings know beside the document, made up: a workspace, no judges, no Linear. */
function settingsContext(tenant: string | null): SettingsContext {
  const visual = {
    names: new Map(),
    judges: [],
    onChooseJudge: () => undefined,
    judgeReading: false,
    judgeProblem: null,
    linear: null,
    takenTargetIds: new Set<string>(),
    onEditAsText: () => undefined,
    onIntegrations: null,
  } as unknown as VisualContext;
  return {
    names: new Map(),
    judges: [],
    readJudge: async () => null,
    linear: null,
    tenant,
    webhooks: [],
    visual,
    onEditAsText: () => undefined,
  };
}

/** One step's settings, alone, as the designer's right pane draws them. */
function renderSettings(
  document: JsonObject,
  selected: string,
  options: { tenant?: string | null; enabledIn?: readonly string[] } = {},
) {
  const bridge = createFakeBridge({}, { eventsAiList: aiList(options.enabledIn ?? ['acme']), eventsProjectsList: {} });
  const onScreen = vi.fn();
  const view = render(
    <BridgeProvider bridge={bridge}>
      <NavigationProvider onScreen={onScreen}>
        <SettingsPanel
          document={document}
          selected={selected}
          problems={designerChecks(document)}
          onChange={() => undefined}
          onSelect={() => undefined}
          context={settingsContext(options.tenant === undefined ? 'acme' : options.tenant)}
        />
      </NavigationProvider>
    </BridgeProvider>,
  );
  const settings = view.container.querySelector<HTMLElement>(`[data-settings="${selected}"]`) as HTMLElement;
  return { settings, onScreen, bridge };
}

/** A cue-ui Select's options, opened from its trigger, by their names. */
async function optionsOf(trigger: HTMLElement): Promise<string[]> {
  fireEvent.click(trigger);
  const list = await screen.findByRole('listbox');
  const names = within(list)
    .getAllByRole('option')
    .map((option) => option.textContent ?? '');
  fireEvent.keyDown(list, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
  return names;
}

/** Picks a cue-ui Select's option by its name, as a person does. */
async function choose(trigger: HTMLElement, name: string): Promise<void> {
  fireEvent.click(trigger);
  const option = await screen.findByRole('option', { name });
  fireEvent.pointerMove(option);
  fireEvent.mouseMove(option);
  fireEvent.click(option);
  await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
}

describe('Start a session’s settings (#step, #step-info)', () => {
  it('Where is the worktree Make a worktree made, or the project Which project? chose, with its ⓘ', async () => {
    const { settings } = renderSettings(OWNER as JsonObject, 'start');
    const where = within(settings).getByRole('combobox', { name: C.where });
    expect(where.textContent).toContain('In the worktree Make a worktree made');
    // No folder or lane: a session works in a fresh worktree of a project (design §2).
    expect(await optionsOf(where)).toEqual([
      'In the project Which project? chose',
      'In the worktree Make a worktree made',
    ]);
    fireEvent.click(within(settings).getByRole('button', { name: `About ${C.whereInfo.term}` }));
    const info = await screen.findByRole('dialog');
    expect(within(info).getByText(C.whereInfo.sentences[0] as string)).toBeTruthy();
  });

  it('With is Claude Code, the one choice; Codex is not offered', async () => {
    const { settings } = renderSettings(OWNER as JsonObject, 'start');
    const provider = within(settings).getByRole('combobox', { name: C.with });
    expect(provider.textContent).toContain('Claude Code');
    expect(await optionsOf(provider)).toEqual(['Claude Code']);
  });

  it('Runs on says Claude and who it is signed in as, with AI accounts ›', async () => {
    const { settings, onScreen } = renderSettings(OWNER as JsonObject, 'start');
    const runsOn = settings.querySelector<HTMLElement>('[data-slot="runs-on"]') as HTMLElement;
    await waitFor(() => expect(runsOn.textContent).toBe('Claude · jo@example.com'));
    expect(settings.querySelector('[data-slot="runs-on-off"]')).toBeNull();
    fireEvent.click(within(settings).getByRole('link', { name: C.aiAccounts }));
    expect(onScreen).toHaveBeenCalledWith('ai-accounts');
  });

  it('Runs on says Not enabled here when the workflow’s workspace may not use Claude', async () => {
    const { settings } = renderSettings(OWNER as JsonObject, 'start', { enabledIn: ['northwind'] });
    await waitFor(() => expect(settings.querySelector('[data-slot="runs-on-off"]')?.textContent).toBe(C.notEnabled));
    // With no workspace to weigh it against, nothing is said.
    const alone = renderSettings(OWNER as JsonObject, 'start', { tenant: null, enabledIn: ['northwind'] });
    await waitFor(() =>
      expect(alone.settings.querySelector('[data-slot="runs-on"]')?.textContent).toBe('Claude · jo@example.com'),
    );
    expect(alone.settings.querySelector('[data-slot="runs-on-off"]')).toBeNull();
  });

  it('May offers Plan only, Ask first and Edit files, and its ⓘ says what each lets it do', async () => {
    const { settings } = renderSettings(OWNER as JsonObject, 'start');
    const may = within(settings).getByRole('group', { name: C.mode });
    expect(
      within(may)
        .getAllByRole('button')
        .map((each) => [each.textContent, each.getAttribute('aria-pressed')]),
    ).toEqual([
      ['Plan only', 'false'],
      ['Ask first', 'true'],
      ['Edit files', 'false'],
    ]);
    fireEvent.click(within(settings).getByRole('button', { name: C.mayInfo.label }));
    const info = await screen.findByRole('dialog');
    expect(within(info).getByText(C.mayInfo.term)).toBeTruthy();
    for (const sentence of C.mayInfo.sentences) expect(within(info).getByText(sentence)).toBeTruthy();
    // Ask first is `dontAsk` (§7.1): what it wants to change is refused and listed, never held for later.
    const askFirst = C.mayInfo.sentences.find((sentence) => sentence.startsWith('Ask first'));
    expect(askFirst).toContain('refused');
    expect(askFirst).not.toContain('waits');
  });

  it('Goes on to: When it’s started, When it’s refused', () => {
    const { settings } = renderSettings(OWNER as JsonObject, 'start');
    const labels = [...settings.querySelectorAll<HTMLElement>('[data-goes-to] > span')].map((each) => each.textContent);
    expect(labels).toEqual(['When it’s started', 'When it’s refused', 'Otherwise']);
  });
});

describe('Edit files outside a worktree this run makes (#step-fix)', () => {
  it('is a problem of the step, and only there', () => {
    const inProject = { ...STEPS.start, in: { project: 'route' }, mode: 'acceptEdits' } as JsonObject;
    expect(editsOutsideRunWorktree(inProject)).toBe(true);
    expect(editsOutsideRunWorktree({ ...inProject, in: { worktree: 'tree' } })).toBe(false);
    expect(editsOutsideRunWorktree({ ...inProject, mode: 'manual' })).toBe(false);
    const document = {
      ...(OWNER as JsonObject),
      flow: { ...(OWNER.flow as JsonObject), steps: { ...STEPS, start: inProject } },
    } as JsonObject;
    expect(designerChecks(document).filter((problem) => problem.stepId === 'start')).toEqual([
      { stepId: 'start', message: SESSION_CHECK_COPY.editNeedsWorktree },
    ]);
    expect(designerChecks(OWNER as JsonObject).some((problem) => problem.stepId === 'start')).toBe(false);
  });

  it(
    'marks the field and the step, lists it in the toolbar’s 1 to fix, and keeps Save off until fixed',
    DESIGNER_SLOW,
    async () => {
      renderApp(workflowService().bridge, { screen: 'workflows' });
      const editor = await openDesigner('client-asks');
      let settings = await select(editor, 'start');
      fireEvent.click(
        within(within(settings).getByRole('group', { name: C.mode })).getByRole('button', { name: 'Edit files' }),
      );
      const button = (name: string) => within(editor).getByRole('button', { name }) as HTMLButtonElement;
      // In the worktree Make a worktree made, Edit files is fine.
      await waitFor(() => expect(button('Save draft').disabled).toBe(false));
      expect(editor.querySelector('[data-slot="problems"]')).toBeNull();
      settings = editor.querySelector<HTMLElement>('[data-settings="start"]') as HTMLElement;
      await choose(within(settings).getByRole('combobox', { name: C.where }), 'In the project Which project? chose');
      // Now it is not: the field, the step and the toolbar say so, and neither Save nor Review is offered.
      await waitFor(() => expect(editor.querySelector('[data-slot="problems"]')?.textContent).toBe('1 to fix'));
      settings = editor.querySelector<HTMLElement>('[data-settings="start"]') as HTMLElement;
      const may = within(settings).getByRole('group', { name: C.mode });
      expect(may.closest('[data-invalid]')).not.toBeNull();
      expect(may.getAttribute('aria-invalid')).toBe('true');
      expect(within(settings).getByRole('region', { name: SETTINGS_COPY.toFix }).textContent).toBe(
        SESSION_CHECK_COPY.editNeedsWorktree,
      );
      expect(editor.querySelector('[data-step="start"] [data-slot="step-problems"]')).not.toBeNull();
      expect(button('Save draft').disabled).toBe(true);
      expect(button('Review and approve…').disabled).toBe(true);
      fireEvent.click(editor.querySelector('[data-slot="problems"]') as HTMLElement);
      const listed = await waitFor(() => {
        const found = document.querySelector<HTMLElement>('[data-problem="start"]');
        if (found === null) throw new Error('the list is not open yet');
        return found;
      });
      expect(listed.textContent).toBe('Start a session: Edit files needs a worktree this run makes');
      fireEvent.keyDown(listed, { key: 'Escape' });
      // Back in the worktree, it is fixed and may be saved.
      settings = editor.querySelector<HTMLElement>('[data-settings="start"]') as HTMLElement;
      await choose(within(settings).getByRole('combobox', { name: C.where }), 'In the worktree Make a worktree made');
      await waitFor(() => expect(editor.querySelector('[data-slot="problems"]')).toBeNull());
      expect(button('Save draft').disabled).toBe(false);
    },
  );
});

describe('Find a session (#find)', () => {
  it('goes on to When it’s one you run for a session the person runs', () => {
    const { settings } = renderSettings(OWNER as JsonObject, 'find');
    const watched = settings.querySelector<HTMLElement>('[data-goes-to="watched"] > span') as HTMLElement;
    expect(watched.textContent).toBe('When it’s one you run');
    expect(within(settings).getByRole('combobox', { name: C.where }).textContent).toContain(
      'In the project Which project? chose',
    );
    expect(within(settings).getByRole('combobox', { name: C.with }).textContent).toContain('Claude Code');
    // Its wire on the canvas says "yours", as the board draws it.
    expect(wireWords('watched')).toBe('yours');
    const { nodes } = toGraph(OWNER as JsonObject, {});
    const find = nodes.find((node) => node.id === 'find')?.data as {
      handles: readonly { id: string; words: string }[];
    };
    expect(find.handles.find((handle) => handle.id === 'watched')?.words).toBe('yours');
  });

  it('still offers a folder, a lane and this conversation', async () => {
    const { settings } = renderSettings(OWNER as JsonObject, 'find');
    expect(await optionsOf(within(settings).getByRole('combobox', { name: C.where }))).toEqual([
      'In the project Which project? chose',
      'In the worktree Make a worktree made',
      'In a folder',
      'In a lane',
      'This conversation',
    ]);
  });
});
